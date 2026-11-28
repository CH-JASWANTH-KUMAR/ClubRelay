import mongoose from 'mongoose';
import {
  AcademicTerm,
  AuditLog,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Membership,
} from '../models/index.js';
import { resolveClubActiveTerm, validateFacultyCoordinatorForClub } from './rbacService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';
import { normalizePermissions } from '../constants/permissions.js';

function toIdString(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
}

export function isWriteConflictError(err) {
  if (!err) return false;
  if (err.code === 112 || err.codeName === 'WriteConflict') return true;
  if (typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError')) {
    return true;
  }
  return Boolean(err.message && /Write\s*conflict/i.test(err.message));
}

/**
 * Runs a MongoDB transaction callback with bounded automatic retries on transient
 * replica-set WriteConflict errors so competing racers resolve deterministically cleanly.
 */
export async function withSerializableTransaction(workFn, { maxRetries = 5 } = {}) {
  let attempt = 0;
  while (true) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await workFn(session);
      });
      return result;
    } catch (err) {
      if (isWriteConflictError(err) && attempt < maxRetries) {
        attempt++;
        const backoffMs = 15 + Math.floor(Math.random() * 35) * attempt;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }
}

/**
 * Resolves canonical membership source for an organization.
 */
export function resolveClubMembershipSource(club) {
  if (!club) return 'LEGACY';
  return club.structureMode === 'CUSTOM' ? 'CUSTOM' : 'LEGACY';
}

/**
 * Returns deduplicated active memberships for a user across normalized ClubMembership
 * and legacy Membership, respecting SUSPENDED / LEFT overrides and excluding non-active clubs.
 */
export async function getUserActiveMemberships(userId, { includeClubStatuses = ['ACTIVE', 'PROBATION'] } = {}) {
  const [clubMemberships, blockedDocs, legacyMemberships, activeAssignments] = await Promise.all([
    ClubMembership.find({ userId, status: 'ACTIVE' })
      .populate({
        path: 'clubId',
        populate: { path: 'activeTermId', select: 'name startDate endDate isCurrent' },
      })
      .sort({ createdAt: 1 })
      .lean(),
    ClubMembership.find({ userId, status: { $in: ['SUSPENDED', 'LEFT'] } })
      .select('clubId status')
      .lean(),
    Membership.find({ userId, status: 'ACTIVE' })
      .populate({
        path: 'clubId',
        populate: { path: 'activeTermId', select: 'name startDate endDate isCurrent' },
      })
      .sort({ createdAt: 1 })
      .lean(),
    ClubPositionAssignment.find({ userId, status: 'ACTIVE' })
      .select('clubId positionId academicTermId')
      .lean(),
  ]);

  const blockedClubIds = new Set(blockedDocs.map((d) => toIdString(d.clubId)).filter(Boolean));
  const assignmentsByClub = new Map();
  for (const a of activeAssignments) {
    const cid = toIdString(a.clubId);
    if (!cid) continue;
    if (!assignmentsByClub.has(cid)) assignmentsByClub.set(cid, []);
    assignmentsByClub.get(cid).push(a);
  }

  const byClubId = new Map();
  const allowedStatuses = new Set(includeClubStatuses);

  for (const cm of clubMemberships) {
    if (!cm.clubId || !allowedStatuses.has(cm.clubId.status)) continue;
    const cid = toIdString(cm.clubId._id);
    if (!cid) continue;
    byClubId.set(cid, {
      membershipId: cm._id,
      clubId: cid,
      club: cm.clubId,
      status: 'ACTIVE',
      source: 'CUSTOM',
      legacyRole: null,
      assignments: assignmentsByClub.get(cid) || [],
    });
  }

  for (const lm of legacyMemberships) {
    if (!lm.clubId || !allowedStatuses.has(lm.clubId.status)) continue;
    const cid = toIdString(lm.clubId._id);
    if (!cid || blockedClubIds.has(cid)) continue;

    const existing = byClubId.get(cid);
    const hasAssignments = (assignmentsByClub.get(cid) || []).length > 0;
    const genuineLegacyRole =
      lm.clubId.structureMode !== 'CUSTOM' && !hasAssignments ? lm.clubRole : null;

    if (existing) {
      if (!existing.legacyRole && genuineLegacyRole) {
        existing.legacyRole = genuineLegacyRole;
      }
    } else {
      byClubId.set(cid, {
        membershipId: lm._id,
        clubId: cid,
        club: lm.clubId,
        status: 'ACTIVE',
        source: resolveClubMembershipSource(lm.clubId),
        legacyRole: genuineLegacyRole,
        assignments: assignmentsByClub.get(cid) || [],
      });
    }
  }

  return Array.from(byClubId.values());
}

/**
 * Resolves a single user's active/blocked membership state for a specific club.
 */
export async function getUserClubMembershipState(clubOrId, userId) {
  const clubId = clubOrId?._id || clubOrId;
  const [clubMembership, legacyMembership, assignments] = await Promise.all([
    ClubMembership.findOne({ clubId, userId }).lean(),
    Membership.findOne({ clubId, userId, status: 'ACTIVE' }).sort({ createdAt: -1 }).lean(),
    ClubPositionAssignment.find({ clubId, userId, status: 'ACTIVE' })
      .populate('positionId', 'name slug isLeadership maxHolders permissions')
      .lean(),
  ]);

  const isBlocked = Boolean(
    clubMembership && (clubMembership.status === 'SUSPENDED' || clubMembership.status === 'LEFT')
  );
  const isActive =
    !isBlocked &&
    (clubMembership?.status === 'ACTIVE' || legacyMembership?.status === 'ACTIVE');

  return {
    clubMembership,
    legacyMembership,
    assignments,
    isBlocked,
    isActive,
    status: clubMembership?.status || legacyMembership?.status || null,
  };
}

/**
 * Returns deduplicated count of active members in a club (combining ClubMembership and non-blocked legacy Membership).
 */
export async function countActiveClubMembers(clubId) {
  const [activeCustom, blockedCustom, activeLegacy] = await Promise.all([
    ClubMembership.find({ clubId, status: 'ACTIVE' }).select('userId').lean(),
    ClubMembership.find({ clubId, status: { $in: ['SUSPENDED', 'LEFT'] } }).select('userId').lean(),
    Membership.find({ clubId, status: 'ACTIVE' }).select('userId').lean(),
  ]);

  const blockedIds = new Set(blockedCustom.map((m) => toIdString(m.userId)).filter(Boolean));
  const activeUserIds = new Set();

  for (const cm of activeCustom) {
    const uid = toIdString(cm.userId);
    if (uid) activeUserIds.add(uid);
  }
  for (const lm of activeLegacy) {
    const uid = toIdString(lm.userId);
    if (uid && !blockedIds.has(uid)) {
      activeUserIds.add(uid);
    }
  }

  return activeUserIds.size;
}

/**
 * Lists deduplicated club members from normalized and legacy collections cleanly,
 * optionally applying pagination and term/status filters.
 */
export async function listClubMembersNormalized(
  club,
  {
    includeHistory = false,
    includeAllStatus = false,
    academicTermId = null,
    canViewSensitive = false,
    page = null,
    limit = null,
  } = {}
) {
  const clubId = club._id;
  const selectFields = canViewSensitive
    ? 'fullName email avatarUrl department phone'
    : 'fullName email avatarUrl department';

  const legacyFilter = { clubId, status: 'ACTIVE' };
  if (academicTermId) legacyFilter.academicTermId = academicTermId;

  const customFilter = {
    clubId,
    status: includeAllStatus ? { $in: ['ACTIVE', 'SUSPENDED', 'LEFT'] } : 'ACTIVE',
  };

  const assignmentFilter = { clubId };
  if (!includeHistory) assignmentFilter.status = 'ACTIVE';
  if (academicTermId) {
    assignmentFilter.$or = [{ academicTermId }, { academicTermId: null }];
  }

  const [customMembers, allCustomStatuses, legacyMembers, assignments, positions] = await Promise.all([
    ClubMembership.find(customFilter)
      .populate('userId', selectFields)
      .sort({ joinedAt: 1, _id: 1 })
      .lean(),
    ClubMembership.find({ clubId }).select('userId status').lean(),
    Membership.find(legacyFilter)
      .populate('userId', selectFields)
      .populate('academicTermId', 'name isCurrent startDate endDate')
      .sort({ clubRole: 1, createdAt: 1, _id: 1 })
      .lean(),
    ClubPositionAssignment.find(assignmentFilter)
      .populate('positionId', 'name slug isLeadership departmentId maxHolders permissions')
      .populate('academicTermId', 'name isCurrent')
      .sort({ effectiveFrom: -1, _id: 1 })
      .lean(),
    ClubPosition.find({ clubId, isActive: true }).sort({ sortOrder: 1, name: 1 }).lean(),
  ]);

  const assignmentsByUser = new Map();
  for (const a of assignments) {
    const uid = toIdString(a.userId);
    if (!uid) continue;
    if (!assignmentsByUser.has(uid)) assignmentsByUser.set(uid, []);
    assignmentsByUser.get(uid).push(a);
  }

  const statusByUser = new Map();
  for (const doc of allCustomStatuses) {
    statusByUser.set(toIdString(doc.userId), doc.status);
  }

  const isCustomOrg = resolveClubMembershipSource(club) === 'CUSTOM';
  const mergedByUser = new Map();

  for (const cm of customMembers) {
    if (!cm.userId) continue;
    const uid = toIdString(cm.userId._id);
    const userAssignments = assignmentsByUser.get(uid) || [];
    const activePos = userAssignments.filter((a) => a.status === 'ACTIVE' && a.positionId);
    const displayTitle =
      activePos.map((a) => a.positionId.name).join(', ') ||
      (!isCustomOrg && cm.legacyRole ? cm.legacyRole : 'Member');

    mergedByUser.set(uid, {
      _id: cm._id,
      membershipId: cm._id,
      clubId: cm.clubId,
      userId: cm.userId,
      status: cm.status,
      membershipType: cm.membershipType,
      joinedAt: cm.joinedAt,
      leftAt: cm.leftAt || null,
      membershipSource: 'CUSTOM',
      // Never synthesize privileged legacy roles from custom positions
      clubRole: !isCustomOrg && activePos.length === 0 ? cm.legacyRole || 'GENERAL_MEMBER' : null,
      displayRole: displayTitle,
      title: displayTitle,
      isWorkspaceOwner: toIdString(club.workspaceOwnerId) === uid,
      assignedPositions: userAssignments,
      academicTermId: activePos[0]?.academicTermId || null,
    });
  }

  for (const lm of legacyMembers) {
    if (!lm.userId) continue;
    const uid = toIdString(lm.userId._id);
    const customStatus = statusByUser.get(uid);
    if (customStatus && customStatus !== 'ACTIVE' && !includeAllStatus) {
      continue;
    }

    const userAssignments = assignmentsByUser.get(uid) || [];
    if (!mergedByUser.has(uid)) {
      mergedByUser.set(uid, {
        ...lm,
        membershipId: lm._id,
        membershipSource: 'LEGACY',
        displayRole: lm.title || lm.clubRole,
        isWorkspaceOwner: toIdString(club.workspaceOwnerId) === uid,
        assignedPositions: userAssignments,
      });
    } else if (!mergedByUser.get(uid).academicTermId && lm.academicTermId) {
      mergedByUser.get(uid).academicTermId = lm.academicTermId;
    }
  }

  const allMembers = Array.from(mergedByUser.values()).sort((a, b) => {
    const idA = toIdString(a.membershipId || a._id);
    const idB = toIdString(b.membershipId || b._id);
    return idA.localeCompare(idB);
  });

  const parsed = parsePagination({ page: page ?? 1, limit: limit ?? 50 }, { defaultLimit: 50 });
  const members = allMembers.slice(parsed.skip, parsed.skip + parsed.limit);
  const pagination = buildPaginationMeta({
    page: parsed.page,
    limit: parsed.limit,
    total: allMembers.length,
  });

  return {
    members,
    totalMembers: allMembers.length,
    pagination,
    positions,
  };
}

/**
 * Atomically creates an active ClubPositionAssignment inside an active MongoDB transaction,
 * acquiring a write lock on the parent ClubPosition so concurrent allocations respect maxHolders.
 */
export async function assignPositionAtomically({
  club,
  membershipId,
  userId,
  positionId,
  academicTermId = null,
  termLabel = '',
  effectiveTo = null,
  assignedById = null,
  handoverId = null,
  conflictOnCapacity = true,
  session,
}) {
  const pos = await ClubPosition.findOneAndUpdate(
    { _id: positionId, clubId: club._id, isActive: true },
    { $inc: { __v: 1 } },
    { new: true, session }
  );

  if (!pos) {
    const err = new Error('Active position not found in this organization.');
    err.statusCode = 404;
    err.code = 'POSITION_NOT_FOUND';
    throw err;
  }

  const now = new Date();

  // Close stale expired assignments on this position before duplicate & maxHolders checks
  await ClubPositionAssignment.updateMany(
    {
      clubId: club._id,
      positionId: pos._id,
      status: 'ACTIVE',
      effectiveTo: { $ne: null, $lte: now },
    },
    {
      $set: { status: 'ENDED', endedAt: now },
    },
    { session }
  );

  const existingDuplicate = await ClubPositionAssignment.findOne({
    clubId: club._id,
    userId,
    positionId: pos._id,
    status: 'ACTIVE',
  }).session(session);

  if (existingDuplicate) {
    const err = new Error('Member already holds this active position.');
    err.statusCode = 409;
    err.code = 'ALREADY_ASSIGNED';
    throw err;
  }

  if (pos.maxHolders) {
    const activeCount = await ClubPositionAssignment.countDocuments({
      clubId: club._id,
      positionId: pos._id,
      status: 'ACTIVE',
      $or: [{ effectiveTo: null }, { effectiveTo: { $gt: now } }],
    }).session(session);

    if (activeCount >= pos.maxHolders) {
      if (!conflictOnCapacity) {
        return { assigned: false, reason: 'HOLDER_LIMIT_REACHED', position: pos, assignment: null };
      }
      const err = new Error(`${pos.name} allows at most ${pos.maxHolders} concurrent holder(s).`);
      err.statusCode = 409;
      err.code = 'HOLDER_LIMIT_REACHED';
      throw err;
    }
  }

  const [created] = await ClubPositionAssignment.create(
    [
      {
        campusId: club.campusId || null,
        clubId: club._id,
        membershipId,
        userId,
        positionId: pos._id,
        academicTermId: academicTermId || club.activeTermId || null,
        termLabel: termLabel || '',
        effectiveFrom: new Date(),
        effectiveTo: effectiveTo ? new Date(effectiveTo) : null,
        status: 'ACTIVE',
        assignedById: assignedById || null,
        handoverId: handoverId || null,
      },
    ],
    { session }
  );

  return { assigned: true, position: pos, assignment: created };
}

/**
 * Shared transactional organization bootstrapper used by Campus quick-create and wizard flows
 * so every new club gets normalized ClubMembership, founder ownership, and resolved activeTermId.
 */
export async function bootstrapNormalizedOrganization({
  actor,
  campus = null,
  campusId = null,
  name,
  code,
  category,
  description = '',
  facultyCoordinatorId = null,
  logoUrl = '',
  visibility = 'PUBLIC_CAMPUS',
  joinPolicy = 'REQUEST_APPROVAL',
  defaultMemberPermissions,
}) {
  const facultyCheck = await validateFacultyCoordinatorForClub(facultyCoordinatorId, campusId);
  if (!facultyCheck.valid) {
    const err = new Error(facultyCheck.message);
    err.statusCode = 400;
    err.code = facultyCheck.code;
    throw err;
  }

  const slugBase = String(code || name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const session = await mongoose.startSession();
  let createdClub = null;
  let activeTerm = null;
  let ownerMembership = null;

  try {
    await session.withTransaction(async () => {
      if (campusId) {
        activeTerm = await AcademicTerm.findOne({ campusId, clubId: null, isCurrent: true })
          .sort({ startDate: -1 })
          .session(session);
      }

      if (!activeTerm) {
        activeTerm = await resolveClubActiveTerm({ campusId });
      }

      const [clubDoc] = await Club.create(
        [
          {
            campusId: campusId || null,
            workspaceOwnerId: actor._id,
            name,
            code,
            slug: slugBase,
            category,
            description,
            facultyCoordinatorId: facultyCheck.coordinatorId,
            logoUrl,
            visibility: campusId ? visibility : 'PRIVATE',
            joinPolicy,
            status: 'ACTIVE',
            setupStep: 8,
            templateKey: 'custom',
            structureMode: 'CUSTOM',
            activeTermId: activeTerm?._id || null,
            ...(defaultMemberPermissions
              ? { defaultMemberPermissions: normalizePermissions(defaultMemberPermissions) }
              : {}),
            governance: {
              requireFacultyAdvisor: Boolean(campus?.settings?.requireFacultyAdvisorOnClubs),
              requireApprovalForEvents: campus
                ? campus.settings?.requireFacultyApprovalForEvents !== false
                : false,
              allowPublicJoinRequests: joinPolicy !== 'INVITE_ONLY',
              allowSelfSignupWithCode: true,
            },
          },
        ],
        { session }
      );
      createdClub = clubDoc;

      const [cmDoc] = await ClubMembership.create(
        [
          {
            campusId: campusId || null,
            clubId: clubDoc._id,
            userId: actor._id,
            status: 'ACTIVE',
            joinedAt: new Date(),
          },
        ],
        { session }
      );
      ownerMembership = cmDoc;

      if (campusId && activeTerm) {
        await Membership.create(
          [
            {
              campusId,
              clubId: clubDoc._id,
              userId: actor._id,
              academicTermId: activeTerm._id,
              clubRole: 'PRESIDENT',
              title: 'Workspace Owner',
              status: 'ACTIVE',
            },
          ],
          { session }
        );
      }

      await AuditLog.create(
        [
          {
            campusId: campusId || null,
            clubId: clubDoc._id,
            actorId: actor._id,
            action: 'ORGANIZATION_CREATED',
            targetType: 'Club',
            targetId: clubDoc._id,
            metadata: {
              code: clubDoc.code,
              structureMode: clubDoc.structureMode,
              activeTermId: activeTerm?._id?.toString() || null,
            },
          },
        ],
        { session }
      );
    });
  } finally {
    await session.endSession();
  }

  return { club: createdClub, membership: ownerMembership, activeTerm };
}

/**
 * Executes voluntary club departure while enforcing workspace owner stewardship
 * and preserving all membership & tenure history.
 */
export async function leaveClubOrganization({ club, user, reason = '' }) {
  const uid = toIdString(user._id);
  const ownerId = toIdString(club.workspaceOwnerId);

  if (ownerId && ownerId === uid) {
    const err = new Error('Transfer primary workspace ownership before leaving this organization.');
    err.statusCode = 409;
    err.code = 'WORKSPACE_OWNER_CANNOT_LEAVE';
    throw err;
  }

  const state = await getUserClubMembershipState(club, user._id);
  if (!state.isActive) {
    const err = new Error('You are not currently an active member of this organization.');
    err.statusCode = 404;
    err.code = 'MEMBERSHIP_NOT_FOUND';
    throw err;
  }

  const now = new Date();
  const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Voluntary departure';
  const session = await mongoose.startSession();
  let updatedMembership = null;

  try {
    await session.withTransaction(async () => {
      if (state.clubMembership) {
        updatedMembership = await ClubMembership.findOneAndUpdate(
          { _id: state.clubMembership._id, clubId: club._id, userId: user._id },
          {
            $set: {
              status: 'LEFT',
              leftAt: now,
              leftReason: cleanReason,
              removedById: user._id,
            },
          },
          { new: true, session }
        );
      } else {
        const [createdLeft] = await ClubMembership.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              userId: user._id,
              status: 'LEFT',
              joinedAt: state.legacyMembership?.joinedAt || now,
              leftAt: now,
              leftReason: cleanReason,
              removedById: user._id,
              legacyRole: state.legacyMembership?.clubRole || null,
            },
          ],
          { session }
        );
        updatedMembership = createdLeft;
      }

      await Promise.all([
        Membership.updateMany(
          { clubId: club._id, userId: user._id, status: 'ACTIVE' },
          { $set: { status: 'PAST' } },
          { session }
        ),
        ClubPositionAssignment.updateMany(
          { clubId: club._id, userId: user._id, status: 'ACTIVE' },
          { $set: { status: 'ENDED', effectiveTo: now, endedReason: cleanReason } },
          { session }
        ),
        AuditLog.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              actorId: user._id,
              action: 'MEMBER_LEFT',
              targetType: 'ClubMembership',
              targetId: updatedMembership._id,
              metadata: { reason: cleanReason },
            },
          ],
          { session }
        ),
      ]);
    });
  } finally {
    await session.endSession();
  }

  return updatedMembership;
}

/**
 * Authorized member removal scoped strictly to the verified club, preventing self-removal bypasses,
 * orphan workspace ownership, and cross-club ID manipulation while preserving history.
 */
export async function removeClubMember({ club, actor, targetIdentifier, reason = '' }) {
  if (!mongoose.Types.ObjectId.isValid(targetIdentifier)) {
    const err = new Error('Membership not found.');
    err.statusCode = 404;
    err.code = 'MEMBERSHIP_NOT_FOUND';
    throw err;
  }

  const [byClubMem, byLegacyMem, byUserCustom, byUserLegacy] = await Promise.all([
    ClubMembership.findOne({ _id: targetIdentifier, clubId: club._id }),
    Membership.findOne({ _id: targetIdentifier, clubId: club._id }),
    ClubMembership.findOne({ clubId: club._id, userId: targetIdentifier }),
    Membership.findOne({ clubId: club._id, userId: targetIdentifier }),
  ]);

  const targetUserId = toIdString(
    byClubMem?.userId || byLegacyMem?.userId || byUserCustom?.userId || byUserLegacy?.userId
  );

  if (!targetUserId) {
    const err = new Error('Membership not found in this organization.');
    err.statusCode = 404;
    err.code = 'MEMBERSHIP_NOT_FOUND';
    throw err;
  }

  if (targetUserId === toIdString(actor._id)) {
    const err = new Error('Use the leave organization workflow to step down voluntarily.');
    err.statusCode = 400;
    err.code = 'SELF_REMOVAL_NOT_ALLOWED';
    throw err;
  }

  if (club.workspaceOwnerId && toIdString(club.workspaceOwnerId) === targetUserId) {
    const err = new Error('Transfer primary workspace ownership before removing the workspace owner.');
    err.statusCode = 409;
    err.code = 'CANNOT_REMOVE_WORKSPACE_OWNER';
    throw err;
  }

  const now = new Date();
  const cleanReason =
    typeof reason === 'string' && reason.trim() ? reason.trim() : 'Removed by organization steward';

  const session = await mongoose.startSession();
  let removedRecord = null;

  try {
    await session.withTransaction(async () => {
      const existingCustom = await ClubMembership.findOne({
        clubId: club._id,
        userId: targetUserId,
      }).session(session);

      if (existingCustom) {
        removedRecord = await ClubMembership.findByIdAndUpdate(
          existingCustom._id,
          {
            $set: {
              status: 'LEFT',
              leftAt: now,
              leftReason: cleanReason,
              removedById: actor._id,
            },
          },
          { new: true, session }
        );
      } else {
        const [created] = await ClubMembership.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              userId: targetUserId,
              status: 'LEFT',
              joinedAt: byLegacyMem?.joinedAt || now,
              leftAt: now,
              leftReason: cleanReason,
              removedById: actor._id,
              legacyRole: byLegacyMem?.clubRole || byUserLegacy?.clubRole || null,
            },
          ],
          { session }
        );
        removedRecord = created;
      }

      await Promise.all([
        Membership.updateMany(
          { clubId: club._id, userId: targetUserId, status: { $in: ['ACTIVE', 'INVITED'] } },
          { $set: { status: 'REVOKED' } },
          { session }
        ),
        ClubPositionAssignment.updateMany(
          { clubId: club._id, userId: targetUserId, status: 'ACTIVE' },
          { $set: { status: 'ENDED', effectiveTo: now, endedReason: cleanReason } },
          { session }
        ),
        AuditLog.create(
          [
            {
              campusId: club.campusId || null,
              clubId: club._id,
              actorId: actor._id,
              action: 'MEMBER_REMOVED',
              targetType: 'ClubMembership',
              targetId: removedRecord._id,
              metadata: { targetUserId, reason: cleanReason },
            },
          ],
          { session }
        ),
      ]);
    });
  } finally {
    await session.endSession();
  }

  return removedRecord;
}
