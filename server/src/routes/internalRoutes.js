import crypto from 'crypto';
import express from 'express';
import { env } from '../config/env.js';
import { dispatchOutboxBatch } from '../services/emailService.js';

const router = express.Router();

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

router.post('/email/dispatch', async (req, res, next) => {
  try {
    if (!env.EMAIL_WORKER_SECRET || env.EMAIL_WORKER_SECRET.trim().length < 32) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'WORKER_SECRET_NOT_CONFIGURED',
          message: 'Email worker secret is not configured on this server.',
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

export default router;

