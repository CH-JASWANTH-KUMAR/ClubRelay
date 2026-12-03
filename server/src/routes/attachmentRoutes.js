import express from 'express';
import {
  listAttachments,
  createUploadIntent,
  completeUpload,
  getAttachmentDownloadUrl,
  deleteAttachment,
} from '../controllers/attachmentController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireAttachmentsEnabled } from '../middleware/featureFlags.js';
import { requireClubPermission } from '../middleware/tenant.js';

const router = express.Router();

router.use(requireAuth);
router.use(requireAttachmentsEnabled);

router.get(
  '/clubs/:clubId/attachments',
  requireClubPermission([], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  listAttachments
);
router.post(
  '/clubs/:clubId/attachments/upload-intent',
  requireClubPermission([], { allowCampusAdmin: false, allowAssignedFaculty: false }),
  createUploadIntent
);
router.post(
  '/clubs/:clubId/attachments/:attachmentId/complete',
  requireClubPermission([], { allowCampusAdmin: false, allowAssignedFaculty: false }),
  completeUpload
);
router.get(
  '/clubs/:clubId/attachments/:attachmentId/download',
  requireClubPermission([], { allowCampusAdmin: true, allowAssignedFaculty: true }),
  getAttachmentDownloadUrl
);
router.delete(
  '/clubs/:clubId/attachments/:attachmentId',
  requireClubPermission([], { allowCampusAdmin: false, allowAssignedFaculty: false }),
  deleteAttachment
);

export default router;
