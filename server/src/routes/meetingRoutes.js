import express from 'express';
import {
  listMeetings,
  createMeeting,
  getMeetingDetail,
  updateMeeting,
  addMeetingParticipant,
  removeMeetingParticipant,
  markParticipantAttendance,
  updateMeetingAgenda,
  saveMeetingMinutes,
  createMeetingFollowUpAction,
} from '../controllers/meetingController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubPermission } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth);

router.get(
  '/clubs/:clubId/meetings',
  requireClubPermission(['meetings.view'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  listMeetings
);

router.post(
  '/clubs/:clubId/meetings',
  requireClubPermission(['meetings.create'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  createMeeting
);

router.get(
  '/clubs/:clubId/meetings/:meetingId',
  requireClubPermission(['meetings.view'], {
    allowCampusAdmin: true,
    allowAssignedFaculty: true,
  }),
  getMeetingDetail
);

router.put(
  '/clubs/:clubId/meetings/:meetingId',
  requireClubPermission(['meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  updateMeeting
);

router.post(
  '/clubs/:clubId/meetings/:meetingId/participants',
  requireClubPermission(['meetings.manage_attendance', 'meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  addMeetingParticipant
);

router.delete(
  '/clubs/:clubId/meetings/:meetingId/participants/:participantId',
  requireClubPermission(['meetings.manage_attendance', 'meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  removeMeetingParticipant
);

router.post(
  '/clubs/:clubId/meetings/:meetingId/participants/:participantId/attendance',
  requireClubPermission(['meetings.manage_attendance', 'meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  markParticipantAttendance
);

router.put(
  '/clubs/:clubId/meetings/:meetingId/agenda',
  requireClubPermission(['meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  updateMeetingAgenda
);

router.put(
  '/clubs/:clubId/meetings/:meetingId/minutes',
  requireClubPermission(['meetings.edit'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  saveMeetingMinutes
);

router.post(
  '/clubs/:clubId/meetings/:meetingId/follow-ups',
  requireClubPermission(['meetings.edit', 'projects.manage_tasks', 'tasks.manage'], {
    allowCampusAdmin: false,
    errorCode: 'INSUFFICIENT_CLUB_ROLE',
  }),
  createMeetingFollowUpAction
);

export default router;
