import express from 'express';
import {
  listCampuses,
  getCampusDetails,
  getCampusStats,
  listTerms,
  createCampusTerm,
  resolveCampusByDomain,
} from '../controllers/campusController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCampusRole } from '../middleware/tenant.js';

const router = express.Router();

// Public campus domain resolver for registration (returns minimal { id, name })
router.get('/resolve', resolveCampusByDomain);

// All campus listing, details, metrics, and term operations require authentication
router.get('/', requireAuth, listCampuses);
router.get('/:campusId', requireAuth, getCampusDetails);
router.get('/:campusId/stats', requireAuth, getCampusStats);
router.get('/:campusId/terms', requireAuth, listTerms);
router.post('/:campusId/terms', requireAuth, requireCampusRole('CAMPUS_ADMIN'), createCampusTerm);

export default router;
