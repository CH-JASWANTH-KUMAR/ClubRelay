import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  AcademicTerm,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  ClubInvitation,
  Membership,
  User,
} from '../models/index.js';
import {
  LEGACY_ROLE_PERMISSIONS,
  normalizePermissions,
} from '../constants/permissions.js';

export function hashInvitationToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateRawToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Explicit Workspace Owner stewardship policy.
 *
 * Security invariants:
 * - Ownership grants ONLY governance & structural stewardship capabilities below,
 *   completely independent of DRAFT status or number of position assignments.
 * - Operational module rights (events.create, tasks.manage, decisions.record, etc.)
 *   still require explicit position assignments (or legacy PRESIDENT membership).
 */
export const WORKSPACE_OWNER_POLICY_PERMISSIONS = [
  'club.view_overview',
  'club.manage_settings',
  'club.manage_structure',
  'club.manage_terms',
  'club.transfer_ownership',
  'members.view',
  'members.view_sensitive',
  'members.invite',
  'members.approve_requests',
  'members.manage',
  'members.assign_positions',
  'handover.view',
  'handover.manage_all',
  'handover.approve',
];

/**
 * Explicit Campus Administrator governance & oversight policy.
 *
 * Security invariants:
 * - Scoped strictly to clubs matching the admin's own campus (never independent orgs).
 * - Separated from club-internal operational content creation (events.create/edit,
 *   tasks.manage, knowledge.create/edit, contacts.create/edit, decisions.record).
 */
export const CAMPUS_ADMIN_GOVERNANCE_PERMISSIONS = [
  'club.view_overview',
  'club.manage_settings',
  'club.manage_structure',
  'club.manage_terms',
  'club.transfer_ownership',
  'members.view',
  'members.view_sensitive',
  'members.invite',
  'members.approve_requests',
  'members.manage',
  'members.assign_positions',
  'events.view',
  'projects.view',
  'tasks.view',
  'knowledge.view',
  'contacts.view',
  'decisions.view',
  'meetings.view',
  'announcements.view',
  'reports.view',
  'reports.export',
  'handover.view',
  'handover.manage_all',
  'handover.approve',
];

const FACULTY_ADVISORY_PERMISSIONS = [
  'club.view_overview',
  'members.view',
  'events.view',
  'projects.view',
  'tasks.view',
  'knowledge.view',
  'contacts.view',
  'decisions.view',
  'meetings.view',
  'announcements.view',
  'reports.view',
  'handover.view',
];

/**
 * Resolves the authoritative active AcademicTerm for a given verified club.
 * Never uses a shared `campusId: null, isCurrent: true` lookup across independent orgs.
 */
export async function resolveClubActiveTerm(club) {
  if (!club) return null;
  const clubCampusId = club.campusId?._id || club.campusId || null;

  if (club.activeTermId) {
    const scopeOr = [{ clubId: club._id }];
    if (clubCampusId) {
      scopeOr.push({ campusId: clubCampusId, clubId: null });
    }
    const explicit = await AcademicTerm.findOne({
      _id: club.activeTermId,
      $or: scopeOr,
    });
    if (explicit) return explicit;
  }

  const clubTerm = await AcademicTerm.findOne({
    clubId: club._id,
    isCurrent: true,
  }).sort({ startDate: -1 });
  if (clubTerm) return clubTerm;

  if (clubCampusId) {
    return AcademicTerm.findOne({
      campusId: clubCampusId,
      clubId: null,
      isCurrent: true,
    }).sort({ startDate: -1 });
  }

  return null;
}

/**
 * Validates that a candidate facultyCoordinatorId belongs to an active
 * FACULTY_COORDINATOR user on the target club's campus.
 */
export async function validateFacultyCoordinatorForClub(facultyCoordinatorId, campusId) {
  if (!facultyCoordinatorId) {
    return { valid: true, coordinatorId: null };
  }
  if (!campusId) {
    return {
      valid: false,
      code: 'INDEPENDENT_CLUB_NO_FACULTY_ADVISOR',
      message: 'Independent organizations cannot assign a campus faculty coordinator.',
    };
  }
  if (!mongoose.Types.ObjectId.isValid(facultyCoordinatorId)) {
    return {
      valid: false,
      code: 'INVALID_FACULTY_COORDINATOR',
      message: 'Faculty coordinator ID must be a valid identifier.',
    };
  }

  const user = await User.findOne({
    _id: facultyCoordinatorId,
    campusId,
    campusRole: 'FACULTY_COORDINATOR',
    isActive: true,
  }).select('_id campusId campusRole isActive');

  if (!user) {
    return {
      valid: false,
      code: 'INVALID_FACULTY_COORDINATOR',
      message: 'Faculty coordinator must be an active FACULTY_COORDINATOR user in the same campus.',
    };
  }

  return { valid: true, coordinatorId: user._id };
}

/**
 * Resolves full multi-tenant & capability access for a user within a club.
 *
 * Security invariants:
 * - Campus tenant boundaries cannot be crossed.
 * - Suspended or left ClubMembership immediately blocks all capabilities.
 * - Parent/child positions NEVER inherit or leak permissions automatically.
 * - Multiple position assignments union explicitly assigned permissions.
 * - Expired position assignments (by effectiveTo date) are ignored.
 */
export async function resolveClubAccess(user, clubOrId, options = {}) {
  if (!user) {
    return { allowed: false, reason: 'UNAUTHORIZED', capabilities: new Set(), capabilitiesList: [] };
  }

  let club = clubOrId;
  if (!club || typeof club === 'string' || club instanceof mongoose.Types.ObjectId) {
    club = await Club.findById(clubOrId);
  }

  if (!club) {
    return { allowed: false, reason: 'CLUB_NOT_FOUND', capabilities: new Set(), capabilitiesList: [] };
  }

  const userCampusId = user.campusId?._id?.toString() || user.campusId?.toString() || null;
  const clubCampusId = club.campusId?._id?.toString() || club.campusId?.toString() || null;

  // Strict multi-tenant isolation:
  // If club belongs to a campus, user from another campus NEVER gets access.
  if (clubCampusId && userCampusId && clubCampusId !== userCampusId) {
    return {
      club,
      allowed: false,
      tenantMismatch: true,
      reason: 'TENANT_MISMATCH',
      capabilities: new Set(),
      capabilitiesList: [],
    };
  }

  // If club belongs to a campus and user has no campus at all, block campus admin/faculty claims
  // and check explicit membership below (standalone/personal user invited explicitly could join if campus policy permits).
  const sameCampus = (!clubCampusId && !userCampusId) || (clubCampusId && userCampusId && clubCampusId === userCampusId);

  const isCampusAdmin = Boolean(sameCampus && clubCampusId && user.campusRole === 'CAMPUS_ADMIN');
  const isAssignedFaculty = Boolean(
    sameCampus &&
      clubCampusId &&
      user.campusRole === 'FACULTY_COORDINATOR' &&
      club.facultyCoordinatorId &&
      (club.facultyCoordinatorId._id || club.facultyCoordinatorId).toString() === user._id.toString()
  );

  const isWorkspaceOwner = Boolean(
    club.workspaceOwnerId &&
      (club.workspaceOwnerId._id || club.workspaceOwnerId).toString() === user._id.toString()
  );

  // Fetch new ClubMembership and legacy Membership
  const [clubMembership, legacyMembership] = await Promise.all([
    ClubMembership.findOne({ clubId: club._id, userId: user._id }),
    Membership.findOne({
      clubId: club._id,
      userId: user._id,
      status: 'ACTIVE',
    }).sort({ createdAt: -1 }),
  ]);

  if (clubMembership && (clubMembership.status === 'SUSPENDED' || clubMembership.status === 'LEFT')) {
    // Unless user has Campus Admin override with allowCampusAdmin
    if (!(isCampusAdmin && options.allowCampusAdmin)) {
      return {
        club,
        allowed: false,
        suspended: clubMembership.status === 'SUSPENDED',
        notMember: true,
        clubMembership,
        reason: clubMembership.status === 'SUSPENDED' ? 'MEMBERSHIP_SUSPENDED' : 'NOT_A_MEMBER',
        capabilities: new Set(),
        capabilitiesList: [],
      };
    }
  }

  const hasActiveClubMembership = Boolean(clubMembership && clubMembership.status === 'ACTIVE');
  const hasActiveLegacyMembership = Boolean(
    legacyMembership && legacyMembership.status === 'ACTIVE' && (!clubMembership || clubMembership.status === 'ACTIVE')
  );
  const isActiveMember = hasActiveClubMembership || hasActiveLegacyMembership;

  // A campusless user cannot view another campus's organization unless actively a member or owner
  if (clubCampusId && !userCampusId && !isActiveMember && !isWorkspaceOwner) {
    return {
      club,
      allowed: false,
      tenantMismatch: true,
      reason: 'TENANT_MISMATCH',
      capabilities: new Set(),
      capabilitiesList: [],
    };
  }

  // An independent org (clubCampusId === null) rejects users from unrelated workspaces unless active member or owner
  if (!clubCampusId && !isActiveMember && !isWorkspaceOwner) {
    return {
      club,
      allowed: false,
      notMember: true,
      reason: 'NOT_A_MEMBER',
      capabilities: new Set(),
      capabilitiesList: [],
    };
  }

  const now = new Date();
  let activeAssignments = [];
  if (isActiveMember || isWorkspaceOwner) {
    const rawAssignments = await ClubPositionAssignment.find({
      clubId: club._id,
      userId: user._id,
      status: 'ACTIVE',
    })
      .populate('positionId')
      .sort({ createdAt: 1 });

    activeAssignments = rawAssignments.filter((a) => {
      if (!a.positionId || a.positionId.isActive === false) return false;
      if (a.effectiveFrom && new Date(a.effectiveFrom) > now) return false;
      if (a.effectiveTo && new Date(a.effectiveTo) < now) return false;
      if (
        club.activeTermId &&
        a.academicTermId &&
        a.academicTermId.toString() !== club.activeTermId.toString()
      ) {
        return false;
      }
      return true;
    });
  }

  const capabilities = new Set();

  if (isActiveMember) {
    if (activeAssignments.length > 0) {
      // Explicit position-driven capabilities: base overview + union of assigned position capabilities.
      // Parent hierarchy never implicitly adds capabilities.
      capabilities.add('club.view_overview');
      for (const assignment of activeAssignments) {
        for (const perm of assignment.positionId.permissions || []) {
          capabilities.add(perm);
        }
      }
    } else if (hasActiveLegacyMembership && legacyMembership.clubRole && club.structureMode !== 'CUSTOM') {
      // Unmigrated legacy role fallback
      const legacyPerms = LEGACY_ROLE_PERMISSIONS[legacyMembership.clubRole] || LEGACY_ROLE_PERMISSIONS.GENERAL_MEMBER;
      for (const perm of legacyPerms) capabilities.add(perm);
    } else {
      // Active general member without explicit positions uses club's configured default member permissions
      const defaults = Array.isArray(club.defaultMemberPermissions)
        ? normalizePermissions(club.defaultMemberPermissions)
        : LEGACY_ROLE_PERMISSIONS.GENERAL_MEMBER;
      for (const perm of defaults) capabilities.add(perm);
      capabilities.add('club.view_overview');
    }
  }

  if (isWorkspaceOwner) {
    for (const perm of WORKSPACE_OWNER_POLICY_PERMISSIONS) {
      capabilities.add(perm);
    }
  }

  if (isCampusAdmin && options.allowCampusAdmin) {
    for (const perm of CAMPUS_ADMIN_GOVERNANCE_PERMISSIONS) {
      capabilities.add(perm);
    }
  }

  if (isAssignedFaculty && options.allowAssignedFaculty) {
    for (const perm of FACULTY_ADVISORY_PERMISSIONS) {
      capabilities.add(perm);
    }
  }

  const canEnterClub =
    isActiveMember ||
    isWorkspaceOwner ||
    Boolean(isCampusAdmin && options.allowCampusAdmin) ||
    Boolean(isAssignedFaculty && options.allowAssignedFaculty);

  const positions = activeAssignments.map((a) => ({
    assignmentId: a._id,
    positionId: a.positionId._id,
    name: a.positionId.name,
    slug: a.positionId.slug,
    isLeadership: Boolean(a.positionId.isLeadership),
    departmentId: a.positionId.departmentId || null,
    parentPositionId: a.positionId.parentPositionId || null,
    academicTermId: a.academicTermId || null,
    termLabel: a.termLabel || '',
    permissions: a.positionId.permissions || [],
  }));

  // Legacy role labels apply ONLY to genuine unmigrated legacy Membership records.
  // Custom position holders MUST authorize strictly through explicit capabilities.
  const isGenuineLegacyMember =
    hasActiveLegacyMembership &&
    activeAssignments.length === 0 &&
    club.structureMode !== 'CUSTOM';
  const legacyRoleEquivalent = isGenuineLegacyMember ? legacyMembership.clubRole : null;

  return {
    club,
    allowed: canEnterClub,
    reason: canEnterClub ? null : 'NOT_A_MEMBER',
    tenantMismatch: false,
    notMember: !isActiveMember && !isWorkspaceOwner,
    isCampusAdmin,
    isAssignedFaculty,
    isWorkspaceOwner,
    isActiveMember,
    clubMembership,
    legacyMembership,
    assignments: activeAssignments,
    positions,
    capabilities,
    capabilitiesList: Array.from(capabilities),
    legacyRoleEquivalent,
  };
}

/**
 * Prevents cycles when setting parentPositionId on a position inside a club.
 */
export async function wouldCreatePositionCycle(clubId, positionId, candidateParentId, options = {}) {
  if (!candidateParentId) return false;
  if (positionId && positionId.toString() === candidateParentId.toString()) {
    return true;
  }

  const query = ClubPosition.find({ clubId }).select('_id parentPositionId').lean();
  if (options.session) query.session(options.session);
  const allPositions = await query;
  const parentMap = new Map(
    allPositions.map((p) => [p._id.toString(), p.parentPositionId ? p.parentPositionId.toString() : null])
  );

  const targetIdStr = positionId ? positionId.toString() : null;
  let current = candidateParentId.toString();
  const visited = new Set();

  while (current) {
    if (targetIdStr && current === targetIdStr) {
      return true;
    }
    if (visited.has(current)) {
      return true;
    }
    visited.add(current);
    current = parentMap.get(current) || null;
  }

  return false;
}

/**
 * Loads deduplicated active memberships across ClubMembership and legacy Membership,
 * enriched with position titles, capabilities, and draft/pending invitation metadata.
 */
export async function buildEnrichedUserMemberships(user) {
  const [clubMemberships, legacyMemberships, blockedDocs, ownedDraftClubs, pendingInvitesCount] =
    await Promise.all([
      ClubMembership.find({ userId: user._id, status: 'ACTIVE' })
        .populate({
          path: 'clubId',
          populate: { path: 'activeTermId', select: 'name startDate endDate isCurrent' },
        })
        .sort({ createdAt: 1 }),
      Membership.find({ userId: user._id, status: 'ACTIVE' })
        .populate({
          path: 'clubId',
          populate: { path: 'activeTermId', select: 'name startDate endDate isCurrent' },
        })
        .sort({ createdAt: 1 }),
      ClubMembership.find({ userId: user._id, status: { $in: ['SUSPENDED', 'LEFT'] } })
        .select('clubId')
        .lean(),
      Club.find({ workspaceOwnerId: user._id, status: { $in: ['DRAFT', 'PENDING_REVIEW'] } })
        .select('_id name code category status setupStep templateKey campusId updatedAt')
        .sort({ updatedAt: -1 })
        .lean(),
      user.email
        ? ClubInvitation.countDocuments({
            email: user.email.toLowerCase(),
            status: 'PENDING',
            expiresAt: { $gt: new Date() },
          })
        : 0,
    ]);

  const blockedClubIds = new Set(blockedDocs.map((m) => m.clubId.toString()));
  const byClubId = new Map();

  for (const cm of clubMemberships) {
    if (!cm.clubId) continue;
    const cid = cm.clubId._id.toString();
    byClubId.set(cid, { clubDoc: cm.clubId, clubMembership: cm, legacyMembership: null });
  }

  for (const lm of legacyMemberships) {
    if (!lm.clubId) continue;
    const cid = lm.clubId._id.toString();
    if (blockedClubIds.has(cid)) continue;
    const existing = byClubId.get(cid);
    if (existing) {
      existing.legacyMembership = lm;
    } else {
      byClubId.set(cid, { clubDoc: lm.clubId, clubMembership: null, legacyMembership: lm });
    }
  }

  const memberships = [];
  for (const entry of byClubId.values()) {
    if (
      entry.clubDoc.status === 'DRAFT' ||
      entry.clubDoc.status === 'INACTIVE' ||
      entry.clubDoc.status === 'ARCHIVED'
    ) {
      continue;
    }
    const access = await resolveClubAccess(user, entry.clubDoc, {
      allowCampusAdmin: true,
      allowAssignedFaculty: true,
    });
    if (!access.allowed) continue;

    memberships.push({
      _id: entry.clubMembership?._id || entry.legacyMembership?._id,
      clubId: entry.clubDoc,
      clubRole:
        entry.clubDoc.structureMode !== 'CUSTOM' && entry.legacyMembership?.clubRole
          ? entry.legacyMembership.clubRole
          : 'CUSTOM_MEMBER',
      status: 'ACTIVE',
      isWorkspaceOwner: access.isWorkspaceOwner,
      capabilities: access.capabilitiesList,
      positions: access.positions,
      membershipId: entry.clubMembership?._id || null,
    });
  }

  return {
    memberships,
    draftClubs: ownedDraftClubs,
    pendingInvitationsCount: pendingInvitesCount,
  };
}
