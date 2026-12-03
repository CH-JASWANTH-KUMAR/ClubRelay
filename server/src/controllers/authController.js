import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env.js';
import { User, FederatedIdentity, AuditLog } from '../models/index.js';
import {
  generateOpaqueToken,
  generateToken,
  hashOpaqueToken,
  sanitizeUserForClient,
} from '../middleware/auth.js';
import { clearCsrfCookie, issueCsrfCookie } from '../middleware/csrf.js';
import { buildEnrichedUserMemberships } from '../services/rbacService.js';
import { getUserActiveMemberships } from '../services/membershipService.js';
import { findCampusesByDomain } from '../utils/campusDomain.js';
import { enqueueAndAttemptDelivery, enqueueEmail, dispatchOutboxBatch } from '../services/emailService.js';

// Pre-computed bcrypt hash for constant-time comparison on failed lookups (mitigates timing attacks)
const DUMMY_HASH = '$2a$12$e8I5Gy2cW3NlD.Hj.Nvh8eK2E74W2d5UaO5fGeqiK9Lw4lq3aZt/S';
const VERIFICATION_COOLDOWN_MS = 60 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

const registerSchema = z.object({
  campusId: z.string().optional(),
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters'),
  email: z.string().trim().email('Please provide a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters long'),
  department: z.string().optional(),
  accountType: z.enum(['CAMPUS', 'PERSONAL']).optional(),
});

const verifyEmailSchema = z.object({
  token: z.string().trim().min(16, 'Verification token is invalid.'),
});

const resendVerificationSchema = z.object({
  email: z.string().trim().email().optional(),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.'),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Reset token is invalid.'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters long.').max(128),
});

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
};

function setSessionCookies(res, user) {
  const token = generateToken(user);
  res.cookie('cr_auth_token', token, COOKIE_OPTIONS);
  issueCsrfCookie(res);
}

async function resolveSingleUserByEmail(emailLower) {
  const emailDomain = emailLower.split('@')[1];
  if (!emailDomain) return { matchingUsers: [], emailDomain: '' };

  const campuses = await findCampusesByDomain(emailDomain);
  let matchingUsers = [];

  if (campuses && campuses.length > 0) {
    const campusIds = campuses.map((c) => c._id);
    matchingUsers = await User.find({
      campusId: { $in: campusIds },
      email: emailLower,
    }).populate('campusId');
  }

  if (matchingUsers.length === 0) {
    matchingUsers = await User.find({
      campusId: null,
      email: emailLower,
    }).populate('campusId');
  }

  return { matchingUsers, emailDomain };
}

export function getCsrfToken(req, res) {
  const csrfToken = issueCsrfCookie(res, req.cookies?.cr_csrf_token);
  return res.json({
    success: true,
    data: { csrfToken },
  });
}

export async function login(req, res, next) {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const emailLower = email.toLowerCase();
    const { matchingUsers, emailDomain } = await resolveSingleUserByEmail(emailLower);

    if (!emailDomain || matchingUsers.length === 0) {
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      });
    }

    if (matchingUsers.length > 1) {
      console.warn(
        `[Login Multi-Tenant Ambiguity] Multiple user accounts (${matchingUsers.length}) found for domain: ${emailDomain}`
      );
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      });
    }

    const user = matchingUsers[0];

    if (!user.isActive || user.isDeleted) {
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      });
    }

    user.lastLoginAt = new Date();
    await user.save();

    setSessionCookies(res, user);

    const { memberships, draftClubs, pendingInvitationsCount } = await buildEnrichedUserMemberships(user);

    const userObj = sanitizeUserForClient(user);
    userObj.memberships = memberships;
    userObj.draftClubs = draftClubs;
    userObj.pendingInvitationsCount = pendingInvitationsCount;

    return res.json({
      success: true,
      data: {
        user: userObj,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function register(req, res, next) {
  try {
    const data = registerSchema.parse(req.body);

    const emailLower = data.email.trim().toLowerCase();
    const emailDomain = emailLower.split('@')[1];
    if (!emailDomain) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_CAMPUS_DOMAIN',
          message: 'Please enter a valid email address.',
        },
      });
    }

    const domainCampuses = await findCampusesByDomain(emailDomain);
    const now = new Date();
    const verificationExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    // Scenario E: explicit personal/independent account registration when no campus matches
    if (domainCampuses.length === 0 && data.accountType === 'PERSONAL') {
      const existingPersonal = await User.findOne({ campusId: null, email: emailLower });
      if (existingPersonal) {
        return res.status(409).json({
          success: false,
          error: { code: 'USER_EXISTS', message: 'An account with this email is already registered.' },
        });
      }

      const passwordHash = await User.hashPassword(data.password);
      const emailEnabled = env.EMAIL_ENABLED;
      const rawVerifyToken = emailEnabled ? generateOpaqueToken(32) : null;

      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const [created] = await User.create(
            [
              {
                campusId: null,
                accountType: 'PERSONAL',
                pendingCampusDomain: emailDomain,
                fullName: data.fullName.trim(),
                email: emailLower,
                passwordHash,
                department: data.department || '',
                campusRole: 'STUDENT',
                platformRole: 'NONE',
                isEmailVerified: false,
                emailVerificationRequired: emailEnabled,
                ...(emailEnabled
                  ? {
                      emailVerificationTokenHash: hashOpaqueToken(rawVerifyToken),
                      emailVerificationExpiresAt: verificationExpiresAt,
                      emailVerificationLastSentAt: now,
                    }
                  : {}),
              },
            ],
            { session }
          );

          if (emailEnabled) {
            await enqueueEmail({
              recipient: emailLower,
              template: 'VERIFY_EMAIL',
              payload: {
                fullName: created.fullName,
                token: rawVerifyToken,
                expiresInHours: 24,
              },
              campusId: null,
              userId: created._id,
              session,
            });
          }

          await AuditLog.create(
            [
              {
                campusId: null,
                actorId: created._id,
                action: 'USER_REGISTERED',
                targetType: 'User',
                targetId: created._id,
                metadata: { accountType: 'PERSONAL', emailEnabled },
              },
            ],
            { session }
          );
        });
      } finally {
        await session.endSession();
      }

      if (emailEnabled) {
        await dispatchOutboxBatch({ limit: 5 });
      }

      return res.status(201).json({
        success: true,
        message: emailEnabled
          ? 'Account created. Sign in to continue.'
          : 'Account created without email verification because email delivery is temporarily disabled. Sign in to continue.',
        data: {
          registered: true,
          verificationSent: emailEnabled,
          emailEnabled,
          emailVerificationRequired: emailEnabled,
          campus: null,
          accountType: 'PERSONAL',
        },
      });
    }

    if (domainCampuses.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_CAMPUS_DOMAIN',
          message: 'Unsupported campus email domain. Your campus may not be on ClubRelay yet.',
        },
      });
    }

    let campus = null;
    if (domainCampuses.length === 1) {
      campus = domainCampuses[0];
    } else {
      if (data.campusId) {
        campus = domainCampuses.find((c) => c._id.toString() === String(data.campusId));
      }
      if (!campus) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'AMBIGUOUS_CAMPUS',
            message: 'Multiple campuses share this domain. Please select your campus or contact your campus coordinator.',
          },
        });
      }
    }

    if (campus.settings && campus.settings.allowSelfRegistration === false) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'REGISTRATION_DISABLED',
          message: 'Self-registration is disabled for this campus. Please contact your campus administrator.',
        },
      });
    }

    const existingUser = await User.findOne({
      campusId: campus._id,
      email: emailLower,
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        error: { code: 'USER_EXISTS', message: 'An account with this email is already registered.' },
      });
    }

    const passwordHash = await User.hashPassword(data.password);
    const emailEnabled = env.EMAIL_ENABLED;
    const rawVerifyToken = emailEnabled ? generateOpaqueToken(32) : null;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const [created] = await User.create(
          [
            {
              campusId: campus._id,
              accountType: 'CAMPUS',
              fullName: data.fullName.trim(),
              email: emailLower,
              passwordHash,
              department: data.department || '',
              campusRole: 'STUDENT',
              platformRole: 'NONE',
              isEmailVerified: false,
              emailVerificationRequired: emailEnabled,
              ...(emailEnabled
                ? {
                    emailVerificationTokenHash: hashOpaqueToken(rawVerifyToken),
                    emailVerificationExpiresAt: verificationExpiresAt,
                    emailVerificationLastSentAt: now,
                  }
                : {}),
            },
          ],
          { session }
        );

        if (emailEnabled) {
          await enqueueEmail({
            recipient: emailLower,
            template: 'VERIFY_EMAIL',
            payload: {
              fullName: created.fullName,
              token: rawVerifyToken,
              expiresInHours: 24,
            },
            campusId: campus._id,
            userId: created._id,
            session,
          });
        }

        await AuditLog.create(
          [
            {
              campusId: campus._id,
              actorId: created._id,
              action: 'USER_REGISTERED',
              targetType: 'User',
              targetId: created._id,
              metadata: {
                campusId: campus._id.toString(),
                emailEnabled,
              },
            },
          ],
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    if (emailEnabled) {
      await dispatchOutboxBatch({ limit: 5 });
    }

    return res.status(201).json({
      success: true,
      message: emailEnabled
        ? 'Account created. Sign in to continue.'
        : 'Account created without email verification because email delivery is temporarily disabled. Sign in to continue.',
      data: {
        registered: true,
        verificationSent: emailEnabled,
        emailEnabled,
        emailVerificationRequired: emailEnabled,
        campus: {
          id: campus._id,
          name: campus.name,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function verifyEmail(req, res, next) {
  try {
    const { token } = verifyEmailSchema.parse(req.body || {});
    const tokenHash = hashOpaqueToken(token);
    const now = new Date();

    const verifiedUser = await User.findOneAndUpdate(
      {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { $gt: now },
        isActive: true,
        isDeleted: { $ne: true },
      },
      {
        $set: {
          isEmailVerified: true,
          emailVerifiedAt: now,
          emailVerificationRequired: false,
        },
        $unset: {
          emailVerificationTokenHash: 1,
          emailVerificationExpiresAt: 1,
          emailVerificationLastSentAt: 1,
        },
      },
      { new: true }
    );

    if (!verifiedUser) {
      const expiredMatch = await User.exists({
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { $lte: now },
        isDeleted: { $ne: true },
      });

      if (expiredMatch) {
        return res.status(410).json({
          success: false,
          error: {
            code: 'VERIFICATION_TOKEN_EXPIRED',
            message: 'This verification link has expired. Request a fresh verification email.',
          },
        });
      }

      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_VERIFICATION_TOKEN',
          message: 'This verification link is invalid or has already been used.',
        },
      });
    }

    await AuditLog.create({
      campusId: verifiedUser.campusId || null,
      actorId: verifiedUser._id,
      action: 'EMAIL_VERIFIED',
      targetType: 'User',
      targetId: verifiedUser._id,
    });

    return res.json({
      success: true,
      message: 'Email address verified successfully.',
      data: { verified: true },
    });
  } catch (err) {
    next(err);
  }
}

export async function resendVerification(req, res, next) {
  try {
    let targetUser = null;
    const authToken =
      req.cookies?.cr_auth_token ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.split(' ')[1]
        : null);

    if (authToken) {
      try {
        const decoded = jwt.verify(authToken, env.JWT_SECRET);
        const candidate = await User.findById(decoded.userId);
        const version = typeof candidate?.tokenVersion === 'number' ? candidate.tokenVersion : 0;
        if (
          candidate &&
          candidate.isActive &&
          !candidate.isDeleted &&
          typeof decoded.tokenVersion === 'number' &&
          decoded.tokenVersion === version
        ) {
          targetUser = candidate;
        }
      } catch {
        // Ignore unauthenticated/expired cookie when falling back to public email mode
      }
    }

    if (targetUser) {
      if (targetUser.isEmailVerified) {
        return res.json({
          success: true,
          message: 'Your email address is already verified.',
          data: { alreadyVerified: true },
        });
      }

      const now = new Date();
      if (
        targetUser.emailVerificationLastSentAt &&
        now.getTime() - targetUser.emailVerificationLastSentAt.getTime() < VERIFICATION_COOLDOWN_MS
      ) {
        return res.status(429).json({
          success: false,
          error: {
            code: 'VERIFICATION_COOLDOWN',
            message: 'Please wait a minute before requesting another verification email.',
          },
        });
      }

      const rawToken = generateOpaqueToken(32);
      targetUser.emailVerificationTokenHash = hashOpaqueToken(rawToken);
      targetUser.emailVerificationExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      targetUser.emailVerificationLastSentAt = now;
      await targetUser.save();

      await enqueueAndAttemptDelivery({
        recipient: targetUser.email,
        template: 'VERIFY_EMAIL',
        payload: {
          fullName: targetUser.fullName,
          token: rawToken,
          expiresInHours: 24,
        },
        campusId: targetUser.campusId || null,
        userId: targetUser._id,
      });

      return res.json({
        success: true,
        message: 'Verification email sent. Check your inbox.',
        data: { sent: true },
      });
    }

    const parsed = resendVerificationSchema.parse(req.body || {});
    if (parsed.email) {
      const emailLower = parsed.email.trim().toLowerCase();
      const { matchingUsers } = await resolveSingleUserByEmail(emailLower);
      if (matchingUsers.length === 1) {
        const candidate = matchingUsers[0];
        const now = new Date();
        const cooldownOk =
          !candidate.emailVerificationLastSentAt ||
          now.getTime() - candidate.emailVerificationLastSentAt.getTime() >= VERIFICATION_COOLDOWN_MS;
        if (candidate.isActive && !candidate.isDeleted && !candidate.isEmailVerified && cooldownOk) {
          const rawToken = generateOpaqueToken(32);
          candidate.emailVerificationTokenHash = hashOpaqueToken(rawToken);
          candidate.emailVerificationExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
          candidate.emailVerificationLastSentAt = now;
          await candidate.save();

          await enqueueAndAttemptDelivery({
            recipient: candidate.email,
            template: 'VERIFY_EMAIL',
            payload: {
              fullName: candidate.fullName,
              token: rawToken,
              expiresInHours: 24,
            },
            campusId: candidate.campusId?._id || candidate.campusId || null,
            userId: candidate._id,
          });
        }
      }
    }

    return res.json({
      success: true,
      message: 'If an unverified account matches that email, a verification link has been sent.',
    });
  } catch (err) {
    next(err);
  }
}

export async function forgotPassword(req, res, next) {
  try {
    const { email } = forgotPasswordSchema.parse(req.body || {});
    const emailLower = email.trim().toLowerCase();
    const { matchingUsers } = await resolveSingleUserByEmail(emailLower);

    if (matchingUsers.length === 1) {
      const user = matchingUsers[0];
      const now = new Date();
      const cooldownElapsed =
        !user.passwordResetLastSentAt ||
        now.getTime() - user.passwordResetLastSentAt.getTime() >= RESET_COOLDOWN_MS;

      if (user.isActive && !user.isDeleted && cooldownElapsed) {
        const rawToken = generateOpaqueToken(32);
        user.passwordResetTokenHash = hashOpaqueToken(rawToken);
        user.passwordResetExpiresAt = new Date(now.getTime() + 30 * 60 * 1000);
        user.passwordResetLastSentAt = now;
        await user.save();

        await enqueueAndAttemptDelivery({
          recipient: user.email,
          template: 'RESET_PASSWORD',
          payload: {
            fullName: user.fullName,
            token: rawToken,
            expiresInMinutes: 30,
          },
          campusId: user.campusId?._id || user.campusId || null,
          userId: user._id,
        });

        await AuditLog.create({
          campusId: user.campusId?._id || user.campusId || null,
          actorId: user._id,
          action: 'PASSWORD_RESET_REQUESTED',
          targetType: 'User',
          targetId: user._id,
        });
      }
    }

    return res.json({
      success: true,
      message: 'If an account matches that email, a password reset link has been sent.',
    });
  } catch (err) {
    next(err);
  }
}

export async function resetPassword(req, res, next) {
  try {
    const data = resetPasswordSchema.parse(req.body || {});
    const tokenHash = hashOpaqueToken(data.token);
    const now = new Date();
    const nextPasswordHash = await User.hashPassword(data.newPassword);

    const updatedUser = await User.findOneAndUpdate(
      {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $gt: now },
        isActive: true,
        isDeleted: { $ne: true },
      },
      {
        $set: { passwordHash: nextPasswordHash },
        $inc: { tokenVersion: 1 },
        $unset: {
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
          passwordResetLastSentAt: 1,
        },
      },
      { new: true }
    );

    if (!updatedUser) {
      const expiredMatch = await User.exists({
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $lte: now },
        isDeleted: { $ne: true },
      });

      if (expiredMatch) {
        return res.status(410).json({
          success: false,
          error: {
            code: 'RESET_TOKEN_EXPIRED',
            message: 'This password reset link has expired. Please request a new one.',
          },
        });
      }

      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_RESET_TOKEN',
          message: 'This password reset link is invalid or has already been used.',
        },
      });
    }

    await enqueueAndAttemptDelivery({
      recipient: updatedUser.email,
      template: 'SECURITY_ALERT',
      payload: {
        fullName: updatedUser.fullName,
        title: 'Your password was reset',
        summary: 'Your ClubRelay password was reset via recovery link and all prior sessions were revoked across devices.',
      },
      campusId: updatedUser.campusId || null,
      userId: updatedUser._id,
    });

    await AuditLog.create({
      campusId: updatedUser.campusId || null,
      actorId: updatedUser._id,
      action: 'PASSWORD_RESET_COMPLETED',
      targetType: 'User',
      targetId: updatedUser._id,
      metadata: { sessionsRevoked: true },
    });

    res.clearCookie('cr_auth_token', {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    });
    clearCsrfCookie(res);

    return res.json({
      success: true,
      message: 'Password has been reset cleanly. Sign in with your new password.',
      data: { passwordReset: true },
    });
  } catch (err) {
    next(err);
  }
}

export async function logout(req, res) {
  let token = req.cookies?.cr_auth_token;
  if (!token && req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  // All-device session revocation policy: logout increments tokenVersion in DB when a valid token is presented
  if (token) {
    try {
      const decoded = jwt.verify(token, env.JWT_SECRET);
      if (decoded?.userId) {
        await User.findOneAndUpdate(
          { _id: decoded.userId, isDeleted: { $ne: true } },
          { $inc: { tokenVersion: 1 } }
        );
      }
    } catch {
      // Expired or invalid token still clears client cookies cleanly
    }
  }

  res.clearCookie('cr_auth_token', {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
  clearCsrfCookie(res);

  return res.json({
    success: true,
    message: 'Logged out successfully.',
    data: { revocationPolicy: 'ALL_DEVICES' },
  });
}

export async function getCurrentUser(req, res, next) {
  try {
    const userObj = sanitizeUserForClient(req.user);

    const { memberships, draftClubs, pendingInvitationsCount } = await buildEnrichedUserMemberships(req.user);
    userObj.memberships = memberships;
    userObj.draftClubs = draftClubs;
    userObj.pendingInvitationsCount = pendingInvitationsCount;

    return res.json({
      success: true,
      data: {
        user: userObj,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateActiveClubPreference(req, res, next) {
  try {
    const clubId = req.body?.clubId || null;
    if (clubId) {
      const hasClub = (req.user.memberships || []).some(
        (m) => (m.clubId?._id || m.clubId)?.toString() === String(clubId)
      );
      if (!hasClub && req.user.campusRole !== 'CAMPUS_ADMIN') {
        return res.status(403).json({
          success: false,
          error: { code: 'NOT_A_MEMBER', message: 'You cannot switch to an organization you do not belong to.' },
        });
      }
    }

    req.user.lastActiveClubId = clubId;
    await req.user.save();

    return res.json({
      success: true,
      data: { lastActiveClubId: req.user.lastActiveClubId },
    });
  } catch (err) {
    next(err);
  }
}

export function getClientRedirectUrl(pathAndQuery = '') {
  const rawOrigin = (env.CLIENT_ORIGIN || '').split(',')[0].trim();
  const origin = rawOrigin || 'http://localhost:5173';
  const cleanPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  return `${origin}${cleanPath}`;
}

export function getOAuthCallbackUrl(provider) {
  if (provider === 'google') {
    if (env.GOOGLE_CALLBACK_URL && env.GOOGLE_CALLBACK_URL.trim().length > 0) {
      return env.GOOGLE_CALLBACK_URL.trim();
    }
    if (env.NODE_ENV === 'production') {
      throw new Error('GOOGLE_CALLBACK_URL must be explicitly configured in production.');
    }
    return `http://localhost:${env.PORT}/api/v1/auth/google/callback`;
  }
  if (provider === 'github') {
    if (env.GITHUB_CALLBACK_URL && env.GITHUB_CALLBACK_URL.trim().length > 0) {
      return env.GITHUB_CALLBACK_URL.trim();
    }
    if (env.NODE_ENV === 'production') {
      throw new Error('GITHUB_CALLBACK_URL must be explicitly configured in production.');
    }
    return `http://localhost:${env.PORT}/api/v1/auth/github/callback`;
  }
  throw new Error(`Unsupported OAuth provider: ${provider}`);
}

const GOOGLE_STATE_COOKIE = 'cr_oauth_state_google';
const GITHUB_STATE_COOKIE = 'cr_oauth_state_github';

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 10 * 60 * 1000,
};
const CLEAR_STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
};

export function getProviders(req, res) {
  return res.json({
    success: true,
    data: {
      google: {
        enabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      },
      github: {
        enabled: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      },
    },
  });
}

export function googleAuth(req, res) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'OAUTH_NOT_CONFIGURED',
        message: 'Google authentication is not configured on this server.',
      },
    });
  }

  const state = crypto.randomBytes(24).toString('hex');
  res.cookie(GOOGLE_STATE_COOKIE, state, STATE_COOKIE_OPTIONS);

  const redirectUri = getOAuthCallbackUrl('google');

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
    access_type: 'online',
  });

  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
}

export async function googleCallback(req, res) {
  try {
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      res.clearCookie(GOOGLE_STATE_COOKIE, CLEAR_STATE_COOKIE_OPTIONS);
      return res.redirect(getClientRedirectUrl(`/login?error=${encodeURIComponent(oauthError)}`));
    }

    const savedState = req.cookies[GOOGLE_STATE_COOKIE];
    res.clearCookie(GOOGLE_STATE_COOKIE, CLEAR_STATE_COOKIE_OPTIONS);

    if (!code || !state || !savedState || state !== savedState) {
      return res.redirect(getClientRedirectUrl('/login?error=invalid_state'));
    }

    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return res.redirect(getClientRedirectUrl('/login?error=oauth_not_configured'));
    }

    const redirectUri = getOAuthCallbackUrl('google');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      console.error('[Google OAuth] Token exchange failed');
      return res.redirect(getClientRedirectUrl('/login?error=token_exchange_failed'));
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;

    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!userInfoRes.ok) {
      console.error('[Google OAuth] Userinfo request failed');
      return res.redirect(getClientRedirectUrl('/login?error=userinfo_failed'));
    }

    const userInfo = await userInfoRes.json();

    if (!userInfo.sub) {
      return res.redirect(getClientRedirectUrl('/login?error=userinfo_failed'));
    }

    if (!userInfo.email || userInfo.email_verified !== true) {
      return res.redirect(getClientRedirectUrl('/login?error=unverified_email'));
    }

    return await handleFederatedLogin(req, res, {
      provider: 'GOOGLE',
      providerUserId: String(userInfo.sub),
      email: userInfo.email,
      emailVerified: true,
      fullName: userInfo.name || userInfo.given_name || 'Google User',
      avatarUrl: userInfo.picture || '',
    });
  } catch (err) {
    console.error('[Google OAuth Callback Error]:', err.message);
    return res.redirect(getClientRedirectUrl('/login?error=oauth_failed'));
  }
}

export function githubAuth(req, res) {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'OAUTH_NOT_CONFIGURED',
        message: 'GitHub authentication is not configured on this server.',
      },
    });
  }

  const state = crypto.randomBytes(24).toString('hex');
  res.cookie(GITHUB_STATE_COOKIE, state, STATE_COOKIE_OPTIONS);

  const redirectUri = getOAuthCallbackUrl('github');

  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: 'read:user user:email',
    state,
  });

  return res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

export async function githubCallback(req, res) {
  try {
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      res.clearCookie(GITHUB_STATE_COOKIE, CLEAR_STATE_COOKIE_OPTIONS);
      return res.redirect(getClientRedirectUrl(`/login?error=${encodeURIComponent(oauthError)}`));
    }

    const savedState = req.cookies[GITHUB_STATE_COOKIE];
    res.clearCookie(GITHUB_STATE_COOKIE, CLEAR_STATE_COOKIE_OPTIONS);

    if (!code || !state || !savedState || state !== savedState) {
      return res.redirect(getClientRedirectUrl('/login?error=invalid_state'));
    }

    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return res.redirect(getClientRedirectUrl('/login?error=oauth_not_configured'));
    }

    const redirectUri = getOAuthCallbackUrl('github');

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code: String(code),
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenRes.ok) {
      console.error('[GitHub OAuth] Token exchange failed');
      return res.redirect(getClientRedirectUrl('/login?error=token_exchange_failed'));
    }

    const tokenData = await tokenRes.json();
    if (tokenData.error) {
      return res.redirect(getClientRedirectUrl(`/login?error=${encodeURIComponent(tokenData.error)}`));
    }

    const accessToken = tokenData.access_token;

    const userRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'ClubRelay-App',
      },
    });

    if (!userRes.ok) {
      console.error('[GitHub OAuth] User profile fetch failed');
      return res.redirect(getClientRedirectUrl('/login?error=userinfo_failed'));
    }

    const gitHubUser = await userRes.json();

    if (!gitHubUser.id) {
      return res.redirect(getClientRedirectUrl('/login?error=userinfo_failed'));
    }

    const emailsRes = await fetch('https://api.github.com/user/emails', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'ClubRelay-App',
      },
    });

    if (!emailsRes.ok) {
      return res.redirect(getClientRedirectUrl('/login?error=unverified_email'));
    }

    const emails = await emailsRes.json();
    if (!Array.isArray(emails) || emails.length === 0) {
      return res.redirect(getClientRedirectUrl('/login?error=unverified_email'));
    }

    let verifiedEmail = null;
    const primaryVerified = emails.find((e) => e.primary && e.verified === true);
    if (primaryVerified && primaryVerified.email) {
      verifiedEmail = primaryVerified.email;
    } else {
      const anyVerified = emails.find((e) => e.verified === true);
      if (anyVerified && anyVerified.email) {
        verifiedEmail = anyVerified.email;
      }
    }

    if (!verifiedEmail) {
      return res.redirect(getClientRedirectUrl('/login?error=unverified_email'));
    }

    return await handleFederatedLogin(req, res, {
      provider: 'GITHUB',
      providerUserId: String(gitHubUser.id),
      email: verifiedEmail,
      emailVerified: true,
      fullName: gitHubUser.name || gitHubUser.login || 'GitHub User',
      avatarUrl: gitHubUser.avatar_url || '',
    });
  } catch (err) {
    console.error('[GitHub OAuth Callback Error]:', err.message);
    return res.redirect(getClientRedirectUrl('/login?error=oauth_failed'));
  }
}

async function resolveOAuthPostLoginDestination(user) {
  if (user.campusRole === 'CAMPUS_ADMIN') {
    return '/campus';
  }
  if (user.campusRole === 'FACULTY_COORDINATOR') {
    return '/faculty/approvals';
  }

  const activeMemberships = await getUserActiveMemberships(user._id);
  if (activeMemberships.length === 0) {
    return '/my-work';
  }

  if (user.lastActiveClubId) {
    const preferredId = user.lastActiveClubId.toString();
    const matched = activeMemberships.find((m) => m.clubId === preferredId);
    if (matched) {
      return `/clubs/${matched.clubId}`;
    }
  }

  return `/clubs/${activeMemberships[0].clubId}`;
}

export async function handleFederatedLogin(
  req,
  res,
  { provider, providerUserId, email, emailVerified, fullName, avatarUrl }
) {
  if (emailVerified === false) {
    return res.redirect(getClientRedirectUrl('/login?error=unverified_email'));
  }

  const normalizedEmail = email.toLowerCase().trim();
  const stringId = String(providerUserId);
  const providerConfirmedEmail = emailVerified === true;

  // 1. Existing federated identity
  const federated = await FederatedIdentity.findOne({
    provider,
    providerUserId: stringId,
  }).populate('userId');

  if (federated && federated.userId) {
    const user = federated.userId;
    if (!user.isActive || user.isDeleted) {
      return res.redirect(getClientRedirectUrl('/login?error=account_deactivated'));
    }

    // Never elevate platformRole or campusRole on login; only record email verification if explicitly confirmed by provider
    user.lastLoginAt = new Date();
    if (providerConfirmedEmail && !user.isEmailVerified && user.email === normalizedEmail) {
      user.isEmailVerified = true;
      user.emailVerifiedAt = new Date();
      user.emailVerificationRequired = false;
    }
    await user.save();

    setSessionCookies(res, user);

    const destination = await resolveOAuthPostLoginDestination(user);
    return res.redirect(getClientRedirectUrl(destination));
  }

  // 2. Existing ClubRelay account resolution
  const candidateUsers = await User.find({ email: normalizedEmail, isDeleted: { $ne: true } });
  const emailDomain = normalizedEmail.split('@')[1];

  if (!emailDomain) {
    return res.redirect(getClientRedirectUrl('/login?error=invalid_email_domain'));
  }

  const matchingCampuses = await findCampusesByDomain(emailDomain);

  if (candidateUsers.length > 0) {
    if (matchingCampuses.length === 0) {
      return res.redirect(getClientRedirectUrl('/login?error=no_campus_found'));
    }

    if (matchingCampuses.length > 1) {
      return res.redirect(getClientRedirectUrl('/login?error=ambiguous_campus'));
    }

    const resolvedCampus = matchingCampuses[0];
    const campusUsers = candidateUsers.filter((u) => u.campusId?.equals?.(resolvedCampus._id));

    if (candidateUsers.length > 1 || campusUsers.length !== 1) {
      return res.redirect(getClientRedirectUrl('/login?error=ambiguous_account'));
    }

    const user = campusUsers[0];

    if (!user.isActive || user.isDeleted) {
      return res.redirect(getClientRedirectUrl('/login?error=account_deactivated'));
    }

    let session = null;
    try {
      session = await mongoose.startSession();
      await session.withTransaction(async () => {
        const existingLink = await FederatedIdentity.findOne({
          provider,
          providerUserId: stringId,
        }).session(session);

        if (!existingLink) {
          await FederatedIdentity.create(
            [
              {
                userId: user._id,
                provider,
                providerUserId: stringId,
                email: normalizedEmail,
              },
            ],
            { session }
          );
        }

        user.lastLoginAt = new Date();
        if (!user.isEmailVerified) {
          user.isEmailVerified = true;
          user.emailVerifiedAt = new Date();
          user.emailVerificationRequired = false;
        }
        await user.save({ session });
      });
    } catch (err) {
      if (err.code === 11000) {
        console.warn('[handleFederatedLogin] Duplicate key race on FederatedIdentity linking');
      } else {
        console.error('[handleFederatedLogin] Transaction failed during account linking:', err.message);
        return res.redirect(getClientRedirectUrl('/login?error=linking_failed'));
      }
    } finally {
      if (session) {
        await session.endSession();
      }
    }

    setSessionCookies(res, user);

    const destination = await resolveOAuthPostLoginDestination(user);
    return res.redirect(getClientRedirectUrl(destination));
  }

  // 3. New student account registration
  if (matchingCampuses.length === 0) {
    return res.redirect(getClientRedirectUrl('/login?error=no_campus_found'));
  }

  if (matchingCampuses.length > 1) {
    return res.redirect(getClientRedirectUrl('/login?error=ambiguous_campus'));
  }

  const campus = matchingCampuses[0];

  if (campus.settings && campus.settings.allowSelfRegistration === false) {
    return res.redirect(getClientRedirectUrl('/login?error=registration_disabled'));
  }

  let newUser = null;
  let session = null;
  try {
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const [createdUser] = await User.create(
        [
          {
            campusId: campus._id,
            fullName: fullName || 'Student Member',
            email: normalizedEmail,
            campusRole: 'STUDENT',
            platformRole: 'NONE',
            avatarUrl: avatarUrl || '',
            isActive: true,
            isEmailVerified: providerConfirmedEmail,
            emailVerifiedAt: providerConfirmedEmail ? new Date() : null,
            emailVerificationRequired: !providerConfirmedEmail,
            lastLoginAt: new Date(),
            passwordHash: null,
          },
        ],
        { session }
      );

      await FederatedIdentity.create(
        [
          {
            userId: createdUser._id,
            provider,
            providerUserId: stringId,
            email: normalizedEmail,
          },
        ],
        { session }
      );

      newUser = createdUser;
    });
  } catch (err) {
    console.error('[handleFederatedLogin] Transaction failed during new user creation:', err.message);
    return res.redirect(getClientRedirectUrl('/login?error=registration_failed'));
  } finally {
    if (session) {
      await session.endSession();
    }
  }

  if (!newUser) {
    return res.redirect(getClientRedirectUrl('/login?error=registration_failed'));
  }

  setSessionCookies(res, newUser);

  return res.redirect(getClientRedirectUrl('/my-work'));
}
