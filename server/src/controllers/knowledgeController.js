import mongoose from 'mongoose';
import { z } from 'zod';
import { KnowledgeItem, KnowledgeRevision, AuditLog } from '../models/index.js';
import { resolveClubActiveTerm } from '../services/rbacService.js';
import { withSerializableTransaction } from '../services/membershipService.js';
import { markParentAttachmentsDeletePending } from '../services/attachmentCleanupService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const createKnowledgeSchema = z
  .object({
    title: z.string().trim().min(3),
    category: z.enum([
      'SOP',
      'EVENT_PLAYBOOK',
      'PROCESS',
      'LESSONS_LEARNED',
      'BUDGET_GUIDE',
      'VENUE_INTEL',
      'SPONSOR_PITCH',
    ]),
    content: z.string().min(10),
    tags: z.array(z.string().trim()).optional(),
  })
  .strict();

const updateKnowledgeSchema = z
  .object({
    title: z.string().trim().min(3).optional(),
    category: z
      .enum([
        'SOP',
        'EVENT_PLAYBOOK',
        'PROCESS',
        'LESSONS_LEARNED',
        'BUDGET_GUIDE',
        'VENUE_INTEL',
        'SPONSOR_PITCH',
      ])
      .optional(),
    content: z.string().min(10),
    tags: z.array(z.string().trim()).optional(),
    changeSummary: z.string().trim().min(3),
    expectedVersion: z.coerce.number().int().min(1).optional(),
  })
  .strict();

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.map((t) => String(t).trim()).filter(Boolean);
}

function sanitizeKnowledgeItemDto(doc, unmigratedEmbeddedCount = 0) {
  const obj = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  const revisionCount = Math.max(
    Number(obj.revisionCount || 0),
    unmigratedEmbeddedCount,
    Number(obj.version || 1) > 0 ? Number(obj.revisionCount || 1) : 1
  );
  // Never expose unbounded legacy embedded revisionHistory blobs over the wire
  delete obj.revisionHistory;
  return {
    ...obj,
    revisionCount,
    hasUnmigratedRevisions: unmigratedEmbeddedCount > 0,
  };
}

export async function listKnowledge(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = {
      clubId: req.club._id,
      isArchived: false,
    };

    if (req.query.category && req.query.category !== 'ALL') {
      filter.category = String(req.query.category).trim();
    }

    if (req.query.search && String(req.query.search).trim()) {
      const searchRegex = new RegExp(escapeRegExp(String(req.query.search).trim()), 'i');
      filter.$or = [{ title: searchRegex }, { content: searchRegex }, { tags: searchRegex }];
    }

    const [rawItems, total] = await Promise.all([
      KnowledgeItem.find(filter)
        .select('-revisionHistory')
        .populate('authorId', 'fullName email avatarUrl')
        .populate('academicTermId', 'name')
        .sort({ updatedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      KnowledgeItem.countDocuments(filter),
    ]);

    const items = rawItems.map((it) => sanitizeKnowledgeItemDto(it));

    return res.json({
      success: true,
      data: {
        items,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createKnowledge(req, res, next) {
  try {
    const data = createKnowledgeSchema.parse(req.body);
    const club = req.club;
    const clubCampusId = club.campusId || null;

    const currentTerm = await resolveClubActiveTerm(club);
    if (!currentTerm) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'NO_ACTIVE_ACADEMIC_TERM',
          message: 'No active academic term is configured for this organization.',
        },
      });
    }

    const cleanTags = normalizeTags(data.tags);

    const item = await withSerializableTransaction(async (session) => {
      const [created] = await KnowledgeItem.create(
        [
          {
            campusId: clubCampusId,
            clubId: club._id,
            academicTermId: currentTerm._id,
            authorId: req.user._id,
            title: data.title,
            category: data.category,
            content: data.content,
            tags: cleanTags,
            version: 1,
            revisionCount: 1,
            revisionHistory: [],
          },
        ],
        { session }
      );

      await KnowledgeRevision.create(
        [
          {
            campusId: clubCampusId,
            clubId: club._id,
            knowledgeItemId: created._id,
            version: 1,
            previousContent: '',
            titleSnapshot: created.title,
            categorySnapshot: created.category,
            changedById: req.user._id,
            changeSummary: 'Initial document creation',
            editedAt: created.createdAt || new Date(),
            source: 'INITIAL',
          },
        ],
        { session }
      );

      await AuditLog.create(
        [
          {
            campusId: clubCampusId,
            clubId: club._id,
            actorId: req.user._id,
            action: 'KNOWLEDGE_CREATED',
            targetType: 'KnowledgeItem',
            targetId: created._id,
            metadata: { title: created.title, category: created.category },
          },
        ],
        { session }
      );

      return created;
    });

    return res.status(201).json({
      success: true,
      data: { item: sanitizeKnowledgeItemDto(item) },
    });
  } catch (err) {
    next(err);
  }
}

export async function getKnowledge(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const item = await KnowledgeItem.findOne({
      _id: req.params.id,
      clubId: req.club._id,
    })
      .populate('authorId', 'fullName email avatarUrl department')
      .populate('academicTermId', 'name');

    if (!item || item.isArchived) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const [normCount, embeddedCount] = [
      await KnowledgeRevision.countDocuments({ knowledgeItemId: item._id, clubId: req.club._id }),
      Array.isArray(item.revisionHistory) ? item.revisionHistory.length : 0,
    ];

    const dto = sanitizeKnowledgeItemDto(item, embeddedCount);
    dto.revisionCount = Math.max(normCount, embeddedCount, dto.revisionCount || 1);

    return res.json({
      success: true,
      data: { item: dto },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateKnowledge(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const data = updateKnowledgeSchema.parse(req.body);

    const existing = await KnowledgeItem.findOne({
      _id: req.params.id,
      clubId: req.club._id,
    });

    if (!existing || existing.isArchived) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    if (data.expectedVersion !== undefined && existing.version !== data.expectedVersion) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'VERSION_CONFLICT',
          message: `Knowledge document was updated concurrently (expected v${data.expectedVersion}, current v${existing.version}). Reload before saving.`,
          details: { currentVersion: existing.version },
        },
      });
    }

    const nextTitle = data.title !== undefined ? data.title : existing.title;
    const nextCategory = data.category !== undefined ? data.category : existing.category;
    const nextTags = data.tags !== undefined ? normalizeTags(data.tags) : existing.tags || [];
    const tagsChanged = JSON.stringify(nextTags) !== JSON.stringify(existing.tags || []);

    const isGenuineChange =
      data.content !== existing.content ||
      nextTitle !== existing.title ||
      nextCategory !== existing.category ||
      tagsChanged;

    if (!isGenuineChange) {
      const normalizedTotal = await KnowledgeRevision.countDocuments({
        knowledgeItemId: existing._id,
        clubId: req.club._id,
      });
      const dto = sanitizeKnowledgeItemDto(existing);
      dto.revisionCount = Math.max(normalizedTotal, existing.revisionHistory?.length || 0, 1);
      return res.json({
        success: true,
        data: { item: dto, unchanged: true },
        message: 'No content changes detected; document version remains unchanged.',
      });
    }

    const result = await withSerializableTransaction(async (session) => {
      const lockedItem = await KnowledgeItem.findOne({
        _id: req.params.id,
        clubId: req.club._id,
        isArchived: { $ne: true },
      }).session(session);

      if (!lockedItem) {
        const err = new Error('Knowledge item not found.');
        err.statusCode = 404;
        err.code = 'NOT_FOUND';
        throw err;
      }

      if (data.expectedVersion !== undefined && lockedItem.version !== data.expectedVersion) {
        const err = new Error(
          `Concurrent edit conflict: expected version ${data.expectedVersion}, found ${lockedItem.version}.`
        );
        err.statusCode = 409;
        err.code = 'VERSION_CONFLICT';
        throw err;
      }

      // Check existing KnowledgeRevision count so unmigrated docs still get accurate revisionCount
      const priorNormCount = await KnowledgeRevision.countDocuments(
        { knowledgeItemId: lockedItem._id, clubId: req.club._id },
        { session }
      );

      // Persist historical snapshot atomically into normalized KnowledgeRevision collection
      // If a snapshot at lockedItem.version already exists (e.g. initial v1 creation), store transition snapshot at next version boundary cleanly
      const conflictAtCurrentVer = await KnowledgeRevision.exists({
        knowledgeItemId: lockedItem._id,
        version: lockedItem.version,
      }).session(session);

      const snapshotVersion = conflictAtCurrentVer ? lockedItem.version + 1 : lockedItem.version;

      await KnowledgeRevision.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            knowledgeItemId: lockedItem._id,
            version: snapshotVersion,
            previousContent: lockedItem.content,
            titleSnapshot: lockedItem.title,
            categorySnapshot: lockedItem.category,
            changedById: req.user._id,
            changeSummary: data.changeSummary,
            editedAt: new Date(),
            source: 'LIVE_EDIT',
          },
        ],
        { session }
      );

      const nextVersion = lockedItem.version + 1;
      const totalRevs = Math.max(
        priorNormCount + 1,
        (lockedItem.revisionHistory?.length || 0) + 1
      );

      const updated = await KnowledgeItem.findOneAndUpdate(
        {
          _id: lockedItem._id,
          clubId: req.club._id,
          version: lockedItem.version,
        },
        {
          $set: {
            content: data.content,
            title: nextTitle,
            category: nextCategory,
            tags: nextTags,
            version: nextVersion,
            revisionCount: totalRevs,
          },
        },
        { new: true, session }
      ).populate('authorId', 'fullName email avatarUrl');

      if (!updated) {
        const err = new Error('Concurrent edit conflict detected. Reload and retry.');
        err.statusCode = 409;
        err.code = 'VERSION_CONFLICT';
        throw err;
      }

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'KNOWLEDGE_UPDATED',
            targetType: 'KnowledgeItem',
            targetId: updated._id,
            metadata: { version: updated.version, changeSummary: data.changeSummary },
          },
        ],
        { session }
      );

      return updated;
    });

    return res.json({
      success: true,
      data: { item: sanitizeKnowledgeItemDto(result) },
      message: `Updated to version ${result.version}.`,
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'VERSION_CONFLICT',
          message: 'A concurrent revision already exists for this version.',
        },
      });
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'KNOWLEDGE_UPDATE_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function listKnowledgeRevisions(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const item = await KnowledgeItem.findOne({
      _id: req.params.id,
      clubId: req.club._id,
    })
      .populate('revisionHistory.editedById', 'fullName email avatarUrl')
      .lean();

    if (!item || item.isArchived) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });

    const embeddedHistory = Array.isArray(item.revisionHistory) ? item.revisionHistory : [];
    const filter = { clubId: req.club._id, knowledgeItemId: item._id };

    if (embeddedHistory.length === 0) {
      const [revisions, total] = await Promise.all([
        KnowledgeRevision.find(filter)
          .select('-previousContent')
          .populate('changedById', 'fullName email avatarUrl')
          .sort({ version: -1, _id: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        KnowledgeRevision.countDocuments(filter),
      ]);

      return res.json({
        success: true,
        data: {
          revisions,
          pagination: buildPaginationMeta({ page, limit, total }),
        },
      });
    }

    // Legacy pre-migration compatibility: merge normalized revisions with embedded ones not yet migrated
    const normRevs = await KnowledgeRevision.find(filter)
      .select('-previousContent')
      .populate('changedById', 'fullName email avatarUrl')
      .sort({ version: -1, _id: -1 })
      .lean();

    const byVersion = new Map();
    for (const r of normRevs) {
      byVersion.set(r.version, r);
    }
    for (const leg of embeddedHistory) {
      if (!byVersion.has(leg.version)) {
        byVersion.set(leg.version, {
          _id: leg._id || `legacy-${leg.version}`,
          knowledgeItemId: item._id,
          clubId: item.clubId,
          version: leg.version,
          changedById: leg.editedById || null,
          changeSummary: leg.changeSummary || '',
          editedAt: leg.editedAt || item.createdAt,
          source: 'LEGACY_EMBEDDED',
          isLegacyEmbedded: true,
        });
      }
    }

    const merged = Array.from(byVersion.values()).sort((a, b) => b.version - a.version);
    const total = merged.length;
    const paged = merged.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        revisions: paged,
        hasUnmigratedRevisions: true,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getKnowledgeRevision(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const item = await KnowledgeItem.findOne({
      _id: req.params.id,
      clubId: req.club._id,
    })
      .populate('revisionHistory.editedById', 'fullName email')
      .lean();

    if (!item || item.isArchived) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const revParam = req.params.revisionId;
    let revision = null;

    if (mongoose.Types.ObjectId.isValid(revParam)) {
      revision = await KnowledgeRevision.findOne({
        _id: revParam,
        knowledgeItemId: item._id,
        clubId: req.club._id,
      })
        .populate('changedById', 'fullName email avatarUrl')
        .lean();
    }

    if (!revision && /^\d+$/.test(String(revParam))) {
      const targetVer = Number.parseInt(revParam, 10);
      revision = await KnowledgeRevision.findOne({
        knowledgeItemId: item._id,
        clubId: req.club._id,
        version: targetVer,
      })
        .populate('changedById', 'fullName email avatarUrl')
        .lean();

      if (!revision && Array.isArray(item.revisionHistory)) {
        const legacyMatch = item.revisionHistory.find((r) => r.version === targetVer);
        if (legacyMatch) {
          revision = {
            _id: legacyMatch._id || `legacy-${legacyMatch.version}`,
            knowledgeItemId: item._id,
            clubId: item.clubId,
            version: legacyMatch.version,
            previousContent: legacyMatch.previousContent || '',
            changedById: legacyMatch.editedById || null,
            changeSummary: legacyMatch.changeSummary || '',
            editedAt: legacyMatch.editedAt || item.createdAt,
            source: 'LEGACY_EMBEDDED',
          };
        }
      }
    }

    if (!revision) {
      return res.status(404).json({
        success: false,
        error: { code: 'REVISION_NOT_FOUND', message: 'Knowledge revision snapshot not found.' },
      });
    }

    return res.json({
      success: true,
      data: { revision },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteKnowledge(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    const deleted = await withSerializableTransaction(async (session) => {
      const item = await KnowledgeItem.findOneAndUpdate(
        { _id: req.params.id, clubId: req.club._id, isArchived: { $ne: true } },
        { $set: { isArchived: true } },
        { new: true, session }
      );
      if (!item) return null;

      await markParentAttachmentsDeletePending({
        clubId: req.club._id,
        parentType: 'KNOWLEDGE',
        parentId: item._id,
        deletedById: req.user._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'KNOWLEDGE_ARCHIVED',
            targetType: 'KnowledgeItem',
            targetId: item._id,
            metadata: { title: item.title },
          },
        ],
        { session }
      );

      return item;
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Knowledge item not found.' },
      });
    }

    return res.json({
      success: true,
      message: 'Knowledge document archived and linked attachments queued for cleanup.',
      data: { item: sanitizeKnowledgeItemDto(deleted) },
    });
  } catch (err) {
    next(err);
  }
}
