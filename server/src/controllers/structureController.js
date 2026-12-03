import mongoose from 'mongoose';
import { z } from 'zod';
import {
  Club,
  ClubDepartment,
  ClubPosition,
  ClubMembership,
  ClubPositionAssignment,
  ClubInvitation,
  ClubJoinRequest,
  AcademicTerm,
  Membership,
  AuditLog,
  Notification,
} from '../models/index.js';
import { PERMISSION_MODULES, normalizePermissions } from '../constants/permissions.js';
import {
  generateRawToken,
  hashInvitationToken,
  wouldCreatePositionCycle,
} from '../services/rbacService.js';
import {
  assignPositionAtomically,
  withSerializableTransaction,
} from '../services/membershipService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';
import { dispatchOutboxBatch, enqueueEmail } from '../services/emailService.js';
import { env } from '../config/env.js';

const departmentSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(400).optional(),
    color: z.string().trim().max(24).optional(),
    sortOrder: z.number().int().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const positionSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).optional(),
    departmentId: z.string().nullable().optional(),
    parentPositionId: z.string().nullable().optional(),
    isLeadership: z.boolean().optional(),
    isCritical: z.boolean().optional(),
    maxHolders: z.number().int().min(1).nullable().optional(),
    permissions: z.array(z.string()).default([]),
    sortOrder: z.number().int().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const assignPositionSchema = z
  .object({
    userId: z.string().min(1),
    positionId: z.string().min(1),
    academicTermId: z.string().nullable().optional(),
    termLabel: z.string().trim().max(60).optional(),
    effectiveTo: z.string().nullable().optional(),
  })
  .strict();

const createInvitationSchema = z
  .object({
    email: z.string().trim().email(),
    intendedPositionIds: z.array(z.string()).default([]),
    academicTermId: z.string().nullable().optional(),
    message: z.string().trim().max(500).optional(),
    expiresInDays: z.number().int().min(1).max(30).default(7),
  })
  .strict();

const joinRequestSchema = z
  .object({
    message: z.string().trim().max(500).optional(),
    preferredPositionIds: z.array(z.string()).optional(),
    joinCode: z.string().trim().max(32).optional(),
  })
  .strict();

const reviewJoinRequestSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    assignPositionIds: z.array(z.string()).optional(),
    reviewNotes: z.string().trim().max(500).optional(),
  })
  .strict();

const transferOwnershipSchema = z
  .object({
    newOwnerId: z.string().min(1),
  })
  .strict();

const createTermSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    startDate: z.string(),
    endDate: z.string(),
    setActive: z.boolean().default(true),
  })
  .strict();

function slugify(value) {
  return (
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'role'
  );
}

export async function getClubStructure(req, res, next) {
  try {
    const club = req.club;
    const termFilterId = req.query.academicTermId || club.activeTermId || null;

    const termQuery = club.campusId
      ? { $or: [{ campusId: club.campusId, clubId: null }, { clubId: club._id }] }
      : { clubId: club._id };

    const [departments, positions, assignments, terms] = await Promise.all([
      ClubDepartment.find({ clubId: club._id }).sort({ sortOrder: 1, name: 1 }).lean(),
      ClubPosition.find({ clubId: club._id }).sort({ sortOrder: 1, name: 1 }).lean(),
      ClubPositionAssignment.find({
        clubId: club._id,
        status: 'ACTIVE',
      })
        .populate('userId', 'fullName avatarUrl department')
        .populate('academicTermId', 'name isCurrent')
        .lean(),
      AcademicTerm.find(termQuery).sort({ startDate: -1 }).lean(),
    ]);

    const assignmentsByPosition = {};
    for (const a of assignments) {
      const pid = a.positionId.toString();
      if (!assignmentsByPosition[pid]) assignmentsByPosition[pid] = [];
      assignmentsByPosition[pid].push({
        _id: a._id,
        user: a.userId,
        academicTerm: a.academicTermId,
        termLabel: a.termLabel || a.academicTermId?.name || '',
        effectiveFrom: a.effectiveFrom,
        effectiveTo: a.effectiveTo,
        status: a.status,
      });
    }

    const activeTerm =
      terms.find((t) => termFilterId && t._id.toString() === termFilterId.toString()) ||
      terms.find((t) => t.isCurrent) ||
      terms[0] ||
      null;

    return res.json({
      success: true,
      data: {
        club: {
          _id: club._id,
          name: club.name,
          code: club.code,
          status: club.status,
          structureMode: club.structureMode,
          workspaceOwnerId: club.workspaceOwnerId,
          activeTermId: club.activeTermId,
        },
        departments,
        positions,
        assignmentsByPosition,
        terms,
        activeTerm,
        permissionsCatalogue: PERMISSION_MODULES,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createDepartment(req, res, next) {
  try {
    const data = departmentSchema.parse(req.body);
    const department = await ClubDepartment.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      name: data.name,
      description: data.description || '',
      color: data.color || '#315BDB',
      sortOrder: data.sortOrder ?? 0,
    });

    return res.status(201).json({
      success: true,
      data: { department },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateDepartment(req, res, next) {
  try {
    const data = departmentSchema.partial().parse(req.body);
    const department = await ClubDepartment.findOneAndUpdate(
      { _id: req.params.deptId, clubId: req.club._id },
      { $set: data },
      { new: true }
    );
    if (!department) {
      return res.status(404).json({
        success: false,
        error: { code: 'DEPARTMENT_NOT_FOUND', message: 'Department not found.' },
      });
    }
    return res.json({ success: true, data: { department } });
  } catch (err) {
    next(err);
  }
}

export async function deleteDepartment(req, res, next) {
  try {
    const department = await ClubDepartment.findOneAndDelete({
      _id: req.params.deptId,
      clubId: req.club._id,
    });
    if (!department) {
      return res.status(404).json({
        success: false,
        error: { code: 'DEPARTMENT_NOT_FOUND', message: 'Department not found.' },
      });
    }
    await ClubPosition.updateMany(
      { clubId: req.club._id, departmentId: department._id },
      { $set: { departmentId: null } }
    );
    return res.json({ success: true, message: 'Department deleted.' });
  } catch (err) {
    next(err);
  }
}

export async function createPosition(req, res, next) {
  try {
    const data = positionSchema.parse(req.body);

    if (data.parentPositionId) {
      const parent = await ClubPosition.findOne({
        _id: data.parentPositionId,
        clubId: req.club._id,
      });
      if (!parent) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_PARENT_POSITION', message: 'Parent position does not belong to this organization.' },
        });
      }
    }

    if (data.departmentId) {
      const dept = await ClubDepartment.findOne({ _id: data.departmentId, clubId: req.club._id });
      if (!dept) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DEPARTMENT', message: 'Department does not belong to this organization.' },
        });
      }
    }

    const normalizedPerms = normalizePermissions(data.permissions);
    if (
      normalizedPerms.includes('club.transfer_ownership') &&
      !req.isWorkspaceOwner &&
      !(req.isCampusAdmin && req.club.campusId)
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_PERMISSION_GRANT',
          message: 'Only the workspace owner or campus admin can grant ownership transfer permission.',
        },
      });
    }

    const baseSlug = slugify(data.name);
    let slug = baseSlug;
    let suffix = 1;
    while (await ClubPosition.exists({ clubId: req.club._id, slug })) {
      slug = `${baseSlug}-${suffix++}`;
    }

    const position = await ClubPosition.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      departmentId: data.departmentId || null,
      name: data.name,
      slug,
      description: data.description || '',
      parentPositionId: data.parentPositionId || null,
      isLeadership: Boolean(data.isLeadership),
      isCritical: Boolean(data.isCritical),
      maxHolders: data.maxHolders ?? null,
      permissions: normalizedPerms,
      sortOrder: data.sortOrder ?? 0,
      isActive: data.isActive ?? true,
    });

    req.club.structureMode = 'CUSTOM';
    await req.club.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'POSITION_CREATED',
      targetType: 'ClubPosition',
      targetId: position._id,
      metadata: { name: position.name, permissionsCount: position.permissions.length },
    });

    return res.status(201).json({
      success: true,
      data: { position },
    });
  } catch (err) {
    next(err);
  }
}

export async function updatePosition(req, res, next) {
  try {
    const data = positionSchema.partial().parse(req.body);
    const position = await withSerializableTransaction(async (session) => {
      if (data.parentPositionId !== undefined) {
        // Serialize org-chart parent updates on this club so concurrent updates cannot form cycles
        await Club.findByIdAndUpdate(
          req.club._id,
          { $inc: { __v: 1 } },
          { session }
        );
      }

      const pos = await ClubPosition.findOneAndUpdate(
        { _id: req.params.positionId, clubId: req.club._id },
        { $inc: { __v: 1 } },
        { new: true, session }
      );

      if (!pos) {
        const err = new Error('Position not found.');
        err.statusCode = 404;
        err.code = 'POSITION_NOT_FOUND';
        throw err;
      }

      if (data.parentPositionId !== undefined && data.parentPositionId !== null) {
        const parent = await ClubPosition.findOne({
          _id: data.parentPositionId,
          clubId: req.club._id,
        }).session(session);
        if (!parent) {
          const err = new Error('Parent position must belong to this organization.');
          err.statusCode = 400;
          err.code = 'INVALID_PARENT_POSITION';
          throw err;
        }

        const hasCycle = await wouldCreatePositionCycle(
          req.club._id,
          pos._id,
          data.parentPositionId,
          { session }
        );
        if (hasCycle) {
          const err = new Error('Parent assignment would create a circular reporting hierarchy.');
          err.statusCode = 400;
          err.code = 'CIRCULAR_POSITION_HIERARCHY';
          throw err;
        }
      }

      if (data.maxHolders !== undefined && data.maxHolders !== null) {
        const activeCount = await ClubPositionAssignment.countDocuments({
          clubId: req.club._id,
          positionId: pos._id,
          status: 'ACTIVE',
        }).session(session);
        if (activeCount > data.maxHolders) {
          const err = new Error(
            `Cannot set max holders to ${data.maxHolders}; ${activeCount} active holder(s) currently occupy this position.`
          );
          err.statusCode = 409;
          err.code = 'HOLDER_LIMIT_EXCEEDED';
          throw err;
        }
      }

      if (data.name !== undefined) pos.name = data.name;
      if (data.description !== undefined) pos.description = data.description;
      if (data.departmentId !== undefined) pos.departmentId = data.departmentId;
      if (data.parentPositionId !== undefined) pos.parentPositionId = data.parentPositionId;
      if (data.isLeadership !== undefined) pos.isLeadership = data.isLeadership;
      if (data.isCritical !== undefined) pos.isCritical = Boolean(data.isCritical);
      if (data.maxHolders !== undefined) pos.maxHolders = data.maxHolders;
      if (data.permissions !== undefined) {
        const normalizedPerms = normalizePermissions(data.permissions);
        if (
          normalizedPerms.includes('club.transfer_ownership') &&
          !pos.permissions?.includes('club.transfer_ownership') &&
          !req.isWorkspaceOwner &&
          !(req.isCampusAdmin && req.club.campusId)
        ) {
          const err = new Error(
            'Only the workspace owner or campus admin can grant ownership transfer permission.'
          );
          err.statusCode = 403;
          err.code = 'FORBIDDEN_PERMISSION_GRANT';
          throw err;
        }
        pos.permissions = normalizedPerms;
      }
      if (data.sortOrder !== undefined) pos.sortOrder = data.sortOrder;
      if (data.isActive !== undefined) pos.isActive = data.isActive;

      await pos.save({ session });

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'POSITION_UPDATED',
            targetType: 'ClubPosition',
            targetId: pos._id,
            metadata: { name: pos.name, isActive: pos.isActive },
          },
        ],
        { session }
      );

      return pos;
    });

    return res.json({
      success: true,
      data: { position },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'POSITION_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function deletePosition(req, res, next) {
  try {
    const position = await ClubPosition.findOne({
      _id: req.params.positionId,
      clubId: req.club._id,
    });
    if (!position) {
      return res.status(404).json({
        success: false,
        error: { code: 'POSITION_NOT_FOUND', message: 'Position not found.' },
      });
    }

    const activeAssignments = await ClubPositionAssignment.countDocuments({
      clubId: req.club._id,
      positionId: position._id,
      status: 'ACTIVE',
    });

    if (activeAssignments > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'POSITION_HAS_ACTIVE_HOLDERS',
          message: 'End or reassign active position holders before deleting this position.',
        },
      });
    }

    // Re-parent any child positions cleanly so the tree remains connected
    await ClubPosition.updateMany(
      { clubId: req.club._id, parentPositionId: position._id },
      { $set: { parentPositionId: position.parentPositionId || null } }
    );

    const historicalCount = await ClubPositionAssignment.countDocuments({
      clubId: req.club._id,
      positionId: position._id,
    });

    if (historicalCount > 0) {
      // Preserve historical assignments integrity by archiving rather than hard deleting
      position.isActive = false;
      position.parentPositionId = null;
      await position.save();
      return res.json({
        success: true,
        message: 'Position archived to preserve historical tenure records.',
        data: { archived: true, position },
      });
    }

    await ClubPosition.deleteOne({ _id: position._id });
    return res.json({
      success: true,
      message: 'Position deleted.',
      data: { archived: false },
    });
  } catch (err) {
    next(err);
  }
}

export async function assignPositionToMember(req, res, next) {
  try {
    const data = assignPositionSchema.parse(req.body);
    const termId = data.academicTermId || req.club.activeTermId || null;

    const assignment = await withSerializableTransaction(async (session) => {
      let resolvedMembership = await ClubMembership.findOne({
        clubId: req.club._id,
        userId: data.userId,
        status: 'ACTIVE',
      }).session(session);

      if (!resolvedMembership) {
        const legacy = await Membership.findOne({
          clubId: req.club._id,
          userId: data.userId,
          status: 'ACTIVE',
        }).session(session);
        if (!legacy) {
          const err = new Error('User must be an active member before assigning a position.');
          err.statusCode = 400;
          err.code = 'MEMBER_NOT_ACTIVE';
          throw err;
        }
        const [createdMem] = await ClubMembership.create(
          [
            {
              campusId: req.club.campusId || null,
              clubId: req.club._id,
              userId: data.userId,
              status: 'ACTIVE',
              joinedAt: legacy.joinedAt || new Date(),
              legacyRole: legacy.clubRole,
            },
          ],
          { session }
        );
        resolvedMembership = createdMem;
      }

      const { assignment: created } = await assignPositionAtomically({
        club: req.club,
        membershipId: resolvedMembership._id,
        userId: data.userId,
        positionId: data.positionId,
        academicTermId: termId,
        termLabel: data.termLabel || '',
        effectiveTo: data.effectiveTo || null,
        assignedById: req.user._id,
        conflictOnCapacity: true,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'POSITION_ASSIGNED',
            targetType: 'ClubPositionAssignment',
            targetId: created._id,
            metadata: { targetUserId: data.userId, positionId: data.positionId },
          },
        ],
        { session }
      );

      return created;
    });

    const populated = await ClubPositionAssignment.findById(assignment._id)
      .populate('positionId', 'name permissions isLeadership departmentId')
      .populate('userId', 'fullName email avatarUrl department')
      .populate('academicTermId', 'name isCurrent');

    return res.status(201).json({
      success: true,
      data: { assignment: populated },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'ASSIGNMENT_ERROR', message: err.message },
      });
    }
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ASSIGNED', message: 'Member already holds this active position.' },
      });
    }
    next(err);
  }
}

export async function endPositionAssignment(req, res, next) {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Tenure completed';
    const status = req.body?.status === 'REVOKED' ? 'REVOKED' : 'ENDED';

    const assignment = await ClubPositionAssignment.findOne({
      _id: req.params.assignmentId,
      clubId: req.club._id,
    });

    if (!assignment) {
      return res.status(404).json({
        success: false,
        error: { code: 'ASSIGNMENT_NOT_FOUND', message: 'Position assignment not found.' },
      });
    }

    assignment.status = status;
    assignment.effectiveTo = new Date();
    assignment.endedReason = reason;
    await assignment.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'POSITION_TENURE_ENDED',
      targetType: 'ClubPositionAssignment',
      targetId: assignment._id,
      metadata: { status, reason },
    });

    return res.json({
      success: true,
      data: { assignment },
    });
  } catch (err) {
    next(err);
  }
}

export async function listClubInvitations(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const filter = { clubId: req.club._id };

    const [invitations, total] = await Promise.all([
      ClubInvitation.find(filter)
        .select('-tokenHash')
        .populate('invitedById', 'fullName')
        .populate('intendedPositionIds', 'name')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ClubInvitation.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        invitations,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createClubInvitation(req, res, next) {
  try {
    const data = createInvitationSchema.parse(req.body);
    const emailLower = data.email.toLowerCase();

    // Validate intended positions belong to this club
    const validPositions = data.intendedPositionIds.length
      ? await ClubPosition.find({
          _id: { $in: data.intendedPositionIds },
          clubId: req.club._id,
          isActive: true,
        }).select('_id name')
      : [];

    const rawToken = generateRawToken();
    const expiresAt = new Date(Date.now() + data.expiresInDays * 24 * 60 * 60 * 1000);
    const now = new Date();

    const invitation = await withSerializableTransaction(async (session) => {
      const [createdInv] = await ClubInvitation.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            invitedById: req.user._id,
            email: emailLower,
            tokenHash: hashInvitationToken(rawToken),
            intendedPositionIds: validPositions.map((p) => p._id),
            academicTermId: data.academicTermId || req.club.activeTermId || null,
            message: data.message || '',
            status: 'PENDING',
            expiresAt,
            lastSentAt: now,
          },
        ],
        { session }
      );

      await enqueueEmail({
        recipient: emailLower,
        template: 'CLUB_INVITATION',
        payload: {
          clubName: req.club.name,
          inviterName: req.user.fullName,
          positionNames: validPositions.map((p) => p.name),
          message: data.message || '',
          token: rawToken,
          expiresAt: expiresAt.toISOString(),
        },
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        userId: req.user._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'INVITATION_CREATED',
            targetType: 'ClubInvitation',
            targetId: createdInv._id,
            metadata: { positionCount: validPositions.length },
          },
        ],
        { session }
      );

      return createdInv;
    });

    const dispatchResults = await dispatchOutboxBatch({ limit: 5 });
    const deliveryStatus = !env.EMAIL_ENABLED
      ? 'EMAIL_DISABLED'
      : dispatchResults.some((r) => r.status === 'SENT')
      ? 'SENT'
      : dispatchResults.some((r) => r.status === 'FAILED')
      ? 'FAILED'
      : 'QUEUED';

    return res.status(201).json({
      success: true,
      data: {
        invitation: {
          _id: invitation._id,
          email: invitation.email,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          intendedPositions: validPositions,
        },
        deliveryStatus,
        // Returned once on creation so admin can share invite link securely if needed
        inviteToken: rawToken,
        inviteUrl: `/invitations/accept?token=${rawToken}`,
      },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'INVITATION_PENDING',
          message: 'A pending invitation already exists for this email address.',
        },
      });
    }
    next(err);
  }
}

export async function revokeClubInvitation(req, res, next) {
  try {
    const invitation = await ClubInvitation.findOneAndUpdate(
      { _id: req.params.invId, clubId: req.club._id, status: 'PENDING' },
      {
        $set: {
          status: 'REVOKED',
          revokedAt: new Date(),
          revokedById: req.user._id,
        },
      },
      { new: true }
    ).select('-tokenHash');

    if (!invitation) {
      return res.status(404).json({
        success: false,
        error: { code: 'INVITATION_NOT_FOUND', message: 'Pending invitation not found.' },
      });
    }

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'INVITATION_REVOKED',
      targetType: 'ClubInvitation',
      targetId: invitation._id,
    });

    return res.json({
      success: true,
      data: { invitation },
    });
  } catch (err) {
    next(err);
  }
}

export async function resendClubInvitation(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.invId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'INVITATION_NOT_FOUND', message: 'Invitation not found.' },
      });
    }

    const now = new Date();
    const cooldownCutoff = new Date(now.getTime() - 60 * 1000);
    const nextToken = generateRawToken();
    const nextHash = hashInvitationToken(nextToken);
    const nextExpiry = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const updatedInvite = await withSerializableTransaction(async (session) => {
      const existing = await ClubInvitation.findOne({
        _id: req.params.invId,
        clubId: req.club._id,
      })
        .populate('intendedPositionIds', 'name')
        .session(session);

      if (!existing) {
        const err = new Error('Invitation not found in this organization.');
        err.statusCode = 404;
        err.code = 'INVITATION_NOT_FOUND';
        throw err;
      }

      if (existing.status !== 'PENDING') {
        const err = new Error(`Cannot resend invitation with status "${existing.status}".`);
        err.statusCode = 409;
        err.code = 'INVITATION_NOT_PENDING';
        throw err;
      }

      if (existing.lastSentAt && existing.lastSentAt > cooldownCutoff) {
        const err = new Error('Please wait at least 60 seconds before resending this invitation.');
        err.statusCode = 429;
        err.code = 'INVITATION_RESEND_COOLDOWN';
        throw err;
      }

      const claimed = await ClubInvitation.findOneAndUpdate(
        {
          _id: existing._id,
          clubId: req.club._id,
          status: 'PENDING',
          $or: [{ lastSentAt: null }, { lastSentAt: { $lte: cooldownCutoff } }],
        },
        {
          $set: {
            tokenHash: nextHash,
            expiresAt: nextExpiry,
            lastSentAt: now,
          },
          $inc: { resendCount: 1 },
        },
        { new: true, session }
      ).select('-tokenHash');

      if (!claimed) {
        const err = new Error('Invitation was recently updated concurrently; please try again shortly.');
        err.statusCode = 409;
        err.code = 'INVITATION_RESEND_CONFLICT';
        throw err;
      }

      await enqueueEmail({
        recipient: existing.email,
        template: 'INVITATION_REMINDER',
        payload: {
          clubName: req.club.name,
          inviterName: req.user.fullName,
          positionNames: (existing.intendedPositionIds || []).map((p) => p.name).filter(Boolean),
          message: existing.message || '',
          token: nextToken,
          expiresAt: nextExpiry.toISOString(),
        },
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        userId: req.user._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: 'INVITATION_RESENT',
            targetType: 'ClubInvitation',
            targetId: claimed._id,
            metadata: { resendCount: claimed.resendCount },
          },
        ],
        { session }
      );

      return claimed;
    });

    const dispatchResults = await dispatchOutboxBatch({ limit: 5 });
    const deliveryStatus = !env.EMAIL_ENABLED
      ? 'EMAIL_DISABLED'
      : dispatchResults.some((r) => r.status === 'SENT')
      ? 'SENT'
      : dispatchResults.some((r) => r.status === 'FAILED')
      ? 'FAILED'
      : 'QUEUED';

    return res.json({
      success: true,
      message: 'Invitation resent with a newly rotated token.',
      data: {
        invitation: updatedInvite,
        deliveryStatus,
        inviteToken: nextToken,
        inviteUrl: `/invitations/accept?token=${nextToken}`,
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'INVITATION_RESEND_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function createJoinRequest(req, res, next) {
  try {
    const data = joinRequestSchema.parse(req.body || {});
    if (!mongoose.Types.ObjectId.isValid(req.params.clubId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Active organization not found.' },
      });
    }

    const club = await Club.findById(req.params.clubId).select('+joinCode +joinCodeHash');

    if (!club || club.status !== 'ACTIVE') {
      return res.status(404).json({
        success: false,
        error: { code: 'CLUB_NOT_FOUND', message: 'Active organization not found.' },
      });
    }

    if (club.campusId && (!req.campusId || club.campusId.toString() !== req.campusId.toString())) {
      return res.status(403).json({
        success: false,
        error: { code: 'TENANT_MISMATCH', message: 'Cannot join an organization from another campus workspace.' },
      });
    }

    // PRIVATE organizations NEVER accept self-signup or public join requests (even if joinPolicy is OPEN)
    if (club.visibility === 'PRIVATE') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PRIVATE_ORGANIZATION',
          message: 'Private organizations accept members by invitation only.',
        },
      });
    }

    if (club.joinPolicy === 'INVITE_ONLY') {
      return res.status(403).json({
        success: false,
        error: { code: 'INVITE_ONLY_ORG', message: 'This organization accepts members by invitation only.' },
      });
    }

    const hasValidCodeProvided = Boolean(
      data.joinCode &&
        club.governance?.allowSelfSignupWithCode !== false &&
        club.verifyJoinCode(data.joinCode)
    );

    if (data.joinCode && !hasValidCodeProvided) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INVALID_JOIN_CODE',
          message: 'The supplied organization join code is invalid or disabled.',
        },
      });
    }

    // Code/invite-gated orgs (visibility === 'INVITE_ONLY') require a valid joinCode for self-service requests
    if (club.visibility === 'INVITE_ONLY' && !hasValidCodeProvided) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'JOIN_CODE_REQUIRED',
          message: 'A valid organization join code is required to join or request membership.',
        },
      });
    }

    // Enforce governance.allowPublicJoinRequests when no valid join code bypasses public gating
    if (
      club.joinPolicy === 'REQUEST_APPROVAL' &&
      club.governance?.allowPublicJoinRequests === false &&
      !hasValidCodeProvided
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PUBLIC_JOIN_REQUESTS_DISABLED',
          message: 'This organization is not accepting open public join requests.',
        },
      });
    }

    const existingMembership = await ClubMembership.findOne({
      clubId: club._id,
      userId: req.user._id,
    });
    if (existingMembership && existingMembership.status === 'ACTIVE') {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_MEMBER', message: 'You are already an active member of this organization.' },
      });
    }
    if (existingMembership && existingMembership.status === 'SUSPENDED') {
      return res.status(403).json({
        success: false,
        error: { code: 'MEMBERSHIP_SUSPENDED', message: 'Your membership in this organization is currently suspended.' },
      });
    }

    // Immediate join permitted ONLY when joinPolicy === 'OPEN' and not INVITE_ONLY / PRIVATE
    if (club.joinPolicy === 'OPEN') {
      const membership = existingMembership
        ? await ClubMembership.findByIdAndUpdate(
            existingMembership._id,
            { $set: { status: 'ACTIVE', leftAt: null, joinedAt: new Date() } },
            { new: true }
          )
        : await ClubMembership.create({
            campusId: club.campusId || null,
            clubId: club._id,
            userId: req.user._id,
            status: 'ACTIVE',
            joinedAt: new Date(),
          });

      if (club.campusId && club.activeTermId) {
        await Membership.findOneAndUpdate(
          {
            campusId: club.campusId,
            clubId: club._id,
            userId: req.user._id,
            academicTermId: club.activeTermId,
          },
          {
            $setOnInsert: {
              campusId: club.campusId,
              clubId: club._id,
              userId: req.user._id,
              academicTermId: club.activeTermId,
              clubRole: 'GENERAL_MEMBER',
            },
            $set: { status: 'ACTIVE' },
          },
          { upsert: true }
        );
      }

      return res.status(201).json({
        success: true,
        message: `Joined ${club.name}.`,
        data: { joinedImmediately: true, membership },
      });
    }

    // Validate preferred positions belong to this club
    let validPreferredPosIds = [];
    if (Array.isArray(data.preferredPositionIds) && data.preferredPositionIds.length > 0) {
      const foundPositions = await ClubPosition.find({
        _id: { $in: data.preferredPositionIds },
        clubId: club._id,
        isActive: true,
      }).select('_id');
      if (foundPositions.length !== data.preferredPositionIds.length) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_POSITION', message: 'One or more preferred positions do not belong to this organization.' },
        });
      }
      validPreferredPosIds = foundPositions.map((p) => p._id);
    }

    const existingReq = await ClubJoinRequest.findOne({
      clubId: club._id,
      userId: req.user._id,
      status: 'PENDING',
    });
    if (existingReq) {
      return res.status(409).json({
        success: false,
        error: { code: 'REQUEST_PENDING', message: 'You already have a pending join request for this organization.' },
      });
    }

    const joinRequest = await ClubJoinRequest.create({
      campusId: club.campusId || null,
      clubId: club._id,
      userId: req.user._id,
      message: data.message || '',
      preferredPositionIds: validPreferredPosIds,
      status: 'PENDING',
    });

    if (club.workspaceOwnerId) {
      await Notification.create({
        campusId: club.campusId || null,
        userId: club.workspaceOwnerId,
        type: 'JOIN_REQUEST',
        title: `New Join Request: ${club.name}`,
        message: `${req.user.fullName} requested to join ${club.name}.`,
        link: `/clubs/${club._id}/members`,
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Join request submitted for review.',
      data: { joinedImmediately: false, joinRequest },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: { code: 'REQUEST_PENDING', message: 'You already have a pending join request for this organization.' },
      });
    }
    next(err);
  }
}

export async function listJoinRequests(req, res, next) {
  try {
    const filter = { clubId: req.club._id };
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const [requests, total] = await Promise.all([
      ClubJoinRequest.find(filter)
        .populate('userId', 'fullName email department avatarUrl')
        .populate('preferredPositionIds', 'name')
        .populate('reviewedById', 'fullName')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ClubJoinRequest.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        joinRequests: requests,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function reviewJoinRequest(req, res, next) {
  try {
    const data = reviewJoinRequestSchema.parse(req.body);
    const requestDoc = await withSerializableTransaction(async (session) => {
      const claimed = await ClubJoinRequest.findOneAndUpdate(
        {
          _id: req.params.requestId,
          clubId: req.club._id,
          status: 'PENDING',
        },
        {
          $set: {
            status: data.decision,
            reviewedById: req.user._id,
            reviewedAt: new Date(),
            reviewNotes: data.reviewNotes || '',
          },
        },
        { new: true, session }
      );

      if (!claimed) {
        const exists = await ClubJoinRequest.exists({
          _id: req.params.requestId,
          clubId: req.club._id,
        }).session(session);
        const err = new Error(
          exists ? 'Join request has already been processed.' : 'Pending join request not found.'
        );
        err.statusCode = exists ? 409 : 404;
        err.code = exists ? 'JOIN_REQUEST_ALREADY_PROCESSED' : 'JOIN_REQUEST_NOT_FOUND';
        throw err;
      }

      if (data.decision === 'APPROVED') {
        let clubMembership = await ClubMembership.findOne({
          clubId: req.club._id,
          userId: claimed.userId,
        }).session(session);

        if (clubMembership) {
          clubMembership.status = 'ACTIVE';
          clubMembership.suspendedAt = null;
          clubMembership.leftAt = null;
          clubMembership.leftReason = '';
          await clubMembership.save({ session });
        } else {
          const [createdMem] = await ClubMembership.create(
            [
              {
                campusId: req.club.campusId || null,
                clubId: req.club._id,
                userId: claimed.userId,
                status: 'ACTIVE',
                joinedAt: new Date(),
              },
            ],
            { session }
          );
          clubMembership = createdMem;
        }

        if (req.club.campusId && req.club.activeTermId) {
          await Membership.findOneAndUpdate(
            {
              campusId: req.club.campusId,
              clubId: req.club._id,
              userId: claimed.userId,
              academicTermId: req.club.activeTermId,
            },
            {
              $setOnInsert: {
                campusId: req.club.campusId,
                clubId: req.club._id,
                userId: claimed.userId,
                academicTermId: req.club.activeTermId,
                clubRole: 'GENERAL_MEMBER',
              },
              $set: { status: 'ACTIVE' },
            },
            { upsert: true, session }
          );
        }

        for (const posId of data.assignPositionIds || []) {
          await assignPositionAtomically({
            club: req.club,
            membershipId: clubMembership._id,
            userId: claimed.userId,
            positionId: posId,
            academicTermId: req.club.activeTermId || null,
            assignedById: req.user._id,
            conflictOnCapacity: true,
            session,
          });
        }
      }

      await AuditLog.create(
        [
          {
            campusId: req.club.campusId || null,
            clubId: req.club._id,
            actorId: req.user._id,
            action: `JOIN_REQUEST_${data.decision}`,
            targetType: 'ClubJoinRequest',
            targetId: claimed._id,
          },
        ],
        { session }
      );

      return claimed;
    });

    if (data.decision === 'APPROVED') {
      await Notification.create({
        campusId: req.club.campusId || null,
        userId: requestDoc.userId,
        type: 'JOIN_APPROVED',
        title: `Welcome to ${req.club.name}`,
        message: `Your request to join ${req.club.name} was approved.`,
        link: `/clubs/${req.club._id}`,
      });
    }

    return res.json({
      success: true,
      data: { joinRequest: requestDoc },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: { code: 'CONFLICT', message: 'Conflicting concurrent membership or assignment.' },
      });
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'JOIN_REVIEW_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function withdrawJoinRequest(req, res, next) {
  try {
    const { requestId, clubId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'JOIN_REQUEST_NOT_FOUND', message: 'Join request not found.' },
      });
    }

    const scopeQuery = {
      _id: requestId,
      ...(clubId && mongoose.Types.ObjectId.isValid(clubId) ? { clubId } : {}),
    };

    const existing = await ClubJoinRequest.findOne(scopeQuery).select('userId status clubId campusId');
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'JOIN_REQUEST_NOT_FOUND', message: 'Join request not found.' },
      });
    }

    if (existing.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_JOIN_REQUEST_WITHDRAW',
          message: 'You can only withdraw your own join requests.',
        },
      });
    }

    const now = new Date();
    const withdrawn = await ClubJoinRequest.findOneAndUpdate(
      {
        _id: existing._id,
        userId: req.user._id,
        status: 'PENDING',
      },
      {
        $set: {
          status: 'WITHDRAWN',
          withdrawnAt: now,
        },
      },
      { new: true }
    );

    if (!withdrawn) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'JOIN_REQUEST_ALREADY_PROCESSED',
          message: 'This join request has already been processed or withdrawn.',
        },
      });
    }

    await AuditLog.create({
      campusId: existing.campusId || null,
      clubId: existing.clubId,
      actorId: req.user._id,
      action: 'JOIN_REQUEST_WITHDRAWN',
      targetType: 'ClubJoinRequest',
      targetId: withdrawn._id,
    });

    return res.json({
      success: true,
      message: 'Join request withdrawn cleanly.',
      data: { joinRequest: withdrawn },
    });
  } catch (err) {
    next(err);
  }
}

export async function suspendMember(req, res, next) {
  try {
    const targetUserId = req.params.userId;
    if (
      req.club.workspaceOwnerId &&
      req.club.workspaceOwnerId.toString() === targetUserId &&
      !req.isCampusAdmin
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'CANNOT_SUSPEND_OWNER',
          message: 'Transfer workspace ownership before suspending the workspace owner.',
        },
      });
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    let clubMembership = await ClubMembership.findOne({
      clubId: req.club._id,
      userId: targetUserId,
    });

    if (!clubMembership) {
      const legacy = await Membership.findOne({ clubId: req.club._id, userId: targetUserId });
      if (!legacy) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBERSHIP_NOT_FOUND', message: 'Member not found in this organization.' },
        });
      }
      clubMembership = await ClubMembership.create({
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        userId: targetUserId,
        status: 'SUSPENDED',
        suspendedAt: new Date(),
        suspensionReason: reason,
        legacyRole: legacy.clubRole,
      });
    } else {
      clubMembership.status = 'SUSPENDED';
      clubMembership.suspendedAt = new Date();
      clubMembership.suspensionReason = reason;
      await clubMembership.save();
    }

    await Promise.all([
      Membership.updateMany(
        { clubId: req.club._id, userId: targetUserId, status: 'ACTIVE' },
        { $set: { status: 'REVOKED' } }
      ),
      ClubPositionAssignment.updateMany(
        { clubId: req.club._id, userId: targetUserId, status: 'ACTIVE' },
        { $set: { status: 'REVOKED', effectiveTo: new Date(), endedReason: reason || 'Member suspended' } }
      ),
    ]);

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'MEMBER_SUSPENDED',
      targetType: 'ClubMembership',
      targetId: clubMembership._id,
      metadata: { targetUserId, reason },
    });

    return res.json({
      success: true,
      data: { membership: clubMembership },
    });
  } catch (err) {
    next(err);
  }
}

export async function reinstateMember(req, res, next) {
  try {
    const clubMembership = await ClubMembership.findOneAndUpdate(
      { clubId: req.club._id, userId: req.params.userId },
      { $set: { status: 'ACTIVE', suspendedAt: null, suspensionReason: '' } },
      { new: true }
    );
    if (!clubMembership) {
      return res.status(404).json({
        success: false,
        error: { code: 'MEMBERSHIP_NOT_FOUND', message: 'Member record not found.' },
      });
    }
    return res.json({
      success: true,
      data: { membership: clubMembership },
    });
  } catch (err) {
    next(err);
  }
}

export async function transferWorkspaceOwnership(req, res, next) {
  try {
    const { newOwnerId } = transferOwnershipSchema.parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(newOwnerId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_NEW_OWNER', message: 'Target user ID must be a valid identifier.' },
      });
    }

    const isActualOwner = Boolean(
      req.club.workspaceOwnerId &&
        req.club.workspaceOwnerId.toString() === req.user._id.toString()
    );
    const isSameCampusAdmin = Boolean(req.isCampusAdmin && req.club.campusId);

    if (!isActualOwner && !isSameCampusAdmin) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'OWNER_ONLY',
          message: 'Only the current workspace owner or an authorized campus admin can transfer ownership.',
        },
      });
    }

    const [cm, lm] = await Promise.all([
      ClubMembership.findOne({ clubId: req.club._id, userId: newOwnerId, status: 'ACTIVE' }),
      Membership.findOne({ clubId: req.club._id, userId: newOwnerId, status: 'ACTIVE' }),
    ]);

    if (!cm && !lm) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'TARGET_NOT_ACTIVE_MEMBER',
          message: 'Ownership can only be transferred to an active organization member.',
        },
      });
    }

    const previousOwnerId = req.club.workspaceOwnerId;
    req.club.workspaceOwnerId = newOwnerId;
    await req.club.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'WORKSPACE_OWNERSHIP_TRANSFERRED',
      targetType: 'Club',
      targetId: req.club._id,
      metadata: {
        previousOwnerId: previousOwnerId ? previousOwnerId.toString() : null,
        newOwnerId: newOwnerId.toString(),
      },
    });

    return res.json({
      success: true,
      data: { club: req.club },
    });
  } catch (err) {
    next(err);
  }
}

export async function createClubTerm(req, res, next) {
  try {
    const data = createTermSchema.parse(req.body);
    const startDate = new Date(data.startDate);
    const endDate = new Date(data.endDate);

    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate >= endDate) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_DATE_RANGE',
          message: 'Academic term startDate must be a valid date preceding endDate.',
        },
      });
    }

    // Strict tenant invariant: club term writes ALWAYS scope exclusively to req.club._id, never clubId: null
    const clubScope = { campusId: req.club.campusId || null, clubId: req.club._id };
    const session = await mongoose.startSession();
    let createdTerm = null;

    try {
      await session.withTransaction(async () => {
        const duplicateName = await AcademicTerm.findOne({
          ...clubScope,
          name: data.name,
        }).session(session);
        if (duplicateName) {
          const err = new Error(`Academic term "${data.name}" already exists for this organization.`);
          err.statusCode = 409;
          err.code = 'DUPLICATE_ACADEMIC_TERM';
          throw err;
        }

        if (data.setActive) {
          // Only mark this club's own prior current term non-current; never touch sibling clubs or campus terms
          await AcademicTerm.updateMany(
            { clubId: req.club._id, isCurrent: true },
            { $set: { isCurrent: false } },
            { session }
          );
        }

        const [termDoc] = await AcademicTerm.create(
          [
            {
              campusId: req.club.campusId || null,
              clubId: req.club._id,
              name: data.name,
              startDate,
              endDate,
              isCurrent: Boolean(data.setActive),
            },
          ],
          { session }
        );
        createdTerm = termDoc;

        if (data.setActive) {
          await Club.updateOne(
            { _id: req.club._id },
            { $set: { activeTermId: termDoc._id } },
            { session }
          );
          req.club.activeTermId = termDoc._id;
        }

        await AuditLog.create(
          [
            {
              campusId: req.club.campusId || null,
              clubId: req.club._id,
              actorId: req.user._id,
              action: 'ACADEMIC_TERM_CREATED',
              targetType: 'AcademicTerm',
              targetId: termDoc._id,
              metadata: { name: termDoc.name, setActive: data.setActive },
            },
          ],
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    return res.status(201).json({
      success: true,
      data: { term: createdTerm, activeTermId: req.club.activeTermId },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'TERM_ERROR', message: err.message },
      });
    }
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'CONCURRENT_TERM_CONFLICT',
          message: 'A conflicting or duplicate active academic term already exists for this organization.',
        },
      });
    }
    next(err);
  }
}

