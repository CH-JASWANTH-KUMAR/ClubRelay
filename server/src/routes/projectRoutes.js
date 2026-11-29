import express from 'express';
import {
  listProjects,
  createProject,
  getProjectDetail,
  updateProject,
  changeProjectStatus,
  createMilestone,
  updateMilestone,
  linkEventToProject,
  unlinkEventFromProject,
  listProjectTasks,
  createProjectTask,
  updateProjectTask,
  getOperationsSummary,
} from '../controllers/projectController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubPermission } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth);

router.get(
  '/clubs/:clubId/operations-summary',
  requireClubPermission(['club.view_overview'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  getOperationsSummary
);

router.get(
  '/clubs/:clubId/projects',
  requireClubPermission(['projects.view'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  listProjects
);

router.post(
  '/clubs/:clubId/projects',
  requireClubPermission(['projects.create'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  createProject
);

router.get(
  '/clubs/:clubId/projects/:projectId',
  requireClubPermission(['projects.view'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  getProjectDetail
);

router.put(
  '/clubs/:clubId/projects/:projectId',
  requireClubPermission(['projects.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  updateProject
);

router.post(
  '/clubs/:clubId/projects/:projectId/status',
  requireClubPermission(['projects.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  changeProjectStatus
);

router.post(
  '/clubs/:clubId/projects/:projectId/milestones',
  requireClubPermission(['projects.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  createMilestone
);

router.put(
  '/clubs/:clubId/projects/:projectId/milestones/:milestoneId',
  requireClubPermission(['projects.edit', 'projects.manage_tasks'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  updateMilestone
);

router.post(
  '/clubs/:clubId/projects/:projectId/events/:eventId',
  requireClubPermission(['projects.edit', 'events.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  linkEventToProject
);

router.delete(
  '/clubs/:clubId/projects/:projectId/events/:eventId',
  requireClubPermission(['projects.edit', 'events.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  unlinkEventFromProject
);

router.get(
  '/clubs/:clubId/project-tasks',
  requireClubPermission(['projects.view', 'tasks.view', 'meetings.view'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  listProjectTasks
);

router.post(
  '/clubs/:clubId/project-tasks',
  requireClubPermission(['projects.manage_tasks', 'projects.assign_tasks', 'projects.edit', 'tasks.manage'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  createProjectTask
);

router.put(
  '/clubs/:clubId/project-tasks/:taskId',
  requireClubPermission(
    ['projects.manage_tasks', 'projects.assign_tasks', 'projects.edit', 'tasks.manage', 'tasks.update_own'],
    {
      allowCampusAdmin: false,
      errorCode: 'INSUFFICIENT_CLUB_ROLE',
    }
  ),
  updateProjectTask
);

export default router;
