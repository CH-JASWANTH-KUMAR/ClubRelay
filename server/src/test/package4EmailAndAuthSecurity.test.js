import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { env, validateEnvironment } from '../config/env.js';
import {
  AuditLog,
  Campus,
  Club,
  ClubInvitation,
  ClubJoinRequest,
  ClubMembership,
  ClubPosition,
  Decision,
  EmailOutbox,
  Event,
  FederatedIdentity,
  KnowledgeItem,
  User,
} from '../models/index.js';
import { bootstrapPlatformAdmin } from '../services/bootstrapService.js';
import {
  clearSentMockEmails,
  dispatchOutboxBatch,
  enqueueEmail,
  getSentMockEmails,
  processNextOutboxJob,
  setMockEmailFailureHook,
} from '../services/emailService.js';
import { getLegacyEmailVerificationReport } from '../services/migrationService.js';
import { generateToken } from '../middleware/auth.js';
import { handleFederatedLogin } from '../controllers/authController.js';

function extractCookieValue(setCookies, name) {
  const arr = Array.isArray(setCookies) ? setCookies : [setCookies];
  for (const item of arr) {
    const match = String(item || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    if (match && match[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

describe('Package 4: Transactional Email, Account Lifecycle, JWT Revocation & CSRF Security', () => {
  let campus;
  let term;
  let adminUser;
  let clubOwner;
  let verifiedMember;

  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    setMockEmailFailureHook(null);
    await disconnectDB();
  });

  beforeEach(async () => {
    setMockEmailFailureHook(null);
    clearSentMockEmails();
    await Promise.all([
      EmailOutbox.deleteMany({}),
      AuditLog.deleteMany({}),
      ClubJoinRequest.deleteMany({}),
      ClubInvitation.deleteMany({}),
      ClubMembership.deleteMany({}),
      ClubPosition.deleteMany({}),
      Decision.deleteMany({}),
      KnowledgeItem.deleteMany({}),
      Event.deleteMany({}),
      Club.deleteMany({}),
      FederatedIdentity.deleteMany({}),
      User.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    const { AcademicTerm } = await import('../models/index.js');
    await AcademicTerm.deleteMany({});

    campus = await Campus.create({
      name: 'Pacific Security University',
      slug: 'psu-sec',
      domain: 'psusec.edu',
      settings: { allowSelfRegistration: true, allowStudentClubCreation: true },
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
    adminUser = await User.create({
      campusId: campus._id,
      fullName: 'Campus Admin',
      email: 'admin@psusec.edu',
      passwordHash,
      campusRole: 'CAMPUS_ADMIN',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });

    clubOwner = await User.create({
      campusId: campus._id,
      fullName: 'Olivia Owner',
      email: 'olivia@psusec.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });

    verifiedMember = await User.create({
      campusId: campus._id,
      fullName: 'Vikram Verified',
      email: 'vikram@psusec.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });
  });

  async function loginWithSession(email, password = 'Password123!') {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    const setCookies = res.headers['set-cookie'];
    const authToken = extractCookieValue(setCookies, 'cr_auth_token');
    const csrfToken = extractCookieValue(setCookies, 'cr_csrf_token');
    return {
      cookies: setCookies,
      authToken,
      csrfToken,
      cookieHeader: `cr_auth_token=${authToken}; cr_csrf_token=${csrfToken}`,
    };
  }

  describe('Security Precheck: Platform Admin Provisioning & Environment Config', () => {
    it('prevents normal registration or profile updates from assigning PLATFORM_ADMIN and enforces single-use controlled bootstrap', async () => {
      // 1. Register attempt with injected platformRole forces NONE
      const regRes = await request(app).post('/api/v1/auth/register').send({
        fullName: 'Attempted Escalator',
        email: 'escalator@psusec.edu',
        password: 'Password123!',
        platformRole: 'PLATFORM_ADMIN',
        isAdmin: true,
      });
      expect(regRes.status).toBe(201);
      const regUser = await User.findOne({ email: 'escalator@psusec.edu' });
      expect(regUser.platformRole).toBe('NONE');

      // 2. Profile PATCH strictly rejects platformRole, campusRole, isEmailVerified, tokenVersion
      const memberSess = await loginWithSession(verifiedMember.email);
      const profInject = await request(app)
        .patch('/api/v1/auth/account/profile')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ fullName: 'Hacked Name', platformRole: 'PLATFORM_ADMIN' });
      expect(profInject.status).toBe(400);
      expect((await User.findById(verifiedMember._id)).platformRole).toBe('NONE');

      // 3. Bootstrap disabled by default
      await expect(
        bootstrapPlatformAdmin({
          email: verifiedMember.email,
          providedSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
          configuredSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
        })
      ).rejects.toMatchObject({ code: 'BOOTSTRAP_DISABLED' });

      // 4. Rejects unverified target user
      await expect(
        bootstrapPlatformAdmin({
          email: 'escalator@psusec.edu',
          enabled: 'true',
          configuredSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
          providedSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
        })
      ).rejects.toMatchObject({ code: 'TARGET_EMAIL_UNVERIFIED' });

      // 5. Rejects invalid secret
      await expect(
        bootstrapPlatformAdmin({
          email: verifiedMember.email,
          enabled: 'true',
          configuredSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
          providedSecret: 'wrong_secret_value_minimum_32_characters_long!',
        })
      ).rejects.toMatchObject({ code: 'INVALID_BOOTSTRAP_SECRET' });

      // 6. Succeeds once and locks permanently once an active PLATFORM_ADMIN exists
      const promoted = await bootstrapPlatformAdmin({
        email: verifiedMember.email,
        enabled: 'true',
        configuredSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
        providedSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
      });
      expect(promoted.platformRole).toBe('PLATFORM_ADMIN');
      expect(await AuditLog.countDocuments({ action: 'PLATFORM_ADMIN_BOOTSTRAPPED' })).toBe(1);

      await expect(
        bootstrapPlatformAdmin({
          email: adminUser.email,
          enabled: 'true',
          configuredSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
          providedSecret: 'super_long_bootstrap_secret_minimum_32_characters!',
        })
      ).rejects.toMatchObject({ code: 'PLATFORM_ADMIN_ALREADY_BOOTSTRAPPED' });
    });

    it('rejects missing email/CSRF configuration in production startup validation and production email in test mode', () => {
      const missingResend = validateEnvironment({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://u:p@cluster0.mongodb.net/prod',
        JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
        CSRF_SECRET: 'csrf_secret_minimum_32_characters_long!',
        EMAIL_OUTBOX_ENCRYPTION_KEY: 'outbox_secret_minimum_32_characters_long!',
        CLIENT_ORIGIN: 'https://app.clubrelay.edu',
        EMAIL_ENABLED: 'true',
        EMAIL_PROVIDER: 'resend',
        EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
        RESEND_API_KEY: '',
      });
      expect(missingResend.success).toBe(false);

      const mockInProd = validateEnvironment({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://u:p@cluster0.mongodb.net/prod',
        JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
        CSRF_SECRET: 'csrf_secret_minimum_32_characters_long!',
        EMAIL_OUTBOX_ENCRYPTION_KEY: 'outbox_secret_minimum_32_characters_long!',
        CLIENT_ORIGIN: 'https://app.clubrelay.edu',
        EMAIL_ENABLED: 'true',
        EMAIL_PROVIDER: 'mock',
        EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
      });
      expect(mockInProd.success).toBe(false);

      const prodProviderInTest = validateEnvironment({
        NODE_ENV: 'test',
        JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
        EMAIL_PROVIDER: 'resend',
      });
      expect(prodProviderInTest.success).toBe(false);
    });
  });

  describe('Workstream A: Transactional Email & Durable Outbox', () => {
    it('encrypts payloads in EmailOutbox, escapes XSS, handles retry/backoff to FAILED, avoids double-sending under concurrency, and protects worker endpoint', async () => {
      const secretToken = 'raw_secret_verification_token_9876543210';
      await enqueueEmail({
        recipient: 'victim@psusec.edu',
        template: 'CLUB_INVITATION',
        payload: {
          clubName: '<script>alert(1)</script> Guild',
          inviterName: '<b>Attacker</b>',
          positionNames: ['Treasurer'],
          message: 'Join <img src=x onerror=alert(1)>',
          token: secretToken,
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
        campusId: campus._id,
        userId: clubOwner._id,
      });

      // Raw token MUST NOT appear in EmailOutbox MongoDB document
      const rawOutboxDoc = await EmailOutbox.findOne({ recipient: 'victim@psusec.edu' }).lean();
      expect(rawOutboxDoc).toBeTruthy();
      expect(JSON.stringify(rawOutboxDoc)).not.toContain(secretToken);
      expect(rawOutboxDoc.encryptedPayload.ciphertext).toBeTruthy();

      // Inject provider failure -> attempt 1 schedules future retry (PENDING), attempts exhausted -> FAILED
      setMockEmailFailureHook(() => {
        const e = new Error('Simulated provider outage');
        e.code = 'PROVIDER_503';
        throw e;
      });
      const firstFail = await processNextOutboxJob();
      expect(firstFail.status).toBe('PENDING');
      expect(firstFail.attempts).toBe(1);
      expect(firstFail.lastErrorCode).toBe('PROVIDER_503');
      expect(firstFail.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

      // Simulate exhausted retries (maxAttempts: 2)
      await EmailOutbox.updateOne(
        { _id: rawOutboxDoc._id },
        { $set: { maxAttempts: 2, nextAttemptAt: new Date(Date.now() - 1000) } }
      );
      const exhaustedFail = await processNextOutboxJob();
      expect(exhaustedFail.status).toBe('FAILED');
      expect(exhaustedFail.attempts).toBe(2);

      // Concurrent worker claim safety on a healthy job -> sent exactly once & never resent
      setMockEmailFailureHook(null);
      await enqueueEmail({
        recipient: 'single@psusec.edu',
        template: 'VERIFY_EMAIL',
        payload: {
          fullName: 'Single Receiver',
          token: 'single_claim_token_abcdef_123456',
          expiresInHours: 24,
        },
      });

      const workerClaims = await Promise.all([
        processNextOutboxJob(),
        processNextOutboxJob(),
        processNextOutboxJob(),
      ]);
      const sentClaims = workerClaims.filter((c) => c && c.status === 'SENT');
      expect(sentClaims).toHaveLength(1);
      expect(await dispatchOutboxBatch({ limit: 10 })).toHaveLength(0);

      const captured = getSentMockEmails();
      const inviteSent = captured.find((m) => m.to === 'single@psusec.edu');
      expect(inviteSent).toBeTruthy();
      expect(inviteSent.html).toContain('/verify-email?token=single_claim_token_abcdef_123456');
      expect(inviteSent.text).toContain('/verify-email?token=single_claim_token_abcdef_123456');

      // Render XSS-escaped job to confirm HTML escaping works cleanly
      await enqueueEmail({
        recipient: 'xss@psusec.edu',
        template: 'CLUB_INVITATION',
        payload: {
          clubName: '<script>alert(1)</script> Guild',
          inviterName: '<b>Owner</b>',
          positionNames: ['Treasurer'],
          token: 'xss_token_1234567890',
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      });
      await dispatchOutboxBatch({ limit: 5 });
      const xssMail = getSentMockEmails().find((m) => m.to === 'xss@psusec.edu');
      expect(xssMail.html).not.toContain('<script>');
      expect(xssMail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(xssMail.html).toContain(env.CLIENT_ORIGIN.split(',')[0]);

      // Protected internal worker endpoint check
      const workerDeny = await request(app).post('/api/v1/internal/email/dispatch').send({});
      expect([403, 503]).toContain(workerDeny.status);
    });
  });

  describe('Workstreams B & C: Email Verification & Password Recovery', () => {
    it('enforces email verification for new registrations, single-use tokens, cooldown, OAuth claims, and legacy compatibility', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        fullName: 'Nia New',
        email: 'nia.new@psusec.edu',
        password: 'Password123!',
      });
      expect(regRes.status).toBe(201);

      const newUser = await User.findOne({ email: 'nia.new@psusec.edu' });
      expect(newUser.isEmailVerified).toBe(false);
      expect(newUser.emailVerificationRequired).toBe(true);
      expect(newUser.emailVerificationTokenHash).toBeTruthy();

      const verifyMail = getSentMockEmails().find(
        (m) => m.to === 'nia.new@psusec.edu' && m.template === 'VERIFY_EMAIL'
      );
      expect(verifyMail).toBeTruthy();
      const rawVerifyToken = verifyMail.text.match(/token=([a-f0-9]+)/)?.[1];
      expect(rawVerifyToken).toBeTruthy();
      expect(rawVerifyToken).not.toBe(newUser.emailVerificationTokenHash);

      // Signed-in unverified user cannot create organization draft (blocked 403 EMAIL_NOT_VERIFIED)
      const sess = await loginWithSession('nia.new@psusec.edu');
      const blockedDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ name: 'Blocked Unverified Club', code: 'BUC1', category: 'TECHNICAL' });
      expect(blockedDraft.status).toBe(403);
      expect(blockedDraft.body.error.code).toBe('EMAIL_NOT_VERIFIED');

      // Cooldown prevents immediate spam resend for authenticated user
      const cooldownRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({});
      expect(cooldownRes.status).toBe(429);

      // Unknown & expired token rejections
      const badTokenRes = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: '0'.repeat(64) });
      expect(badTokenRes.status).toBe(400);

      await User.updateOne(
        { _id: newUser._id },
        { $set: { emailVerificationExpiresAt: new Date(Date.now() - 1000) } }
      );
      const expiredRes = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: rawVerifyToken });
      expect(expiredRes.status).toBe(410);

      // Valid non-expired token verifies once and rejects replay; unlocks org draft
      await User.updateOne(
        { _id: newUser._id },
        { $set: { emailVerificationExpiresAt: new Date(Date.now() + 600000) } }
      );
      const okVerify = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: rawVerifyToken });
      expect(okVerify.status).toBe(200);

      const replayVerify = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: rawVerifyToken });
      expect(replayVerify.status).toBe(400);

      const allowedDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ name: 'Verified Org', code: 'VORG1', category: 'TECHNICAL' });
      expect(allowedDraft.status).toBe(201);

      // OAuth verification: only explicit emailVerified: true verifies account; omission does not fake verification
      let redirectLoc = null;
      await handleFederatedLogin(
        {},
        {
          cookie: () => {},
          redirect: (loc) => {
            redirectLoc = loc;
          },
        },
        {
          provider: 'GOOGLE',
          providerUserId: 'goog-unverified-str-only',
          email: 'str.only@psusec.edu',
          fullName: 'String Only',
        }
      );
      expect(redirectLoc).toContain('/my-work');
      const strOnlyUser = await User.findOne({ email: 'str.only@psusec.edu' }).lean();
      expect(strOnlyUser.isEmailVerified).toBe(false);

      // Legacy compatibility user without emailVerificationRequired stays unverified yet permitted
      const legacyUser = await User.create({
        campusId: campus._id,
        fullName: 'Legacy User',
        email: 'legacy@psusec.edu',
        passwordHash: await User.hashPassword('Password123!'),
        campusRole: 'STUDENT',
        isActive: true,
        isEmailVerified: false,
        emailVerificationRequired: false,
      });
      const legacyReport = await getLegacyEmailVerificationReport();
      expect(legacyReport.legacyCompatUnverifiedUsers).toBeGreaterThanOrEqual(1);
      const legSess = await loginWithSession('legacy@psusec.edu');
      const legDraft = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', legSess.cookieHeader)
        .set('X-CSRF-Token', legSess.csrfToken)
        .send({ name: 'Legacy Compat Club', code: 'LCC1', category: 'CULTURAL' });
      expect(legDraft.status).toBe(201);
      expect((await User.findById(legacyUser._id)).isEmailVerified).toBe(false);
    });

    it('handles forgot-password without enumeration and resets password atomically while revoking all prior sessions', async () => {
      const preSession = await loginWithSession(verifiedMember.email);
      const beforeMe = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${preSession.authToken}`);
      expect(beforeMe.status).toBe(200);

      // Same 200 public response for unknown and known emails; no token leaked
      const unknownForgot = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'nobody.here@psusec.edu' });
      const knownForgot = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: verifiedMember.email });

      expect(unknownForgot.status).toBe(200);
      expect(knownForgot.status).toBe(200);
      expect(unknownForgot.body.message).toBe(knownForgot.body.message);
      expect(knownForgot.body.data).toBeUndefined();

      const resetEmail = getSentMockEmails().find(
        (m) => m.to === verifiedMember.email && m.template === 'RESET_PASSWORD'
      );
      expect(resetEmail).toBeTruthy();
      const rawResetToken = resetEmail.text.match(/token=([a-f0-9]+)/)?.[1];
      expect(rawResetToken).toBeTruthy();

      const persistedUser = await User.findById(verifiedMember._id).lean();
      expect(persistedUser.passwordResetTokenHash).toBeTruthy();
      expect(persistedUser.passwordResetTokenHash).not.toBe(rawResetToken);

      // Invalid short password rejected BEFORE consuming reset token
      const badReset = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: rawResetToken, newPassword: 'short' });
      expect(badReset.status).toBe(400);

      // Valid reset succeeds, updates password, increments tokenVersion, rejects replay
      const okReset = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: rawResetToken, newPassword: 'BrandNewPassword999!' });
      expect(okReset.status).toBe(200);

      const replayReset = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: rawResetToken, newPassword: 'AnotherPassword999!' });
      expect(replayReset.status).toBe(400);

      // Prior Bearer & Cookie tokens must BOTH fail 401 SESSION_REVOKED
      const oldBearerTry = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${preSession.authToken}`);
      expect(oldBearerTry.status).toBe(401);
      expect(oldBearerTry.body.error.code).toBe('SESSION_REVOKED');

      const oldCookieTry = await request(app)
        .get('/api/v1/auth/me')
        .set('Cookie', preSession.cookieHeader);
      expect(oldCookieTry.status).toBe(401);
      expect(oldCookieTry.body.error.code).toBe('SESSION_REVOKED');

      // Security alert queued/sent & login works with new password
      expect(
        getSentMockEmails().some((m) => m.to === verifiedMember.email && m.template === 'SECURITY_ALERT')
      ).toBe(true);
      await loginWithSession(verifiedMember.email, 'BrandNewPassword999!');
    });
  });

  describe('Workstreams D & E: JWT tokenVersion Revocation & CSRF Protection', () => {
    it('revokes cookie and Bearer JWTs on logout, change-password, and rejects missing/old tokenVersion claims', async () => {
      const sess = await loginWithSession(clubOwner.email);

      // Token missing tokenVersion claim rejected cleanly
      const legacyNoVersionJwt = jwt.sign(
        { userId: clubOwner._id, campusId: campus._id, campusRole: 'STUDENT' },
        env.JWT_SECRET,
        { expiresIn: '1h' }
      );
      const missingVersionRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${legacyNoVersionJwt}`);
      expect(missingVersionRes.status).toBe(401);
      expect(missingVersionRes.body.error.code).toBe('SESSION_REVOKED');

      // Password change rotates cookie & invalidates old Bearer token
      const badReuse = await request(app)
        .post('/api/v1/auth/change-password')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ currentPassword: 'Password123!', newPassword: 'Password123!' });
      expect(badReuse.status).toBe(400);

      const chgRes = await request(app)
        .post('/api/v1/auth/change-password')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ currentPassword: 'Password123!', newPassword: 'ChangedPass456!' });
      expect(chgRes.status).toBe(200);

      const oldTokenAfterChange = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${sess.authToken}`);
      expect(oldTokenAfterChange.status).toBe(401);
      expect(oldTokenAfterChange.body.error.code).toBe('SESSION_REVOKED');

      // New cookie from change-password works, and logout invalidates BOTH cookie and Bearer tokens
      const newAuth = extractCookieValue(chgRes.headers['set-cookie'], 'cr_auth_token');
      const newCsrf = extractCookieValue(chgRes.headers['set-cookie'], 'cr_csrf_token');
      const freshBearerRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${newAuth}`);
      expect(freshBearerRes.status).toBe(200);

      const logoutRes = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', `cr_auth_token=${newAuth}; cr_csrf_token=${newCsrf}`)
        .set('X-CSRF-Token', newCsrf);
      expect(logoutRes.status).toBe(200);

      // Even replaying Bearer after cookie logout fails immediately
      const replayAfterLogout = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${newAuth}`);
      expect(replayAfterLogout.status).toBe(401);
      expect(replayAfterLogout.body.error.code).toBe('SESSION_REVOKED');
    });

    it('enforces signed double-submit CSRF, Origin checks, URL-encoded blocking, safe GETs, and Bearer-only API access', async () => {
      const sess = await loginWithSession(clubOwner.email);

      // 1. Cookie POST without CSRF header -> 403
      const missingCsrf = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .send({ name: 'No CSRF Club', code: 'NOC1', category: 'TECHNICAL' });
      expect(missingCsrf.status).toBe(403);
      expect(missingCsrf.body.error.code).toBe('CSRF_TOKEN_INVALID');

      // 2. Cookie POST with forged/invalid CSRF header -> 403
      const badCsrf = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', 'forged.invalidtoken')
        .send({ name: 'Bad CSRF Club', code: 'BAD1', category: 'TECHNICAL' });
      expect(badCsrf.status).toBe(403);

      // 3. Untrusted Origin & Referer rejected -> 403
      const badOrigin = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Origin', 'https://evil-attacker.example')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ name: 'Evil Origin Club', code: 'EVL1', category: 'TECHNICAL' });
      expect(badOrigin.status).toBe(403);
      expect(['CORS_FORBIDDEN', 'UNTRUSTED_ORIGIN']).toContain(badOrigin.body.error.code);

      const badReferer = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Referer', 'https://evil-attacker.example/attack')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ name: 'Evil Referer Club', code: 'EVL2', category: 'TECHNICAL' });
      expect(badReferer.status).toBe(403);
      expect(badReferer.body.error.code).toBe('UNTRUSTED_ORIGIN');

      // 4. URL-encoded form submission blocked -> 403
      const formSubmit = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send('name=FormClub&code=FRM1&category=TECHNICAL');
      expect(formSubmit.status).toBe(403);
      expect(formSubmit.body.error.code).toBe('CSRF_CONTENT_TYPE_BLOCKED');

      // 5. Valid cookie + CSRF token pair + trusted Origin -> 201
      const validPost = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', sess.cookieHeader)
        .set('X-CSRF-Token', sess.csrfToken)
        .send({ name: 'Safe CSRF Club', code: 'SAFE1', category: 'TECHNICAL' });
      expect(validPost.status).toBe(201);

      // 6. Cookie + Bearer together STILL requires CSRF (never bypasses cookie checks!)
      const cookiePlusBearerNoCsrf = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Cookie', sess.cookieHeader)
        .set('Authorization', `Bearer ${sess.authToken}`)
        .send({ name: 'Hybrid Bypass', code: 'HYB1', category: 'TECHNICAL' });
      expect(cookiePlusBearerNoCsrf.status).toBe(403);

      // 7. Bearer-only integration without cookies works cleanly without CSRF
      const bearerOnlyPost = await request(app)
        .post('/api/v1/clubs/wizard/draft')
        .set('Authorization', `Bearer ${sess.authToken}`)
        .send({ name: 'API Token Club', code: 'API1', category: 'TECHNICAL' });
      expect(bearerOnlyPost.status).toBe(201);

      // 8. GET unaffected
      const getRes = await request(app).get('/api/v1/auth/me').set('Cookie', sess.cookieHeader);
      expect(getRes.status).toBe(200);
    });
  });

  describe('Workstreams F & G: Invitation Resend/Decline, Join Withdrawal & Account Lifecycle', () => {
    it('supports invitation email delivery, token rotation on resend, decline authorization, and join-request withdrawal', async () => {
      const ownerSess = await loginWithSession(clubOwner.email);
      const memberSess = await loginWithSession(verifiedMember.email);

      const club = await Club.create({
        campusId: campus._id,
        workspaceOwnerId: clubOwner._id,
        name: 'Lifecycle Guild',
        code: 'LFG1',
        slug: 'lifecycle-guild',
        category: 'TECHNICAL',
        status: 'ACTIVE',
        structureMode: 'CUSTOM',
        visibility: 'PUBLIC_CAMPUS',
        joinPolicy: 'REQUEST_APPROVAL',
        activeTermId: term._id,
      });
      await ClubMembership.create({
        campusId: campus._id,
        clubId: club._id,
        userId: clubOwner._id,
        status: 'ACTIVE',
      });

      // Create invitation -> enqueues email & delivers
      const createInv = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations`)
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken)
        .send({ email: verifiedMember.email, message: 'Join our committee!' });
      expect(createInv.status).toBe(201);
      expect(createInv.body.data.deliveryStatus).toBe('SENT');
      const oldToken = createInv.body.data.inviteToken;
      const invId = createInv.body.data.invitation._id;

      // Unauthorized member cannot resend
      const unauthResend = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations/${invId}/resend`)
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken);
      expect(unauthResend.status).toBe(403);

      // Clear cooldown timestamp and resend -> rotates token invalidating oldToken!
      await ClubInvitation.updateOne(
        { _id: invId },
        { $set: { lastSentAt: new Date(Date.now() - 120 * 1000) } }
      );
      const resendRes = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations/${invId}/resend`)
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken);
      expect(resendRes.status).toBe(200);
      const rotatedToken = resendRes.body.data.inviteToken;
      expect(rotatedToken).not.toBe(oldToken);

      // Immediate second resend hits 429 cooldown
      const spamResend = await request(app)
        .post(`/api/v1/clubs/${club._id}/invitations/${invId}/resend`)
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken);
      expect(spamResend.status).toBe(429);

      // Old token fails 404 after rotation
      const acceptOld = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ token: oldToken });
      expect(acceptOld.status).toBe(404);

      // Wrong user cannot decline -> 403
      const wrongDecline = await request(app)
        .post('/api/v1/invitations/decline')
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken)
        .send({ token: rotatedToken });
      expect(wrongDecline.status).toBe(403);

      // Intended invitee declines -> 200, creates zero memberships, blocks subsequent accept 409
      const okDecline = await request(app)
        .post('/api/v1/invitations/decline')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ token: rotatedToken });
      expect(okDecline.status).toBe(200);
      expect(await ClubMembership.countDocuments({ clubId: club._id, userId: verifiedMember._id })).toBe(0);

      const postDeclineAccept = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ token: rotatedToken });
      expect(postDeclineAccept.status).toBe(409);

      // Join-request withdrawal flow + partial unique index re-application
      const jr1 = await request(app)
        .post(`/api/v1/clubs/${club._id}/join-requests`)
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ message: 'Initial request' });
      expect(jr1.status).toBe(201);
      const jrId1 = jr1.body.data.joinRequest._id;

      // Another user cannot withdraw someone else's request -> 403
      const ownerWithdraw = await request(app)
        .post(`/api/v1/clubs/${club._id}/join-requests/${jrId1}/withdraw`)
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken);
      expect(ownerWithdraw.status).toBe(403);

      // Requester withdraws own PENDING request -> 200; replay -> 409; can re-submit new PENDING
      const okWithdraw = await request(app)
        .post(`/api/v1/clubs/${club._id}/join-requests/${jrId1}/withdraw`)
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken);
      expect(okWithdraw.status).toBe(200);
      expect(okWithdraw.body.data.joinRequest.status).toBe('WITHDRAWN');

      const replayWithdraw = await request(app)
        .post(`/api/v1/clubs/${club._id}/join-requests/${jrId1}/withdraw`)
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken);
      expect(replayWithdraw.status).toBe(409);

      const jr2 = await request(app)
        .post(`/api/v1/clubs/${club._id}/join-requests`)
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ message: 'Re-applying cleanly' });
      expect(jr2.status).toBe(201);
    });

    it('handles profile update, email re-verification change, sole-owner protection, deactivation, and history-preserving deletion', async () => {
      const ownerSess = await loginWithSession(clubOwner.email);
      const memberSess = await loginWithSession(verifiedMember.email);

      const club = await Club.create({
        campusId: campus._id,
        workspaceOwnerId: clubOwner._id,
        name: 'Shared History Club',
        code: 'SHC1',
        slug: 'shared-history-club',
        category: 'ACADEMIC',
        status: 'ACTIVE',
        structureMode: 'CUSTOM',
        activeTermId: term._id,
      });
      await ClubMembership.create([
        { campusId: campus._id, clubId: club._id, userId: clubOwner._id, status: 'ACTIVE' },
        { campusId: campus._id, clubId: club._id, userId: verifiedMember._id, status: 'ACTIVE' },
      ]);

      await Decision.create({
        campusId: campus._id,
        clubId: club._id,
        academicTermId: term._id,
        recordedById: verifiedMember._id,
        title: 'Charter Decision',
        summary: 'Must remain intact after member account deletion',
      });
      await KnowledgeItem.create({
        campusId: campus._id,
        clubId: club._id,
        academicTermId: term._id,
        authorId: verifiedMember._id,
        title: 'Historical Playbook',
        category: 'SOP',
        content: 'Institutional continuity content',
      });

      // Sole workspace owner cannot deactivate or delete -> 409
      const ownerDeact = await request(app)
        .post('/api/v1/auth/account/deactivate')
        .set('Cookie', ownerSess.cookieHeader)
        .set('X-CSRF-Token', ownerSess.csrfToken)
        .send({ password: 'Password123!' });
      expect(ownerDeact.status).toBe(409);
      expect(ownerDeact.body.error.code).toBe('WORKSPACE_OWNERSHIP_TRANSFER_REQUIRED');

      // Profile edit + email change resets isEmailVerified to false & queues alerts
      const profRes = await request(app)
        .patch('/api/v1/auth/account/profile')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ fullName: 'Vikram Updated', department: 'Physics' });
      expect(profRes.status).toBe(200);
      expect(profRes.body.data.user.fullName).toBe('Vikram Updated');

      const emailChg = await request(app)
        .post('/api/v1/auth/account/change-email')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ newEmail: 'vikram.new@psusec.edu', currentPassword: 'Password123!' });
      expect(emailChg.status).toBe(200);
      expect(emailChg.body.data.user.isEmailVerified).toBe(false);
      expect(emailChg.body.data.user.emailVerificationRequired).toBe(true);

      // Account deletion de-identifies PII, revokes tokens, and preserves shared club history
      const bearerBeforeDelete = generateToken(await User.findById(verifiedMember._id));
      const delRes = await request(app)
        .post('/api/v1/auth/account/delete')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ password: 'Password123!', confirmation: 'DELETE', reason: 'Graduated' });
      expect(delRes.status).toBe(200);

      const postDeleteTokenTry = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${bearerBeforeDelete}`);
      expect(postDeleteTokenTry.status).toBe(401);

      const deletedUserDoc = await User.findById(verifiedMember._id).lean();
      expect(deletedUserDoc.isDeleted).toBe(true);
      expect(deletedUserDoc.isActive).toBe(false);
      expect(deletedUserDoc.fullName).toBe('Deleted User');
      expect(deletedUserDoc.email).toContain('@deleted.invalid');
      expect(deletedUserDoc.passwordHash).toBeNull();

      // Historical club records preserved intact!
      expect(await Decision.countDocuments({ clubId: club._id })).toBe(1);
      expect(await KnowledgeItem.countDocuments({ clubId: club._id })).toBe(1);
      expect(await AuditLog.countDocuments({ actorId: verifiedMember._id, action: 'ACCOUNT_DELETED_DEIDENTIFIED' })).toBe(1);
    });
  });
});
