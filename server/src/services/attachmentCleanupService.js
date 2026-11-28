import mongoose from 'mongoose';
import { Attachment, AuditLog, Event, Handover, KnowledgeItem } from '../models/index.js';
import {
  CLUBRELAY_KEY_PREFIX,
  getStorageProvider,
  isScopedClubRelayObjectKey,
} from './storageService.js';

/**
 * Mark active attachments belonging to a deleted or archived parent resource as DELETE_PENDING
 * without executing remote storage I/O inside a MongoDB transaction.
 */
export async function markParentAttachmentsDeletePending({
  clubId,
  parentType,
  parentId,
  deletedById = null,
  session = null,
}) {
  if (!clubId || !parentType || !parentId) return { modifiedCount: 0 };

  const filter = {
    clubId,
    parentType,
    parentId,
    status: { $in: ['PENDING_UPLOAD', 'UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'REJECTED', 'FAILED'] },
  };

  const update = {
    $set: {
      status: 'DELETE_PENDING',
      ...(deletedById ? { deletedById } : {}),
    },
  };

  const result = await Attachment.updateMany(filter, update, session ? { session } : {});
  return { modifiedCount: result.modifiedCount || 0 };
}

/**
 * Execute storage deletion for a single DELETE_PENDING attachment and finalize DB state
 * only after the storage provider confirms deletion.
 */
export async function finalizeAttachmentDeletion(attachment, actorId = null) {
  const storage = getStorageProvider();

  try {
    if (isScopedClubRelayObjectKey(attachment.objectKey)) {
      await storage.deleteObject(attachment.objectKey);
    }

    attachment.status = 'DELETED';
    attachment.deletedAt = new Date();
    if (actorId && !attachment.deletedById) {
      attachment.deletedById = actorId;
    }
    attachment.lastDeleteError = '';
    await attachment.save();

    await AuditLog.create({
      campusId: attachment.campusId || null,
      clubId: attachment.clubId,
      actorId: actorId || attachment.deletedById || attachment.uploadedById,
      action: 'ATTACHMENT_DELETED',
      targetType: 'Attachment',
      targetId: attachment._id,
      metadata: {
        parentType: attachment.parentType,
        parentId: attachment.parentId?.toString(),
        originalName: attachment.originalName,
      },
    });

    return { deleted: true, attachment };
  } catch (err) {
    attachment.status = 'DELETE_PENDING';
    attachment.deleteAttempts = (attachment.deleteAttempts || 0) + 1;
    attachment.lastDeleteError = String(err?.message || 'Storage delete failed').slice(0, 500);
    await attachment.save();
    return { deleted: false, attachment, error: err };
  }
}

async function resolveExistingParentIds(attachments) {
  const eventIds = [];
  const knowledgeIds = [];
  const handoverIds = [];

  for (const att of attachments) {
    if (att.parentType === 'EVENT') eventIds.push(att.parentId);
    else if (att.parentType === 'KNOWLEDGE') knowledgeIds.push(att.parentId);
    else if (att.parentType === 'HANDOVER') handoverIds.push(att.parentId);
  }

  const [events, knowledgeItems, handovers] = await Promise.all([
    eventIds.length
      ? Event.find({ _id: { $in: eventIds } }).select('_id clubId').lean()
      : [],
    knowledgeIds.length
      ? KnowledgeItem.find({ _id: { $in: knowledgeIds }, isArchived: { $ne: true } })
          .select('_id clubId')
          .lean()
      : [],
    handoverIds.length
      ? Handover.find({ _id: { $in: handoverIds } }).select('_id clubId').lean()
      : [],
  ]);

  const existingParents = new Set();
  for (const e of events) existingParents.add(`EVENT:${e.clubId}:${e._id}`);
  for (const k of knowledgeItems) existingParents.add(`KNOWLEDGE:${k.clubId}:${k._id}`);
  for (const h of handovers) existingParents.add(`HANDOVER:${h.clubId}:${h._id}`);
  return existingParents;
}

/**
 * Audit & clean orphaned database attachments, stuck DELETE_PENDING jobs, stale PENDING_UPLOAD intents,
 * and orphaned storage objects inside the scoped `clubs/` prefix.
 * Operates strictly in dry-run mode unless `apply: true` is explicitly passed.
 */
export async function cleanOrphanedAttachments({
  dryRun = true,
  apply = false,
  clubId = null,
  stalePendingHours = 24,
  maxBatch = 200,
} = {}) {
  const isLiveApply = apply === true && dryRun === false;
  const storage = getStorageProvider();
  const staleCutoff = new Date(Date.now() - Math.max(stalePendingHours, 1) * 3600 * 1000);

  const scopeFilter = {};
  if (clubId && mongoose.Types.ObjectId.isValid(clubId)) {
    scopeFilter.clubId = new mongoose.Types.ObjectId(clubId);
  }

  // 1. Stuck DELETE_PENDING records
  const deletePendingDocs = await Attachment.find({
    ...scopeFilter,
    status: 'DELETE_PENDING',
  }).limit(maxBatch);

  // 2. Stale PENDING_UPLOAD intents past upload TTL
  const stalePendingDocs = await Attachment.find({
    ...scopeFilter,
    status: 'PENDING_UPLOAD',
    createdAt: { $lte: staleCutoff },
  }).limit(maxBatch);

  // 3. Active DB records whose parent resource no longer exists
  const activeDocs = await Attachment.find({
    ...scopeFilter,
    status: { $in: ['UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'REJECTED'] },
  }).limit(maxBatch);

  const existingParents = await resolveExistingParentIds(activeDocs);
  const orphanedParentDocs = activeDocs.filter(
    (att) => !existingParents.has(`${att.parentType}:${att.clubId}:${att.parentId}`)
  );

  // 4. Storage objects under `clubs/` with no non-DELETED Attachment document
  const listPrefix = clubId
    ? `${CLUBRELAY_KEY_PREFIX}${String(clubId)}/`
    : CLUBRELAY_KEY_PREFIX;
  const listed = await storage.listObjects({ prefix: listPrefix, maxKeys: maxBatch });
  const scopedStorageObjects = listed.items.filter((obj) => isScopedClubRelayObjectKey(obj.key));

  const storageKeys = scopedStorageObjects.map((o) => o.key);
  const trackedDocs = storageKeys.length
    ? await Attachment.find({
        objectKey: { $in: storageKeys },
        status: { $ne: 'DELETED' },
      })
        .select('objectKey')
        .lean()
    : [];
  const trackedSet = new Set(trackedDocs.map((d) => d.objectKey));
  const orphanStorageObjects = scopedStorageObjects.filter((obj) => !trackedSet.has(obj.key));

  const report = {
    dryRun: !isLiveApply,
    bucket: storage.bucket,
    prefix: listPrefix,
    candidates: {
      deletePending: deletePendingDocs.map((d) => ({ _id: d._id, objectKey: d.objectKey })),
      stalePendingUploads: stalePendingDocs.map((d) => ({ _id: d._id, objectKey: d.objectKey })),
      orphanedParentAttachments: orphanedParentDocs.map((d) => ({ _id: d._id, objectKey: d.objectKey })),
      orphanStorageObjects: orphanStorageObjects.map((o) => ({ key: o.key, size: o.size })),
    },
    applied: {
      deletedFromPending: 0,
      failedDeletes: 0,
      expiredPendingUploads: 0,
      orphanedParentsCleaned: 0,
      orphanStorageObjectsDeleted: 0,
    },
  };

  if (!isLiveApply) {
    return report;
  }

  for (const doc of deletePendingDocs) {
    const res = await finalizeAttachmentDeletion(doc);
    if (res.deleted) report.applied.deletedFromPending += 1;
    else report.applied.failedDeletes += 1;
  }

  for (const doc of stalePendingDocs) {
    try {
      const head = await storage.headObject(doc.objectKey);
      if (head.exists && isScopedClubRelayObjectKey(doc.objectKey)) {
        await storage.deleteObject(doc.objectKey);
      }
      doc.status = 'FAILED';
      doc.rejectionReason = 'Presigned upload expired before completion.';
      await doc.save();
      report.applied.expiredPendingUploads += 1;
    } catch {
      report.applied.failedDeletes += 1;
    }
  }

  for (const doc of orphanedParentDocs) {
    doc.status = 'DELETE_PENDING';
    await doc.save();
    const res = await finalizeAttachmentDeletion(doc);
    if (res.deleted) report.applied.orphanedParentsCleaned += 1;
    else report.applied.failedDeletes += 1;
  }

  for (const obj of orphanStorageObjects) {
    if (!isScopedClubRelayObjectKey(obj.key)) continue;
    try {
      await storage.deleteObject(obj.key);
      report.applied.orphanStorageObjectsDeleted += 1;
    } catch {
      report.applied.failedDeletes += 1;
    }
  }

  return report;
}

