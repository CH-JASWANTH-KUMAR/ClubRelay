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
} from '../services/rbacService.js';
import {
  bootstrapNormalizedOrganization,
  leaveClubOrganization,
  listClubMembersNormalized,
  removeClubMember,
} from '../services/membershipService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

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
        filter = { campusId: req.campusId, status: { $nin: ['DRAFT', 'ARCHIVED'] } };
      } else {
        filter = {
          campusId: req.campusId,
          $or: [
            { status: 'ACTIVE', visibility: 'PUBLIC_CAMPUS' },
            ...(memberClubIds.length > 0
              ? [{ _id: { $in: memberClubIds }, status: { $nin: ['DRAFT', 'ARCHIVED'] } }]
              : []),
            ...(req.user.campusRole === 'FACULTY_COORDINATOR'
              ? [{ facultyCoordinatorId: req.user._id, status: { $nin: ['DRAFT', 'ARCHIVED'] } }]
              : []),
          ],
        };
      }
    } else {
      // Personal / campusless users can list ONLY organizations they actively belong to or own
      filter = {
        $or: [
          ...(memberClubIds.length > 0
            ? [{ _id: { $in: memberClubIds }, status: { $nin: ['DRAFT', 'ARCHIVED'] } }]
            : []),
          { workspaceOwnerId: req.user._id, status: { $nin: ['DRAFT', 'ARCHIVED'] } },
        ],
      };
      if (filter.$or.length === 0) {
        const { page, limit } = parsePagination(req.query, { defaultLimit: 20 });
        return res.json({
          success: true,
          data: { clubs: [], pagination: buildPaginationMeta({ page, limit, total: 0 }) },
        });
      }
    }

    if (req.query.category) {
      filter.category = req.query.category;
    }

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const [clubs, total] = await Promise.all([
      Club.find(filter)
        .select(PUBLIC_CLUB_PROJECTION)
        .populate('facultyCoordinatorId', 'fullName department avatarUrl')
        .sort({ name: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Club.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        clubs,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createClub(req, res, next) {
  try {
    const data = createClubSchema.parse(req.body);
    const campus = req.user?.campusId && typeof req.user.campusId === 'object' ? req.user.campusId : null;

    const existing = await Club.findOne({ campusId: req.campusId || null, code: data.code }).select('_id');
    if (existing) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'DUPLICATE_CLUB_CODE',
          message: `An organization with code "${data.code}" already exists in this workspace.`,
        },
      });
    }

    const { club, membership, activeTerm } = await bootstrapNormalizedOrganization({
      actor: req.user,
      campus,
      campusId: req.campusId || null,
      name: data.name,
      code: data.code,
      category: data.category,
      description: data.description || '',
      facultyCoordinatorId: data.facultyCoordinatorId || null,
      logoUrl: data.logoUrl || '',
    });

    return res.status(201).json({
      success: true,
      data: { club, membership, activeTerm },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'CREATE_CLUB_ERROR', message: err.message },
      });
    }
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

    const includeHistory = req.query.includeHistory === 'true';
    const includeAllStatus = req.query.includeAllStatus === 'true';
    const academicTermId = req.query.academicTermId || null;

    const result = await listClubMembersNormalized(req.club, {
      includeHistory,
      includeAllStatus,
      academicTermId,
      canViewSensitive,
      page: req.query.page ?? 1,
      limit: req.query.limit ?? 50,
    });

    return res.json({
      success: true,
      data: {
        members: result.members,
        positions: result.positions,
        pagination: result.pagination,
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

    if (club.structureMode === 'CUSTOM') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'USE_INVITATIONS_FOR_CUSTOM_ORG',
          message:
            'Custom organizations onboard members through invitations or join-request approvals and manage roles via position assignments.',
        },
      });
    }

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

    const existingMembership = await Membership.findOne({
      campusId: clubCampusId,
      clubId: club._id,
      userId: targetUser._id,
      academicTermId: targetTerm._id,
    });

    if (existingMembership && existingMembership.status === 'ACTIVE') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'MEMBERSHIP_ALREADY_EXISTS',
          message: 'This user already holds an active membership for the selected academic term.',
        },
      });
    }

    const session = await mongoose.startSession();
    let legacyDoc = null;
    let statusCode = 201;

    try {
      await session.withTransaction(async () => {
        if (existingMembership) {
          statusCode = 200;
          existingMembership.status = 'ACTIVE';
          existingMembership.clubRole = data.clubRole;
          existingMembership.title = data.title || '';
          await existingMembership.save({ session });
          legacyDoc = existingMembership;
        } else {
          const [createdLegacy] = await Membership.create(
            [
              {
                campusId: clubCampusId,
                clubId: club._id,
                userId: targetUser._id,
                academicTermId: targetTerm._id,
                clubRole: data.clubRole,
                title: data.title || '',
                status: 'ACTIVE',
              },
            ],
            { session }
          );
          legacyDoc = createdLegacy;
        }

        // Keep normalized ClubMembership aligned cleanly during transition
        await ClubMembership.findOneAndUpdate(
          { clubId: club._id, userId: targetUser._id },
          {
            $setOnInsert: {
              campusId: clubCampusId,
              clubId: club._id,
              userId: targetUser._id,
              joinedAt: new Date(),
            },
            $set: {
              status: 'ACTIVE',
              suspendedAt: null,
              suspensionReason: '',
              leftAt: null,
              leftReason: '',
              legacyRole: data.clubRole,
            },
          },
          { upsert: true, session }
        );

        await AuditLog.create(
          [
            {
              campusId: clubCampusId,
              clubId: club._id,
              actorId: req.user._id,
              action: 'LEGACY_MEMBER_ADDED',
              targetType: 'Membership',
              targetId: legacyDoc._id,
              metadata: { targetUserId: targetUser._id.toString(), clubRole: data.clubRole },
            },
          ],
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    const populated = await Membership.findById(legacyDoc._id)
      .populate('userId', 'fullName email avatarUrl department phone')
      .populate('academicTermId', 'name isCurrent');

    return res.status(statusCode).json({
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

    const session = await mongoose.startSession();
    let membership = null;

    try {
      await session.withTransaction(async () => {
        membership = await Membership.findOneAndUpdate(
          {
            _id: req.params.memberId,
            clubId: req.club._id,
          },
          { $set: updateSet },
          { new: true, runValidators: true, session }
        ).populate('userId', 'fullName email avatarUrl');

        if (!membership) {
          const err = new Error('Membership not found.');
          err.statusCode = 404;
          err.code = 'MEMBERSHIP_NOT_FOUND';
          throw err;
        }

        if (data.clubRole !== undefined) {
          await ClubMembership.updateOne(
            { clubId: req.club._id, userId: membership.userId._id || membership.userId },
            { $set: { legacyRole: data.clubRole } },
            { session }
          );
        }

        await AuditLog.create(
          [
            {
              campusId: req.club.campusId || null,
              clubId: req.club._id,
              actorId: req.user._id,
              action: 'LEGACY_MEMBER_ROLE_UPDATED',
              targetType: 'Membership',
              targetId: membership._id,
              metadata: { updatedFields: Object.keys(updateSet), clubRole: membership.clubRole },
            },
          ],
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    return res.json({
      success: true,
      data: { membership },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'UPDATE_MEMBER_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function removeMember(req, res, next) {
  try {
    const removed = await removeClubMember({
      club: req.club,
      actor: req.user,
      targetIdentifier: req.params.memberId,
      reason: req.body?.reason,
    });

    return res.json({
      success: true,
      message: 'Member removed successfully.',
      data: { membership: removed },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'REMOVE_MEMBER_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function leaveClub(req, res, next) {
  try {
    const membership = await leaveClubOrganization({
      club: req.club,
      user: req.user,
      reason: req.body?.reason,
    });

    return res.json({
      success: true,
      message: `You have left ${req.club.name}.`,
      data: { membership },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'LEAVE_CLUB_ERROR', message: err.message },
      });
    }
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
