import mongoose from 'mongoose';
import { KnowledgeItem, KnowledgeRevision } from '../models/index.js';
import { withSerializableTransaction } from './membershipService.js';

/**
 * Safely migrate embedded `KnowledgeItem.revisionHistory` entries into normalized
 * `KnowledgeRevision` documents without risking historical knowledge loss.
 *
 * - Operates in dry-run mode unless `apply: true` and `dryRun: false` are explicitly supplied.
 * - Detects duplicate versions or content mismatches cleanly; conflicting items preserve
 *   embedded `revisionHistory` untouched and report for manual review.
 * - Idempotent across repeated runs.
 */
export async function migrateKnowledgeRevisions({
  dryRun = true,
  apply = false,
  batchSize = 50,
  unsetEmbeddedAfterVerify = true,
  clubId = null,
} = {}) {
  const isLiveApply = apply === true && dryRun === false;

  const query = {
    'revisionHistory.0': { $exists: true },
  };
  if (clubId && mongoose.Types.ObjectId.isValid(clubId)) {
    query.clubId = new mongoose.Types.ObjectId(clubId);
  }

  const report = {
    dryRun: !isLiveApply,
    scannedItems: 0,
    migratedItems: 0,
    migratedRevisions: 0,
    skippedExistingRevisions: 0,
    conflictingItems: [],
    failedItems: [],
  };

  let cursorId = null;
  // Batch deterministically by _id so repeated loops never skip or double-scan
  while (true) {
    const batchFilter = {
      ...query,
      ...(cursorId ? { _id: { $gt: cursorId } } : {}),
    };

    const items = await KnowledgeItem.find(batchFilter)
      .sort({ _id: 1 })
      .limit(batchSize)
      .lean();

    if (items.length === 0) break;
    cursorId = items[items.length - 1]._id;

    for (const item of items) {
      report.scannedItems += 1;
      const embedded = Array.isArray(item.revisionHistory) ? item.revisionHistory : [];
      if (embedded.length === 0) continue;

      const existingRevs = await KnowledgeRevision.find({ knowledgeItemId: item._id }).lean();
      const existingByVersion = new Map(existingRevs.map((r) => [r.version, r]));

      // Validate uniqueness and detect intra-array or DB conflicts before modifying
      const seenInArray = new Map();
      let conflictReason = null;

      for (let idx = 0; idx < embedded.length; idx += 1) {
        const rev = embedded[idx];
        const ver = Number(rev?.version);
        if (!Number.isFinite(ver) || ver < 1) {
          conflictReason = `Invalid version value at embedded index ${idx}`;
          break;
        }
        const prevContent = rev.previousContent ?? '';
        const prevSummary = rev.changeSummary ?? '';

        if (seenInArray.has(ver)) {
          const prior = seenInArray.get(ver);
          if (prior.previousContent !== prevContent || prior.changeSummary !== prevSummary) {
            conflictReason = `Duplicate embedded entries with differing content at version ${ver}`;
            break;
          }
          continue;
        }

        const dbExisting = existingByVersion.get(ver);
        if (dbExisting) {
          if (
            (dbExisting.previousContent ?? '') !== prevContent ||
            (dbExisting.changeSummary ?? '') !== prevSummary
          ) {
            conflictReason = `Version ${ver} already exists in KnowledgeRevision with different content`;
            break;
          }
        }

        seenInArray.set(ver, {
          idx,
          version: ver,
          previousContent: prevContent,
          changeSummary: prevSummary,
          editedById: rev.editedById || item.authorId,
          editedAt: rev.editedAt || item.createdAt || new Date(),
        });
      }

      if (conflictReason) {
        report.conflictingItems.push({
          knowledgeItemId: item._id.toString(),
          clubId: item.clubId.toString(),
          title: item.title,
          reason: conflictReason,
        });
        continue;
      }

      const toInsert = [];
      let skippedForItem = 0;
      for (const [ver, entry] of seenInArray.entries()) {
        if (existingByVersion.has(ver)) {
          skippedForItem += 1;
          continue;
        }
        toInsert.push({
          campusId: item.campusId || null,
          clubId: item.clubId,
          knowledgeItemId: item._id,
          version: entry.version,
          previousContent: entry.previousContent,
          titleSnapshot: item.title,
          categorySnapshot: item.category,
          changedById: entry.editedById,
          changeSummary: entry.changeSummary,
          editedAt: entry.editedAt,
          source: 'MIGRATED_EMBEDDED',
          migratedFromIndex: entry.idx,
        });
      }

      if (!isLiveApply) {
        report.migratedItems += 1;
        report.migratedRevisions += toInsert.length;
        report.skippedExistingRevisions += skippedForItem;
        continue;
      }

      try {
        await withSerializableTransaction(async (session) => {
          if (toInsert.length > 0) {
            await KnowledgeRevision.insertMany(toInsert, { session, ordered: true });
          }

          // Verify all embedded versions are persisted in KnowledgeRevision before cleanup
          const expectedVersions = Array.from(seenInArray.keys());
          const verifiedCount = await KnowledgeRevision.countDocuments(
            {
              knowledgeItemId: item._id,
              version: { $in: expectedVersions },
            },
            { session }
          );

          if (verifiedCount < expectedVersions.length) {
            throw new Error(
              `Verification mismatch for ${item._id}: expected ${expectedVersions.length} revisions, found ${verifiedCount}`
            );
          }

          const totalRevisions = await KnowledgeRevision.countDocuments(
            { knowledgeItemId: item._id },
            { session }
          );

          const updatePayload = {
            revisionCount: Math.max(totalRevisions, 1),
            migratedRevisionsAt: new Date(),
          };
          if (unsetEmbeddedAfterVerify) {
            updatePayload.revisionHistory = [];
          }

          await KnowledgeItem.updateOne(
            { _id: item._id, clubId: item.clubId },
            { $set: updatePayload },
            { session }
          );
        });

        report.migratedItems += 1;
        report.migratedRevisions += toInsert.length;
        report.skippedExistingRevisions += skippedForItem;
      } catch (err) {
        report.failedItems.push({
          knowledgeItemId: item._id.toString(),
          clubId: item.clubId.toString(),
          error: err.message,
        });
      }
    }
  }

  return report;
}

