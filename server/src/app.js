import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';

import authRoutes from './routes/authRoutes.js';
import campusRoutes from './routes/campusRoutes.js';
import clubRoutes from './routes/clubRoutes.js';
import eventRoutes from './routes/eventRoutes.js';
import eventOperationsRoutes from './routes/eventOperationsRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import meetingRoutes from './routes/meetingRoutes.js';
import taskRoutes from './routes/taskRoutes.js';
import approvalRoutes from './routes/approvalRoutes.js';
import knowledgeRoutes from './routes/knowledgeRoutes.js';
import contactRoutes from './routes/contactRoutes.js';
import decisionRoutes from './routes/decisionRoutes.js';
import handoverRoutes from './routes/handoverRoutes.js';
import continuityRoutes from './routes/continuityRoutes.js';
import attachmentRoutes from './routes/attachmentRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import onboardingRoutes from './routes/onboardingRoutes.js';
import governanceRoutes from './routes/governanceRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import internalRoutes from './routes/internalRoutes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createCsrfMiddleware, getAllowedOrigins } from './middleware/csrf.js';
import {
  authLoginLimiter,
  registerLimiter,
  forgotPasswordLimiter,
  resetPasswordLimiter,
  verificationResendLimiter,
  invitationResendLimiter,
  invitationAcceptLimiter,
  campusResolveLimiter,
} from './middleware/rateLimiters.js';

const app = express();

/**
 * Configure explicit trusted-proxy behavior so Express and rate limiters resolve
 * client IPs cleanly behind a single reverse proxy (e.g. Vercel / Nginx) without
 * blindly trusting spoofed client X-Forwarded-For chains (never sets `true`).
 */
export function resolveTrustProxySetting(
  nodeEnv = env.NODE_ENV,
  rawTrustProxy = env.TRUST_PROXY,
  isVercel = Boolean(process.env.VERCEL)
) {
  if (typeof rawTrustProxy === 'string' && rawTrustProxy.trim().length > 0) {
    const val = rawTrustProxy.trim().toLowerCase();
    if (val === 'false' || val === '0' || val === 'off') return false;
    if (val === 'true') {
      // Never blindly trust all hops; clamp to 1 reverse-proxy hop for rate-limit safety
      return 1;
    }
    if (/^\d+$/.test(val)) {
      return Math.max(0, Number.parseInt(val, 10));
    }
    // Named subnets / explicit IPs / CIDRs (e.g. "loopback", "10.0.0.0/8")
    return rawTrustProxy.trim();
  }
  return nodeEnv === 'production' || isVercel ? 1 : false;
}

app.set('trust proxy', resolveTrustProxySetting());

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

const allowedOrigins = getAllowedOrigins();

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser requests (like server-to-server, curl, tests) where origin is undefined
      if (!origin || allowedOrigins.has(origin.replace(/\/+$/, ''))) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} not permitted by ClubRelay CORS policy`));
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Email-Worker-Secret'],
  })
);

app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Global Origin + Signed Double-Submit CSRF protection for state-changing browser routes
app.use(createCsrfMiddleware());

// Health Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'ClubRelay API',
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// Database-backed Health Check
app.use('/api/v1/health', healthRoutes);

// Internal operational worker routes (protected via shared worker secret)
app.use('/api/v1/internal', internalRoutes);

// Targeted Privacy-Preserving Rate Limiters
app.use('/api/v1/auth/login', authLoginLimiter);
app.use('/api/v1/auth/register', registerLimiter);
app.use('/api/v1/auth/forgot-password', forgotPasswordLimiter);
app.use('/api/v1/auth/reset-password', resetPasswordLimiter);
app.use('/api/v1/auth/resend-verification', verificationResendLimiter);
app.use('/api/v1/auth/google', authLoginLimiter);
app.use('/api/v1/auth/github', authLoginLimiter);
app.use('/api/v1/invitations/accept', invitationAcceptLimiter);
app.use('/api/v1/clubs/:clubId/invitations/:invId/resend', invitationResendLimiter);
app.use('/api/v1/campuses/resolve', campusResolveLimiter);

// Mount API v1 Endpoints
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/campuses', campusRoutes);
app.use('/api/v1/governance', governanceRoutes);
app.use('/api/v1/clubs', clubRoutes);
app.use('/api/v1', onboardingRoutes);
app.use('/api/v1', eventRoutes);
app.use('/api/v1', eventOperationsRoutes);
app.use('/api/v1', projectRoutes);
app.use('/api/v1', meetingRoutes);
app.use('/api/v1', taskRoutes);
app.use('/api/v1/approvals', approvalRoutes);
app.use('/api/v1', knowledgeRoutes);
app.use('/api/v1', contactRoutes);
app.use('/api/v1', decisionRoutes);
app.use('/api/v1', handoverRoutes);
app.use('/api/v1', continuityRoutes);
app.use('/api/v1', attachmentRoutes);
app.use('/api/v1', reportRoutes);
app.use('/api/v1/notifications', notificationRoutes);

// Centralized error handler
app.use(errorHandler);

export default app;
