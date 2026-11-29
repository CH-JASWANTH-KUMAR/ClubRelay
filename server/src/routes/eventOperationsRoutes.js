import express from 'express';
import {
  listMyRegistrations,
  getRegistrationConfig,
  putRegistrationConfig,
  postEventRegister,
  getMyEventRegistration,
  postIssueMyTicket,
  postCancelMyRegistration,
  getEventRoster,
  getEventWaitlist,
  postPromoteWaitlistEntry,
  postMarkAttendance,
  postCheckInTicket,
  getEventReport,
  exportEventReportCsv,
} from '../controllers/eventOperationsController.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

router.use(requireAuth);

router.get('/registrations/my', listMyRegistrations);

router.get('/events/:eventId/registration-config', getRegistrationConfig);
router.put('/events/:eventId/registration-config', putRegistrationConfig);

router.post('/events/:eventId/register', postEventRegister);
router.get('/events/:eventId/my-registration', getMyEventRegistration);
router.post('/events/:eventId/my-registration/ticket', postIssueMyTicket);
router.post('/events/:eventId/my-registration/cancel', postCancelMyRegistration);

router.get('/events/:eventId/registrations', getEventRoster);
router.get('/events/:eventId/waitlist', getEventWaitlist);
router.post('/events/:eventId/registrations/:registrationId/promote', postPromoteWaitlistEntry);
router.post('/events/:eventId/registrations/:registrationId/attendance', postMarkAttendance);
router.post('/events/:eventId/check-in-ticket', postCheckInTicket);

router.get('/events/:eventId/report', getEventReport);
router.get('/events/:eventId/report/export', exportEventReportCsv);

export default router;
