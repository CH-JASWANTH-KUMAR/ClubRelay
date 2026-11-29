import express from 'express';
import {
  listCampuses,
  getCampusDetails,
  getCampusStats,
  listTerms,
  createCampusTerm,
  resolveCampusByDomain,
} from '../controllers/campusController.js';
import {
  listCampusGovernanceClubs,
  getCampusGovernanceClubDetail,
  createClubLifecycleTransitionHandler,
} from '../controllers/governanceController.js';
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

// Campus Admin Governance & Club Moderation Queue
router.get('/:campusId/governance/clubs', requireAuth, requireCampusRole('CAMPUS_ADMIN'), listCampusGovernanceClubs);
router.get('/:campusId/governance/clubs/:clubId', requireAuth, requireCampusRole('CAMPUS_ADMIN'), getCampusGovernanceClubDetail);
router.post(
  '/:campusId/governance/clubs/:clubId/approve',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('approve')
);
router.post(
  '/:campusId/governance/clubs/:clubId/reject',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('reject')
);
router.post(
  '/:campusId/governance/clubs/:clubId/probation',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('probation')
);
router.post(
  '/:campusId/governance/clubs/:clubId/inactivate',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('inactivate')
);
router.post(
  '/:campusId/governance/clubs/:clubId/reinstate',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('reinstate')
);
router.post(
  '/:campusId/governance/clubs/:clubId/archive',
  requireAuth,
  requireCampusRole('CAMPUS_ADMIN'),
  createClubLifecycleTransitionHandler('archive')
);

export default router;
