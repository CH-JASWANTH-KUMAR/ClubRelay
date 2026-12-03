import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { env, validateEnvironment } from '../config/env.js';
import {
  AcademicTerm,
  Campus,
  Club,
  ClubInvitation,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  EmailOutbox,
  Notification,
  User,
} from '../models/index.js';
import {
  clearSentMockEmails,
  dispatchOutboxBatch,
  enqueueEmail,
  getActiveEmailProvider,
  getSentMockEmails,
} from '../services/emailService.js';

const BASE_PROD_ENV = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a_very_long_production_secret_32_characters_minimum!',
  CSRF_SECRET: 'b_very_long_production_csrf_secret_32_characters_min!',
  CLIENT_ORIGIN: 'https://clubrelay.vercel.app',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.mongodb.net/prod',
};

describe('Optional Email Delivery Feature Flag (Backend)', () => {
  let campus;
  let term;
  let club;
  let owner;
  let ownerCookie;
  let originalEmailEnabled;
  let originalWorkerSecret;

  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    clearSentMockEmails();
    await disconnectDB();
  });

  beforeEach(async () => {
    originalEmailEnabled = env.EMAIL_ENABLED;
    originalWorkerSecret = env.EMAIL_WORKER_SECRET;
    clearSentMockEmails();

    await Promise.all([
      Notification.deleteMany({}),
      EmailOutbox.deleteMany({}),
      ClubInvitation.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campus = await Campus.create({
      name: 'Email Flag University',
      slug: 'email-flag-univ',
      domain: 'emailflag.edu',
    });

    term = await AcademicTerm.create({
      campusId: campus._id,
      clubId: null,
      name: '2026-2027',
      startDate: new Date('2026-08-01'),
      endDate: new Date('2027-07-31'),
      isCurrent: true,
    });

    const passwordHash = await User.hashPassword('Password123!');
    owner = await User.create({
      campusId: campus._id,
      fullName: 'Owner User',
      email: 'owner@emailflag.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });

    club = await Club.create({
      campusId: campus._id,
      name: 'Email Flag Robotics',
      code: 'EFR',
      slug: 'email-flag-robotics',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: owner._id,
      activeTermId: term._id,
    });

    const pos = await ClubPosition.create({
      campusId: campus._id,
      clubId: club._id,
      name: 'President',
      slug: 'president',
      permissions: ['club.view_overview', 'members.invite', 'events.view'],
      isActive: true,
    });

    const cm = await ClubMembership.create({
      campusId: campus._id,
      clubId: club._id,
      userId: owner._id,
      status: 'ACTIVE',
    });

    await ClubPositionAssignment.create({
      campusId: campus._id,
      clubId: club._id,
      membershipId: cm._id,
      userId: owner._id,
      positionId: pos._id,
      status: 'ACTIVE',
    });

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'owner@emailflag.edu',
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    ownerCookie = loginRes.headers['set-cookie'];
  });

  afterEach(() => {
    env.EMAIL_ENABLED = originalEmailEnabled;
    env.EMAIL_WORKER_SECRET = originalWorkerSecret;
  });

  describe('Environment Validation', () => {
    it('allows Render production startup without Resend or R2 credentials when EMAIL_ENABLED and ATTACHMENTS_ENABLED are omitted/false', () => {
      const result = validateEnvironment({ ...BASE_PROD_ENV });
      expect(result.success).toBe(true);
      expect(result.data.EMAIL_ENABLED).toBe(false);
      expect(result.data.EMAIL_PROVIDER).toBe('disabled');
      expect(result.data.ATTACHMENTS_ENABLED).toBe(false);
    });

    it('fails production validation when EMAIL_ENABLED=true and Resend credentials are missing', () => {
      const result = validateEnvironment({
        ...BASE_PROD_ENV,
        EMAIL_ENABLED: 'true',
      });
      expect(result.success).toBe(false);
    });

    it('passes production validation when EMAIL_ENABLED=true with valid Resend configuration', () => {
      const result = validateEnvironment({
        ...BASE_PROD_ENV,
        EMAIL_ENABLED: 'true',
        EMAIL_PROVIDER: 'resend',
        EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
        RESEND_API_KEY: 're_test_valid_placeholder_key',
        EMAIL_OUTBOX_ENCRYPTION_KEY: 'c_very_long_outbox_encryption_key_32_characters_min!',
      });
      expect(result.success).toBe(true);
      expect(result.data.EMAIL_ENABLED).toBe(true);
      expect(result.data.EMAIL_PROVIDER).toBe('resend');
    });

    it('preserves MockEmailProvider defaults in development and test', () => {
      const devResult = validateEnvironment({ NODE_ENV: 'development' });
      expect(devResult.success).toBe(true);
      expect(devResult.data.EMAIL_ENABLED).toBe(true);
      expect(devResult.data.EMAIL_PROVIDER).toBe('mock');

      const testResult = validateEnvironment({ NODE_ENV: 'test' });
      expect(testResult.success).toBe(true);
      expect(testResult.data.EMAIL_ENABLED).toBe(true);
      expect(testResult.data.EMAIL_PROVIDER).toBe('mock');
    });
  });

  describe('Registration, Verification Semantics, Guards & Outbox Safety', () => {
    it('allows registration with isEmailVerified=false and emailVerificationRequired=false without tokens or outbox rows, and allows login', async () => {
      env.EMAIL_ENABLED = false;

      const regRes = await request(app).post('/api/v1/auth/register').send({
        fullName: 'Showcase Student',
        email: 'showcase@emailflag.edu',
        password: 'Password123!',
      });

      expect(regRes.status).toBe(201);
      expect(regRes.body.data.registered).toBe(true);
      expect(regRes.body.data.verificationSent).toBe(false);
      expect(regRes.body.data.emailEnabled).toBe(false);
      expect(regRes.body.data.emailVerificationRequired).toBe(false);

      const created = await User.findOne({ email: 'showcase@emailflag.edu' }).lean();
      expect(created).toBeTruthy();
      expect(created.isEmailVerified).toBe(false);
      expect(created.emailVerificationRequired).toBe(false);
      expect(created.emailVerificationTokenHash).toBeNull();

      expect(await EmailOutbox.countDocuments({ userId: created._id })).toBe(0);
      expect(getSentMockEmails()).toHaveLength(0);

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: 'showcase@emailflag.edu',
        password: 'Password123!',
      });
      expect(loginRes.status).toBe(200);
      const userCookie = loginRes.headers['set-cookie'];

      // Security regression: cannot mark self verified via profile PATCH
      const patchRes = await request(app)
        .patch('/api/v1/auth/account/profile')
        .set('Cookie', userCookie)
        .send({ fullName: 'Showcase Updated', isEmailVerified: true });
      expect(patchRes.status).toBe(400);
      expect((await User.findById(created._id)).isEmailVerified).toBe(false);
    });

    it('continues enforcing requireVerifiedEmail for existing accounts that still require verification', async () => {
      const passwordHash = await User.hashPassword('Password123!');
      await User.create({
        campusId: campus._id,
        fullName: 'Pending Verification User',
        email: 'pending@emailflag.edu',
        passwordHash,
        campusRole: 'STUDENT',
        isActive: true,
        isEmailVerified: false,
        emailVerificationRequired: true,
      });

      env.EMAIL_ENABLED = false;

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: 'pending@emailflag.edu',
        password: 'Password123!',
      });
      expect(loginRes.status).toBe(200);

      const draftRes = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', loginRes.headers['set-cookie'])
        .send({ name: 'Blocked Club', category: 'TECHNICAL' });
      expect(draftRes.status).toBe(403);
      expect(draftRes.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    });

    it('returns 503 EMAIL_DISABLED for verify, resend, forgot-password, reset-password, change-email, invite resend, and worker dispatch without deleting pending outbox records', async () => {
      // Pre-seed a pending outbox item while enabled
      const queued = await enqueueEmail({
        recipient: 'queued@emailflag.edu',
        template: 'SECURITY_ALERT',
        payload: { fullName: 'Queued User', title: 'Test', summary: 'Pre-existing job' },
        campusId: campus._id,
        userId: owner._id,
      });
      expect(queued._id).toBeTruthy();

      env.EMAIL_ENABLED = false;
      env.EMAIL_WORKER_SECRET = 'worker_secret_at_least_32_characters_long_12345';

      expect(() => getActiveEmailProvider()).toThrow();

      const verifyRes = await request(app).post('/api/v1/auth/verify-email').send({ token: 'abc' });
      expect(verifyRes.status).toBe(503);
      expect(verifyRes.body.error.code).toBe('EMAIL_DISABLED');

      const resendRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'owner@emailflag.edu' });
      expect(resendRes.status).toBe(503);
      expect(resendRes.body.error.code).toBe('EMAIL_DISABLED');

      const forgotRes = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'owner@emailflag.edu' });
      expect(forgotRes.status).toBe(503);
      expect(forgotRes.body.error.code).toBe('EMAIL_DISABLED');
      expect((await User.findById(owner._id)).passwordResetTokenHash).toBeNull();

      const resetRes = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: 'abc', newPassword: 'NewPassword123!' });
      expect(resetRes.status).toBe(503);
      expect(resetRes.body.error.code).toBe('EMAIL_DISABLED');

      const changeEmailRes = await request(app)
        .post('/api/v1/auth/account/change-email')
        .set('Cookie', ownerCookie)
        .send({ newEmail: 'newowner@emailflag.edu', currentPassword: 'Password123!' });
      expect(changeEmailRes.status).toBe(503);
      expect(changeEmailRes.body.error.code).toBe('EMAIL_DISABLED');

      // Creating an invitation still succeeds with manual inviteUrl and deliveryStatus='EMAIL_DISABLED'
      const invRes = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations`)
        .set('Cookie', ownerCookie)
        .send({ email: 'invitee@emailflag.edu' });
      expect(invRes.status).toBe(201);
      expect(invRes.body.data.deliveryStatus).toBe('EMAIL_DISABLED');
      expect(invRes.body.data.inviteUrl).toContain('/invitations/accept?token=');

      const invResendRes = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations/${invRes.body.data.invitation._id}/resend`)
        .set('Cookie', ownerCookie);
      expect(invResendRes.status).toBe(503);
      expect(invResendRes.body.error.code).toBe('EMAIL_DISABLED');

      // Worker endpoint & batch dispatch do not send or delete pending outbox rows
      const workerRes = await request(app)
        .post('/api/v1/internal/email/dispatch')
        .set('X-Email-Worker-Secret', env.EMAIL_WORKER_SECRET)
        .send({ limit: 10 });
      expect(workerRes.status).toBe(503);
      expect(workerRes.body.error.code).toBe('EMAIL_DISABLED');

      expect(await dispatchOutboxBatch({ limit: 10 })).toEqual([]);
      const stillPending = await EmailOutbox.findById(queued._id).lean();
      expect(stillPending).toBeTruthy();
      expect(stillPending.status).toBe('PENDING');
      expect(getSentMockEmails()).toHaveLength(0);

      // In-app notifications continue operating normally
      await Notification.create({
        campusId: campus._id,
        clubId: club._id,
        userId: owner._id,
        type: 'TASK',
        title: 'In-app works',
        message: 'Email is disabled but in-app notifications work.',
      });
      const notifRes = await request(app).get('/api/v1/notifications').set('Cookie', ownerCookie);
      expect(notifRes.status).toBe(200);
      const notifList = notifRes.body.data.notifications || notifRes.body.data.items;
      expect(notifList.length).toBeGreaterThanOrEqual(1);

      // Re-enabling restores outbox dispatch
      env.EMAIL_ENABLED = true;
      const dispatched = await dispatchOutboxBatch({ limit: 10 });
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].status).toBe('SENT');
      expect(getSentMockEmails()).toHaveLength(1);
    });
  });
});
