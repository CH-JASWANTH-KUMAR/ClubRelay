import express from 'express';
import {
  getContinuityReadiness,
  getContinuityAlerts,
  getPositionHandoverCompleteness,
  getContactContinuity,
  previewOutgoingDossier,
  createDossierDraft,
  getHandoverRolloverPlan,
} from '../controllers/continuityController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubPermission } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth);

router.get(
  '/clubs/:clubId/continuity/readiness',
  requireClubPermission(
    ['handover.view', 'handover.manage_own', 'handover.manage_all', 'handover.approve', 'club.manage_structure', 'club.manage_settings'],
    { allowCampusAdmin: true, allowAssignedFaculty: true }
  ),
  getContinuityReadiness
);

router.get(
  '/clubs/:clubId/continuity/alerts',
  requireClubPermission(
    ['handover.view', 'handover.manage_own', 'handover.manage_all', 'handover.approve', 'club.manage_structure', 'club.manage_settings'],
    { allowCampusAdmin: true, allowAssignedFaculty: true }
  ),
  getContinuityAlerts
);

router.get(
  '/clubs/:clubId/continuity/positions',
  requireClubPermission(
    ['handover.view', 'handover.manage_own', 'handover.manage_all', 'handover.approve', 'club.manage_structure', 'club.manage_settings'],
    { allowCampusAdmin: true, allowAssignedFaculty: true }
  ),
  getPositionHandoverCompleteness
);

router.get(
  '/clubs/:clubId/continuity/contacts',
  requireClubPermission(['contacts.view'], {
    allowCampusAdmin: false,
    allowAssignedFaculty: false,
  }),
  getContactContinuity
);

router.get(
  '/clubs/:clubId/continuity/dossier/preview',
  requireClubPermission(['handover.manage_own', 'handover.manage_all', 'handover.approve'], {
    allowCampusAdmin: false,
    allowAssignedFaculty: false,
  }),
  previewOutgoingDossier
);

router.post(
  '/clubs/:clubId/continuity/dossier',
  requireClubPermission(['handover.manage_own', 'handover.manage_all', 'handover.approve'], {
    allowCampusAdmin: false,
    allowAssignedFaculty: false,
  }),
  createDossierDraft
);

router.get(
  '/clubs/:clubId/handovers/:handoverId/rollover-plan',
  requireClubPermission(
    ['handover.view', 'handover.manage_own', 'handover.manage_all', 'handover.approve', 'tasks.manage'],
    {
      allowCampusAdmin: false,
      allowAssignedFaculty: false,
    }
  ),
  getHandoverRolloverPlan
);

export default router;
