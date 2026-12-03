import { env } from '../config/env.js';

/**
 * Guard attachment endpoints when the optional attachment subsystem is disabled.
 * Returns 503 Service Unavailable before any storage/presigned-URL logic runs.
 */
export function requireAttachmentsEnabled(req, res, next) {
  if (!env.ATTACHMENTS_ENABLED) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'ATTACHMENTS_DISABLED',
        message: 'File attachments are temporarily unavailable.',
      },
    });
  }
  return next();
}

/**
 * Guard email-dependent endpoints when transactional email delivery is disabled.
 */
export function requireEmailEnabled(req, res, next) {
  if (!env.EMAIL_ENABLED) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'EMAIL_DISABLED',
        message: 'Email delivery is temporarily unavailable.',
      },
    });
  }
  return next();
}
