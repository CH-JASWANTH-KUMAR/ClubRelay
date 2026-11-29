import mongoose from 'mongoose';
import { z } from 'zod';
import {
  EventTask,
  ProjectTask,
  Event,
  ClubMembership,
  Membership,
  ClubPosition,
  ClubDepartment,
  User,
  Notification,
} from '../models/index.js';
import { resolveClubAccess } from '../services/rbacService.js';
import { parsePagination, buildPaginationMeta } from '../utils/pagination.js';

export const TASK_STATUS_VALUES = ['TODO', 'IN_PROGRESS', 'REVIEW', 'BLOCKED', 'DONE'];

const createTaskSchema = z
  .object({
    title: z.string().min(2),
    description: z.string().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
    status: z.enum(TASK_STATUS_VALUES).optional(),
    dueDate: z.string().optional(),
    assigneeId: z.string().nullable().optional(),
    positionId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    prerequisiteTaskIds: z.array(z.string()).optional(),
  })
  .strict();

const updateTaskSchema = z
  .object({
    title: z.string().min(2).optional(),
    description: z.string().optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    dueDate: z.string().nullable().optional(),
    status: z.enum(TASK_STATUS_VALUES).optional(),
    assigneeId: z.string().nullable().optional(),
    positionId: z.string().nullable().optional(),
    departmentId: z.string().nullable().optional(),
    prerequisiteTaskIds: z.array(z.string()).optional(),
  })
  .strict();

async function validateTaskScopeRefs(clubId, { positionId, departmentId }) {
  let verifiedPos = null;
  if (positionId !== undefined && positionId !== null) {
    if (!mongoose.Types.ObjectId.isValid(positionId)) {
      return { valid: false, code: 'INVALID_TASK_POSITION', message: 'Position ID must be a valid identifier.' };
    }
    verifiedPos = await ClubPosition.findOne({ _id: positionId, clubId, isActive: true })
      .select('_id departmentId')
      .lean();
    if (!verifiedPos) {
      return {
        valid: false,
        code: 'INVALID_TASK_POSITION',
        message: 'Task position must belong to this organization.',
      };
    }
  }

  if (departmentId !== undefined && departmentId !== null) {
    if (!mongoose.Types.ObjectId.isValid(departmentId)) {
      return { valid: false, code: 'INVALID_TASK_DEPARTMENT', message: 'Department ID must be a valid identifier.' };
    }
    const verifiedDept = await ClubDepartment.findOne({ _id: departmentId, clubId, isActive: true })
      .select('_id')
      .lean();
    if (!verifiedDept) {
      return {
        valid: false,
        code: 'INVALID_TASK_DEPARTMENT',
        message: 'Task department must belong to this organization.',
      };
    }
    if (verifiedPos?.departmentId && verifiedPos.departmentId.toString() !== departmentId.toString()) {
      return {
        valid: false,
        code: 'TASK_POSITION_DEPARTMENT_MISMATCH',
        message: 'Selected task position belongs to a different department.',
      };
    }
  }

  return { valid: true };
}

async function validateTaskAssignee(clubId, assigneeId) {
  if (!assigneeId) return { valid: true, assigneeId: null };
  if (!mongoose.Types.ObjectId.isValid(assigneeId)) {
    return { valid: false, code: 'INVALID_TASK_ASSIGNEE', message: 'Assignee ID must be a valid identifier.' };
  }

  const user = await User.findOne({ _id: assigneeId, isActive: true }).select('_id');
  if (!user) {
    return { valid: false, code: 'INVALID_TASK_ASSIGNEE', message: 'Assignee user does not exist or is inactive.' };
  }

  const customMem = await ClubMembership.findOne({ clubId, userId: assigneeId }).select('status').lean();
  if (customMem) {
    if (customMem.status !== 'ACTIVE') {
      return { valid: false, code: 'INVALID_TASK_ASSIGNEE', message: 'Assignee must be an active member of this organization.' };
    }
    return { valid: true, assigneeId: user._id };
  }

  const legacyMem = await Membership.exists({ clubId, userId: assigneeId, status: 'ACTIVE' });
  if (!legacyMem) {
    return { valid: false, code: 'INVALID_TASK_ASSIGNEE', message: 'Assignee must be an active member of this organization.' };
  }

  return { valid: true, assigneeId: user._id };
}

async function validatePrerequisiteTasks(clubId, eventId, rawPrereqIds, selfTaskId = null) {
  if (!Array.isArray(rawPrereqIds) || rawPrereqIds.length === 0) {
    return { valid: true, ids: [] };
  }

  const uniqueIds = Array.from(new Set(rawPrereqIds.map((id) => String(id))));
  const selfStr = selfTaskId ? selfTaskId.toString() : null;

  for (const id of uniqueIds) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return { valid: false, code: 'INVALID_PREREQUISITE_TASK', message: 'Prerequisite task IDs must be valid identifiers.' };
    }
    if (selfStr && id === selfStr) {
      return { valid: false, code: 'CIRCULAR_TASK_DEPENDENCY', message: 'A task cannot list itself as a prerequisite.' };
    }
  }

  const validTasks = await EventTask.find({
    _id: { $in: uniqueIds },
    clubId,
    eventId,
  })
    .select('_id')
    .lean();

  if (validTasks.length !== uniqueIds.length) {
    return {
      valid: false,
      code: 'INVALID_PREREQUISITE_TASK',
      message: 'Prerequisite tasks must belong to the same event and organization.',
    };
  }

  if (selfStr) {
    const eventTasks = await EventTask.find({ clubId, eventId }).select('_id prerequisiteTaskIds').lean();
    const prereqGraph = new Map(
      eventTasks.map((t) => [
        t._id.toString(),
        (t.prerequisiteTaskIds || []).map((p) => p.toString()),
      ])
    );
    prereqGraph.set(selfStr, uniqueIds);

    const visited = new Set();
    const stack = [...uniqueIds];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (curr === selfStr) {
        return {
          valid: false,
          code: 'CIRCULAR_TASK_DEPENDENCY',
          message: 'Prerequisite assignment would create a circular task dependency.',
        };
      }
      if (visited.has(curr)) continue;
      visited.add(curr);
      for (const nextId of prereqGraph.get(curr) || []) {
        stack.push(nextId);
      }
    }
  }

  return { valid: true, ids: uniqueIds };
}

export async function listTasks(req, res, next) {
  try {
    const event = await Event.findById(req.params.eventId).populate('clubId');

    if (!event || !event.clubId) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in this workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId, {
      allowCampusAdmin: true,
      allowAssignedFaculty: true,
    });

    if (!access.allowed || !access.capabilities.has('tasks.view')) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Access denied: You are not authorized to view tasks for this organization.',
        },
      });
    }

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50 });
    const filter = { eventId: event._id, clubId: event.clubId._id || event.clubId };

    const [tasks, total] = await Promise.all([
      EventTask.find(filter)
        .populate('assigneeId', 'fullName email avatarUrl')
        .populate('positionId', 'name isActive')
        .populate('departmentId', 'name color')
        .populate('prerequisiteTaskIds', 'title status')
        .sort({ dueDate: 1, priority: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      EventTask.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        tasks,
        pagination: buildPaginationMeta({ page, limit, total }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createTask(req, res, next) {
  try {
    const data = createTaskSchema.parse(req.body);

    const event = await Event.findById(req.params.eventId);

    if (!event) {
      return res.status(404).json({
        success: false,
        error: { code: 'EVENT_NOT_FOUND', message: 'Event not found in this workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, event.clubId, { allowCampusAdmin: false });
    const isLeadOrganizer =
      access.isActiveMember && event.leadOrganizerId?.toString() === req.user._id.toString();
    const canManageTasks =
      access.allowed &&
      (isLeadOrganizer ||
        access.capabilities.has('tasks.manage') ||
        access.capabilities.has('projects.assign_tasks'));

    if (!canManageTasks) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INSUFFICIENT_CLUB_ROLE',
          message: 'Requires tasks.manage, projects.assign_tasks, or event lead organizer role to create tasks.',
        },
      });
    }

    const assigneeCheck = await validateTaskAssignee(event.clubId, data.assigneeId);
    if (!assigneeCheck.valid) {
      return res.status(400).json({
        success: false,
        error: { code: assigneeCheck.code, message: assigneeCheck.message },
      });
    }

    const prereqCheck = await validatePrerequisiteTasks(event.clubId, event._id, data.prerequisiteTaskIds);
    if (!prereqCheck.valid) {
      return res.status(400).json({
        success: false,
        error: { code: prereqCheck.code, message: prereqCheck.message },
      });
    }

    const scopeCheck = await validateTaskScopeRefs(event.clubId, {
      positionId: data.positionId,
      departmentId: data.departmentId,
    });
    if (!scopeCheck.valid) {
      return res.status(400).json({
        success: false,
        error: { code: scopeCheck.code, message: scopeCheck.message },
      });
    }

    const clubCampusId = access.club?.campusId || null;

    const task = await EventTask.create({
      campusId: clubCampusId,
      clubId: event.clubId,
      eventId: event._id,
      title: data.title,
      description: data.description || '',
      priority: data.priority,
      status: data.status || 'TODO',
      dueDate: data.dueDate ? new Date(data.dueDate) : null,
      assigneeId: assigneeCheck.assigneeId,
      positionId: data.positionId || null,
      departmentId: data.departmentId || null,
      prerequisiteTaskIds: prereqCheck.ids,
    });

    if (assigneeCheck.assigneeId) {
      await Notification.create({
        campusId: clubCampusId,
        userId: assigneeCheck.assigneeId,
        title: 'New Task Assigned',
        message: `You were assigned "${task.title}" for event "${event.title}".`,
        type: 'TASK',
        link: `/clubs/${event.clubId}/events/${event._id}`,
      });
    }

    const populated = await EventTask.findById(task._id)
      .populate('assigneeId', 'fullName email avatarUrl')
      .populate('positionId', 'name isActive')
      .populate('departmentId', 'name color');

    return res.status(201).json({
      success: true,
      data: { task: populated },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateTask(req, res, next) {
  try {
    const data = updateTaskSchema.parse(req.body);

    const task = await EventTask.findById(req.params.taskId);

    if (!task) {
      return res.status(404).json({
        success: false,
        error: { code: 'TASK_NOT_FOUND', message: 'Task not found in this workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, task.clubId, { allowCampusAdmin: false });
    if (!access.allowed) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_UPDATE',
          message: 'Access denied: You are not an active member of this organization.',
        },
      });
    }

    const isAssignee =
      access.isActiveMember && task.assigneeId?.toString() === req.user._id.toString();
    const canManageTasks =
      access.capabilities.has('tasks.manage') || access.capabilities.has('projects.edit');
    const canAssignTasks = canManageTasks || access.capabilities.has('projects.assign_tasks');
    const canUpdateOwnStatus =
      isAssignee && (access.capabilities.has('tasks.update_own') || access.capabilities.has('tasks.manage') || access.capabilities.has('projects.edit'));

    if (!canManageTasks && !canAssignTasks && !canUpdateOwnStatus) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_UPDATE',
          message: 'You do not have permission to update this task.',
        },
      });
    }

    const isChangingNonStatusMeta =
      data.title !== undefined ||
      data.description !== undefined ||
      data.priority !== undefined ||
      data.dueDate !== undefined ||
      data.positionId !== undefined ||
      data.departmentId !== undefined ||
      data.prerequisiteTaskIds !== undefined;

    if (isChangingNonStatusMeta && !canManageTasks) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_UPDATE',
          message: 'Assignees without tasks.manage may only update status on their own assigned tasks.',
        },
      });
    }

    if (data.assigneeId !== undefined && !canAssignTasks) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_REASSIGNMENT',
          message: 'Requires tasks.manage or projects.assign_tasks capability to reassign tasks.',
        },
      });
    }

    if (data.status !== undefined && !canManageTasks && !canUpdateOwnStatus) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN_TASK_UPDATE',
          message: 'You do not have permission to change this task status.',
        },
      });
    }

    if (data.assigneeId !== undefined) {
      const assigneeCheck = await validateTaskAssignee(task.clubId, data.assigneeId);
      if (!assigneeCheck.valid) {
        return res.status(400).json({
          success: false,
          error: { code: assigneeCheck.code, message: assigneeCheck.message },
        });
      }
      task.assigneeId = assigneeCheck.assigneeId;
    }

    if (data.prerequisiteTaskIds !== undefined) {
      const prereqCheck = await validatePrerequisiteTasks(
        task.clubId,
        task.eventId,
        data.prerequisiteTaskIds,
        task._id
      );
      if (!prereqCheck.valid) {
        return res.status(400).json({
          success: false,
          error: { code: prereqCheck.code, message: prereqCheck.message },
        });
      }
      task.prerequisiteTaskIds = prereqCheck.ids;
    }

    if (data.positionId !== undefined || data.departmentId !== undefined) {
      const nextPos = data.positionId !== undefined ? data.positionId : task.positionId;
      const nextDept = data.departmentId !== undefined ? data.departmentId : task.departmentId;
      const scopeCheck = await validateTaskScopeRefs(task.clubId, {
        positionId: nextPos,
        departmentId: nextDept,
      });
      if (!scopeCheck.valid) {
        return res.status(400).json({
          success: false,
          error: { code: scopeCheck.code, message: scopeCheck.message },
        });
      }
      if (data.positionId !== undefined) task.positionId = data.positionId || null;
      if (data.departmentId !== undefined) task.departmentId = data.departmentId || null;
    }

    // Apply strictly validated updates
    if (data.title !== undefined) task.title = data.title;
    if (data.description !== undefined) task.description = data.description;
    if (data.priority !== undefined) task.priority = data.priority;
    if (data.dueDate !== undefined) task.dueDate = data.dueDate ? new Date(data.dueDate) : null;
    if (data.status !== undefined) task.status = data.status;

    await task.save();

    const populated = await EventTask.findById(task._id)
      .populate('assigneeId', 'fullName email avatarUrl')
      .populate('positionId', 'name isActive')
      .populate('departmentId', 'name color')
      .populate('prerequisiteTaskIds', 'title status');

    return res.json({
      success: true,
      data: { task: populated },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteTask(req, res, next) {
  try {
    const task = await EventTask.findById(req.params.taskId);

    if (!task) {
      return res.status(404).json({
        success: false,
        error: { code: 'TASK_NOT_FOUND', message: 'Task not found in this workspace.' },
      });
    }

    const access = await resolveClubAccess(req.user, task.clubId, { allowCampusAdmin: false });
    const canDelete =
      access.allowed &&
      (access.capabilities.has('tasks.manage') || access.capabilities.has('projects.edit'));

    if (!canDelete) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INSUFFICIENT_CLUB_ROLE',
          message: 'Requires tasks.manage or projects.edit capability to delete tasks.',
        },
      });
    }

    await EventTask.findByIdAndDelete(task._id);

    return res.json({
      success: true,
      message: 'Task deleted successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function getMyWorkTasks(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50 });

    // Active clubs resolved on auth middleware include both legacy & custom memberships (campus & independent)
    const activeMemberships = req.user.memberships || [];
    const activeClubIds = activeMemberships.map((m) => m.clubId?._id || m.clubId).filter(Boolean);

    if (activeClubIds.length === 0) {
      const fallbackCustom = await ClubMembership.find({
        userId: req.user._id,
        status: 'ACTIVE',
      }).select('clubId');
      activeClubIds.push(...fallbackCustom.map((m) => m.clubId));
    }

    if (activeClubIds.length === 0) {
      return res.json({
        success: true,
        data: {
          tasks: [],
          pagination: buildPaginationMeta({ page, limit, total: 0 }),
          stats: {
            total: 0,
            dueToday: 0,
            upcoming: 0,
            overdue: 0,
            blocked: 0,
            completed: 0,
          },
        },
      });
    }

    // Filter strictly by verified activeClubIds + assigneeId (never exclude invited personal users via campusId)
    const filter = {
      clubId: { $in: activeClubIds },
      assigneeId: req.user._id,
    };

    if (req.query.clubId) {
      if (!activeClubIds.some((id) => id.toString() === req.query.clubId.toString())) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_CLUB_TASKS',
            message: 'Access denied: You are not an active member of this organization.',
          },
        });
      }
      filter.clubId = req.query.clubId;
    }

    if (req.query.status) {
      filter.status = req.query.status;
    }

    if (req.query.priority) {
      filter.priority = req.query.priority;
    }

    const [eventTasks, projectTasks] = await Promise.all([
      EventTask.find(filter)
        .populate('eventId', 'title startDate endDate status clubId')
        .populate('clubId', 'name code avatarUrl')
        .populate('positionId', 'name isActive')
        .populate('departmentId', 'name color')
        .populate('prerequisiteTaskIds', 'title status')
        .lean(),
      ProjectTask.find(filter)
        .populate('projectId', 'title status')
        .populate('sourceMeetingId', 'title scheduledStart status')
        .populate('linkedDecisionId', 'title outcome')
        .populate('clubId', 'name code avatarUrl')
        .populate('positionId', 'name isActive')
        .populate('departmentId', 'name color')
        .lean(),
    ]);

    const priorityRank = { URGENT: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
    const combinedAll = [
      ...eventTasks.map((t) => ({ ...t, taskType: 'EVENT' })),
      ...projectTasks.map((t) => ({ ...t, taskType: 'PROJECT' })),
    ].sort((a, b) => {
      const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
      if (aDue !== bDue) return aDue - bDue;
      const pDiff = (priorityRank[b.priority] || 0) - (priorityRank[a.priority] || 0);
      if (pDiff !== 0) return pDiff;
      return String(b._id).localeCompare(String(a._id));
    });

    const tasks = combinedAll.slice(skip, skip + limit);
    const allMatchingMeta = combinedAll;

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    let dueToday = 0;
    let upcoming = 0;
    let overdue = 0;
    let blocked = 0;
    let completed = 0;

    allMatchingMeta.forEach((t) => {
      if (t.status === 'DONE') {
        completed++;
      } else if (t.status === 'BLOCKED') {
        blocked++;
      } else if (t.dueDate) {
        const due = new Date(t.dueDate);
        if (due < startOfToday) {
          overdue++;
        } else if (due >= startOfToday && due <= endOfToday) {
          dueToday++;
        } else {
          upcoming++;
        }
      } else {
        upcoming++;
      }
    });

    return res.json({
      success: true,
      data: {
        tasks,
        pagination: buildPaginationMeta({ page, limit, total: allMatchingMeta.length }),
        stats: {
          total: allMatchingMeta.length,
          dueToday,
          upcoming,
          overdue,
          blocked,
          completed,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}
