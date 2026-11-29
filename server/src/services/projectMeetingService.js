import mongoose from 'mongoose';
import {
  AcademicTerm,
  AuditLog,
  ClubDepartment,
  ClubMembership,
  ClubPosition,
  Decision,
  Meeting,
  MeetingParticipant,
  Membership,
  Notification,
  Project,
  ProjectMilestone,
  ProjectTask,
  User,
} from '../models/index.js';
import { enqueueEmail } from './emailService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

export const PROJECT_TRANSITIONS = Object.freeze({
  PLANNED: new Set(['ACTIVE', 'ON_HOLD', 'CANCELLED', 'ARCHIVED']),
  ACTIVE: new Set(['ON_HOLD', 'COMPLETED', 'CANCELLED', 'ARCHIVED']),
  ON_HOLD: new Set(['ACTIVE', 'COMPLETED', 'CANCELLED', 'ARCHIVED']),
  COMPLETED: new Set(['ARCHIVED']),
  CANCELLED: new Set(['PLANNED', 'ARCHIVED']),
  ARCHIVED: new Set([]),
});

export const MILESTONE_TRANSITIONS = Object.freeze({
  NOT_STARTED: new Set(['IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'CANCELLED']),
  IN_PROGRESS: new Set(['NOT_STARTED', 'BLOCKED', 'COMPLETED', 'CANCELLED']),
  BLOCKED: new Set(['IN_PROGRESS', 'NOT_STARTED', 'COMPLETED', 'CANCELLED']),
  COMPLETED: new Set(['IN_PROGRESS']),
  CANCELLED: new Set(['NOT_STARTED']),
});

export const MEETING_TRANSITIONS = Object.freeze({
  SCHEDULED: new Set(['IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
  IN_PROGRESS: new Set(['COMPLETED', 'CANCELLED']),
  COMPLETED: new Set([]),
  CANCELLED: new Set([]),
});

export function makeHttpError(statusCode, code, message, details = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

export function toIdStr(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
}

export function ensureValidId(id, code = 'INVALID_ID', message = 'Invalid identifier.') {
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw makeHttpError(400, code, message);
  }
}

export async function isActiveClubMemberOrAdvisor(
  club,
  userId,
  { allowAssignedFaculty = false, session = null } = {}
) {
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    return { valid: false, user: null, isFacultyAdvisor: false };
  }

  const user = await User.findOne({ _id: userId, isActive: true })
    .select('_id fullName email isEmailVerified campusRole campusId isActive')
    .session(session)
    .lean();
  if (!user) {
    return { valid: false, user: null, isFacultyAdvisor: false };
  }

  if (
    allowAssignedFaculty &&
    user.campusRole === 'FACULTY_COORDINATOR' &&
    club.facultyCoordinatorId &&
    toIdStr(club.facultyCoordinatorId) === toIdStr(user._id)
  ) {
    return { valid: true, user, isFacultyAdvisor: true };
  }

  const customMem = await ClubMembership.findOne({ clubId: club._id, userId: user._id })
    .select('status')
    .session(session)
    .lean();

  if (customMem) {
    return {
      valid: customMem.status === 'ACTIVE',
      user,
      isFacultyAdvisor: false,
    };
  }

  const legacyMem = await Membership.exists({
    clubId: club._id,
    userId: user._id,
    status: 'ACTIVE',
  }).session(session);

  return {
    valid: Boolean(legacyMem),
    user,
    isFacultyAdvisor: false,
  };
}

export async function validateClubTermRef(club, requestedTermId, { session = null } = {}) {
  const clubCampusId = club.campusId?._id || club.campusId || null;

  if (requestedTermId) {
    ensureValidId(requestedTermId, 'INVALID_ACADEMIC_TERM', 'Academic term ID is invalid.');
    const scopeOr = [{ clubId: club._id }];
    if (clubCampusId) {
      scopeOr.push({ campusId: clubCampusId, clubId: null });
    }
    const term = await AcademicTerm.findOne({
      _id: requestedTermId,
      $or: scopeOr,
    })
      .session(session)
      .lean();
    if (!term) {
      throw makeHttpError(
        404,
        'ACADEMIC_TERM_NOT_FOUND',
        'Academic term does not belong to this organization workspace.'
      );
    }
    return term;
  }

  if (club.activeTermId) {
    const scopeOr = [{ clubId: club._id }];
    if (clubCampusId) scopeOr.push({ campusId: clubCampusId, clubId: null });
    const term = await AcademicTerm.findOne({ _id: club.activeTermId, $or: scopeOr })
      .session(session)
      .lean();
    if (term) return term;
  }

  const currentClubTerm = await AcademicTerm.findOne({ clubId: club._id, isCurrent: true })
    .session(session)
    .lean();
  if (currentClubTerm) return currentClubTerm;

  if (clubCampusId) {
    const currentCampusTerm = await AcademicTerm.findOne({
      campusId: clubCampusId,
      clubId: null,
      isCurrent: true,
    })
      .session(session)
      .lean();
    if (currentCampusTerm) return currentCampusTerm;
  }

  throw makeHttpError(
    400,
    'NO_ACTIVE_ACADEMIC_TERM',
    'No active academic term is configured for this organization.'
  );
}

export async function validateClubDepartmentAndPosition(
  clubId,
  { departmentId = undefined, positionId = undefined, session = null } = {}
) {
  let verifiedPos = null;
  if (positionId !== undefined && positionId !== null && positionId !== '') {
    ensureValidId(positionId, 'INVALID_POSITION', 'Position ID is invalid.');
    verifiedPos = await ClubPosition.findOne({ _id: positionId, clubId, isActive: true })
      .select('_id departmentId name')
      .session(session)
      .lean();
    if (!verifiedPos) {
      throw makeHttpError(
        400,
        'INVALID_POSITION',
        'Assigned position does not exist, is inactive, or belongs to another organization.'
      );
    }
  }

  let verifiedDept = null;
  if (departmentId !== undefined && departmentId !== null && departmentId !== '') {
    ensureValidId(departmentId, 'INVALID_DEPARTMENT', 'Department ID is invalid.');
    verifiedDept = await ClubDepartment.findOne({ _id: departmentId, clubId, isActive: true })
      .select('_id name')
      .session(session)
      .lean();
    if (!verifiedDept) {
      throw makeHttpError(
        400,
        'INVALID_DEPARTMENT',
        'Selected department does not exist, is inactive, or belongs to another organization.'
      );
    }
    if (
      verifiedPos?.departmentId &&
      toIdStr(verifiedPos.departmentId) !== toIdStr(verifiedDept._id)
    ) {
      throw makeHttpError(
        400,
        'POSITION_DEPARTMENT_MISMATCH',
        'Selected position belongs to a different department.'
      );
    }
  }

  return {
    positionId: verifiedPos?._id || null,
    departmentId: verifiedDept?._id || null,
  };
}

/**
 * Safely dispatch notification + optional encrypted outbox email without exposing private minutes/decisions.
 */
export async function dispatchOperationalComms({
  club,
  user,
  notificationTitle,
  notificationMessage,
  notificationType,
  relativePath,
  dedupeKey,
  emailTemplate = null,
  itemTitle = '',
  scheduleDate = null,
}) {
  if (!user || !user._id) return;
  try {
    await Notification.findOneAndUpdate(
      { dedupeKey },
      {
        $setOnInsert: {
          campusId: club.campusId || null,
          userId: user._id,
          title: notificationTitle,
          message: notificationMessage,
          type: notificationType,
          link: relativePath,
          dedupeKey,
        },
      },
      { upsert: true, new: false }
    );
  } catch (err) {
    if (err?.code !== 11000) {
      console.error('[Package 7B Notification] Non-fatal dispatch error:', err?.message || err);
    }
  }

  if (emailTemplate && user.isEmailVerified === true && user.email) {
    try {
      await enqueueEmail({
        campusId: club.campusId || null,
        clubId: club._id,
        userId: user._id,
        recipient: user.email,
        template: emailTemplate,
        dedupeKey: `email:${dedupeKey}`,
        payload: {
          fullName: user.fullName || 'Member',
          clubName: club.name || 'ClubRelay Organization',
          itemTitle,
          relativePath,
          scheduleDate,
        },
      });
    } catch (err) {
      if (err?.code !== 11000) {
        console.error('[Package 7B EmailOutbox] Non-fatal enqueue error:', err?.message || err);
      }
    }
  }
}

/**
 * Compute completion progress and overdue indicators cleanly for a set of project IDs.
 */
export async function getProjectMetricsMap(clubId, projectIds = []) {
  if (!projectIds.length) return new Map();
  const objIds = projectIds.map((id) => new mongoose.Types.ObjectId(id));
  const now = new Date();

  const [milestoneAgg, taskAgg] = await Promise.all([
    ProjectMilestone.aggregate([
      { $match: { clubId: new mongoose.Types.ObjectId(clubId), projectId: { $in: objIds } } },
      {
        $group: {
          _id: '$projectId',
          total: { $sum: { $cond: [{ $ne: ['$status', 'CANCELLED'] }, 1, 0] } },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
          overdue: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $not: [{ $in: ['$status', ['COMPLETED', 'CANCELLED']] }] },
                    { $ne: ['$dueDate', null] },
                    { $lt: ['$dueDate', now] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
    ProjectTask.aggregate([
      { $match: { clubId: new mongoose.Types.ObjectId(clubId), projectId: { $in: objIds } } },
      {
        $group: {
          _id: '$projectId',
          total: { $sum: 1 },
          done: { $sum: { $cond: [{ $eq: ['$status', 'DONE'] }, 1, 0] } },
          open: { $sum: { $cond: [{ $ne: ['$status', 'DONE'] }, 1, 0] } },
          overdue: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$status', 'DONE'] },
                    { $ne: ['$dueDate', null] },
                    { $lt: ['$dueDate', now] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const mMap = new Map(milestoneAgg.map((m) => [toIdStr(m._id), m]));
  const tMap = new Map(taskAgg.map((t) => [toIdStr(t._id), t]));
  const result = new Map();

  for (const id of projectIds) {
    const key = toIdStr(id);
    const ms = mMap.get(key) || { total: 0, completed: 0, overdue: 0 };
    const ts = tMap.get(key) || { total: 0, done: 0, open: 0, overdue: 0 };
    const combinedTotal = ms.total + ts.total;
    const combinedDone = ms.completed + ts.done;
    const progressPercent =
      combinedTotal > 0 ? Math.round((combinedDone / combinedTotal) * 100) : 0;
    result.set(key, {
      milestonesTotal: ms.total,
      milestonesCompleted: ms.completed,
      overdueMilestones: ms.overdue,
      tasksTotal: ts.total,
      tasksDone: ts.done,
      tasksOpen: ts.open,
      overdueTasks: ts.overdue,
      progressPercent,
    });
  }

  return result;
}

export async function listClubProjects({ club, query = {} }) {
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 15, maxLimit: 100 });
  const filter = { clubId: club._id };

  if (query.status && query.status !== 'ALL') {
    filter.status = String(query.status).toUpperCase();
  } else if (!query.includeArchived) {
    // Default list includes archived only if explicitly filtered or ALL requested; keep ALL usable cleanly
  }

  if (query.priority && query.priority !== 'ALL') {
    filter.priority = String(query.priority).toUpperCase();
  }

  if (query.academicTermId && mongoose.Types.ObjectId.isValid(query.academicTermId)) {
    filter.academicTermId = query.academicTermId;
  }

  if (query.departmentId && mongoose.Types.ObjectId.isValid(query.departmentId)) {
    filter.departmentId = query.departmentId;
  }

  const search = String(query.search || '').trim();
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.title = new RegExp(escaped, 'i');
  }

  const [rows, total] = await Promise.all([
    Project.find(filter)
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('academicTermId', 'name isCurrent')
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Project.countDocuments(filter),
  ]);

  const metricsMap = await getProjectMetricsMap(
    club._id,
    rows.map((r) => r._id)
  );

  const projects = rows.map((p) => ({
    ...p,
    progress: metricsMap.get(toIdStr(p._id)) || {
      milestonesTotal: 0,
      milestonesCompleted: 0,
      overdueMilestones: 0,
      tasksTotal: 0,
      tasksDone: 0,
      tasksOpen: 0,
      overdueTasks: 0,
      progressPercent: 0,
    },
  }));

  return {
    projects,
    pagination: buildPaginationMeta({ page, limit, total }),
  };
}

export async function createClubProject({ club, actorUser, input }) {
  const term = await validateClubTermRef(club, input.academicTermId);
  const ownerId = input.ownerId || actorUser._id;

  const ownerCheck = await isActiveClubMemberOrAdvisor(club, ownerId, {
    allowAssignedFaculty: false,
  });
  if (!ownerCheck.valid) {
    throw makeHttpError(
      400,
      'INVALID_PROJECT_OWNER',
      'Project owner must be an active member of this organization.'
    );
  }

  const { departmentId, positionId } = await validateClubDepartmentAndPosition(club._id, {
    departmentId: input.departmentId,
    positionId: input.ownerPositionId,
  });

  if (input.startDate && input.targetDate && new Date(input.targetDate) < new Date(input.startDate)) {
    throw makeHttpError(
      422,
      'INVALID_DATE_RANGE',
      'Target completion date cannot precede project start date.'
    );
  }

  const project = await Project.create({
    campusId: club.campusId || null,
    clubId: club._id,
    academicTermId: term._id,
    departmentId,
    ownerId: ownerCheck.user._id,
    ownerPositionId: positionId,
    title: input.title,
    description: input.description || '',
    objectives: input.objectives || '',
    expectedOutcomes: input.expectedOutcomes || '',
    priority: input.priority || 'MEDIUM',
    status: input.status || 'PLANNED',
    startDate: input.startDate ? new Date(input.startDate) : null,
    targetDate: input.targetDate ? new Date(input.targetDate) : null,
    createdById: actorUser._id,
    updatedById: actorUser._id,
  });

  await AuditLog.create({
    campusId: club.campusId || null,
    clubId: club._id,
    actorId: actorUser._id,
    action: 'PROJECT_CREATED',
    targetType: 'Project',
    targetId: project._id,
    metadata: { title: project.title, status: project.status },
  });

  return Project.findById(project._id)
    .populate('ownerId', 'fullName email avatarUrl')
    .populate('ownerPositionId', 'name')
    .populate('departmentId', 'name color')
    .populate('academicTermId', 'name isCurrent')
    .lean();
}

export async function transitionProjectStatus({
  club,
  projectId,
  actorUser,
  targetStatus,
  forceCloseWithIncompleteMilestones = false,
  closureNotes = '',
}) {
  ensureValidId(projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
  const project = await Project.findOne({ _id: projectId, clubId: club._id });
  if (!project) {
    throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Project not found in this organization.');
  }

  if (targetStatus === project.status) {
    return project;
  }

  const allowed = PROJECT_TRANSITIONS[project.status];
  if (!allowed || !allowed.has(targetStatus)) {
    throw makeHttpError(
      409,
      'INVALID_PROJECT_TRANSITION',
      `Invalid project state transition from '${project.status}' to '${targetStatus}'.`
    );
  }

  if (targetStatus === 'COMPLETED') {
    const incompleteMilestones = await ProjectMilestone.find({
      clubId: club._id,
      projectId: project._id,
      status: { $nin: ['COMPLETED', 'CANCELLED'] },
    })
      .select('_id title status dueDate')
      .lean();

    if (incompleteMilestones.length > 0 && !forceCloseWithIncompleteMilestones) {
      throw makeHttpError(
        409,
        'INCOMPLETE_PROJECT_MILESTONES',
        `Project has ${incompleteMilestones.length} unfinished milestone(s). Complete them or perform an explicit documented closure.`,
        { incompleteMilestones }
      );
    }

    project.actualCompletedAt = new Date();
    if (closureNotes) project.closureNotes = String(closureNotes).trim().slice(0, 1000);
  }

  let openTaskCount = 0;
  if (targetStatus === 'ARCHIVED') {
    openTaskCount = await ProjectTask.countDocuments({
      clubId: club._id,
      projectId: project._id,
      status: { $ne: 'DONE' },
    });
    project.archivedAt = new Date();
  }

  const previousStatus = project.status;
  project.status = targetStatus;
  project.updatedById = actorUser._id;
  await project.save();

  await AuditLog.create({
    campusId: club.campusId || null,
    clubId: club._id,
    actorId: actorUser._id,
    action:
      targetStatus === 'ARCHIVED'
        ? 'PROJECT_ARCHIVED'
        : targetStatus === 'COMPLETED'
        ? 'PROJECT_COMPLETED'
        : 'PROJECT_STATUS_CHANGED',
    targetType: 'Project',
    targetId: project._id,
    metadata: {
      previousStatus,
      newStatus: targetStatus,
      openTaskCount,
      forceCloseWithIncompleteMilestones: Boolean(forceCloseWithIncompleteMilestones),
    },
  });

  return project;
}

/**
 * Resolve caller visibility for meetings (private meetings/minutes are strictly restricted to
 * organizers, participants, and meeting editors — NEVER leaked to unauthorized club members or outsiders).
 */
export async function resolveMeetingVisibility(access, meeting, participantSet = null) {
  if (!meeting) return false;
  if (meeting.visibility !== 'PRIVATE') {
    return access.allowed && access.capabilities.has('meetings.view');
  }

  // Private meetings block read-only oversight (campus admins & unassigned users)
  if (!access.allowed || access.isCampusAdmin) {
    return false;
  }

  const userIdStr = toIdStr(access.clubMembership?.userId || access.userId);
  if (toIdStr(meeting.organizerId) === userIdStr) return true;
  if (!access.isAssignedFaculty && access.capabilities.has('meetings.edit')) return true;
  if (!access.isAssignedFaculty && access.capabilities.has('meetings.manage_attendance')) return true;

  if (participantSet) {
    return participantSet.has(userIdStr);
  }

  const isParticipant = await MeetingParticipant.exists({
    meetingId: meeting._id,
    clubId: meeting.clubId,
    userId: access.userId,
  });
  return Boolean(isParticipant);
}

/**
 * Create a ProjectTask or Meeting follow-up task with idempotency protection and active member/position validation.
 */
export async function createOperationalTask({ club, actorUser, input }) {
  if (input.idempotencyKey) {
    const existing = await ProjectTask.findOne({
      clubId: club._id,
      idempotencyKey: input.idempotencyKey,
    })
      .populate('assigneeId', 'fullName email avatarUrl')
      .populate('positionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('projectId', 'title status')
      .populate('sourceMeetingId', 'title scheduledStart status')
      .populate('linkedDecisionId', 'title outcome')
      .lean();
    if (existing) {
      return { task: existing, deduplicated: true };
    }
  }

  let term = null;
  let projectDoc = null;
  let meetingDoc = null;
  let milestoneDoc = null;
  let decisionDoc = null;

  if (input.projectId) {
    ensureValidId(input.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    projectDoc = await Project.findOne({ _id: input.projectId, clubId: club._id }).lean();
    if (!projectDoc) {
      throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Linked project not found in this club.');
    }
    term = await AcademicTerm.findById(projectDoc.academicTermId).lean();
  }

  if (input.sourceMeetingId) {
    ensureValidId(input.sourceMeetingId, 'MEETING_NOT_FOUND', 'Meeting ID is invalid.');
    meetingDoc = await Meeting.findOne({ _id: input.sourceMeetingId, clubId: club._id }).lean();
    if (!meetingDoc) {
      throw makeHttpError(404, 'MEETING_NOT_FOUND', 'Source meeting not found in this club.');
    }
    if (!term) {
      term = await AcademicTerm.findById(meetingDoc.academicTermId).lean();
    }
  }

  if (input.milestoneId) {
    ensureValidId(input.milestoneId, 'MILESTONE_NOT_FOUND', 'Milestone ID is invalid.');
    milestoneDoc = await ProjectMilestone.findOne({
      _id: input.milestoneId,
      clubId: club._id,
      ...(projectDoc ? { projectId: projectDoc._id } : {}),
    }).lean();
    if (!milestoneDoc) {
      throw makeHttpError(
        400,
        'MILESTONE_MISMATCH',
        'Milestone does not belong to the specified club or project.'
      );
    }
    if (!projectDoc) {
      projectDoc = await Project.findOne({ _id: milestoneDoc.projectId, clubId: club._id }).lean();
      if (projectDoc && !term) {
        term = await AcademicTerm.findById(projectDoc.academicTermId).lean();
      }
    }
  }

  if (input.linkedDecisionId) {
    ensureValidId(input.linkedDecisionId, 'DECISION_NOT_FOUND', 'Decision ID is invalid.');
    decisionDoc = await Decision.findOne({
      _id: input.linkedDecisionId,
      clubId: club._id,
    }).lean();
    if (!decisionDoc) {
      throw makeHttpError(
        404,
        'DECISION_NOT_FOUND',
        'Linked decision does not belong to this organization.'
      );
    }
  }

  if (!term) {
    term = await validateClubTermRef(club, input.academicTermId);
  }

  let assignedUser = null;
  if (input.assigneeId) {
    const memberCheck = await isActiveClubMemberOrAdvisor(club, input.assigneeId, {
      allowAssignedFaculty: false,
    });
    if (!memberCheck.valid) {
      throw makeHttpError(
        400,
        'INVALID_TASK_ASSIGNEE',
        'Assignee must be an active member of this organization.'
      );
    }
    assignedUser = memberCheck.user;
  }

  const { positionId, departmentId } = await validateClubDepartmentAndPosition(club._id, {
    departmentId: input.departmentId ?? projectDoc?.departmentId ?? null,
    positionId: input.positionId,
  });

  const now = new Date();
  const initialStatus = input.status || 'TODO';

  let createdTask;
  try {
    createdTask = await ProjectTask.create({
      campusId: club.campusId || null,
      clubId: club._id,
      academicTermId: term._id,
      projectId: projectDoc?._id || null,
      milestoneId: milestoneDoc?._id || null,
      sourceMeetingId: meetingDoc?._id || null,
      linkedDecisionId: decisionDoc?._id || null,
      assigneeId: assignedUser?._id || null,
      positionId,
      departmentId,
      title: input.title,
      description: input.description || '',
      priority: input.priority || 'MEDIUM',
      status: initialStatus,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      completedAt: initialStatus === 'DONE' ? now : null,
      completedById: initialStatus === 'DONE' ? actorUser._id : null,
      createdById: actorUser._id,
      updatedById: actorUser._id,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      assignmentHistory: assignedUser
        ? [
            {
              previousAssigneeId: null,
              newAssigneeId: assignedUser._id,
              changedById: actorUser._id,
              reason: meetingDoc ? 'Assigned from meeting follow-up action' : 'Initial project task assignment',
              changedAt: now,
            },
          ]
        : [],
    });
  } catch (err) {
    if (err?.code === 11000 && input.idempotencyKey) {
      const existing = await ProjectTask.findOne({
        clubId: club._id,
        idempotencyKey: input.idempotencyKey,
      })
        .populate('assigneeId', 'fullName email avatarUrl')
        .populate('positionId', 'name isActive')
        .populate('departmentId', 'name color')
        .populate('projectId', 'title status')
        .populate('sourceMeetingId', 'title scheduledStart status')
        .populate('linkedDecisionId', 'title outcome')
        .lean();
      if (existing) return { task: existing, deduplicated: true };
    }
    throw err;
  }

  await AuditLog.create({
    campusId: club.campusId || null,
    clubId: club._id,
    actorId: actorUser._id,
    action: meetingDoc ? 'MEETING_ACTION_CREATED' : 'PROJECT_TASK_CREATED',
    targetType: 'ProjectTask',
    targetId: createdTask._id,
    metadata: {
      title: createdTask.title,
      projectId: toIdStr(projectDoc?._id),
      sourceMeetingId: toIdStr(meetingDoc?._id),
      assigneeId: toIdStr(assignedUser?._id),
    },
  });

  if (assignedUser && toIdStr(assignedUser._id) !== toIdStr(actorUser._id)) {
    const targetPath = projectDoc
      ? `/clubs/${club._id}/projects/${projectDoc._id}`
      : meetingDoc
      ? `/clubs/${club._id}/meetings/${meetingDoc._id}`
      : '/my-work';
    await dispatchOperationalComms({
      club,
      user: assignedUser,
      notificationTitle: meetingDoc ? 'Follow-up Action Assigned' : 'Project Task Assigned',
      notificationMessage: meetingDoc
        ? `You were assigned "${createdTask.title}" from a club meeting.`
        : `You were assigned project task "${createdTask.title}".`,
      notificationType: 'TASK',
      relativePath: targetPath,
      dedupeKey: `proj_task_assign:${createdTask._id}:${toIdStr(assignedUser._id)}`,
      emailTemplate: meetingDoc ? 'MEETING_ACTION_ASSIGNED' : 'PROJECT_TASK_ASSIGNED',
      itemTitle: createdTask.title,
      scheduleDate: createdTask.dueDate,
    });
  }

  const populated = await ProjectTask.findById(createdTask._id)
    .populate('assigneeId', 'fullName email avatarUrl')
    .populate('positionId', 'name isActive')
    .populate('departmentId', 'name color')
    .populate('projectId', 'title status')
    .populate('sourceMeetingId', 'title scheduledStart status')
    .populate('linkedDecisionId', 'title outcome')
    .lean();

  return { task: populated, deduplicated: false };
}

/**
 * Compute club-level operational summary for ClubDashboard without exposing private minutes/decisions.
 */
export async function getClubOperationsSummary({ club, access, user }) {
  const now = new Date();
  const [activeProjects, overdueMilestones, openProjectTasks, rawUpcomingMeetings, rawFinalizedMeetings] =
    await Promise.all([
      Project.find({
        clubId: club._id,
        status: { $in: ['PLANNED', 'ACTIVE', 'ON_HOLD'] },
      })
        .populate('ownerId', 'fullName avatarUrl')
        .sort({ targetDate: 1, updatedAt: -1 })
        .limit(5)
        .lean(),
      ProjectMilestone.find({
        clubId: club._id,
        status: { $nin: ['COMPLETED', 'CANCELLED'] },
        dueDate: { $lt: now },
      })
        .populate('projectId', 'title status')
        .sort({ dueDate: 1 })
        .limit(5)
        .lean(),
      ProjectTask.find({
        clubId: club._id,
        status: { $ne: 'DONE' },
      })
        .populate('assigneeId', 'fullName')
        .populate('projectId', 'title')
        .populate('sourceMeetingId', 'title visibility organizerId')
        .sort({ dueDate: 1, createdAt: -1 })
        .limit(10)
        .lean(),
      Meeting.find({
        clubId: club._id,
        status: { $in: ['SCHEDULED', 'IN_PROGRESS'] },
        scheduledEnd: { $gte: now },
      })
        .populate('organizerId', 'fullName')
        .populate('projectId', 'title')
        .sort({ scheduledStart: 1 })
        .limit(10)
        .lean(),
      Meeting.find({
        clubId: club._id,
        minutesStatus: 'FINALIZED',
      })
        .populate('organizerId', 'fullName')
        .populate('projectId', 'title')
        .sort({ minutesFinalizedAt: -1 })
        .limit(10)
        .lean(),
    ]);

  const userParticipations = await MeetingParticipant.find({
    clubId: club._id,
    userId: user._id,
  })
    .select('meetingId')
    .lean();
  const participantMeetingIds = new Set(userParticipations.map((p) => toIdStr(p.meetingId)));
  const accessWithUser = { ...access, userId: user._id };

  const visibleUpcoming = [];
  for (const m of rawUpcomingMeetings) {
    if (await resolveMeetingVisibility(accessWithUser, m, participantMeetingIds.has(toIdStr(m._id)) ? new Set([toIdStr(user._id)]) : null)) {
      visibleUpcoming.push(m);
    }
    if (visibleUpcoming.length >= 5) break;
  }

  const visibleFinalized = [];
  for (const m of rawFinalizedMeetings) {
    if (await resolveMeetingVisibility(accessWithUser, m, participantMeetingIds.has(toIdStr(m._id)) ? new Set([toIdStr(user._id)]) : null)) {
      visibleFinalized.push(m);
    }
    if (visibleFinalized.length >= 5) break;
  }

  const visibleOpenActions = [];
  for (const t of openProjectTasks) {
    if (t.sourceMeetingId && t.sourceMeetingId.visibility === 'PRIVATE') {
      const ok = await resolveMeetingVisibility(
        accessWithUser,
        t.sourceMeetingId,
        participantMeetingIds.has(toIdStr(t.sourceMeetingId._id)) ? new Set([toIdStr(user._id)]) : null
      );
      if (!ok) continue;
    }
    visibleOpenActions.push(t);
    if (visibleOpenActions.length >= 5) break;
  }

  return {
    activeProjects,
    overdueMilestones,
    upcomingMeetings: visibleUpcoming,
    recentlyFinalizedMeetings: visibleFinalized,
    openFollowUpActions: visibleOpenActions,
  };
}
