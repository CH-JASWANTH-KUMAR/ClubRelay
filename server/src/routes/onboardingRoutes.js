import express from 'express';
import {
  getOnboardingSummary,
  discoverOrganizations,
  submitCampusRequest,
  acceptInvitation,
  declineInvitation,
} from '../controllers/onboardingController.js';
import { withdrawJoinRequest } from '../controllers/structureController.js';
import { requireAuth, requireVerifiedEmail } from '../middleware/auth.js';

const router = express.Router();

router.use(requireAuth);

router.get('/onboarding/summary', getOnboardingSummary);
router.get('/onboarding/discover', discoverOrganizations);
router.post('/onboarding/campus-request', requireVerifiedEmail, submitCampusRequest);
router.post('/invitations/accept', requireVerifiedEmail, acceptInvitation);
router.post('/invitations/decline', declineInvitation);
router.post('/join-requests/:requestId/withdraw', withdrawJoinRequest);

export default router;
