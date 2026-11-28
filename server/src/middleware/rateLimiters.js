import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

function hashIdentifier(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return 'anon';
  return crypto
    .createHmac('sha256', env.CSRF_SECRET)
    .update(normalized)
    .digest('hex')
    .slice(0, 24);
}

function ipAndAccountKey(req) {
  const ipKey = req.ip || 'unknown-ip';
  const rawIdentifier =
    req.user?._id?.toString() ||
    req.body?.email ||
    req.params?.invId ||
    '';
  const accountHash = hashIdentifier(rawIdentifier);
  return `${ipKey}:${accountHash}`;
}

function makeLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: ipAndAccountKey,
    message: {
      success: false,
      error: {
        code: 'TOO_MANY_REQUESTS',
        message,
      },
    },
    skip: () => env.NODE_ENV === 'test' && process.env.CLUBRELAY_ENFORCE_RATE_LIMIT_IN_TEST !== 'true',
  });
}

export const authLoginLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many authentication attempts. Please try again in 15 minutes.',
});

export const registerLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many registration attempts. Please try again later.',
});

export const forgotPasswordLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many password recovery requests. Please wait before trying again.',
});

export const resetPasswordLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many password reset attempts. Please try again later.',
});

export const verificationResendLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many verification email requests. Please wait before trying again.',
});

export const invitationResendLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many invitation resend attempts. Please slow down.',
});

export const invitationAcceptLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many invitation attempts. Please slow down.',
});

export const campusResolveLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many domain lookup requests. Please slow down.',
    },
  },
  skip: () => env.NODE_ENV === 'test' && process.env.CLUBRELAY_ENFORCE_RATE_LIMIT_IN_TEST !== 'true',
});

