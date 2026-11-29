import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User } from '../models/index.js';
import { buildEnrichedUserMemberships } from '../services/rbacService.js';

const JWT_SECRET = env.JWT_SECRET;

export function generateOpaqueToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('hex');
}

export function hashOpaqueToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

export function sanitizeUserForClient(userDoc) {
  const obj = typeof userDoc?.toObject === 'function' ? userDoc.toObject() : { ...userDoc };
  delete obj.passwordHash;
  delete obj.emailVerificationTokenHash;
  delete obj.passwordResetTokenHash;
  return obj;
}

export async function requireAuth(req, res, next) {
  try {
    let token = req.cookies?.cr_auth_token;
    let authTransport = token ? 'cookie' : null;

    // Bearer token fallback for programmatic/test API clients
    if (!token && req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
      authTransport = token ? 'bearer' : null;
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required to access this resource.',
        },
      });
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.userId).populate('campusId');

    if (!user || !user.isActive || user.isDeleted) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'USER_INACTIVE',
          message: 'User session invalid or user inactive.',
        },
      });
    }

    const persistedVersion = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
    if (typeof decoded.tokenVersion !== 'number' || decoded.tokenVersion !== persistedVersion) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'SESSION_REVOKED',
          message: 'Your session has been revoked or expired. Please sign in again.',
        },
      });
    }

    // Attach user, transport, and campus to request
    req.user = user;
    req.authTransport = authTransport;
    req.campusId = user.campusId?._id || user.campusId || null;

    // Load enriched memberships (combining custom position assignments & legacy records)
    const { memberships, draftClubs, pendingInvitationsCount } = await buildEnrichedUserMemberships(user);
    req.user.memberships = memberships;
    req.draftClubs = draftClubs;
    req.pendingInvitationsCount = pendingInvitationsCount;

    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: {
          code: 'TOKEN_EXPIRED',
          message: 'Your session has expired. Please sign in again.',
        },
      });
    }
    return res.status(401).json({
      success: false,
      error: {
        code: 'INVALID_TOKEN',
        message: 'Invalid authentication token.',
      },
    });
  }
}

export function requireVerifiedEmail(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
    });
  }

  if (req.user.emailVerificationRequired && !req.user.isEmailVerified) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email address before accessing this workspace feature.',
      },
    });
  }

  next();
}

export function generateToken(user) {
  return jwt.sign(
    {
      userId: user._id,
      campusId: user.campusId?._id || user.campusId || null,
      campusRole: user.campusRole,
      tokenVersion: typeof user.tokenVersion === 'number' ? user.tokenVersion : 0,
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}
