import mongoose from 'mongoose';
import { z } from 'zod';
import {
  AuditLog,
  Club,
  ClubJoinRequest,
  ClubMembership,
  ClubPositionAssignment,
  FederatedIdentity,
  Membership,
  User,
} from '../models/index.js';
import {
  generateOpaqueToken,
  generateToken,
  hashOpaqueToken,
  sanitizeUserForClient,
} from '../middleware/auth.js';
import { clearCsrfCookie, issueCsrfCookie } from '../middleware/csrf.js';
import { env } from '../config/env.js';
import { dispatchOutboxBatch, enqueueEmail } from '../services/emailService.js';
import { withSerializableTransaction } from '../services/membershipService.js';
import { findCampusesByDomain } from '../utils/campusDomain.js';

const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

const CLEAR_AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
};

const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120).optional(),
    department: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).optional(),
    avatarUrl: z
      .string()
      .trim()
      .max(500)
      .refine(
        (v) => v === '' || /^https?:\/\//i.test(v),
        'Avatar URL must start with http:// or https://'
      )
      .optional(),
  })
  .strict();

const changeEmailSchema = z
  .object({
    newEmail: z.string().trim().email('Please provide a valid email address.'),
    currentPassword: z.string().min(1).optional(),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.'),
    newPassword: z.string().min(8, 'New password must be at least 8 characters long.').max(128),
  })
  .strict();

const deactivateAccountSchema = z
  .object({
    password: z.string().min(1).optional(),
    confirmation: z.string().optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

const deleteAccountSchema = z
  .object({
    password: z.string().min(1).optional(),
    confirmation: z.literal('DELETE', {
      errorMap: () => ({ message: 'Type DELETE to confirm account deletion.' }),
    }),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export async function getAccountOverview(req, res, next) {
  try {
    const [linkedProviders, ownedActiveClubCount] = await Promise.all([
      FederatedIdentity.find({ userId: req.user._id }).select('provider email createdAt').lean(),
      Club.countDocuments({
        workspaceOwnerId: req.user._id,
        status: { $ne: 'ARCHIVED' },
      }),
    ]);

    return res.json({
      success: true,
      data: {
        account: {
          ...sanitizeUserForClient(req.user),
          hasPassword: Boolean(req.user.passwordHash),
          linkedProviders,
          ownedActiveClubCount,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateAccountProfile(req, res, next) {
  try {
    const data = updateProfileSchema.parse(req.body);
    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'EMPTY_UPDATE', message: 'Provide at least one editable profile field.' },
      });
    }

    const updatedFields = [];
    if (data.fullName !== undefined) {
      req.user.fullName = data.fullName;
      updatedFields.push('fullName');
    }
    if (data.department !== undefined) {
      req.user.department = data.department;
      updatedFields.push('department');
    }
    if (data.phone !== undefined) {
      req.user.phone = data.phone;
      updatedFields.push('phone');
    }
    if (data.avatarUrl !== undefined) {
      req.user.avatarUrl = data.avatarUrl;
      updatedFields.push('avatarUrl');
    }

    await req.user.save();

    await AuditLog.create({
      campusId: req.campusId || null,
      actorId: req.user._id,
      action: 'ACCOUNT_PROFILE_UPDATED',
      targetType: 'User',
      targetId: req.user._id,
      metadata: { updatedFields },
    });

    return res.json({
      success: true,
      message: 'Profile updated successfully.',
      data: { user: sanitizeUserForClient(req.user) },
    });
  } catch (err) {
    next(err);
  }
}

export async function changeAccountEmail(req, res, next) {
  try {
    const data = changeEmailSchema.parse(req.body);
    const nextEmail = data.newEmail.trim().toLowerCase();
    const previousEmail = req.user.email.toLowerCase();

    if (nextEmail === previousEmail) {
      return res.status(400).json({
        success: false,
        error: { code: 'EMAIL_UNCHANGED', message: 'The new email address matches your current email.' },
      });
    }

    if (req.user.passwordHash) {
      if (!data.currentPassword || !(await req.user.comparePassword(data.currentPassword))) {
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Current password is incorrect.' },
        });
      }
    }

    const nextDomain = nextEmail.split('@')[1] || '';
    if (req.user.campusId) {
      const domainCampuses = await findCampusesByDomain(nextDomain);
      const belongsToCurrentCampus = domainCampuses.some(
        (c) => c._id.toString() === (req.user.campusId._id || req.user.campusId).toString()
      );
      if (!belongsToCurrentCampus) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'CAMPUS_EMAIL_DOMAIN_MISMATCH',
            message: 'New email must belong to your institution domain.',
          },
        });
      }
    }

    const existingConflict = await User.exists({
      _id: { $ne: req.user._id },
      campusId: req.campusId || null,
      email: nextEmail,
    });
    if (existingConflict) {
      return res.status(409).json({
        success: false,
        error: { code: 'EMAIL_IN_USE', message: 'Another account on this workspace already uses that email.' },
      });
    }

    const rawToken = generateOpaqueToken(32);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    await withSerializableTransaction(async (session) => {
      await User.findByIdAndUpdate(
        req.user._id,
        {
          $set: {
            email: nextEmail,
            isEmailVerified: false,
            emailVerifiedAt: null,
            emailVerificationRequired: true,
            emailVerificationTokenHash: hashOpaqueToken(rawToken),
            emailVerificationExpiresAt: expiresAt,
            emailVerificationLastSentAt: now,
          },
        },
        { session }
      );

      await enqueueEmail({
        recipient: nextEmail,
        template: 'VERIFY_EMAIL',
        payload: {
          fullName: req.user.fullName,
          token: rawToken,
          expiresInHours: 24,
        },
        campusId: req.campusId || null,
        userId: req.user._id,
        session,
      });

      await enqueueEmail({
        recipient: previousEmail,
        template: 'SECURITY_ALERT',
        payload: {
          fullName: req.user.fullName,
          title: 'Primary email address updated',
          summary: `Your ClubRelay email address was changed to ${nextEmail}. Re-verification has been sent to your new address.`,
        },
        campusId: req.campusId || null,
        userId: req.user._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.campusId || null,
            actorId: req.user._id,
            action: 'ACCOUNT_EMAIL_CHANGED',
            targetType: 'User',
            targetId: req.user._id,
            metadata: { verificationRequired: true },
          },
        ],
        { session }
      );
    });

    await dispatchOutboxBatch({ limit: 5 });

    const freshUser = await User.findById(req.user._id).populate('campusId');

    return res.json({
      success: true,
      message: 'Email address updated. Please check your inbox to verify the new address.',
      data: { user: sanitizeUserForClient(freshUser) },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        error: { code: 'EMAIL_IN_USE', message: 'That email address is already registered.' },
      });
    }
    next(err);
  }
}

export async function changePassword(req, res, next) {
  try {
    const data = changePasswordSchema.parse(req.body);
    const user = req.user;

    if (!user.passwordHash) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'PASSWORD_NOT_SET',
          message: 'This account uses social sign-in. Use Forgot Password to set a local password.',
        },
      });
    }

    const matchesCurrent = await user.comparePassword(data.currentPassword);
    if (!matchesCurrent) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Current password is incorrect.' },
      });
    }

    const matchesOld = await user.comparePassword(data.newPassword);
    if (matchesOld) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'PASSWORD_REUSE_NOT_ALLOWED',
          message: 'New password must differ from your current password.',
        },
      });
    }

    const newHash = await User.hashPassword(data.newPassword);

    const updatedUser = await withSerializableTransaction(async (session) => {
      const saved = await User.findOneAndUpdate(
        { _id: user._id, isActive: true, isDeleted: { $ne: true } },
        {
          $set: { passwordHash: newHash },
          $inc: { tokenVersion: 1 },
          $unset: {
            passwordResetTokenHash: 1,
            passwordResetExpiresAt: 1,
            passwordResetLastSentAt: 1,
          },
        },
        { new: true, session }
      ).populate('campusId');

      await enqueueEmail({
        recipient: saved.email,
        template: 'SECURITY_ALERT',
        payload: {
          fullName: saved.fullName,
          title: 'Your password was changed',
          summary: 'Your ClubRelay account password was updated and all previous sessions were signed out.',
        },
        campusId: req.campusId || null,
        userId: saved._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.campusId || null,
            actorId: saved._id,
            action: 'ACCOUNT_PASSWORD_CHANGED',
            targetType: 'User',
            targetId: saved._id,
            metadata: { sessionsRevoked: true },
          },
        ],
        { session }
      );

      return saved;
    });

    await dispatchOutboxBatch({ limit: 5 });

    const newJwt = generateToken(updatedUser);
    res.cookie('cr_auth_token', newJwt, AUTH_COOKIE_OPTIONS);
    issueCsrfCookie(res);

    return res.json({
      success: true,
      message: 'Password updated. All previous sessions have been invalidated.',
      data: { sessionsRevoked: true },
    });
  } catch (err) {
    next(err);
  }
}

async function assertRecentCredentialForDestructiveAction(user, body) {
  if (user.passwordHash) {
    if (!body.password || !(await user.comparePassword(body.password))) {
      const err = new Error('Current password confirmation is required.');
      err.statusCode = 401;
      err.code = 'REAUTHENTICATION_REQUIRED';
      throw err;
    }
  } else if (body.confirmation !== 'DELETE' && body.confirmation !== 'DEACTIVATE') {
    const err = new Error('Explicit confirmation phrase is required for passwordless accounts.');
    err.statusCode = 400;
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }
}

export async function deactivateAccount(req, res, next) {
  try {
    const data = deactivateAccountSchema.parse(req.body || {});
    const user = req.user;

    await assertRecentCredentialForDestructiveAction(user, data);

    const ownedClubCount = await Club.countDocuments({
      workspaceOwnerId: user._id,
      status: { $ne: 'ARCHIVED' },
    });
    if (ownedClubCount > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'WORKSPACE_OWNERSHIP_TRANSFER_REQUIRED',
          message:
            'Transfer primary workspace ownership of your active organizations before deactivating your account.',
        },
      });
    }

    const now = new Date();
    const reason = data.reason || 'User deactivated account';

    await withSerializableTransaction(async (session) => {
      await User.findByIdAndUpdate(
        user._id,
        {
          $set: {
            isActive: false,
            deactivatedAt: now,
            deactivationReason: reason,
          },
          $inc: { tokenVersion: 1 },
        },
        { session }
      );

      await ClubPositionAssignment.updateMany(
        { userId: user._id, status: 'ACTIVE' },
        { $set: { status: 'ENDED', endedAt: now } },
        { session }
      );

      await ClubMembership.updateMany(
        { userId: user._id, status: { $ne: 'LEFT' } },
        { $set: { status: 'LEFT', leftAt: now, leftReason: reason } },
        { session }
      );

      await Membership.updateMany(
        { userId: user._id, status: 'ACTIVE' },
        { $set: { status: 'ALUMNI' } },
        { session }
      );

      await enqueueEmail({
        recipient: user.email,
        template: 'SECURITY_ALERT',
        payload: {
          fullName: user.fullName,
          title: 'Account deactivated',
          summary: 'Your ClubRelay account has been deactivated and all active sessions were revoked. Organization records and audit logs remain preserved.',
        },
        campusId: req.campusId || null,
        userId: user._id,
        session,
      });

      await AuditLog.create(
        [
          {
            campusId: req.campusId || null,
            actorId: user._id,
            action: 'ACCOUNT_DEACTIVATED',
            targetType: 'User',
            targetId: user._id,
            metadata: { sessionsRevoked: true },
          },
        ],
        { session }
      );
    });

    await dispatchOutboxBatch({ limit: 5 });

    res.clearCookie('cr_auth_token', CLEAR_AUTH_COOKIE_OPTIONS);
    clearCsrfCookie(res);

    return res.json({
      success: true,
      message: 'Your account has been deactivated and all sessions were revoked.',
      data: { deactivated: true },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'ACCOUNT_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function deleteAccount(req, res, next) {
  try {
    const data = deleteAccountSchema.parse(req.body || {});
    const user = req.user;

    await assertRecentCredentialForDestructiveAction(user, data);

    const ownedClubCount = await Club.countDocuments({
      workspaceOwnerId: user._id,
      status: { $ne: 'ARCHIVED' },
    });
    if (ownedClubCount > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'WORKSPACE_OWNERSHIP_TRANSFER_REQUIRED',
          message:
            'Transfer primary workspace ownership of your active organizations before deleting your account.',
        },
      });
    }

    const now = new Date();
    const originalEmail = user.email;
    const originalName = user.fullName;
    const reason = data.reason || 'Self-service account deletion';
    const anonymizedEmail = `deleted.${user._id.toString()}@deleted.invalid`;

    await withSerializableTransaction(async (session) => {
      await enqueueEmail({
        recipient: originalEmail,
        template: 'SECURITY_ALERT',
        payload: {
          fullName: originalName,
          title: 'Account deleted and anonymized',
          summary: 'Your personal profile and login credentials have been deleted from ClubRelay while retaining required organization and audit records.',
        },
        campusId: req.campusId || null,
        userId: user._id,
        session,
      });

      await FederatedIdentity.deleteMany({ userId: user._id }, { session });

      await ClubPositionAssignment.updateMany(
        { userId: user._id, status: 'ACTIVE' },
        { $set: { status: 'ENDED', endedAt: now } },
        { session }
      );

      await ClubMembership.updateMany(
        { userId: user._id, status: { $ne: 'LEFT' } },
        { $set: { status: 'LEFT', leftAt: now, leftReason: 'Account deleted' } },
        { session }
      );

      await Membership.updateMany(
        { userId: user._id, status: 'ACTIVE' },
        { $set: { status: 'REVOKED' } },
        { session }
      );

      await ClubJoinRequest.updateMany(
        { userId: user._id, status: 'PENDING' },
        { $set: { status: 'WITHDRAWN', withdrawnAt: now } },
        { session }
      );

      // Retain institutional references & AuditLog history by de-identifying User PII rather than cascading club data
      await User.findByIdAndUpdate(
        user._id,
        {
          $set: {
            fullName: 'Deleted User',
            email: anonymizedEmail,
            passwordHash: null,
            phone: '',
            avatarUrl: '',
            department: '',
            platformRole: 'NONE',
            isActive: false,
            isDeleted: true,
            deletedAt: now,
            deletionReason: reason,
            isEmailVerified: false,
            emailVerificationRequired: false,
          },
          $inc: { tokenVersion: 1 },
          $unset: {
            emailVerificationTokenHash: 1,
            emailVerificationExpiresAt: 1,
            emailVerificationLastSentAt: 1,
            passwordResetTokenHash: 1,
            passwordResetExpiresAt: 1,
            passwordResetLastSentAt: 1,
            lastActiveClubId: 1,
          },
        },
        { session }
      );

      await AuditLog.create(
        [
          {
            campusId: req.campusId || null,
            actorId: user._id,
            action: 'ACCOUNT_DELETED_DEIDENTIFIED',
            targetType: 'User',
            targetId: user._id,
            metadata: {
              retainedInstitutionalHistory: true,
              sessionsRevoked: true,
            },
          },
        ],
        { session }
      );
    });

    await dispatchOutboxBatch({ limit: 5 });

    res.clearCookie('cr_auth_token', CLEAR_AUTH_COOKIE_OPTIONS);
    clearCsrfCookie(res);

    return res.json({
      success: true,
      message: 'Your account has been deleted and anonymized while preserving institutional audit history.',
      data: { deleted: true },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'ACCOUNT_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function ensureVerifiedEmailOrReject(userId) {
  const user = await User.findById(userId).select('isEmailVerified emailVerificationRequired');
  if (user && user.emailVerificationRequired && !user.isEmailVerified) {
    const err = new Error('Please verify your email address first.');
    err.statusCode = 403;
    err.code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }
}

export { mongoose };

