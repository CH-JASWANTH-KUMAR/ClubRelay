import crypto from 'crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  Club,
  Membership,
  ClubMembership,
  ClubDepartment,
  ClubPosition,
  ClubPositionAssignment,
  ClubJoinRequest,
  User,
  Event,
  Handover,
  AcademicTerm,
  AuditLog,
} from '../models/index.js';
import { hashJoinCode, normalizeJoinCode } from '../models/Club.js';
import {
  resolveClubAccess,
  resolveClubActiveTerm,
  validateFacultyCoordinatorForClub,
} from '../services/rbacService.js';

const createClubSchema = z
  .object({
    name: z.string().min(2),
    code: z.string().min(2).max(10).toUpperCase(),
    category: z.enum(['TECHNICAL', 'CULTURAL', 'ACADEMIC', 'ENTREPRENEURSHIP', 'SOCIAL', 'SPORTS']),
    description: z.string().optional(),
    facultyCoordinatorId: z.string().nullable().optional(),
    logoUrl: z.string().optional(),
  })
  .strict();

const addMemberSchema = z
  .object({
    email: z.string().email(),
    clubRole: z.enum(['PRESIDENT', 'SECRETARY', 'CORE_TEAM', 'GENERAL_MEMBER']),
    title: z.string().optional(),
    academicTermId: z.string().optional(),
  })
  .strict();

const updateMemberRoleSchema = z
  .object({
    clubRole: z.enum(['PRESIDENT', 'SECRETARY', 'CORE_TEAM', 'GENERAL_MEMBER']).optional(),
    title: z.string().trim().max(80).optional(),
  })
  .strict();

const rotateJoinCodeSchema = z
  .object({
    joinCode: z.string().trim().min(4).max(24).optional(),
  })
  .strict()
  .optional();

const PUBLIC_CLUB_PROJECTION =
  '_id name shortName code slug category customCategory description mission website logoUrl bannerUrl visibility joinPolicy status campusId activeTermId facultyCoordinatorId establishedDate createdAt updatedAt';

export async function listClubs(req, res, next) {
  try {
    const memberClubIds = (req.user.memberships || [])
      .map((m) => m.clubId?._id || m.clubId)
      .filter(Boolean);

    let filter;
    if (req.campusId) {
      if (req.user.campusRole === 'CAMPUS_ADMIN') {
        filter = { campusId: req.campusId, status: { $ne: 'DRAFT' } };
      } else {
        filter = {
          campusId: req.campusId,
          $or: [
            { status: 'ACTIVE', visibility: 'PUBLIC_CAMPUS' },
            ...(memberClubIds.length > 0
              ? [{ _id: { $in: memberClubIds }, status: { $ne: 'DRAFT' } }]
              : []),
            ...(req.user.campusRole === 'FACULTY_COORDINATOR'
              ? [{ facultyCoordinatorId: req.user._id, status: { $ne: 'DRAFT' } }]
              : []),
          ],
        };
      }
    } else {
      // Personal / campusless users can list ONLY organizations they actively belong to or own
      filter = {
        $or: [
          ...(memberClubIds.length > 0 ? [{ _id: { $in: memberClubIds }, status: { $ne: 'DRAFT' } }] : []),
          { workspaceOwnerId: req.user._id, status: { $ne: 'DRAFT' } },
        ],
      };
      if (filter.$or.length === 0) {
        return res.json({ success: true, data: { clubs: [] } });
      }
    }

    if (req.query.category) {
      filter.category = req.query.category;
    }

    const clubs = await Club.find(filter)
      .select(PUBLIC_CLUB_PROJECTION)
      .populate('facultyCoordinatorId', 'fullName department avatarUrl')
      .sort({ name: 1 })
      .lean();

    return res.json({
      success: true,
      data: { clubs },
    });
  } catch (err) {
    next(err);
  }
}

export async function createClub(req, res, next) {
  try {
    const data = createClubSchema.parse(req.body);

    const facultyCheck = await validateFacultyCoordinatorForClub(data.facultyCoordinatorId, req.campusId);
    if (!facultyCheck.valid) {
      return res.status(400).json({
        success: false,
        error: { code: facultyCheck.code, message: facultyCheck.message },
      });
    }

    const club = await Club.create({
      campusId: req.campusId,
      workspaceOwnerId: req.user._id,
      name: data.name,
      code: data.code,
      category: data.category,
      description: data.description || '',
      facultyCoordinatorId: facultyCheck.coordinatorId,
      logoUrl: data.logoUrl || '',
    });

    return res.status(201).json({
      success: true,
      data: { club },
    });
  } catch (err) {
    next(err);
  }
}

export async function getClub(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.clubId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found in this workspace.' },
      });
    }

    const club = await Club.findById(req.params.clubId)
      .select('+joinCode +joinCodeHash')
      .populate('facultyCoordinatorId', 'fullName department avatarUrl email')
      .populate('workspaceOwnerId', 'fullName avatarUrl department')
      .populate('activeTermId', 'name startDate endDate isCurrent');

    if (!club) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found in this workspace.' },
      });
    }

    // Tenant isolation check
    const clubCampusStr = club.campusId ? club.campusId.toString() : null;
    const reqCampusStr = req.campusId ? req.campusId.toString() : null;
    if (clubCampusStr && reqCampusStr && clubCampusStr !== reqCampusStr) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found in this campus workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, club, {
      allowCampusAdmin: true,
      allowAssignedFaculty: true,
    });

    if (access.tenantMismatch) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found in this workspace.' },
      });
    }

    const isAuthorized = Boolean(access.allowed);

    // Explicit visibility & status access gates:
    // - DRAFT: only workspace owner, campus admin (same campus), assigned faculty, or authorized draft collaborators
    // - PRIVATE / INVITE_ONLY / PENDING_REVIEW / INACTIVE: only members, owner, or authorized governance reviewers
    // - Non-members can only view ACTIVE + PUBLIC_CAMPUS organizations (sanitized public profile)
    const canViewRestricted =
      club.status === 'DRAFT'
        ? Boolean(access.isWorkspaceOwner || access.isCampusAdmin || access.isAssignedFaculty)
        : isAuthorized;

    const isPublicDirectoryEligible =
      club.status === 'ACTIVE' &&
      club.visibility === 'PUBLIC_CAMPUS' &&
      Boolean(clubCampusStr && reqCampusStr && clubCampusStr === reqCampusStr);

    if (!canViewRestricted && !isPublicDirectoryEligible) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found in this workspace.' },
      });
    }

    const userFields = isAuthorized
      ? 'fullName email avatarUrl department'
      : 'fullName avatarUrl department';

    // Load custom structure & assignments first; fall back to legacy Membership when unmigrated
    const [departments, positions, activeAssignments, legacyLeadership, legacyCount, customCount, eventCount, latestHandover, pendingJoinRequestsCount] =
      await Promise.all([
        ClubDepartment.find({ clubId: club._id, isActive: true }).sort({ sortOrder: 1 }).lean(),
        ClubPosition.find({ clubId: club._id, isActive: true }).sort({ sortOrder: 1 }).lean(),
        ClubPositionAssignment.find({ clubId: club._id, status: 'ACTIVE' })
          .populate('positionId', 'name isLeadership departmentId parentPositionId sortOrder')
          .populate('userId', userFields)
          .populate('academicTermId', 'name isCurrent')
          .sort({ createdAt: 1 })
          .lean(),
        Membership.find({
          clubId: club._id,
          status: 'ACTIVE',
          clubRole: { $in: ['PRESIDENT', 'SECRETARY', 'CORE_TEAM'] },
        }).populate('userId', userFields),
        Membership.countDocuments({ clubId: club._id, status: 'ACTIVE' }),
        ClubMembership.countDocuments({ clubId: club._id, status: 'ACTIVE' }),
        Event.countDocuments({ clubId: club._id }),
        isAuthorized
          ? Handover.findOne({ clubId: club._id })
              .populate('outgoingLeaderId', 'fullName email')
              .populate('incomingLeaderId', 'fullName email')
              .populate('positionId', 'name')
              .sort({ createdAt: -1 })
          : null,
        access.capabilities.has('members.approve_requests')
          ? ClubJoinRequest.countDocuments({ clubId: club._id, status: 'PENDING' })
          : 0,
      ]);

    // Build unified leadership roster using top-level/leadership custom positions when available
    let leadership = [];
    const customLeaders = activeAssignments.filter(
      (a) =>
        a.userId &&
        a.positionId &&
        (a.positionId.isLeadership || !a.positionId.parentPositionId)
    );

    if (customLeaders.length > 0) {
      leadership = customLeaders.map((a) => ({
        _id: a._id,
        userId: a.userId,
        positionId: a.positionId._id,
        title: a.positionId.name,
        clubRole: a.positionId.name,
        isLeadership: Boolean(a.positionId.isLeadership),
        academicTermId: a.academicTermId,
        status: a.status,
      }));
    } else if (legacyLeadership.length > 0) {
      leadership = legacyLeadership;
    }

    const hasJoinCode = Boolean(club.joinCodeHash || club.joinCode);
    const rawClubObj = club.toObject();
    delete rawClubObj.joinCode;
    delete rawClubObj.joinCodeHash;

    let sanitizedClub;
    if (isAuthorized) {
      sanitizedClub = {
        ...rawClubObj,
        hasJoinCode,
      };
    } else {
      // Strict public profile projection: omit governance internals, defaults, owner identity, and joinCode
      sanitizedClub = {
        _id: rawClubObj._id,
        campusId: rawClubObj.campusId,
        name: rawClubObj.name,
        shortName: rawClubObj.shortName,
        code: rawClubObj.code,
        slug: rawClubObj.slug,
        category: rawClubObj.category,
        customCategory: rawClubObj.customCategory,
        description: rawClubObj.description,
        mission: rawClubObj.mission,
        website: rawClubObj.website,
        logoUrl: rawClubObj.logoUrl,
        bannerUrl: rawClubObj.bannerUrl,
        visibility: rawClubObj.visibility,
        joinPolicy: rawClubObj.joinPolicy,
        status: rawClubObj.status,
        activeTermId: rawClubObj.activeTermId,
        establishedDate: rawClubObj.establishedDate,
        facultyCoordinatorId: rawClubObj.facultyCoordinatorId
          ? {
              _id: rawClubObj.facultyCoordinatorId._id,
              fullName: rawClubObj.facultyCoordinatorId.fullName,
              department: rawClubObj.facultyCoordinatorId.department,
              avatarUrl: rawClubObj.facultyCoordinatorId.avatarUrl,
            }
          : null,
      };
    }

    const memberCount = Math.max(customCount, legacyCount);

    const metrics = {
      memberCount,
      eventCount,
      positionsCount: positions.length,
      departmentsCount: departments.length,
      pendingJoinRequestsCount,
      handoverProgress: isAuthorized && latestHandover ? latestHandover.completionPercentage : null,
      latestHandoverStatus: isAuthorized && latestHandover ? latestHandover.status : null,
    };

    // Strip detailed position permission bundles from non-members
    const safePositions = isAuthorized
      ? positions
      : positions.map((p) => ({
          _id: p._id,
          name: p.name,
          isLeadership: p.isLeadership,
          departmentId: p.departmentId,
        }));

    return res.json({
      success: true,
      data: {
        club: sanitizedClub,
        departments: isAuthorized ? departments : [],
        positions: safePositions,
        leadership,
        latestHandover: isAuthorized ? latestHandover : null,
        metrics,
        isAuthorized,
        userAccess: {
          capabilities: access.capabilitiesList,
          positions: access.positions,
          isWorkspaceOwner: access.isWorkspaceOwner,
          isCampusAdmin: access.isCampusAdmin,
          isAssignedFaculty: access.isAssignedFaculty,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getMembers(req, res, next) {
  try {
    const canViewSensitive =
      req.isCampusAdmin || Boolean(req.userCapabilities?.has('members.view_sensitive'));

    const selectFields = canViewSensitive
      ? 'fullName email avatarUrl department phone'
      : 'fullName email avatarUrl department';

    const clubId = req.params.clubId;
    const includeHistory = req.query.includeHistory === 'true';
    const includeAllStatus = req.query.includeAllStatus === 'true';
    const filterTermId = req.query.academicTermId || null;

    const legacyFilter = {
      clubId,
      status: 'ACTIVE',
    };
    if (filterTermId) legacyFilter.academicTermId = filterTermId;

    const customFilter = {
      clubId,
      status: includeAllStatus ? { $in: ['ACTIVE', 'SUSPENDED'] } : 'ACTIVE',
    };

    const assignmentFilter = { clubId };
    if (!includeHistory) assignmentFilter.status = 'ACTIVE';
    if (filterTermId) {
      assignmentFilter.$or = [{ academicTermId: filterTermId }, { academicTermId: null }];
    }

    const [customMembers, legacyMembers, assignments, positions] = await Promise.all([
      ClubMembership.find(customFilter)
        .populate('userId', selectFields)
        .sort({ joinedAt: 1 })
        .lean(),
      Membership.find(legacyFilter)
        .populate('userId', selectFields)
        .populate('academicTermId', 'name isCurrent startDate endDate')
        .sort({ clubRole: 1, createdAt: 1 })
        .lean(),
      ClubPositionAssignment.find(assignmentFilter)
        .populate('positionId', 'name isLeadership departmentId permissions')
        .populate('academicTermId', 'name isCurrent')
        .sort({ effectiveFrom: -1 })
        .lean(),
      ClubPosition.find({ clubId, isActive: true }).sort({ sortOrder: 1 }).lean(),
    ]);

    const assignmentsByUser = new Map();
    for (const a of assignments) {
      const uid = a.userId?.toString();
      if (!uid) continue;
      if (!assignmentsByUser.has(uid)) assignmentsByUser.set(uid, []);
      assignmentsByUser.get(uid).push(a);
    }

    // Merge ClubMembership and legacy Membership deduplicated by userId when no specific term forces multiple
    const mergedByUser = new Map();
    const blockedStatuses = new Map();
    const allCustomDocs = await ClubMembership.find({ clubId }).select('userId status').lean();
    for (const doc of allCustomDocs) {
      blockedStatuses.set(doc.userId.toString(), doc.status);
    }

    for (const cm of customMembers) {
      if (!cm.userId) continue;
      const uid = cm.userId._id.toString();
      const userAssignments = assignmentsByUser.get(uid) || [];
      const activePos = userAssignments.filter((a) => a.status === 'ACTIVE' && a.positionId);

      mergedByUser.set(uid, {
        _id: cm._id,
        clubId: cm.clubId,
        userId: cm.userId,
        status: cm.status,
        membershipType: cm.membershipType,
        joinedAt: cm.joinedAt,
        clubRole: activePos[0]?.positionId?.name || cm.legacyRole || 'MEMBER',
        title: activePos.map((a) => a.positionId.name).join(', ') || cm.legacyRole || 'Member',
        isWorkspaceOwner:
          req.club?.workspaceOwnerId?.toString() === uid,
        assignedPositions: userAssignments,
        academicTermId: activePos[0]?.academicTermId || null,
      });
    }

    for (const lm of legacyMembers) {
      if (!lm.userId) continue;
      const uid = lm.userId._id.toString();
      const customStatus = blockedStatuses.get(uid);
      if (customStatus && customStatus !== 'ACTIVE' && !includeAllStatus) continue;

      if (!mergedByUser.has(uid)) {
        const userAssignments = assignmentsByUser.get(uid) || [];
        mergedByUser.set(uid, {
          ...lm,
          isWorkspaceOwner: req.club?.workspaceOwnerId?.toString() === uid,
          assignedPositions: userAssignments,
        });
      } else if (!mergedByUser.get(uid).academicTermId && lm.academicTermId) {
        mergedByUser.get(uid).academicTermId = lm.academicTermId;
      }
    }

    return res.json({
      success: true,
      data: {
        members: Array.from(mergedByUser.values()),
        positions,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function addMember(req, res, next) {
  try {
    const data = addMemberSchema.parse(req.body);
    const club = req.club;
    const clubCampusId = club.campusId || null;

    const targetUser = await User.findOne({
      ...(clubCampusId ? { campusId: clubCampusId } : {}),
      email: data.email.toLowerCase(),
      isActive: true,
    });

    if (!targetUser) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'USER_NOT_FOUND',
          message: 'No registered student found with this email on this campus.',
        },
      });
    }

    let targetTerm;
    if (data.academicTermId) {
      if (!mongoose.Types.ObjectId.isValid(data.academicTermId)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_ACADEMIC_TERM',
            message: 'Academic term ID must be a valid identifier.',
          },
        });
      }

      const termScope = [{ _id: data.academicTermId, clubId: club._id }];
      if (clubCampusId) {
        termScope.push({ _id: data.academicTermId, campusId: clubCampusId, clubId: null });
      }
      targetTerm = await AcademicTerm.findOne({ $or: termScope });

      if (!targetTerm) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'ACADEMIC_TERM_NOT_FOUND',
            message: 'The selected academic term does not exist for this organization.',
          },
        });
      }
    } else {
      targetTerm = await resolveClubActiveTerm(club);

      if (!targetTerm) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'NO_CURRENT_TERM',
            message: 'No active academic term configured for this organization.',
          },
        });
      }
    }

    // Check existing membership for this specific term
    const existingMembership = await Membership.findOne({
      campusId: clubCampusId,
      clubId: club._id,
      userId: targetUser._id,
      academicTermId: targetTerm._id,
    });

    if (existingMembership) {
      if (existingMembership.status === 'ACTIVE') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MEMBERSHIP_ALREADY_EXISTS',
            message: 'This user already holds an active membership for the selected academic term.',
          },
        });
      }

      // Reactivate previously inactive/revoked membership for this specific term
      existingMembership.status = 'ACTIVE';
      existingMembership.clubRole = data.clubRole;
      existingMembership.title = data.title || '';
      await existingMembership.save();

      const populated = await Membership.findById(existingMembership._id)
        .populate('userId', 'fullName email avatarUrl department phone')
        .populate('academicTermId', 'name isCurrent');

      return res.status(200).json({
        success: true,
        data: { membership: populated },
      });
    }

    const membership = await Membership.create({
      campusId: clubCampusId,
      clubId: club._id,
      userId: targetUser._id,
      academicTermId: targetTerm._id,
      clubRole: data.clubRole,
      title: data.title || '',
      status: 'ACTIVE',
    });

    const populated = await Membership.findById(membership._id)
      .populate('userId', 'fullName email avatarUrl department phone')
      .populate('academicTermId', 'name isCurrent');

    return res.status(201).json({
      success: true,
      data: { membership: populated },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateMemberRole(req, res, next) {
  try {
    const data = updateMemberRoleSchema.parse(req.body);

    if (req.club.structureMode === 'CUSTOM') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'USE_POSITION_ASSIGNMENTS',
          message: 'Custom organizations manage member positions through /assignments endpoints.',
        },
      });
    }

    const updateSet = {};
    if (data.clubRole !== undefined) updateSet.clubRole = data.clubRole;
    if (data.title !== undefined) updateSet.title = data.title;

    if (Object.keys(updateSet).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'EMPTY_UPDATE', message: 'Provide clubRole or title to update.' },
      });
    }

    const membership = await Membership.findOneAndUpdate(
      {
        _id: req.params.memberId,
        clubId: req.club._id,
      },
      { $set: updateSet },
      { new: true, runValidators: true }
    ).populate('userId', 'fullName email avatarUrl');

    if (!membership) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEMBERSHIP_NOT_FOUND', message: 'Membership not found.' },
      });
    }

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'LEGACY_MEMBER_ROLE_UPDATED',
      targetType: 'Membership',
      targetId: membership._id,
      metadata: { updatedFields: Object.keys(updateSet), clubRole: membership.clubRole },
    });

    return res.json({
      success: true,
      data: { membership },
    });
  } catch (err) {
    next(err);
  }
}

export async function removeMember(req, res, next) {
  try {
    const legacy = await Membership.findOneAndUpdate(
      {
        _id: req.params.memberId,
        clubId: req.club._id,
      },
      { status: 'REVOKED' },
      { new: true }
    );

    const custom = await ClubMembership.findOneAndUpdate(
      {
        $or: [{ _id: req.params.memberId }, { userId: req.params.memberId }],
        clubId: req.club._id,
      },
      { status: 'LEFT', leftAt: new Date() },
      { new: true }
    );

    if (!legacy && !custom) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEMBERSHIP_NOT_FOUND', message: 'Membership not found.' },
      });
    }

    const targetUserId = custom?.userId || legacy?.userId;
    if (targetUserId) {
      await Promise.all([
        ClubMembership.updateMany(
          { clubId: req.club._id, userId: targetUserId, status: 'ACTIVE' },
          { $set: { status: 'LEFT', leftAt: new Date() } }
        ),
        Membership.updateMany(
          { clubId: req.club._id, userId: targetUserId, status: 'ACTIVE' },
          { $set: { status: 'REVOKED' } }
        ),
        ClubPositionAssignment.updateMany(
          { clubId: req.club._id, userId: targetUserId, status: 'ACTIVE' },
          { $set: { status: 'ENDED', effectiveTo: new Date(), endedReason: 'Removed from organization' } }
        ),
      ]);
    }

    return res.json({
      success: true,
      message: 'Member removed successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function rotateClubJoinCode(req, res, next) {
  try {
    const data = rotateJoinCodeSchema.parse(req.body || {}) || {};
    const nextCode = data.joinCode
      ? normalizeJoinCode(data.joinCode)
      : crypto.randomBytes(4).toString('hex').toUpperCase();

    await Club.findByIdAndUpdate(req.club._id, {
      $set: {
        joinCode: '',
        joinCodeHash: hashJoinCode(nextCode),
      },
    });

    // Security invariant: never store or log raw join code in AuditLog
    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'JOIN_CODE_ROTATED',
      targetType: 'Club',
      targetId: req.club._id,
    });

    return res.json({
      success: true,
      message: 'Join code rotated successfully.',
      data: {
        joinCode: nextCode,
        hasJoinCode: true,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function revokeClubJoinCode(req, res, next) {
  try {
    await Club.findByIdAndUpdate(req.club._id, {
      $set: {
        joinCode: '',
        joinCodeHash: '',
      },
    });

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'JOIN_CODE_REVOKED',
      targetType: 'Club',
      targetId: req.club._id,
    });

    return res.json({
      success: true,
      message: 'Join code revoked.',
      data: {
        hasJoinCode: false,
      },
    });
  } catch (err) {
    next(err);
  }
}
