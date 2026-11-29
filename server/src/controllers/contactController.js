import mongoose from 'mongoose';
import { z } from 'zod';
import {
  Contact,
  AuditLog,
  ClubMembership,
  Membership,
  ClubPosition,
  ClubPositionAssignment,
  User,
} from '../models/index.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';
import {
  classifyContactContinuity,
  getActiveMemberUserSet,
} from '../services/continuityService.js';

const contactSchema = z
  .object({
    contactType: z.enum(['SPONSOR', 'VENDOR', 'SPEAKER', 'MENTOR']),
    organizationName: z.string().min(2),
    primaryContactName: z.string().optional(),
    email: z.string().email().optional().or(z.literal('')),
    phone: z.string().optional(),
    servicesOffered: z.string().optional(),
    pricingNotes: z.string().optional(),
    leadTimeDays: z.number().optional(),
    rating: z.number().min(1).max(5).optional(),
    notes: z.string().optional(),
    ownerUserId: z.string().nullable().optional(),
    backupUserId: z.string().nullable().optional(),
    linkedPositionId: z.string().nullable().optional(),
  })
  .strict();

const updateContactSchema = contactSchema.partial().strict();

async function validateContactOwnership({
  clubId,
  ownerUserId,
  backupUserId,
  linkedPositionId,
}) {
  if (
    ownerUserId &&
    backupUserId &&
    String(ownerUserId) === String(backupUserId)
  ) {
    return {
      valid: false,
      status: 400,
      code: 'INVALID_CONTACT_BACKUP',
      message: 'Primary owner and backup owner cannot be the same person.',
    };
  }

  const checkMember = async (userId, fieldLabel) => {
    if (!userId) return { ok: true, id: null };
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_CONTACT_OWNER',
        message: `${fieldLabel} must be a valid user identifier.`,
      };
    }

    const user = await User.findOne({ _id: userId, isActive: true }).select('_id').lean();
    if (!user) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_CONTACT_OWNER',
        message: `${fieldLabel} account does not exist or has been deactivated.`,
      };
    }

    const customMem = await ClubMembership.findOne({ clubId, userId }).select('status').lean();
    if (customMem) {
      if (customMem.status !== 'ACTIVE') {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_CONTACT_OWNER',
          message: `${fieldLabel} is no longer an active member of this organization.`,
        };
      }
      return { ok: true, id: user._id };
    }

    const legacyMem = await Membership.exists({ clubId, userId, status: 'ACTIVE' });
    if (!legacyMem) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_CONTACT_OWNER',
        message: `${fieldLabel} must be an active member of this organization.`,
      };
    }

    return { ok: true, id: user._id };
  };

  if (ownerUserId !== undefined) {
    const ownerCheck = await checkMember(ownerUserId, 'Primary owner');
    if (!ownerCheck.ok) return { valid: false, ...ownerCheck };
  }

  if (backupUserId !== undefined) {
    const backupCheck = await checkMember(backupUserId, 'Backup owner');
    if (!backupCheck.ok) return { valid: false, ...backupCheck };
  }

  if (linkedPositionId !== undefined && linkedPositionId !== null) {
    if (!mongoose.Types.ObjectId.isValid(linkedPositionId)) {
      return {
        valid: false,
        status: 400,
        code: 'INVALID_POSITION',
        message: 'Linked position ID must be valid.',
      };
    }
    const pos = await ClubPosition.findOne({
      _id: linkedPositionId,
      clubId,
      isActive: true,
    })
      .select('_id')
      .lean();
    if (!pos) {
      return {
        valid: false,
        status: 400,
        code: 'INVALID_POSITION',
        message: 'Linked position was not found or is inactive in this organization.',
      };
    }
  }

  return { valid: true };
}

export async function listContacts(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = {
      clubId: req.club._id,
    };
    if (req.query.type && req.query.type !== 'ALL') {
      filter.contactType = req.query.type;
    }

    const ownershipFilter = String(req.query.ownershipFilter || 'ALL').toUpperCase();

    const [allMatching, memberSets, positions, assignments] = await Promise.all([
      Contact.find(filter)
        .populate('ownerUserId', 'fullName email isActive')
        .populate('backupUserId', 'fullName email isActive')
        .populate('linkedPositionId', 'name isActive isCritical')
        .sort({ rating: -1, organizationName: 1, _id: 1 })
        .lean(),
      getActiveMemberUserSet(req.club._id),
      ClubPosition.find({ clubId: req.club._id }).select('_id name isActive isCritical').lean(),
      ClubPositionAssignment.find({
        clubId: req.club._id,
        status: 'ACTIVE',
        $or: [{ effectiveTo: null }, { effectiveTo: { $gt: new Date() } }],
      })
        .select('positionId userId')
        .lean(),
    ]);

    const positionById = new Map(positions.map((p) => [p._id.toString(), p]));
    const activePositionHolderCounts = new Map();
    const posHolderSets = new Map();
    for (const a of assignments) {
      const uid = a.userId?.toString();
      const pid = a.positionId?.toString();
      if (!pid || !uid || !memberSets.activeIds.has(uid)) continue;
      if (!posHolderSets.has(pid)) posHolderSets.set(pid, new Set());
      posHolderSets.get(pid).add(uid);
    }
    for (const [pid, set] of posHolderSets.entries()) {
      activePositionHolderCounts.set(pid, set.size);
    }

    const enriched = allMatching.map((c) => ({
      ...c,
      continuityRisk: classifyContactContinuity(c, {
        activeMemberUserIds: memberSets.activeIds,
        activePositionHolderCounts,
        positionById,
      }),
    }));

    let filtered = enriched;
    if (ownershipFilter === 'ORPHANED') {
      filtered = enriched.filter((c) => c.continuityRisk.isOrphaned);
    } else if (ownershipFilter === 'NO_BACKUP') {
      filtered = enriched.filter((c) => c.continuityRisk.missingBackup);
    } else if (ownershipFilter === 'OWNED') {
      filtered = enriched.filter((c) => c.continuityRisk.ownerValid && !c.continuityRisk.isOrphaned);
    }

    const total = filtered.length;
    const contacts = filtered.slice(skip, skip + limit);

    return res.json({
      success: true,
      data: {
        contacts,
        summary: {
          total: enriched.length,
          orphaned: enriched.filter((c) => c.continuityRisk.isOrphaned).length,
          withoutBackup: enriched.filter((c) => c.continuityRisk.missingBackup).length,
        },
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createContact(req, res, next) {
  try {
    const data = contactSchema.parse(req.body);
    const clubCampusId = req.club.campusId || null;

    const ownershipCheck = await validateContactOwnership({
      clubId: req.club._id,
      ownerUserId: data.ownerUserId,
      backupUserId: data.backupUserId,
      linkedPositionId: data.linkedPositionId,
    });
    if (!ownershipCheck.valid) {
      return res.status(ownershipCheck.status).json({
        success: false,
        error: { code: ownershipCheck.code, message: ownershipCheck.message },
      });
    }

    const contact = await Contact.create({
      campusId: clubCampusId,
      clubId: req.club._id,
      ...data,
    });

    await AuditLog.create({
      campusId: clubCampusId,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'CONTACT_ADDED',
      targetType: 'Contact',
      targetId: contact._id,
      metadata: {
        organizationName: contact.organizationName,
        type: contact.contactType,
        ownerUserId: contact.ownerUserId || null,
      },
    });

    const populated = await Contact.findById(contact._id)
      .populate('ownerUserId', 'fullName email isActive')
      .populate('backupUserId', 'fullName email isActive')
      .populate('linkedPositionId', 'name isActive isCritical');

    return res.status(201).json({
      success: true,
      data: { contact: populated },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateContact(req, res, next) {
  try {
    const validated = updateContactSchema.parse(req.body);
    if (Object.keys(validated).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'EMPTY_UPDATE', message: 'No valid contact fields provided for update.' },
      });
    }

    const existing = await Contact.findOne({
      _id: req.params.id,
      clubId: req.club._id,
    }).lean();

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Contact not found.' },
      });
    }

    const effectiveOwner =
      validated.ownerUserId !== undefined ? validated.ownerUserId : existing.ownerUserId;
    const effectiveBackup =
      validated.backupUserId !== undefined ? validated.backupUserId : existing.backupUserId;
    const effectivePosition =
      validated.linkedPositionId !== undefined ? validated.linkedPositionId : existing.linkedPositionId;

    const ownershipCheck = await validateContactOwnership({
      clubId: req.club._id,
      ownerUserId: effectiveOwner,
      backupUserId: effectiveBackup,
      linkedPositionId: effectivePosition,
    });
    if (!ownershipCheck.valid) {
      return res.status(ownershipCheck.status).json({
        success: false,
        error: { code: ownershipCheck.code, message: ownershipCheck.message },
      });
    }

    const contact = await Contact.findOneAndUpdate(
      {
        _id: req.params.id,
        clubId: req.club._id,
      },
      { $set: validated },
      { new: true, runValidators: true }
    )
      .populate('ownerUserId', 'fullName email isActive')
      .populate('backupUserId', 'fullName email isActive')
      .populate('linkedPositionId', 'name isActive isCritical');

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'CONTACT_UPDATED',
      targetType: 'Contact',
      targetId: contact._id,
      metadata: { updatedFields: Object.keys(validated) },
    });

    return res.json({
      success: true,
      data: { contact },
    });
  } catch (err) {
    next(err);
  }
}
