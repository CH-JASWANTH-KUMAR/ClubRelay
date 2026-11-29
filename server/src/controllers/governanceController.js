import mongoose from 'mongoose';
import { z } from 'zod';
import {
  AuditLog,
  Campus,
  CampusRequest,
  Club,
  Notification,
} from '../models/index.js';
import {
  countActiveClubMembers,
  withSerializableTransaction,
} from '../services/membershipService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

export const CLUB_GOVERNANCE_TRANSITIONS = {
  approve: {
    allowedFrom: ['PENDING_REVIEW'],
    targetStatus: 'ACTIVE',
    requireReason: false,
    auditAction: 'CLUB_APPROVED',
    notificationTitle: 'Organization Approved',
  },
  reject: {
    allowedFrom: ['PENDING_REVIEW'],
    targetStatus: 'INACTIVE',
    requireReason: true,
    auditAction: 'CLUB_REJECTED',
    notificationTitle: 'Organization Application Returned / Declined',
  },
  probation: {
    allowedFrom: ['ACTIVE'],
    targetStatus: 'PROBATION',
    requireReason: true,
    auditAction: 'CLUB_PLACED_ON_PROBATION',
    notificationTitle: 'Organization Placed on Probation',
  },
  inactivate: {
    allowedFrom: ['ACTIVE', 'PROBATION'],
    targetStatus: 'INACTIVE',
    requireReason: true,
    auditAction: 'CLUB_MARKED_INACTIVE',
    notificationTitle: 'Organization Marked Inactive',
  },
  reinstate: {
    allowedFrom: ['PROBATION', 'INACTIVE'],
    targetStatus: 'ACTIVE',
    requireReason: false,
    auditAction: 'CLUB_REINSTATED',
    notificationTitle: 'Organization Reinstated',
  },
  archive: {
    allowedFrom: ['ACTIVE', 'PROBATION', 'INACTIVE'],
    targetStatus: 'ARCHIVED',
    requireReason: false,
    auditAction: 'CLUB_ARCHIVED',
    notificationTitle: 'Organization Archived',
  },
};

const reasonRequiredSchema = z
  .object({
    reason: z.string().trim().min(3, 'Please provide a reason of at least 3 characters.').max(500),
  })
  .strict();

const reasonOptionalSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .optional();

const approveCampusRequestSchema = z
  .object({
    reviewNotes: z.string().trim().max(500).optional(),
  })
  .strict()
  .optional();

function slugifyCampusName(name) {
  return (
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'campus'
  );
}

function assertCampusScope(req, res) {
  const paramCampusId = req.params.campusId;
  if (!mongoose.Types.ObjectId.isValid(paramCampusId)) {
    res.status(404).json({
      success: false,
      error: { code: 'CAMPUS_NOT_FOUND', message: 'Campus not found.' },
    });
    return false;
  }
  if (!req.campusId || paramCampusId.toString() !== req.campusId.toString()) {
    res.status(403).json({
      success: false,
      error: {
        code: 'TENANT_MISMATCH',
        message: 'Access denied: Campus administrators can only govern organizations on their own campus.',
      },
    });
    return false;
  }
  return true;
}

export async function listCampusGovernanceClubs(req, res, next) {
  try {
    if (!assertCampusScope(req, res)) return;

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const allowedStatuses = new Set(['PENDING_REVIEW', 'ACTIVE', 'PROBATION', 'INACTIVE', 'ARCHIVED']);
    const statusFilter =
      typeof req.query.status === 'string' && allowedStatuses.has(req.query.status)
        ? req.query.status
        : { $ne: 'DRAFT' };

    const filter = {
      campusId: req.campusId,
      status: statusFilter,
    };

    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const regex = new RegExp(req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { code: regex }];
    }

    const [clubs, total] = await Promise.all([
      Club.find(filter)
        .select('-joinCode -joinCodeHash -defaultMemberPermissions')
        .populate('workspaceOwnerId', 'fullName email department avatarUrl')
        .populate('facultyCoordinatorId', 'fullName email department avatarUrl')
        .populate('reviewedById', 'fullName email')
        .populate('activeTermId', 'name isCurrent')
        .sort({ updatedAt: -1, _id: -1 })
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

export async function getCampusGovernanceClubDetail(req, res, next) {
  try {
    if (!assertCampusScope(req, res)) return;

    const { clubId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(clubId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found on this campus.' },
      });
    }

    const club = await Club.findOne({ _id: clubId, campusId: req.campusId })
      .select('-joinCode -joinCodeHash')
      .populate('workspaceOwnerId', 'fullName email department avatarUrl')
      .populate('facultyCoordinatorId', 'fullName email department avatarUrl')
      .populate('reviewedById', 'fullName email')
      .populate('archivedById', 'fullName email')
      .populate('activeTermId', 'name isCurrent startDate endDate')
      .lean();

    if (!club) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found on this campus.' },
      });
    }

    const activeMemberCount = await countActiveClubMembers(club._id);

    return res.json({
      success: true,
      data: {
        club,
        stats: { activeMemberCount },
      },
    });
  } catch (err) {
    next(err);
  }
}

export function createClubLifecycleTransitionHandler(transitionKey) {
  const rule = CLUB_GOVERNANCE_TRANSITIONS[transitionKey];
  if (!rule) {
    throw new Error(`Unknown club governance transition: ${transitionKey}`);
  }

  return async function handleClubLifecycleTransition(req, res, next) {
    try {
      if (!assertCampusScope(req, res)) return;

      const { clubId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(clubId)) {
        return res.status(404).json({
          success: false,
          error: { code: 'CLUB_NOT_FOUND', message: 'Organization not found on this campus.' },
        });
      }

      const parsed = rule.requireReason
        ? reasonRequiredSchema.parse(req.body || {})
        : reasonOptionalSchema.parse(req.body || {}) || {};
      const reason = parsed.reason || '';
      const now = new Date();

      const updatedResult = await withSerializableTransaction(async (session) => {
        const currentClub = await Club.findOne({
          _id: clubId,
          campusId: req.campusId,
        }).session(session);

        if (!currentClub) {
          const err = new Error('Organization not found on this campus.');
          err.statusCode = 404;
          err.code = 'CLUB_NOT_FOUND';
          throw err;
        }

        if (!rule.allowedFrom.includes(currentClub.status)) {
          const err = new Error(
            `Cannot transition organization from '${currentClub.status}' to '${rule.targetStatus}'.`
          );
          err.statusCode = 409;
          err.code = 'INVALID_STATUS_TRANSITION';
          throw err;
        }

        const previousStatus = currentClub.status;
        const setFields = {
          status: rule.targetStatus,
          statusReason: reason,
          reviewedById: req.user._id,
          reviewedAt: now,
        };
        if (rule.targetStatus === 'ARCHIVED') {
          setFields.archivedAt = now;
          setFields.archivedById = req.user._id;
        }

        const updatedClub = await Club.findOneAndUpdate(
          {
            _id: currentClub._id,
            campusId: req.campusId,
            status: { $in: rule.allowedFrom },
          },
          { $set: setFields },
          { new: true, session }
        )
          .select('-joinCode -joinCodeHash -defaultMemberPermissions')
          .populate('workspaceOwnerId', 'fullName email department avatarUrl')
          .populate('facultyCoordinatorId', 'fullName email department avatarUrl');

        if (!updatedClub) {
          const err = new Error('Organization status changed concurrently; refresh and try again.');
          err.statusCode = 409;
          err.code = 'INVALID_STATUS_TRANSITION';
          throw err;
        }

        await AuditLog.create(
          [
            {
              campusId: req.campusId,
              clubId: updatedClub._id,
              actorId: req.user._id,
              action: rule.auditAction,
              targetType: 'Club',
              targetId: updatedClub._id,
              metadata: {
                previousStatus,
                newStatus: rule.targetStatus,
                reason,
              },
            },
          ],
          { session }
        );

        if (updatedClub.workspaceOwnerId) {
          const ownerId = updatedClub.workspaceOwnerId._id || updatedClub.workspaceOwnerId;
          await Notification.create(
            [
              {
                campusId: req.campusId,
                userId: ownerId,
                type: 'ORGANIZATION',
                title: `${rule.notificationTitle}: ${updatedClub.name}`,
                message: reason
                  ? `${updatedClub.name} transitioned from ${previousStatus} to ${rule.targetStatus}: ${reason}`
                  : `${updatedClub.name} transitioned from ${previousStatus} to ${rule.targetStatus}.`,
                link: `/clubs/${updatedClub._id}`,
              },
            ],
            { session }
          );
        }

        return { updatedClub, previousStatus };
      });

      return res.json({
        success: true,
        data: {
          club: updatedResult.updatedClub,
          previousStatus: updatedResult.previousStatus,
          status: updatedResult.updatedClub.status,
        },
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({
          success: false,
          error: { code: err.code || 'GOVERNANCE_ERROR', message: err.message },
        });
      }
      next(err);
    }
  };
}

export async function listCampusRequestsQueue(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const allowedStatuses = new Set(['SUBMITTED', 'UNDER_REVIEW', 'PROVISIONED', 'REJECTED']);
    const filter = {};
    if (typeof req.query.status === 'string' && allowedStatuses.has(req.query.status)) {
      filter.status = req.query.status;
    }

    const [requests, total] = await Promise.all([
      CampusRequest.find(filter)
        .populate('userId', 'fullName email')
        .populate('reviewedById', 'fullName email')
        .populate('provisionedCampusId', 'name slug domain')
        .sort({ createdAt: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      CampusRequest.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        requests,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getCampusRequestDetail(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.requestId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_REQUEST_NOT_FOUND', message: 'Campus request not found.' },
      });
    }

    const requestDoc = await CampusRequest.findById(req.params.requestId)
      .populate('userId', 'fullName email')
      .populate('reviewedById', 'fullName email')
      .populate('provisionedCampusId', 'name slug domain')
      .lean();

    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_REQUEST_NOT_FOUND', message: 'Campus request not found.' },
      });
    }

    return res.json({
      success: true,
      data: { request: requestDoc },
    });
  } catch (err) {
    next(err);
  }
}

export async function approveCampusRequest(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.requestId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_REQUEST_NOT_FOUND', message: 'Campus request not found.' },
      });
    }

    const parsed = approveCampusRequestSchema.parse(req.body || {}) || {};
    const now = new Date();

    const result = await withSerializableTransaction(async (session) => {
      const existingReq = await CampusRequest.findById(req.params.requestId).session(session);
      if (!existingReq) {
        const err = new Error('Campus request not found.');
        err.statusCode = 404;
        err.code = 'CAMPUS_REQUEST_NOT_FOUND';
        throw err;
      }

      if (!['SUBMITTED', 'UNDER_REVIEW'].includes(existingReq.status)) {
        const err = new Error(
          `Campus request has already been processed (status: ${existingReq.status}).`
        );
        err.statusCode = 409;
        err.code = 'CAMPUS_REQUEST_ALREADY_PROCESSED';
        throw err;
      }

      const previousStatus = existingReq.status;
      const slug = slugifyCampusName(existingReq.universityName);
      const normalizedDomain = String(existingReq.domain || '').trim().toLowerCase();

      const conflictingCampus = await Campus.findOne({
        $or: [{ slug }, { domain: normalizedDomain }],
      }).session(session);

      if (conflictingCampus) {
        const err = new Error(
          `A campus with slug "${slug}" or domain "${normalizedDomain}" already exists.`
        );
        err.statusCode = 409;
        err.code = 'CAMPUS_CONFLICT';
        throw err;
      }

      const [campus] = await Campus.create(
        [
          {
            name: existingReq.universityName,
            slug,
            domain: normalizedDomain,
            location: existingReq.city || '',
          },
        ],
        { session }
      );

      const claimed = await CampusRequest.findOneAndUpdate(
        {
          _id: existingReq._id,
          status: { $in: ['SUBMITTED', 'UNDER_REVIEW'] },
        },
        {
          $set: {
            status: 'PROVISIONED',
            reviewedById: req.user._id,
            reviewedAt: now,
            provisionedCampusId: campus._id,
          },
        },
        { new: true, session }
      );

      if (!claimed) {
        const err = new Error('Campus request has already been processed.');
        err.statusCode = 409;
        err.code = 'CAMPUS_REQUEST_ALREADY_PROCESSED';
        throw err;
      }

      await AuditLog.create(
        [
          {
            campusId: campus._id,
            actorId: req.user._id,
            action: 'CAMPUS_REQUEST_APPROVED',
            targetType: 'CampusRequest',
            targetId: claimed._id,
            metadata: {
              previousStatus,
              newStatus: 'PROVISIONED',
              provisionedCampusId: campus._id.toString(),
              domain: campus.domain,
              slug: campus.slug,
              reviewNotes: parsed.reviewNotes || '',
            },
          },
        ],
        { session }
      );

      return { request: claimed, campus };
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'CAMPUS_CONFLICT',
          message: 'A campus with that slug or domain already exists.',
        },
      });
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'CAMPUS_REQUEST_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function rejectCampusRequest(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.requestId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CAMPUS_REQUEST_NOT_FOUND', message: 'Campus request not found.' },
      });
    }

    const { reason } = reasonRequiredSchema.parse(req.body || {});
    const now = new Date();

    const updatedRequest = await withSerializableTransaction(async (session) => {
      const existingReq = await CampusRequest.findById(req.params.requestId).session(session);
      if (!existingReq) {
        const err = new Error('Campus request not found.');
        err.statusCode = 404;
        err.code = 'CAMPUS_REQUEST_NOT_FOUND';
        throw err;
      }

      if (!['SUBMITTED', 'UNDER_REVIEW'].includes(existingReq.status)) {
        const err = new Error(
          `Campus request has already been processed (status: ${existingReq.status}).`
        );
        err.statusCode = 409;
        err.code = 'CAMPUS_REQUEST_ALREADY_PROCESSED';
        throw err;
      }

      const previousStatus = existingReq.status;
      const updated = await CampusRequest.findOneAndUpdate(
        {
          _id: existingReq._id,
          status: { $in: ['SUBMITTED', 'UNDER_REVIEW'] },
        },
        {
          $set: {
            status: 'REJECTED',
            rejectionReason: reason,
            reviewedById: req.user._id,
            reviewedAt: now,
          },
        },
        { new: true, session }
      );

      if (!updated) {
        const err = new Error('Campus request has already been processed.');
        err.statusCode = 409;
        err.code = 'CAMPUS_REQUEST_ALREADY_PROCESSED';
        throw err;
      }

      await AuditLog.create(
        [
          {
            campusId: null,
            actorId: req.user._id,
            action: 'CAMPUS_REQUEST_REJECTED',
            targetType: 'CampusRequest',
            targetId: updated._id,
            metadata: {
              previousStatus,
              newStatus: 'REJECTED',
              reason,
            },
          },
        ],
        { session }
      );

      return updated;
    });

    return res.json({
      success: true,
      data: { request: updatedRequest },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'CAMPUS_REQUEST_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

