import express from 'express';
import {
  listKnowledge,
  createKnowledge,
  getKnowledge,
  updateKnowledge,
  reviewKnowledge,
  deleteKnowledge,
  listKnowledgeRevisions,
  getKnowledgeRevision,
} from '../controllers/knowledgeController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubPermission } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth);

router.get(
  '/clubs/:clubId/knowledge',
  requireClubPermission(['knowledge.view'], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  listKnowledge
);
router.post(
  '/clubs/:clubId/knowledge',
  requireClubPermission(['knowledge.create'], { allowCampusAdmin: false }),
  createKnowledge
);
router.get(
  '/clubs/:clubId/knowledge/:id',
  requireClubPermission(['knowledge.view'], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  getKnowledge
);
router.put(
  '/clubs/:clubId/knowledge/:id',
  requireClubPermission(['knowledge.edit'], { allowCampusAdmin: false }),
  updateKnowledge
);
router.post(
  '/clubs/:clubId/knowledge/:id/review',
  requireClubPermission(['knowledge.edit'], { allowCampusAdmin: false }),
  reviewKnowledge
);
router.delete(
  '/clubs/:clubId/knowledge/:id',
  requireClubPermission(['knowledge.delete'], { allowCampusAdmin: false }),
  deleteKnowledge
);
router.get(
  '/clubs/:clubId/knowledge/:id/revisions',
  requireClubPermission(['knowledge.view'], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  listKnowledgeRevisions
);
router.get(
  '/clubs/:clubId/knowledge/:id/revisions/:revisionId',
  requireClubPermission(['knowledge.view'], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  getKnowledgeRevision
);

export default router;
