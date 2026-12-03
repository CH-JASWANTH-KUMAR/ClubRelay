import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { env, validateEnvironment } from '../config/env.js';
import {
  AcademicTerm,
  Attachment,
  Campus,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Event,
  User,
} from '../models/index.js';
import { clearMockStorage } from '../services/storageService.js';

const BASE_PROD_ENV = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a_very_long_production_secret_32_characters_minimum!',
  CSRF_SECRET: 'b_very_long_production_csrf_secret_32_characters_min!',
  EMAIL_OUTBOX_ENCRYPTION_KEY: 'c_very_long_outbox_encryption_key_32_characters_min!',
  EMAIL_PROVIDER: 'resend',
  EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
  RESEND_API_KEY: 're_test_valid_placeholder_key',
  CLIENT_ORIGIN: 'https://clubrelay.vercel.app',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.mongodb.net/prod',
};

describe('Optional Attachments Feature Flag (Backend)', () => {
  let campus;
  let club;
  let owner;
  let eventDoc;
  let attachmentDoc;
  let ownerCookie;
  let originalAttachmentsEnabled;
  let originalWorkerSecret;

  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    clearMockStorage();
    await disconnectDB();
  });

  beforeEach(async () => {
    originalAttachmentsEnabled = env.ATTACHMENTS_ENABLED;
    originalWorkerSecret = env.EMAIL_WORKER_SECRET;
    clearMockStorage();

    await Promise.all([
      Attachment.deleteMany({}),
      Event.deleteMany({}),
      ClubPositionAssignment.deleteMany({}),
      ClubPosition.deleteMany({}),
      ClubMembership.deleteMany({}),
      Club.deleteMany({}),
      User.deleteMany({}),
      AcademicTerm.deleteMany({}),
      Campus.deleteMany({}),
    ]);

    campus = await Campus.create({
      name: 'Flag Test University',
      slug: 'flag-test-univ',
      domain: 'flagtest.edu',
    });

    const term = await AcademicTerm.create({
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
      fullName: 'Flag Owner',
      email: 'flagowner@flagtest.edu',
      passwordHash,
      campusRole: 'STUDENT',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });

    club = await Club.create({
      campusId: campus._id,
      name: 'Flag Robotics Club',
      code: 'FLAGR',
      slug: 'flag-robotics',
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
      permissions: ['club.view_overview', 'events.view', 'events.edit', 'knowledge.view', 'knowledge.edit'],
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

    eventDoc = await Event.create({
      campusId: campus._id,
      clubId: club._id,
      academicTermId: term._id,
      leadOrganizerId: owner._id,
      title: 'Showcase Demo Day',
      description: 'Testing optional attachments flag',
      eventType: 'WORKSHOP',
      status: 'APPROVED',
      startDate: new Date('2026-10-10'),
      endDate: new Date('2026-10-10'),
    });

    attachmentDoc = await Attachment.create({
      campusId: campus._id,
      clubId: club._id,
      parentType: 'EVENT',
      parentId: eventDoc._id,
      originalName: 'demo.pdf',
      safeFileName: 'demo.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 128,
      storageProvider: 'mock',
      bucket: 'clubrelay-local-mock',
      objectKey: `clubs/${club._id}/event/${eventDoc._id}/demo.pdf`,
      status: 'AVAILABLE',
      scanStatus: 'NOT_REQUIRED',
      uploadedById: owner._id,
    });

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'flagowner@flagtest.edu',
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    ownerCookie = loginRes.headers['set-cookie'];
  });

  afterEach(() => {
    env.ATTACHMENTS_ENABLED = originalAttachmentsEnabled;
    env.EMAIL_WORKER_SECRET = originalWorkerSecret;
  });

  describe('Environment Validation', () => {
    it('allows production startup without R2/S3 credentials when ATTACHMENTS_ENABLED is omitted (defaults to false)', () => {
      const result = validateEnvironment({ ...BASE_PROD_ENV });
      expect(result.success).toBe(true);
      expect(result.data.ATTACHMENTS_ENABLED).toBe(false);
    });

    it('allows production startup without R2/S3 credentials when ATTACHMENTS_ENABLED=false', () => {
      const result = validateEnvironment({
        ...BASE_PROD_ENV,
        ATTACHMENTS_ENABLED: 'false',
      });
      expect(result.success).toBe(true);
      expect(result.data.ATTACHMENTS_ENABLED).toBe(false);
    });

    it('fails production validation when ATTACHMENTS_ENABLED=true and R2/S3 credentials are missing', () => {
      const result = validateEnvironment({
        ...BASE_PROD_ENV,
        ATTACHMENTS_ENABLED: 'true',
      });
      expect(result.success).toBe(false);
    });

    it('passes production validation when ATTACHMENTS_ENABLED=true with valid R2 configuration', () => {
      const result = validateEnvironment({
        ...BASE_PROD_ENV,
        ATTACHMENTS_ENABLED: 'true',
        STORAGE_PROVIDER: 'r2',
        STORAGE_BUCKET: 'clubrelay-prod-attachments',
        STORAGE_REGION: 'auto',
        STORAGE_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
        STORAGE_ACCESS_KEY_ID: 'R2ACCESSKEY123456',
        STORAGE_SECRET_ACCESS_KEY: 'r2_secret_access_key_value_1234',
      });
      expect(result.success).toBe(true);
      expect(result.data.ATTACHMENTS_ENABLED).toBe(true);
    });

    it('defaults ATTACHMENTS_ENABLED to true in development/test and allows explicit false in test', () => {
      const devResult = validateEnvironment({ NODE_ENV: 'development' });
      expect(devResult.success).toBe(true);
      expect(devResult.data.ATTACHMENTS_ENABLED).toBe(true);

      const testDefault = validateEnvironment({ NODE_ENV: 'test' });
      expect(testDefault.success).toBe(true);
      expect(testDefault.data.ATTACHMENTS_ENABLED).toBe(true);

      const testDisabled = validateEnvironment({
        NODE_ENV: 'test',
        ATTACHMENTS_ENABLED: 'false',
      });
      expect(testDisabled.success).toBe(true);
      expect(testDisabled.data.ATTACHMENTS_ENABLED).toBe(false);
    });
  });

  describe('Route & Internal Endpoint 503 Guards', () => {
    it('returns 503 ATTACHMENTS_DISABLED for all attachment endpoints when disabled while preserving auth and other modules', async () => {
      env.ATTACHMENTS_ENABLED = false;
      env.EMAIL_WORKER_SECRET = 'worker_secret_at_least_32_characters_long_12345';

      // Unauthenticated request still gets 401
      const unauthRes = await request(app).get(`/api/v1/clubs/${club._id}/attachments`);
      expect(unauthRes.status).toBe(401);

      const listRes = await request(app)
        .get(`/api/v1/clubs/${club._id}/attachments?parentType=EVENT&parentId=${eventDoc._id}`)
        .set('Cookie', ownerCookie);
      expect(listRes.status).toBe(503);
      expect(listRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const intentRes = await request(app)
        .post(`/api/v1/clubs/${club._id}/attachments/upload-intent`)
        .set('Cookie', ownerCookie)
        .send({
          parentType: 'EVENT',
          parentId: String(eventDoc._id),
          originalName: 'test.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
        });
      expect(intentRes.status).toBe(503);
      expect(intentRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const completeRes = await request(app)
        .post(`/api/v1/clubs/${club._id}/attachments/${attachmentDoc._id}/complete`)
        .set('Cookie', ownerCookie)
        .send({});
      expect(completeRes.status).toBe(503);
      expect(completeRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const downloadRes = await request(app)
        .get(`/api/v1/clubs/${club._id}/attachments/${attachmentDoc._id}/download`)
        .set('Cookie', ownerCookie);
      expect(downloadRes.status).toBe(503);
      expect(downloadRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const deleteRes = await request(app)
        .delete(`/api/v1/clubs/${club._id}/attachments/${attachmentDoc._id}`)
        .set('Cookie', ownerCookie);
      expect(deleteRes.status).toBe(503);
      expect(deleteRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const cleanupRes = await request(app)
        .post('/api/v1/internal/attachments/cleanup')
        .set('X-Email-Worker-Secret', env.EMAIL_WORKER_SECRET)
        .send({ apply: false });
      expect(cleanupRes.status).toBe(503);
      expect(cleanupRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      const scanRes = await request(app)
        .post(`/api/v1/internal/attachments/${new mongoose.Types.ObjectId()}/scan-result`)
        .set('X-Email-Worker-Secret', env.EMAIL_WORKER_SECRET)
        .send({ verdict: 'CLEAN' });
      expect(scanRes.status).toBe(503);
      expect(scanRes.body.error.code).toBe('ATTACHMENTS_DISABLED');

      // Other ClubRelay modules continue operating normally
      const eventsRes = await request(app)
        .get(`/api/v1/clubs/${club._id}/events`)
        .set('Cookie', ownerCookie);
      expect(eventsRes.status).toBe(200);
    });

    it('restores normal attachment operations when ATTACHMENTS_ENABLED is true', async () => {
      env.ATTACHMENTS_ENABLED = true;

      const listRes = await request(app)
        .get(`/api/v1/clubs/${club._id}/attachments?parentType=EVENT&parentId=${eventDoc._id}`)
        .set('Cookie', ownerCookie);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.items).toHaveLength(1);
    });
  });
});
