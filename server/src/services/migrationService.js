import path from 'path';
import mongoose from 'mongoose';
import {
  Club,
  Membership,
  ClubPosition,
  ClubMembership,
  ClubPositionAssignment,
  AuditLog,
  User,
} from '../models/index.js';
import {
  LEGACY_ROLE_PERMISSIONS,
  LEGACY_ROLE_DISPLAY,
} from '../constants/permissions.js';

function mapLegacyStatus(legacyStatus) {
  if (legacyStatus === 'ACTIVE') return 'ACTIVE';
  if (legacyStatus === 'INVITED') return 'INVITED';
  if (legacyStatus === 'REVOKED') return 'SUSPENDED';
  return 'LEFT';
}

/**
 * Migrates legacy Membership records for a single club into normalized ClubMembership,
 * starter ClubPositions, and ClubPositionAssignments.
 *
 * - Supports explicit dry-run analysis (`apply: false`) as well as transactional writes (`apply: true`).
 * - Preserves legacy Membership records untouched for reversible compatibility.
 * - Detects conflicting active/left/suspended states and skips them cleanly for manual review.
 */
export async function migrateLegacyClub(
  clubId,
  { apply = true, dryRun, actorId = null } = {}
) {
  const shouldApply = typeof dryRun === 'boolean' ? !dryRun : Boolean(apply);
  const club = await Club.findById(clubId);
  if (!club) return null;

  const memberships = await Membership.find({ clubId: club._id }).sort({ createdAt: 1 });
  const result = {
    clubId: club._id,
    clubCode: club.code,
    mode: shouldApply ? 'apply' : 'dry-run',
    scannedMemberships: memberships.length,
    migratedMembers: 0,
    skippedMembers: 0,
    migratedAssignments: 0,
    skippedAssignments: 0,
    updatedOwner: false,
    conflicts: [],
    failed: 0,
  };

  if (memberships.length === 0) {
    return result;
  }

  // Group legacy memberships by userId to detect active multi-role conflicts within the club
  const activeRolesByUser = new Map();
  for (const m of memberships) {
    if (m.status !== 'ACTIVE') continue;
    const uid = m.userId.toString();
    if (!activeRolesByUser.has(uid)) activeRolesByUser.set(uid, new Set());
    activeRolesByUser.get(uid).add(m.clubRole);
  }

  async function processClub(session) {
    const positionCache = new Map();
    const plannedHolderCounts = new Map();

    async function resolveOrPlanPosition(roleKey) {
      if (positionCache.has(roleKey)) return positionCache.get(roleKey);
      const meta = LEGACY_ROLE_DISPLAY[roleKey] || LEGACY_ROLE_DISPLAY.GENERAL_MEMBER;
      const perms = LEGACY_ROLE_PERMISSIONS[roleKey] || LEGACY_ROLE_PERMISSIONS.GENERAL_MEMBER;

      const q = ClubPosition.findOne({ clubId: club._id, slug: meta.slug });
      if (session) q.session(session);
      let pos = await q;

      if (!pos && shouldApply) {
        const [created] = await ClubPosition.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              name: meta.name,
              slug: meta.slug,
              description: meta.description,
              parentPositionId: null,
              isLeadership: meta.isLeadership,
              maxHolders: meta.maxHolders,
              permissions: perms,
              sortOrder: meta.sortOrder,
              isActive: true,
            },
          ],
          { session }
        );
        pos = created;
      }

      if (pos) {
        const countQuery = ClubPositionAssignment.countDocuments({
          clubId: club._id,
          positionId: pos._id,
          status: 'ACTIVE',
        });
        if (session) countQuery.session(session);
        plannedHolderCounts.set(pos._id.toString(), await countQuery);
      }

      const resolved = pos || { _id: null, name: meta.name, slug: meta.slug, maxHolders: meta.maxHolders, virtual: true };
      positionCache.set(roleKey, resolved);
      return resolved;
    }

    if (!club.workspaceOwnerId) {
      const activePresident = memberships.find(
        (m) => m.clubRole === 'PRESIDENT' && m.status === 'ACTIVE'
      );
      const fallbackLeader = memberships.find((m) => m.status === 'ACTIVE');
      const chosen = activePresident || fallbackLeader;
      if (chosen) {
        result.updatedOwner = true;
        if (shouldApply) {
          club.workspaceOwnerId = chosen.userId;
          await club.save({ session });
        }
      }
    }

    const handledUsers = new Map();

    for (const legacy of memberships) {
      const uid = legacy.userId.toString();
      const userQuery = User.findById(legacy.userId).select('_id campusId isActive');
      if (session) userQuery.session(session);
      const targetUser = await userQuery;

      if (!targetUser) {
        result.conflicts.push({
          type: 'MISSING_USER',
          clubId: club._id.toString(),
          userId: uid,
          membershipId: legacy._id.toString(),
          reason: 'Referenced user does not exist.',
        });
        result.skippedMembers++;
        continue;
      }

      if (
        club.campusId &&
        targetUser.campusId &&
        club.campusId.toString() !== targetUser.campusId.toString()
      ) {
        result.conflicts.push({
          type: 'CAMPUS_TENANT_MISMATCH',
          clubId: club._id.toString(),
          userId: uid,
          membershipId: legacy._id.toString(),
          reason: 'Legacy membership references a user from a different campus.',
        });
        result.skippedMembers++;
        continue;
      }

      const rolesSet = activeRolesByUser.get(uid);
      if (legacy.status === 'ACTIVE' && rolesSet && rolesSet.size > 1) {
        result.conflicts.push({
          type: 'CONFLICTING_ACTIVE_ROLES',
          clubId: club._id.toString(),
          userId: uid,
          membershipId: legacy._id.toString(),
          roles: Array.from(rolesSet),
          reason: 'Multiple active legacy memberships with different roles require manual review.',
        });
        result.skippedMembers++;
        continue;
      }

      const mappedStatus = mapLegacyStatus(legacy.status);
      const existingQuery = ClubMembership.findOne({ clubId: club._id, userId: legacy.userId });
      if (session) existingQuery.session(session);
      let clubMembership = handledUsers.get(uid) || (await existingQuery);

      if (!clubMembership) {
        result.migratedMembers++;
        if (shouldApply) {
          const [createdMem] = await ClubMembership.create(
            [
              {
                campusId: club.campusId || null,
                clubId: club._id,
                userId: legacy.userId,
                status: mappedStatus,
                joinedAt: legacy.joinedAt || legacy.createdAt || new Date(),
                legacyRole: legacy.clubRole,
              },
            ],
            { session }
          );
          clubMembership = createdMem;
        } else {
          clubMembership = { _id: `dry-${uid}`, status: mappedStatus };
        }
        handledUsers.set(uid, clubMembership);
      } else if (
        mappedStatus === 'ACTIVE' &&
        (clubMembership.status === 'SUSPENDED' || clubMembership.status === 'LEFT')
      ) {
        // Conflicting normalized state: do not silently override LEFT or SUSPENDED decisions
        result.conflicts.push({
          type: 'STATUS_CONFLICT',
          clubId: club._id.toString(),
          userId: uid,
          membershipId: legacy._id.toString(),
          normalizedStatus: clubMembership.status,
          legacyStatus: legacy.status,
          reason: `Normalized membership is ${clubMembership.status} while legacy record is ${legacy.status}.`,
        });
        result.skippedMembers++;
        continue;
      } else {
        result.skippedMembers++;
      }

      const pos = await resolveOrPlanPosition(legacy.clubRole);
      const assignmentStatus =
        legacy.status === 'ACTIVE' ? 'ACTIVE' : legacy.status === 'REVOKED' ? 'REVOKED' : 'ENDED';

      let existingAssignment = null;
      if (pos._id) {
        const assignQ = ClubPositionAssignment.findOne({
          clubId: club._id,
          userId: legacy.userId,
          positionId: pos._id,
          ...(assignmentStatus === 'ACTIVE'
            ? { status: 'ACTIVE' }
            : { academicTermId: legacy.academicTermId || null }),
        });
        if (session) assignQ.session(session);
        existingAssignment = await assignQ;
      }

      if (existingAssignment) {
        result.skippedAssignments++;
        continue;
      }

      if (assignmentStatus === 'ACTIVE' && pos._id && pos.maxHolders) {
        const currentCount = plannedHolderCounts.get(pos._id.toString()) || 0;
        if (currentCount >= pos.maxHolders) {
          result.conflicts.push({
            type: 'POSITION_CAPACITY_CONFLICT',
            clubId: club._id.toString(),
            userId: uid,
            positionId: pos._id.toString(),
            reason: `${pos.name} has reached maxHolders (${pos.maxHolders}).`,
          });
          result.skippedAssignments++;
          continue;
        }
        plannedHolderCounts.set(pos._id.toString(), currentCount + 1);
      }

      result.migratedAssignments++;
      if (shouldApply && pos._id && clubMembership._id) {
        await ClubPositionAssignment.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              membershipId: clubMembership._id,
              userId: legacy.userId,
              positionId: pos._id,
              academicTermId: legacy.academicTermId || null,
              effectiveFrom: legacy.joinedAt || legacy.createdAt || new Date(),
              effectiveTo: assignmentStatus === 'ACTIVE' ? null : legacy.updatedAt || new Date(),
              status: assignmentStatus,
              endedReason: assignmentStatus === 'ACTIVE' ? '' : 'Migrated historical tenure',
            },
          ],
          { session }
        );
      }
    }

    if (shouldApply && actorId && (result.migratedMembers > 0 || result.migratedAssignments > 0)) {
      await AuditLog.create(
        [
          {
            campusId: club.campusId || null,
            clubId: club._id,
            actorId,
            action: 'LEGACY_MEMBERSHIP_MIGRATED',
            targetType: 'Club',
            targetId: club._id,
            metadata: {
              migratedMembers: result.migratedMembers,
              migratedAssignments: result.migratedAssignments,
              conflicts: result.conflicts.length,
            },
          },
        ],
        { session }
      );
    }
  }

  if (!shouldApply) {
    await processClub(null);
    return result;
  }

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await processClub(session);
    });
  } finally {
    await session.endSession();
  }

  return result;
}

/**
 * Executes safe, batched, non-destructive-by-default migration across scoped organizations.
 */
export async function migrateAllLegacyClubs({
  apply = false,
  dryRun,
  clubId = null,
  campusId = null,
  batchSize = 25,
  actorId = null,
} = {}) {
  const shouldApply = typeof dryRun === 'boolean' ? !dryRun : Boolean(apply);
  const query = {};
  if (clubId) query._id = clubId;
  if (campusId) query.campusId = campusId;

  const clubs = await Club.find(query).select('_id code').sort({ _id: 1 }).lean();

  const report = {
    mode: shouldApply ? 'apply' : 'dry-run',
    counts: {
      scannedClubs: clubs.length,
      scannedMemberships: 0,
      migratedMembers: 0,
      skippedMembers: 0,
      migratedAssignments: 0,
      skippedAssignments: 0,
      updatedOwners: 0,
      conflicts: 0,
      failed: 0,
    },
    conflicts: [],
    errors: [],
    clubResults: [],
  };

  for (let i = 0; i < clubs.length; i += batchSize) {
    const batch = clubs.slice(i, i + batchSize);
    for (const c of batch) {
      try {
        const res = await migrateLegacyClub(c._id, {
          apply: shouldApply,
          actorId,
        });
        if (!res) continue;
        report.clubResults.push(res);
        report.counts.scannedMemberships += res.scannedMemberships;
        report.counts.migratedMembers += res.migratedMembers;
        report.counts.skippedMembers += res.skippedMembers;
        report.counts.migratedAssignments += res.migratedAssignments;
        report.counts.skippedAssignments += res.skippedAssignments;
        report.counts.updatedOwners += res.updatedOwner ? 1 : 0;
        report.counts.conflicts += res.conflicts.length;
        report.conflicts.push(...res.conflicts);
      } catch (err) {
        report.counts.failed++;
        report.errors.push({ clubId: c._id.toString(), message: err.message });
      }
    }
  }

  return report;
}

export const runMembershipMigration = migrateAllLegacyClubs;

/**
 * Non-destructive compatibility audit report inspecting email-verification posture across accounts
 * without auto-marking unverified legacy emails as verified.
 */
export async function getLegacyEmailVerificationReport() {
  const [totalActiveUsers, verifiedUsers, requiredUnverifiedUsers, legacyCompatUnverifiedUsers] =
    await Promise.all([
      User.countDocuments({ isActive: true, isDeleted: { $ne: true } }),
      User.countDocuments({ isActive: true, isDeleted: { $ne: true }, isEmailVerified: true }),
      User.countDocuments({
        isActive: true,
        isDeleted: { $ne: true },
        isEmailVerified: { $ne: true },
        emailVerificationRequired: true,
      }),
      User.countDocuments({
        isActive: true,
        isDeleted: { $ne: true },
        isEmailVerified: { $ne: true },
        emailVerificationRequired: { $ne: true },
      }),
    ]);

  return {
    totalActiveUsers,
    verifiedUsers,
    requiredUnverifiedUsers,
    legacyCompatUnverifiedUsers,
  };
}

// Explicit CLI entrypoint (dry-run by default; requires --apply for mutations)
const isCli =
  process.argv[1] &&
  path.basename(process.argv[1]) === 'migrationService.js';

if (isCli) {
  const apply = process.argv.includes('--apply');
  const { connectDB, disconnectDB } = await import('../config/db.js');
  await connectDB();
  try {
    const summary = await runMembershipMigration({ apply });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await disconnectDB();
  }
}
