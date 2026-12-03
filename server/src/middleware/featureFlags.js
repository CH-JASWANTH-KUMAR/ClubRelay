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
