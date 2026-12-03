import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from './helpers/testRequest.js';
import app from '../app.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { env, validateEnvironment } from '../config/env.js';
import {
  AcademicTerm,
  Attachment,
  AuditLog,
  Campus,
  Club,
  ClubMembership,
  ClubPosition,
  ClubPositionAssignment,
  Event,
  Handover,
  KnowledgeItem,
  User,
} from '../models/index.js';
import {
  clearMockStorage,
  getMockObject,
  putMockObject,
  setMockScannerHook,
  setMockStorageFailureHooks,
} from '../services/storageService.js';
import { cleanOrphanedAttachments } from '../services/attachmentCleanupService.js';

const PDF_BUFFER = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

describe('Package 5: Object Storage, Presigned Upload/Download, Security & Orphan Cleanup', () => {
  let campus;
  let term;
  let clubA;
  let clubB;
  let clubAOwner;
  let clubAEditor;
  let clubAViewer;
  let clubAHandoverIncoming;
  let clubAFaculty;
  let campusAdmin;
  let clubBOwner;
  let eventA;
  let knowledgeA;
  let handoverA;

  async function loginCookie(email) {
    const res = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'];
  }

  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    clearMockStorage();
    await disconnectDB();
  });

  beforeEach(async () => {
    clearMockStorage();
    env.STORAGE_REQUIRE_SCAN = 'false';
    env.STORAGE_SCAN_PROVIDER = 'mock';

    await Promise.all([
      AuditLog.deleteMany({}),
      Attachment.deleteMany({}),
      Handover.deleteMany({}),
      KnowledgeItem.deleteMany({}),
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
      name: 'Pacific Storage University',
      slug: 'psu-storage',
      domain: 'psustore.edu',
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
    const baseUser = {
      campusId: campus._id,
      passwordHash,
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    };

    [
      clubAOwner,
      clubAEditor,
      clubAViewer,
      clubAHandoverIncoming,
      clubAFaculty,
      campusAdmin,
      clubBOwner,
    ] = await User.create([
      { ...baseUser, fullName: 'Olivia Owner', email: 'olivia@psustore.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Evan Editor', email: 'evan@psustore.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Vera Viewer', email: 'vera@psustore.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Ian Incoming', email: 'ian@psustore.edu', campusRole: 'STUDENT' },
      { ...baseUser, fullName: 'Dr. Fay', email: 'fay@psustore.edu', campusRole: 'FACULTY_COORDINATOR' },
      { ...baseUser, fullName: 'Alex Admin', email: 'admin@psustore.edu', campusRole: 'CAMPUS_ADMIN' },
      { ...baseUser, fullName: 'Bob Other', email: 'bob@psustore.edu', campusRole: 'STUDENT' },
    ]);

    clubA = await Club.create({
      campusId: campus._id,
      name: 'Robotics Alpha',
      code: 'ROBOA',
      slug: 'roboa',
      category: 'TECHNICAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: clubAOwner._id,
      facultyCoordinatorId: clubAFaculty._id,
      activeTermId: term._id,
    });

    clubB = await Club.create({
      campusId: campus._id,
      name: 'Design Beta',
      code: 'DESB',
      slug: 'desb',
      category: 'CULTURAL',
      structureMode: 'CUSTOM',
      status: 'ACTIVE',
      visibility: 'PUBLIC_CAMPUS',
      workspaceOwnerId: clubBOwner._id,
      activeTermId: term._id,
    });

    const [cmOwner, cmEditor, cmViewer, cmIncoming, cmBob] = await ClubMembership.create([
      { campusId: campus._id, clubId: clubA._id, userId: clubAOwner._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: clubAEditor._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: clubAViewer._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubA._id, userId: clubAHandoverIncoming._id, status: 'ACTIVE' },
      { campusId: campus._id, clubId: clubB._id, userId: clubBOwner._id, status: 'ACTIVE' },
    ]);

    const [posOwner, posEditor, posViewer, posIncoming] = await ClubPosition.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        name: 'Organization President',
        slug: 'org-president',
        permissions: [
          'club.view_overview',
          'events.view',
          'events.create',
          'events.edit',
          'events.delete',
          'knowledge.view',
          'knowledge.create',
          'knowledge.edit',
          'knowledge.delete',
          'handover.view',
          'handover.manage_all',
        ],
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        name: 'Events & Ops Editor',
        slug: 'events-ops-editor',
        permissions: ['club.view_overview', 'events.view', 'events.edit', 'knowledge.view', 'knowledge.edit'],
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        name: 'General Viewer',
        slug: 'general-viewer',
        permissions: ['club.view_overview', 'events.view', 'knowledge.view', 'handover.view'],
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        name: 'Incoming Lead',
        slug: 'incoming-lead',
        permissions: ['club.view_overview', 'handover.view', 'handover.manage_own'],
      },
    ]);

    await ClubPositionAssignment.create([
      {
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: cmOwner._id,
        userId: clubAOwner._id,
        positionId: posOwner._id,
        status: 'ACTIVE',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: cmEditor._id,
        userId: clubAEditor._id,
        positionId: posEditor._id,
        status: 'ACTIVE',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: cmViewer._id,
        userId: clubAViewer._id,
        positionId: posViewer._id,
        status: 'ACTIVE',
      },
      {
        campusId: campus._id,
        clubId: clubA._id,
        membershipId: cmIncoming._id,
        userId: clubAHandoverIncoming._id,
        positionId: posIncoming._id,
        status: 'ACTIVE',
      },
    ]);

    // Suppress unused variable warnings cleanly
    expect(cmOwner._id).toBeTruthy();
    expect(cmBob._id).toBeTruthy();

    eventA = await Event.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: term._id,
      leadOrganizerId: clubAOwner._id,
      title: 'Annual Robotics Showcase',
      eventType: 'WORKSHOP',
      status: 'DRAFT',
      startDate: new Date('2026-10-10'),
      endDate: new Date('2026-10-10'),
    });

    knowledgeA = await KnowledgeItem.create({
      campusId: campus._id,
      clubId: clubA._id,
      academicTermId: term._id,
      authorId: clubAOwner._id,
      title: 'Battery Storage Safety SOP',
      category: 'SOP',
      content: 'Always store LiPo cells in fireproof bunker cabinets.',
      version: 1,
    });

    handoverA = await Handover.create({
      campusId: campus._id,
      clubId: clubA._id,
      fromTermId: term._id,
      toTermId: term._id,
      outgoingLeaderId: clubAOwner._id,
      incomingLeaderId: clubAHandoverIncoming._id,
      roleHandover: 'PRESIDENT',
      status: 'DRAFT',
    });
  });

  it('rejects mock/incomplete storage settings in production validation and enforces mock provider in test mode', () => {
    const prodMock = validateEnvironment({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://u:p@cluster0.mongodb.net/prod',
      JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
      CSRF_SECRET: 'csrf_secret_minimum_32_characters_long!',
      EMAIL_OUTBOX_ENCRYPTION_KEY: 'outbox_enc_key_minimum_32_characters!!',
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
      RESEND_API_KEY: 're_test_valid_placeholder_key',
      CLIENT_ORIGIN: 'https://clubrelay.edu',
      ATTACHMENTS_ENABLED: 'true',
      STORAGE_PROVIDER: 'mock',
    });
    expect(prodMock.success).toBe(false);

    const r2MissingEndpoint = validateEnvironment({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://u:p@cluster0.mongodb.net/prod',
      JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
      CSRF_SECRET: 'csrf_secret_minimum_32_characters_long!',
      EMAIL_OUTBOX_ENCRYPTION_KEY: 'outbox_enc_key_minimum_32_characters!!',
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'ClubRelay <noreply@clubrelay.edu>',
      RESEND_API_KEY: 're_test_valid_placeholder_key',
      CLIENT_ORIGIN: 'https://clubrelay.edu',
      ATTACHMENTS_ENABLED: 'true',
      STORAGE_PROVIDER: 'r2',
      STORAGE_BUCKET: 'clubrelay-r2',
      STORAGE_REGION: 'auto',
      STORAGE_ACCESS_KEY_ID: 'r2access123',
      STORAGE_SECRET_ACCESS_KEY: 'r2secret123',
    });
    expect(r2MissingEndpoint.success).toBe(false);

    const testRealCloud = validateEnvironment({
      NODE_ENV: 'test',
      JWT_SECRET: 'jwt_secret_minimum_32_characters_long!',
      STORAGE_PROVIDER: 's3',
    });
    expect(testRealCloud.success).toBe(false);
  });

  it('enforces upload policy, server objectKey generation, signature verification, and complete/download lifecycle on Events and Knowledge', async () => {
    const editorCookie = await loginCookie(clubAEditor.email);

    // 1. Rejects unsupported MIME, blocked active extensions, oversized files, and client-supplied key/bucket
    const badMime = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'evil.html',
        mimeType: 'text/html',
        sizeBytes: 1024,
      });
    expect(badMime.status).toBe(400);

    const badSvg = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'diagram.svg',
        mimeType: 'image/svg+xml',
        sizeBytes: 512,
      });
    expect(badSvg.status).toBe(400);

    const oversized = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'huge.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 99 * 1024 * 1024,
      });
    expect(oversized.status).toBe(400);

    const injectKey = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'agenda.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF_BUFFER.length,
        objectKey: 'other-tenant/steal.pdf',
      });
    expect(injectKey.status).toBe(400);

    // 2. Valid upload intent creates PENDING_UPLOAD with server-controlled objectKey (not leaked in DTO)
    const intentRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: '../../budget_plan 2026.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF_BUFFER.length,
      });
    expect(intentRes.status).toBe(201);
    const attId = intentRes.body.data.attachment._id;
    expect(intentRes.body.data.attachment.status).toBe('PENDING_UPLOAD');
    expect(intentRes.body.data.attachment.objectKey).toBeUndefined();
    expect(intentRes.body.data.upload.uploadUrl).toContain('mock-storage.clubrelay.invalid');

    const dbAtt = await Attachment.findById(attId);
    expect(dbAtt.objectKey).toMatch(new RegExp(`^clubs/${clubA._id}/event/${eventA._id}/`));

    // 3. Cannot complete upload before bytes exist in storage, and cannot download PENDING_UPLOAD
    const missingComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${attId}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(missingComplete.status).toBe(400);
    expect(missingComplete.body.error.code).toBe('UPLOAD_OBJECT_MISSING');

    const earlyDownload = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/attachments/${attId}/download`)
      .set('Cookie', editorCookie);
    expect(earlyDownload.status).toBe(403);

    // 4. Put actual PDF bytes into mock storage -> complete -> AVAILABLE -> download presigned URL
    putMockObject(dbAtt.objectKey, PDF_BUFFER, { contentType: 'application/pdf' });
    const completeRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${attId}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.data.attachment.status).toBe('AVAILABLE');

    // Duplicate complete rejected
    const repeatComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${attId}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(repeatComplete.status).toBe(409);

    const downloadRes = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/attachments/${attId}/download`)
      .set('Cookie', editorCookie);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.body.data.downloadUrl).toContain('attachment');
    expect(downloadRes.body.data.contentDisposition).toContain('attachment;');

    // 5. Disguised active script claiming PDF MIME is rejected on complete via signature check
    const spoofIntent = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'KNOWLEDGE',
        parentId: knowledgeA._id.toString(),
        originalName: 'spoof.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 64,
      });
    const spoofAtt = await Attachment.findById(spoofIntent.body.data.attachment._id);
    putMockObject(spoofAtt.objectKey, Buffer.from('<script>alert(1)</script>'), {
      contentType: 'application/pdf',
    });
    const spoofComplete = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${spoofAtt._id}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(spoofComplete.status).toBe(400);
    expect(spoofComplete.body.error.code).toBe('UNSAFE_FILE_CONTENT');
    expect((await Attachment.findById(spoofAtt._id)).status).toBe('REJECTED');
    expect(getMockObject(spoofAtt.objectKey)).toBeNull();
  });

  it('enforces malware scan quarantine policy and clean/infected verdicts', async () => {
    const editorCookie = await loginCookie(clubAEditor.email);

    // Scenario 1: Require scan WITHOUT active scanner -> quarantined in PENDING_SCAN, download blocked
    env.STORAGE_REQUIRE_SCAN = 'true';
    env.STORAGE_SCAN_PROVIDER = 'none';

    const intent1 = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'KNOWLEDGE',
        parentId: knowledgeA._id.toString(),
        originalName: 'quarantined.png',
        mimeType: 'image/png',
        sizeBytes: PNG_BUFFER.length,
      });
    const att1 = await Attachment.findById(intent1.body.data.attachment._id);
    putMockObject(att1.objectKey, PNG_BUFFER, { contentType: 'image/png' });

    const complete1 = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${att1._id}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(complete1.status).toBe(202);
    expect(complete1.body.data.attachment.status).toBe('PENDING_SCAN');
    expect(complete1.body.data.attachment.scanStatus).toBe('UNSCANNED_QUARANTINED');

    const quarantinedDl = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/attachments/${att1._id}/download`)
      .set('Cookie', editorCookie);
    expect(quarantinedDl.status).toBe(403);
    expect(quarantinedDl.body.error.code).toBe('ATTACHMENT_QUARANTINED');

    // Internal worker webhook transition CLEAN -> now downloadable
    env.EMAIL_WORKER_SECRET = 'worker_secret_at_least_32_characters_long!';
    const scanOk = await request(app)
      .post(`/api/v1/internal/attachments/${att1._id}/scan-result`)
      .set('X-Email-Worker-Secret', env.EMAIL_WORKER_SECRET)
      .send({ verdict: 'CLEAN', details: 'ClamAV clean' });
    expect(scanOk.status).toBe(200);
    expect(scanOk.body.data.attachment.status).toBe('AVAILABLE');

    const dlAfterClean = await request(app)
      .get(`/api/v1/clubs/${clubA._id}/attachments/${att1._id}/download`)
      .set('Cookie', editorCookie);
    expect(dlAfterClean.status).toBe(200);

    // Scenario 2: Mock scanner flags INFECTED -> rejects & deletes object
    env.STORAGE_SCAN_PROVIDER = 'mock';
    setMockScannerHook(async () => ({ scanStatus: 'INFECTED', details: 'Simulated malware' }));

    const intent2 = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', editorCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'infected.png',
        mimeType: 'image/png',
        sizeBytes: PNG_BUFFER.length,
      });
    const att2 = await Attachment.findById(intent2.body.data.attachment._id);
    putMockObject(att2.objectKey, PNG_BUFFER, { contentType: 'image/png' });

    const infectedRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${att2._id}/complete`)
      .set('Cookie', editorCookie)
      .send({});
    expect(infectedRes.status).toBe(422);
    expect(infectedRes.body.error.code).toBe('FILE_SECURITY_REJECTED');
    expect((await Attachment.findById(att2._id)).status).toBe('REJECTED');
  });

  it('enforces strict tenant isolation, custom RBAC capabilities, handover privacy, and campus-admin limits across all 3 parent types', async () => {
    const ownerCookie = await loginCookie(clubAOwner.email);
    const viewerCookie = await loginCookie(clubAViewer.email);
    const incomingCookie = await loginCookie(clubAHandoverIncoming.email);
    const facultyCookie = await loginCookie(clubAFaculty.email);
    const adminCookie = await loginCookie(campusAdmin.email);
    const clubBCookie = await loginCookie(clubBOwner.email);

    // Upload valid PDF on Handover A (by incoming leader holding handover.manage_own)
    const hoIntent = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', incomingCookie)
      .send({
        parentType: 'HANDOVER',
        parentId: handoverA._id.toString(),
        originalName: 'handover_checklist.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF_BUFFER.length,
      });
    expect(hoIntent.status).toBe(201);
    const hoAtt = await Attachment.findById(hoIntent.body.data.attachment._id);
    putMockObject(hoAtt.objectKey, PDF_BUFFER, { contentType: 'application/pdf' });
    await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}/complete`)
      .set('Cookie', incomingCookie)
      .send({});

    // Viewer lacks write permissions on Event & Knowledge, AND cannot view private Handover attachments
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
          .set('Cookie', viewerCookie)
          .send({
            parentType: 'EVENT',
            parentId: eventA._id.toString(),
            originalName: 'unauth.pdf',
            mimeType: 'application/pdf',
            sizeBytes: PDF_BUFFER.length,
          })
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}/download`)
          .set('Cookie', viewerCookie)
      ).status
    ).toBe(403);

    // Outgoing owner & assigned faculty can download Handover attachment
    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}/download`)
          .set('Cookie', ownerCookie)
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}/download`)
          .set('Cookie', facultyCookie)
      ).status
    ).toBe(200);

    // Campus admin does NOT automatically gain upload/delete club file rights
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
          .set('Cookie', adminCookie)
          .send({
            parentType: 'EVENT',
            parentId: eventA._id.toString(),
            originalName: 'admin.pdf',
            mimeType: 'application/pdf',
            sizeBytes: PDF_BUFFER.length,
          })
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .delete(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}`)
          .set('Cookie', adminCookie)
      ).status
    ).toBe(403);

    // Cross-club attacker (Club B) cannot attach to Club A's parent, list, download, or delete Club A's attachment
    expect(
      (
        await request(app)
          .post(`/api/v1/clubs/${clubB._id}/attachments/upload-intent`)
          .set('Cookie', clubBCookie)
          .send({
            parentType: 'EVENT',
            parentId: eventA._id.toString(),
            originalName: 'cross.pdf',
            mimeType: 'application/pdf',
            sizeBytes: PDF_BUFFER.length,
          })
      ).status
    ).toBe(404);

    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubA._id}/attachments/${hoAtt._id}/download`)
          .set('Cookie', clubBCookie)
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .get(`/api/v1/clubs/${clubB._id}/attachments/${hoAtt._id}/download`)
          .set('Cookie', clubBCookie)
      ).status
    ).toBe(404);

    expect(
      (
        await request(app)
          .delete(`/api/v1/clubs/${clubB._id}/attachments/${hoAtt._id}`)
          .set('Cookie', clubBCookie)
      ).status
    ).toBe(404);
  });

  it('handles retryable deletion failures, parent deletion cleanup scheduling, and safe scoped orphan cleanup', async () => {
    const ownerCookie = await loginCookie(clubAOwner.email);
    const viewerCookie = await loginCookie(clubAViewer.email);

    const intentRes = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', ownerCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'retry_delete.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF_BUFFER.length,
      });
    const attId = intentRes.body.data.attachment._id;
    const attDoc = await Attachment.findById(attId);
    putMockObject(attDoc.objectKey, PDF_BUFFER, { contentType: 'application/pdf' });
    await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${attId}/complete`)
      .set('Cookie', ownerCookie)
      .send({});

    // Viewer cannot delete
    const unauthDel = await request(app)
      .delete(`/api/v1/clubs/${clubA._id}/attachments/${attId}`)
      .set('Cookie', viewerCookie);
    expect(unauthDel.status).toBe(403);

    // Simulated storage outage keeps record DELETE_PENDING (never lies & says DELETED!)
    setMockStorageFailureHooks({ failDelete: true });
    const failDel = await request(app)
      .delete(`/api/v1/clubs/${clubA._id}/attachments/${attId}`)
      .set('Cookie', ownerCookie);
    expect(failDel.status).toBe(503);
    expect(failDel.body.error.code).toBe('STORAGE_DELETE_RETRY_REQUIRED');
    const pendingAtt = await Attachment.findById(attId);
    expect(pendingAtt.status).toBe('DELETE_PENDING');
    expect(getMockObject(attDoc.objectKey)).not.toBeNull();

    // Seed an orphan storage object under clubs/ and an unrelated key outside clubs/
    setMockStorageFailureHooks({ failDelete: false });
    const scopedOrphanKey = `clubs/${clubA._id}/event/${eventA._id}/orphan-leftover.pdf`;
    const outsideScopeKey = 'system-backups/do-not-touch.tar';
    putMockObject(scopedOrphanKey, PDF_BUFFER, { contentType: 'application/pdf' });
    putMockObject(outsideScopeKey, PDF_BUFFER, { contentType: 'application/pdf' });

    // Dry-run mutates ZERO records or objects
    const dryReport = await cleanOrphanedAttachments({ dryRun: true, apply: false });
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.candidates.deletePending.length).toBe(1);
    expect(dryReport.candidates.orphanStorageObjects.some((o) => o.key === scopedOrphanKey)).toBe(true);
    expect(dryReport.candidates.orphanStorageObjects.some((o) => o.key === outsideScopeKey)).toBe(false);
    expect((await Attachment.findById(attId)).status).toBe('DELETE_PENDING');
    expect(getMockObject(scopedOrphanKey)).not.toBeNull();

    // Apply mode cleans DELETE_PENDING & scoped orphan object while preserving outsideScopeKey
    const applyReport = await cleanOrphanedAttachments({ dryRun: false, apply: true });
    expect(applyReport.applied.deletedFromPending).toBe(1);
    expect(applyReport.applied.orphanStorageObjectsDeleted).toBe(1);
    expect((await Attachment.findById(attId)).status).toBe('DELETED');
    expect(getMockObject(attDoc.objectKey)).toBeNull();
    expect(getMockObject(scopedOrphanKey)).toBeNull();
    expect(getMockObject(outsideScopeKey)).not.toBeNull();

    // Deleting DRAFT parent Event marks its attached files DELETE_PENDING
    const evAttIntent = await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/upload-intent`)
      .set('Cookie', ownerCookie)
      .send({
        parentType: 'EVENT',
        parentId: eventA._id.toString(),
        originalName: 'parent_draft.pdf',
        mimeType: 'application/pdf',
        sizeBytes: PDF_BUFFER.length,
      });
    const evAttId = evAttIntent.body.data.attachment._id;
    const evAttDoc = await Attachment.findById(evAttId);
    putMockObject(evAttDoc.objectKey, PDF_BUFFER, { contentType: 'application/pdf' });
    await request(app)
      .post(`/api/v1/clubs/${clubA._id}/attachments/${evAttId}/complete`)
      .set('Cookie', ownerCookie)
      .send({});

    const delEventRes = await request(app)
      .delete(`/api/v1/events/${eventA._id}`)
      .set('Cookie', ownerCookie);
    expect(delEventRes.status).toBe(200);
    expect((await Attachment.findById(evAttId)).status).toBe('DELETE_PENDING');
  });
});
