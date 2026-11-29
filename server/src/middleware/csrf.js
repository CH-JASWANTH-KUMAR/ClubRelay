import crypto from 'crypto';
import { env } from '../config/env.js';

export const CSRF_COOKIE_NAME = 'cr_csrf_token';
export const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

export function getAllowedOrigins() {
  const configured = (env.CLIENT_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (env.NODE_ENV === 'production') {
    return new Set(configured);
  }
  return new Set([...configured, ...DEV_ORIGINS]);
}

function signNonce(nonce) {
  return crypto
    .createHmac('sha256', env.CSRF_SECRET)
    .update(nonce)
    .digest('hex');
}

export function generateCsrfToken() {
  const nonce = crypto.randomBytes(24).toString('hex');
  return `${nonce}.${signNonce(nonce)}`;
}

export function verifySignedCsrfToken(token) {
  if (typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, sig] = parts;
  if (!nonce || !sig || nonce.length < 16) return false;

  const expected = signNonce(nonce);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getCsrfCookieOptions() {
  return {
    httpOnly: false,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

export function issueCsrfCookie(res, existingToken = null) {
  const token = existingToken && verifySignedCsrfToken(existingToken)
    ? existingToken
    : generateCsrfToken();
  res.cookie(CSRF_COOKIE_NAME, token, getCsrfCookieOptions());
  return token;
}

export function clearCsrfCookie(res) {
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

function extractRefererOrigin(refererHeader) {
  if (!refererHeader || typeof refererHeader !== 'string') return null;
  try {
    return new URL(refererHeader).origin;
  } catch {
    return 'INVALID_REFERER';
  }
}

export function createCsrfMiddleware() {
  const allowedOrigins = getAllowedOrigins();

  return function csrfProtection(req, res, next) {
    if (SAFE_METHODS.has(req.method)) {
      return next();
    }

    // Worker dispatch route uses shared secret header instead of browser cookies
    if (req.path.startsWith('/api/v1/internal/')) {
      return next();
    }

    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const normalizedOrigin = String(originHeader).trim().replace(/\/+$/, '');
      if (!normalizedOrigin || normalizedOrigin === 'null' || !allowedOrigins.has(normalizedOrigin)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'UNTRUSTED_ORIGIN',
            message: 'Request origin is not permitted.',
          },
        });
      }
    } else if (req.headers.referer) {
      const refOrigin = extractRefererOrigin(req.headers.referer);
      if (refOrigin === 'INVALID_REFERER' || !allowedOrigins.has(refOrigin)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'UNTRUSTED_ORIGIN',
            message: 'Request referer origin is not permitted.',
          },
        });
      }
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.startsWith('text/plain')
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'CSRF_CONTENT_TYPE_BLOCKED',
          message: 'Unsupported content type for API state mutation.',
        },
      });
    }

    const hasAuthCookie = Boolean(req.cookies?.cr_auth_token);
    const hasBearerToken =
      typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ');

    // Bearer-only API clients without cookie auth are exempt from cookie double-submit checks
    if (!hasAuthCookie && hasBearerToken) {
      return next();
    }

    // Protect all cookie-authenticated state-changing requests
    if (hasAuthCookie) {
      const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
      const headerToken = req.headers[CSRF_HEADER_NAME];

      if (
        !cookieToken ||
        !headerToken ||
        !verifySignedCsrfToken(cookieToken) ||
        !timingSafeTokenEqual(String(headerToken), String(cookieToken))
      ) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'CSRF_TOKEN_INVALID',
            message: 'Invalid or missing CSRF verification token.',
          },
        });
      }
    }

    return next();
  };
}

