import crypto from 'crypto';
import mongoose from 'mongoose';
import { AuditLog, Campus, User } from '../models/index.js';

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Controlled one-time operational bootstrap for the initial PLATFORM_ADMIN account.
 * Disabled by default; refuses execution once an active PLATFORM_ADMIN already exists.
 */
export async function bootstrapPlatformAdmin({
  email,
  campusSlug = null,
  providedSecret,
  enabled = process.env.PLATFORM_ADMIN_BOOTSTRAP_ENABLED,
  configuredSecret = process.env.PLATFORM_ADMIN_BOOTSTRAP_SECRET,
} = {}) {
  const isEnabled = ['true', '1', 'yes'].includes(String(enabled || '').trim().toLowerCase());
  if (!isEnabled) {
    const err = new Error('Platform admin bootstrap is disabled.');
    err.statusCode = 403;
    err.code = 'BOOTSTRAP_DISABLED';
    throw err;
  }

  if (!configuredSecret || String(configuredSecret).trim().length < 32) {
    const err = new Error('PLATFORM_ADMIN_BOOTSTRAP_SECRET must be configured with at least 32 characters.');
    err.statusCode = 500;
    err.code = 'BOOTSTRAP_SECRET_UNCONFIGURED';
    throw err;
  }

  if (!timingSafeMatch(providedSecret, configuredSecret)) {
    const err = new Error('Invalid bootstrap secret.');
    err.statusCode = 403;
    err.code = 'INVALID_BOOTSTRAP_SECRET';
    throw err;
  }

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    const err = new Error('Target email address is required.');
    err.statusCode = 400;
    err.code = 'INVALID_TARGET_EMAIL';
    throw err;
  }

  let resolvedCampusId = undefined;
  if (campusSlug) {
    const campus = await Campus.findOne({ slug: String(campusSlug).trim().toLowerCase() }).select('_id');
    if (!campus) {
      const err = new Error('Target campus slug could not be resolved.');
      err.statusCode = 404;
      err.code = 'CAMPUS_NOT_FOUND';
      throw err;
    }
    resolvedCampusId = campus._id;
  }

  const session = await mongoose.startSession();
  let promotedUser = null;

  try {
    await session.withTransaction(async () => {
      const existingAdmin = await User.exists({
        platformRole: 'PLATFORM_ADMIN',
        isActive: true,
        isDeleted: { $ne: true },
      }).session(session);

      if (existingAdmin) {
        const err = new Error('An active PLATFORM_ADMIN already exists; bootstrap is closed.');
        err.statusCode = 409;
        err.code = 'PLATFORM_ADMIN_ALREADY_BOOTSTRAPPED';
        throw err;
      }

      const query = {
        email: normalizedEmail,
        ...(resolvedCampusId !== undefined ? { campusId: resolvedCampusId } : {}),
      };
      const matches = await User.find(query).session(session);

      if (matches.length === 0) {
        const err = new Error('Target account not found.');
        err.statusCode = 404;
        err.code = 'TARGET_USER_NOT_FOUND';
        throw err;
      }
      if (matches.length > 1) {
        const err = new Error('Multiple accounts matched that email; specify campusSlug.');
        err.statusCode = 409;
        err.code = 'AMBIGUOUS_TARGET_ACCOUNT';
        throw err;
      }

      const user = matches[0];
      if (!user.isActive || user.isDeleted) {
        const err = new Error('Target account is inactive or deleted.');
        err.statusCode = 400;
        err.code = 'TARGET_USER_INACTIVE';
        throw err;
      }
      if (!user.isEmailVerified) {
        const err = new Error('Target account must have a verified email before promotion.');
        err.statusCode = 400;
        err.code = 'TARGET_EMAIL_UNVERIFIED';
        throw err;
      }

      user.platformRole = 'PLATFORM_ADMIN';
      await user.save({ session });
      promotedUser = user;

      await AuditLog.create(
        [
          {
            campusId: user.campusId || null,
            actorId: user._id,
            action: 'PLATFORM_ADMIN_BOOTSTRAPPED',
            targetType: 'User',
            targetId: user._id,
            metadata: {
              method: 'CONTROLLED_SERVER_BOOTSTRAP',
              campusScoped: Boolean(user.campusId),
            },
          },
        ],
        { session }
      );
    });
  } finally {
    await session.endSession();
  }

  return promotedUser;
}

