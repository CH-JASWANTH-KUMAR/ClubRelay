import express from 'express';
import {
  approveCampusRequest,
  getCampusRequestDetail,
  listCampusRequestsQueue,
  rejectCampusRequest,
} from '../controllers/governanceController.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth, requirePlatformAdmin());

router.get('/campus-requests', listCampusRequestsQueue);
router.get('/campus-requests/:requestId', getCampusRequestDetail);
router.post('/campus-requests/:requestId/approve', approveCampusRequest);
router.post('/campus-requests/:requestId/reject', rejectCampusRequest);

export default router;

