import crypto from 'crypto';
import express from 'express';
import { env } from '../config/env.js';
import { requireAttachmentsEnabled, requireEmailEnabled } from '../middleware/featureFlags.js';
import { dispatchOutboxBatch } from '../services/emailService.js';
import { cleanOrphanedAttachments } from '../services/attachmentCleanupService.js';
import { applyScanVerdict } from '../controllers/attachmentController.js';

const router = express.Router();

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireWorkerSecret(req, res, next) {
  if (!env.EMAIL_WORKER_SECRET || env.EMAIL_WORKER_SECRET.trim().length < 32) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'WORKER_SECRET_NOT_CONFIGURED',
        message: 'Worker secret is not configured on this server.',
      },
    });
  }

  const provided = req.headers['x-email-worker-secret'];
  if (!timingSafeEqualString(provided, env.EMAIL_WORKER_SECRET)) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN_WORKER',
        message: 'Invalid worker authorization secret.',
      },
    });
  }
  return next();
}

router.post('/email/dispatch', requireWorkerSecret, requireEmailEnabled, async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number.parseInt(req.body?.limit || '25', 10) || 25, 1), 100);
    const processed = await dispatchOutboxBatch({ limit });

    return res.json({
      success: true,
      data: {
        processedCount: processed.length,
        results: processed,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/attachments/cleanup', requireWorkerSecret, requireAttachmentsEnabled, async (req, res, next) => {
  try {
    const apply = req.body?.apply === true;
    const clubId = req.body?.clubId || null;
    const report = await cleanOrphanedAttachments({
      dryRun: !apply,
      apply,
      clubId,
    });
    return res.json({
      success: true,
      data: { report },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/attachments/:attachmentId/scan-result', requireWorkerSecret, requireAttachmentsEnabled, applyScanVerdict);

export default router;
