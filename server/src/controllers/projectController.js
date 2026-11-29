import mongoose from 'mongoose';
import { z } from 'zod';
import {
  AuditLog,
  Decision,
  Event,
  Meeting,
  Project,
  ProjectMilestone,
  ProjectTask,
} from '../models/index.js';
import { PROJECT_STATUS_VALUES } from '../models/Project.js';
import { MILESTONE_STATUS_VALUES } from '../models/ProjectMilestone.js';
import {
  createClubProject,
  createOperationalTask,
  ensureValidId,
  getClubOperationsSummary,
  getProjectMetricsMap,
  isActiveClubMemberOrAdvisor,
  listClubProjects,
  makeHttpError,
  MILESTONE_TRANSITIONS,
  resolveMeetingVisibility,
  toIdStr,
  transitionProjectStatus,
  validateClubDepartmentAndPosition,
  validateClubTermRef,
} from '../services/projectMeetingService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';

const createProjectSchema = z
  .object({
    title: z.string().trim().min(3).max(140),
    description: z.string().max(4000).optional(),
    objectives: z.string().max(2000).optional(),
    expectedOutcomes: z.string().max(2000).optional(),
    academicTermId: z.string().optional(),
    departmentId: z.string().nullable().optional(),
    ownerId: z.string().optional(),
    ownerPositionId: z.string().nullable().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    status: z.enum(['PLANNED', 'ACTIVE', 'ON_HOLD']).optional(),
    startDate: z.string().nullable().optional(),
    targetDate: z.string().nullable().optional(),
  })
  .strict();

const updateProjectSchema = z
  .object({
    title: z.string().trim().min(3).max(140).optional(),
    description: z.string().max(4000).optional(),
    objectives: z.string().max(2000).optional(),
    expectedOutcomes: z.string().max(2000).optional(),
    academicTermId: z.string().optional(),
    departmentId: z.string().nullable().optional(),
    ownerId: z.string().optional(),
    ownerPositionId: z.string().nullable().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    startDate: z.string().nullable().optional(),
    targetDate: z.string().nullable().optional(),
  })
  .strict();

const statusTransitionSchema = z
  .object({
    status: z.enum(PROJECT_STATUS_VALUES),
    forceCloseWithIncompleteMilestones: z.boolean().optional(),
    closureNotes: z.string().max(1000).optional(),
  })
  .strict();

const milestoneCreateSchema = z
  .object({
    title: z.string().trim().min(2).max(140),
    description: z.string().max(2000).optional(),
    plannedStartDate: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    status: z.enum(MILESTONE_STATUS_VALUES).optional(),
    ownerId: z.string().nullable().optional(),
    ownerPositionId: z.string().nullable().optional(),
    sortOrder: z.number().int().min(0).max(500).optional(),
    dependsOnMilestoneIds: z.array(z.string()).max(20).optional(),
  })
  .strict();

const milestoneUpdateSchema = milestoneCreateSchema.partial();

const projectTaskCreateSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().max(3000).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    status: z.enum(['TODO', 'IN_PROGRESS', 'REVIEW', 'BLOCKED', 'DONE']).optional(),
    dueDate: z.string().nullable().optional(),
    projectId: z.string().nullable().optional(),
    milestoneId: z.string().nullable().optional(),
    sourceMeetingId: z.string().nullable().optional(),
    linkedDecisionId: z.string().nullable().optional(),
    assigneeId: z.string().nullable().optional(),
    positionId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  })
  .strict();

const projectTaskUpdateSchema = z
  .object({
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().max(3000).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    status: z.enum(['TODO', 'IN_PROGRESS', 'REVIEW', 'BLOCKED', 'DONE']).optional(),
    dueDate: z.string().nullable().optional(),
    milestoneId: z.string().nullable().optional(),
    linkedDecisionId: z.string().nullable().optional(),
    assigneeId: z.string().nullable().optional(),
    positionId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    reassignmentReason: z.string().max(300).optional(),
  })
  .strict();

export async function listProjects(req, res, next) {
  try {
    const result = await listClubProjects({ club: req.club, query: req.query });
    return res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function createProject(req, res, next) {
  try {
    const parsed = createProjectSchema.parse(req.body);
    const project = await createClubProject({
      club: req.club,
      actorUser: req.user,
      input: parsed,
    });
    return res.status(201).json({ success: true, data: { project } });
  } catch (err) {
    next(err);
  }
}

export async function getProjectDetail(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    const project = await Project.findOne({ _id: req.params.projectId, clubId: req.club._id })
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('academicTermId', 'name isCurrent')
      .lean();

    if (!project) {
      return res.status(404).json({
        success: false,
        error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found in this organization.' },
      });
    }

    const [milestones, tasks, linkedEvents, rawMeetings, linkedDecisions, metricsMap] =
      await Promise.all([
        ProjectMilestone.find({ clubId: req.club._id, projectId: project._id })
          .populate('ownerId', 'fullName email avatarUrl')
          .populate('ownerPositionId', 'name isActive')
          .populate('completedById', 'fullName')
          .sort({ sortOrder: 1, dueDate: 1, _id: 1 })
          .lean(),
        ProjectTask.find({ clubId: req.club._id, projectId: project._id })
          .populate('assigneeId', 'fullName email avatarUrl')
          .populate('positionId', 'name isActive')
          .populate('departmentId', 'name color')
          .populate('sourceMeetingId', 'title scheduledStart status visibility organizerId')
          .populate('linkedDecisionId', 'title outcome')
          .sort({ dueDate: 1, priority: -1, _id: -1 })
          .lean(),
        Event.find({ clubId: req.club._id, projectId: project._id })
          .select('title eventType status startDate endDate venueName leadOrganizerId')
          .populate('leadOrganizerId', 'fullName')
          .sort({ startDate: 1 })
          .lean(),
        Meeting.find({ clubId: req.club._id, projectId: project._id })
          .populate('organizerId', 'fullName avatarUrl')
          .sort({ scheduledStart: -1 })
          .limit(20)
          .lean(),
        Decision.find({ clubId: req.club._id, projectId: project._id })
          .populate('recordedById', 'fullName')
          .populate('meetingId', 'title scheduledStart status visibility organizerId')
          .sort({ meetingDate: -1 })
          .limit(20)
          .lean(),
        getProjectMetricsMap(req.club._id, [project._id]),
      ]);

    const accessWithUser = { ...req.clubAccess, userId: req.user._id };
    const linkedMeetings = [];
    for (const mtg of rawMeetings) {
      if (await resolveMeetingVisibility(accessWithUser, mtg)) {
        linkedMeetings.push(mtg);
      }
    }

    const visibleTasks = [];
    for (const t of tasks) {
      if (t.sourceMeetingId?.visibility === 'PRIVATE') {
        const ok = await resolveMeetingVisibility(accessWithUser, t.sourceMeetingId);
        if (!ok) continue;
      }
      visibleTasks.push(t);
    }

    const visibleDecisions = [];
    for (const d of linkedDecisions) {
      if (d.meetingId?.visibility === 'PRIVATE') {
        const ok = await resolveMeetingVisibility(accessWithUser, d.meetingId);
        if (!ok) continue;
      }
      visibleDecisions.push(d);
    }

    return res.json({
      success: true,
      data: {
        project: {
          ...project,
          progress: metricsMap.get(toIdStr(project._id)),
        },
        milestones,
        tasks: visibleTasks,
        linkedEvents,
        linkedMeetings,
        linkedDecisions: visibleDecisions,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateProject(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    const data = updateProjectSchema.parse(req.body);

    const project = await Project.findOne({ _id: req.params.projectId, clubId: req.club._id });
    if (!project) {
      return res.status(404).json({
        success: false,
        error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found in this organization.' },
      });
    }

    if (project.status === 'ARCHIVED') {
      throw makeHttpError(409, 'PROJECT_ARCHIVED', 'Archived projects cannot be edited.');
    }

    if (data.academicTermId) {
      const term = await validateClubTermRef(req.club, data.academicTermId);
      project.academicTermId = term._id;
    }

    if (data.ownerId !== undefined) {
      const ownerCheck = await isActiveClubMemberOrAdvisor(req.club, data.ownerId, {
        allowAssignedFaculty: false,
      });
      if (!ownerCheck.valid) {
        throw makeHttpError(
          400,
          'INVALID_PROJECT_OWNER',
          'Project owner must be an active member of this organization.'
        );
      }
      project.ownerId = ownerCheck.user._id;
    }

    if (data.departmentId !== undefined || data.ownerPositionId !== undefined) {
      const nextDeptId =
        data.departmentId === undefined ? project.departmentId : data.departmentId;
      const nextPosId =
        data.ownerPositionId === undefined ? project.ownerPositionId : data.ownerPositionId;
      const validated = await validateClubDepartmentAndPosition(req.club._id, {
        departmentId: nextDeptId,
        positionId: nextPosId,
      });
      if (data.departmentId !== undefined) project.departmentId = validated.departmentId;
      if (data.ownerPositionId !== undefined) project.ownerPositionId = validated.positionId;
    }

    const nextStart =
      data.startDate !== undefined
        ? data.startDate
          ? new Date(data.startDate)
          : null
        : project.startDate;
    const nextTarget =
      data.targetDate !== undefined
        ? data.targetDate
          ? new Date(data.targetDate)
          : null
        : project.targetDate;
    if (nextStart && nextTarget && nextTarget < nextStart) {
      throw makeHttpError(422, 'INVALID_DATE_RANGE', 'Target date cannot precede project start date.');
    }

    if (data.title !== undefined) project.title = data.title;
    if (data.description !== undefined) project.description = data.description;
    if (data.objectives !== undefined) project.objectives = data.objectives;
    if (data.expectedOutcomes !== undefined) project.expectedOutcomes = data.expectedOutcomes;
    if (data.priority !== undefined) project.priority = data.priority;
    if (data.startDate !== undefined) project.startDate = nextStart;
    if (data.targetDate !== undefined) project.targetDate = nextTarget;
    project.updatedById = req.user._id;

    await project.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'PROJECT_UPDATED',
      targetType: 'Project',
      targetId: project._id,
      metadata: { title: project.title, status: project.status },
    });

    const populated = await Project.findById(project._id)
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('academicTermId', 'name isCurrent')
      .lean();

    return res.json({ success: true, data: { project: populated } });
  } catch (err) {
    next(err);
  }
}

export async function changeProjectStatus(req, res, next) {
  try {
    const data = statusTransitionSchema.parse(req.body);
    const project = await transitionProjectStatus({
      club: req.club,
      projectId: req.params.projectId,
      actorUser: req.user,
      targetStatus: data.status,
      forceCloseWithIncompleteMilestones: data.forceCloseWithIncompleteMilestones,
      closureNotes: data.closureNotes,
    });

    const populated = await Project.findById(project._id)
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('academicTermId', 'name isCurrent')
      .lean();

    return res.json({ success: true, data: { project: populated } });
  } catch (err) {
    next(err);
  }
}

export async function createMilestone(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    const data = milestoneCreateSchema.parse(req.body);

    const project = await Project.findOne({ _id: req.params.projectId, clubId: req.club._id }).lean();
    if (!project) {
      throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Project not found in this organization.');
    }
    if (project.status === 'ARCHIVED') {
      throw makeHttpError(409, 'PROJECT_ARCHIVED', 'Cannot add milestones to an archived project.');
    }

    let ownerId = null;
    if (data.ownerId) {
      const check = await isActiveClubMemberOrAdvisor(req.club, data.ownerId);
      if (!check.valid) {
        throw makeHttpError(
          400,
          'INVALID_MILESTONE_OWNER',
          'Milestone owner must be an active member of this organization.'
        );
      }
      ownerId = check.user._id;
    }

    const { positionId: ownerPositionId } = await validateClubDepartmentAndPosition(req.club._id, {
      positionId: data.ownerPositionId,
    });

    let dependsOnMilestoneIds = [];
    if (Array.isArray(data.dependsOnMilestoneIds) && data.dependsOnMilestoneIds.length > 0) {
      const validIds = data.dependsOnMilestoneIds.filter((id) =>
        mongoose.Types.ObjectId.isValid(id)
      );
      if (validIds.length !== data.dependsOnMilestoneIds.length) {
        throw makeHttpError(400, 'INVALID_DEPENDENCY', 'Dependency milestone ID is invalid.');
      }
      const found = await ProjectMilestone.find({
        _id: { $in: validIds },
        clubId: req.club._id,
        projectId: project._id,
      })
        .select('_id')
        .lean();
      if (found.length !== validIds.length) {
        throw makeHttpError(
          400,
          'INVALID_DEPENDENCY',
          'Milestone dependencies must belong to the same project.'
        );
      }
      dependsOnMilestoneIds = found.map((f) => f._id);
    }

    const now = new Date();
    const initialStatus = data.status || 'NOT_STARTED';
    const milestone = await ProjectMilestone.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      projectId: project._id,
      title: data.title,
      description: data.description || '',
      plannedStartDate: data.plannedStartDate ? new Date(data.plannedStartDate) : null,
      dueDate: data.dueDate ? new Date(data.dueDate) : null,
      status: initialStatus,
      ownerId,
      ownerPositionId,
      sortOrder: data.sortOrder ?? 0,
      dependsOnMilestoneIds,
      completedAt: initialStatus === 'COMPLETED' ? now : null,
      completedById: initialStatus === 'COMPLETED' ? req.user._id : null,
      createdById: req.user._id,
    });

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'PROJECT_MILESTONE_CREATED',
      targetType: 'ProjectMilestone',
      targetId: milestone._id,
      metadata: { projectId: project._id.toString(), title: milestone.title },
    });

    const populated = await ProjectMilestone.findById(milestone._id)
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('completedById', 'fullName')
      .lean();

    return res.status(201).json({ success: true, data: { milestone: populated } });
  } catch (err) {
    next(err);
  }
}

export async function updateMilestone(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    ensureValidId(req.params.milestoneId, 'MILESTONE_NOT_FOUND', 'Milestone ID is invalid.');
    const data = milestoneUpdateSchema.parse(req.body);

    const milestone = await ProjectMilestone.findOne({
      _id: req.params.milestoneId,
      projectId: req.params.projectId,
      clubId: req.club._id,
    });
    if (!milestone) {
      return res.status(404).json({
        success: false,
        error: { code: 'MILESTONE_NOT_FOUND', message: 'Milestone not found on this project.' },
      });
    }

    if (data.status !== undefined && data.status !== milestone.status) {
      const allowed = MILESTONE_TRANSITIONS[milestone.status];
      if (!allowed || !allowed.has(data.status)) {
        throw makeHttpError(
          409,
          'INVALID_MILESTONE_TRANSITION',
          `Invalid milestone status transition from '${milestone.status}' to '${data.status}'.`
        );
      }
      if (data.status === 'COMPLETED') {
        if (milestone.dependsOnMilestoneIds?.length > 0) {
          const incompleteDeps = await ProjectMilestone.countDocuments({
            _id: { $in: milestone.dependsOnMilestoneIds },
            clubId: req.club._id,
            status: { $ne: 'COMPLETED' },
          });
          if (incompleteDeps > 0) {
            throw makeHttpError(
              409,
              'MILESTONE_DEPENDENCY_INCOMPLETE',
              'Cannot complete milestone while prerequisite milestones remain incomplete.'
            );
          }
        }
        milestone.completedAt = new Date();
        milestone.completedById = req.user._id;
      } else {
        milestone.completedAt = null;
        milestone.completedById = null;
      }
      milestone.status = data.status;
    }

    if (data.ownerId !== undefined) {
      if (data.ownerId === null) {
        milestone.ownerId = null;
      } else {
        const check = await isActiveClubMemberOrAdvisor(req.club, data.ownerId);
        if (!check.valid) {
          throw makeHttpError(
            400,
            'INVALID_MILESTONE_OWNER',
            'Milestone owner must be an active club member.'
          );
        }
        milestone.ownerId = check.user._id;
      }
    }

    if (data.ownerPositionId !== undefined) {
      const { positionId } = await validateClubDepartmentAndPosition(req.club._id, {
        positionId: data.ownerPositionId,
      });
      milestone.ownerPositionId = positionId;
    }

    if (data.title !== undefined) milestone.title = data.title;
    if (data.description !== undefined) milestone.description = data.description;
    if (data.plannedStartDate !== undefined) {
      milestone.plannedStartDate = data.plannedStartDate ? new Date(data.plannedStartDate) : null;
    }
    if (data.dueDate !== undefined) {
      milestone.dueDate = data.dueDate ? new Date(data.dueDate) : null;
    }
    if (data.sortOrder !== undefined) milestone.sortOrder = data.sortOrder;

    await milestone.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action:
        milestone.status === 'COMPLETED'
          ? 'PROJECT_MILESTONE_COMPLETED'
          : 'PROJECT_MILESTONE_UPDATED',
      targetType: 'ProjectMilestone',
      targetId: milestone._id,
      metadata: { projectId: req.params.projectId, status: milestone.status },
    });

    const populated = await ProjectMilestone.findById(milestone._id)
      .populate('ownerId', 'fullName email avatarUrl')
      .populate('ownerPositionId', 'name isActive')
      .populate('completedById', 'fullName')
      .lean();

    return res.json({ success: true, data: { milestone: populated } });
  } catch (err) {
    next(err);
  }
}

export async function linkEventToProject(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    ensureValidId(req.params.eventId, 'EVENT_NOT_FOUND', 'Event ID is invalid.');

    const [project, event] = await Promise.all([
      Project.findOne({ _id: req.params.projectId, clubId: req.club._id }).lean(),
      Event.findOne({ _id: req.params.eventId, clubId: req.club._id }),
    ]);

    if (!project) {
      throw makeHttpError(404, 'PROJECT_NOT_FOUND', 'Project not found in this organization.');
    }
    if (!event) {
      throw makeHttpError(404, 'EVENT_NOT_FOUND', 'Event not found in this organization.');
    }
    if (project.status === 'ARCHIVED') {
      throw makeHttpError(409, 'PROJECT_ARCHIVED', 'Cannot link events to an archived project.');
    }

    event.projectId = project._id;
    await event.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'PROJECT_EVENT_LINKED',
      targetType: 'Event',
      targetId: event._id,
      metadata: { projectId: project._id.toString() },
    });

    return res.json({ success: true, data: { event } });
  } catch (err) {
    next(err);
  }
}

export async function unlinkEventFromProject(req, res, next) {
  try {
    ensureValidId(req.params.projectId, 'PROJECT_NOT_FOUND', 'Project ID is invalid.');
    ensureValidId(req.params.eventId, 'EVENT_NOT_FOUND', 'Event ID is invalid.');

    const event = await Event.findOne({
      _id: req.params.eventId,
      clubId: req.club._id,
      projectId: req.params.projectId,
    });
    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_LINK_NOT_FOUND', message: 'Linked event not found on this project.' },
      });
    }

    event.projectId = null;
    await event.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'PROJECT_EVENT_UNLINKED',
      targetType: 'Event',
      targetId: event._id,
      metadata: { projectId: req.params.projectId },
    });

    return res.json({ success: true, data: { event } });
  } catch (err) {
    next(err);
  }
}

export async function listProjectTasks(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const filter = { clubId: req.club._id };

    if (req.query.projectId && mongoose.Types.ObjectId.isValid(req.query.projectId)) {
      filter.projectId = req.query.projectId;
    }
    if (req.query.sourceMeetingId && mongoose.Types.ObjectId.isValid(req.query.sourceMeetingId)) {
      filter.sourceMeetingId = req.query.sourceMeetingId;
    }
    if (req.query.status && req.query.status !== 'ALL') {
      filter.status = String(req.query.status).toUpperCase();
    }
    if (req.query.priority && req.query.priority !== 'ALL') {
      filter.priority = String(req.query.priority).toUpperCase();
    }
    if (req.query.assigneeId && mongoose.Types.ObjectId.isValid(req.query.assigneeId)) {
      filter.assigneeId = req.query.assigneeId;
    }

    const [tasks, total] = await Promise.all([
      ProjectTask.find(filter)
        .populate('assigneeId', 'fullName email avatarUrl')
        .populate('positionId', 'name isActive')
        .populate('departmentId', 'name color')
        .populate('projectId', 'title status')
        .populate('sourceMeetingId', 'title scheduledStart status visibility organizerId')
        .populate('linkedDecisionId', 'title outcome')
        .sort({ dueDate: 1, priority: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ProjectTask.countDocuments(filter),
    ]);

    const accessWithUser = { ...req.clubAccess, userId: req.user._id };
    const visibleTasks = [];
    for (const t of tasks) {
      if (t.sourceMeetingId?.visibility === 'PRIVATE') {
        if (!(await resolveMeetingVisibility(accessWithUser, t.sourceMeetingId))) {
          continue;
        }
      }
      visibleTasks.push(t);
    }

    return res.json({
      success: true,
      data: {
        tasks: visibleTasks,
        pagination: buildPaginationMeta({ page, limit, total: visibleTasks.length < tasks.length && total === tasks.length ? visibleTasks.length : total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createProjectTask(req, res, next) {
  try {
    const data = projectTaskCreateSchema.parse(req.body);
    const { task, deduplicated } = await createOperationalTask({
      club: req.club,
      actorUser: req.user,
      input: data,
    });
    return res.status(deduplicated ? 200 : 201).json({
      success: true,
      data: { task, deduplicated },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateProjectTask(req, res, next) {
  try {
    ensureValidId(req.params.taskId, 'TASK_NOT_FOUND', 'Task ID is invalid.');
    const data = projectTaskUpdateSchema.parse(req.body);

    const task = await ProjectTask.findOne({ _id: req.params.taskId, clubId: req.club._id });
    if (!task) {
      return res.status(404).json({
        success: false,
        error: { code: 'TASK_NOT_FOUND', message: 'Task not found in this organization.' },
      });
    }

    const caps = req.clubAccess?.capabilities || new Set();
    const isTaskManager =
      !req.clubAccess?.isCampusAdmin &&
      !req.clubAccess?.isAssignedFaculty &&
      (caps.has('projects.manage_tasks') ||
        caps.has('projects.assign_tasks') ||
        caps.has('projects.edit') ||
        caps.has('tasks.manage'));

    const isOwnAssignee =
      task.assigneeId && toIdStr(task.assigneeId) === toIdStr(req.user._id);
    const canUpdateOwnStatus = isOwnAssignee && caps.has('tasks.update_own');

    if (!isTaskManager && !canUpdateOwnStatus) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_UPDATE',
          message: 'Requires project task management permission or ownership of an assigned task.',
        },
      });
    }

    const touchesRestrictedFields =
      data.title !== undefined ||
      data.description !== undefined ||
      data.priority !== undefined ||
      data.dueDate !== undefined ||
      data.milestoneId !== undefined ||
      data.linkedDecisionId !== undefined ||
      data.assigneeId !== undefined ||
      data.positionId !== undefined ||
      data.departmentId !== undefined;

    if (!isTaskManager && touchesRestrictedFields) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_REASSIGNMENT',
          message: 'Only task managers may modify task assignments, positions, or metadata.',
        },
      });
    }

    const now = new Date();
    const prevAssigneeId = task.assigneeId ? toIdStr(task.assigneeId) : null;

    if (data.assigneeId !== undefined) {
      if (data.assigneeId === null || data.assigneeId === '') {
        if (prevAssigneeId) {
          task.assignmentHistory.push({
            previousAssigneeId: task.assigneeId,
            newAssigneeId: null,
            changedById: req.user._id,
            reason: data.reassignmentReason || 'Task unassigned by manager',
            changedAt: now,
          });
        }
        task.assigneeId = null;
      } else {
        const memberCheck = await isActiveClubMemberOrAdvisor(req.club, data.assigneeId);
        if (!memberCheck.valid) {
          throw makeHttpError(
            400,
            'INVALID_TASK_ASSIGNEE',
            'Assignee must be an active member of this organization.'
          );
        }
        if (toIdStr(memberCheck.user._id) !== prevAssigneeId) {
          task.assignmentHistory.push({
            previousAssigneeId: task.assigneeId || null,
            newAssigneeId: memberCheck.user._id,
            changedById: req.user._id,
            reason: data.reassignmentReason || 'Reassigned by organizer',
            changedAt: now,
          });
          task.assigneeId = memberCheck.user._id;
        }
      }
    }

    if (data.positionId !== undefined || data.departmentId !== undefined) {
      const nextPos = data.positionId === undefined ? task.positionId : data.positionId;
      const nextDept = data.departmentId === undefined ? task.departmentId : data.departmentId;
      const validated = await validateClubDepartmentAndPosition(req.club._id, {
        positionId: nextPos,
        departmentId: nextDept,
      });
      if (data.positionId !== undefined) task.positionId = validated.positionId;
      if (data.departmentId !== undefined) task.departmentId = validated.departmentId;
    }

    if (data.status !== undefined && data.status !== task.status) {
      task.status = data.status;
      if (data.status === 'DONE') {
        task.completedAt = now;
        task.completedById = req.user._id;
      } else {
        task.completedAt = null;
        task.completedById = null;
      }
    }

    if (data.title !== undefined) task.title = data.title;
    if (data.description !== undefined) task.description = data.description;
    if (data.priority !== undefined) task.priority = data.priority;
    if (data.dueDate !== undefined) task.dueDate = data.dueDate ? new Date(data.dueDate) : null;
    task.updatedById = req.user._id;

    await task.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: task.status === 'DONE' ? 'PROJECT_TASK_COMPLETED' : 'PROJECT_TASK_UPDATED',
      targetType: 'ProjectTask',
      targetId: task._id,
      metadata: {
        status: task.status,
        assigneeId: toIdStr(task.assigneeId),
      },
    });

    const populated = await ProjectTask.findById(task._id)
      .populate('assigneeId', 'fullName email avatarUrl')
      .populate('positionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('projectId', 'title status')
      .populate('sourceMeetingId', 'title scheduledStart status')
      .populate('linkedDecisionId', 'title outcome')
      .lean();

    return res.json({ success: true, data: { task: populated } });
  } catch (err) {
    next(err);
  }
}

export async function getOperationsSummary(req, res, next) {
  try {
    const summary = await getClubOperationsSummary({
      club: req.club,
      access: req.clubAccess,
      user: req.user,
    });
    return res.json({ success: true, data: summary });
  } catch (err) {
    next(err);
  }
}
