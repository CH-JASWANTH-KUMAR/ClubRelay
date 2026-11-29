import mongoose from 'mongoose';
import { z } from 'zod';
import {
  Attachment,
  AuditLog,
  Event,
  Handover,
  KnowledgeItem,
} from '../models/index.js';
import { resolveClubAccess } from '../services/rbacService.js';
import {
  buildServerObjectKey,
  getAllowedMimeTypes,
  getMaxFileSizeBytes,
  getStorageProvider,
  inspectUploadedBytes,
  isScopedClubRelayObjectKey,
  scanObjectContent,
  validateUploadPolicy,
} from '../services/storageService.js';
import { finalizeAttachmentDeletion } from '../services/attachmentCleanupService.js';
import { buildPaginationMeta, parsePagination } from '../utils/pagination.js';
import { env } from '../config/env.js';

const uploadIntentSchema = z
  .object({
    parentType: z.enum(['EVENT', 'KNOWLEDGE', 'HANDOVER']),
    parentId: z.string().trim().min(1),
    originalName: z.string().trim().min(1).max(240),
    mimeType: z.string().trim().min(3).max(160),
    sizeBytes: z.coerce.number().int().positive(),
  })
  .strict();

function sanitizeAttachmentDto(att) {
  const obj = typeof att?.toObject === 'function' ? att.toObject() : att;
  return {
    _id: obj._id,
    clubId: obj.clubId,
    parentType: obj.parentType,
    parentId: obj.parentId,
    originalName: obj.originalName,
    safeFileName: obj.safeFileName,
    mimeType: obj.mimeType,
    detectedMimeType: obj.detectedMimeType || '',
    sizeBytes: obj.sizeBytes,
    status: obj.status,
    scanStatus: obj.scanStatus,
    rejectionReason: obj.rejectionReason || '',
    uploadedById: obj.uploadedById,
    uploadedAt: obj.uploadedAt || null,
    scannedAt: obj.scannedAt || null,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

async function resolveParentResource(club, parentType, parentId) {
  if (!mongoose.Types.ObjectId.isValid(parentId)) {
    return null;
  }
  const clubId = club._id;
  if (parentType === 'EVENT') {
    return Event.findOne({ _id: parentId, clubId }).lean();
  }
  if (parentType === 'KNOWLEDGE') {
    return KnowledgeItem.findOne({ _id: parentId, clubId, isArchived: { $ne: true } }).lean();
  }
  if (parentType === 'HANDOVER') {
    return Handover.findOne({ _id: parentId, clubId }).lean();
  }
  return null;
}

async function authorizeParentAction({ club, user, parentType, parentId, mode, attachment = null }) {
  const allowOversight = mode === 'VIEW';
  const access = await resolveClubAccess(user, club, {
    allowCampusAdmin: allowOversight,
    allowAssignedFaculty: allowOversight,
  });

  if (!access.allowed) {
    return {
      allowed: false,
      status: 403,
      code: 'FORBIDDEN_ATTACHMENT_ACCESS',
      message: 'You are not authorized to access attachments for this organization.',
    };
  }

  const parent = await resolveParentResource(club, parentType, parentId);
  if (!parent) {
    return {
      allowed: false,
      status: 404,
      code: 'PARENT_RESOURCE_NOT_FOUND',
      message: `${parentType} resource was not found in this organization.`,
    };
  }

  const uid = user._id.toString();

  if (parentType === 'EVENT') {
    if (mode === 'VIEW') {
      if (!access.capabilities.has('events.view')) {
        return { allowed: false, status: 403, code: 'FORBIDDEN', message: 'Missing events.view capability.' };
      }
      return { allowed: true, access, parent };
    }

    const isLead = parent.leadOrganizerId && parent.leadOrganizerId.toString() === uid;
    const canEdit = access.capabilities.has('events.edit') || (access.capabilities.has('events.create') && isLead);
    const canDelete =
      access.capabilities.has('events.delete') ||
      access.capabilities.has('events.edit') ||
      (attachment && attachment.uploadedById?.toString() === uid && canEdit);

    const ok = mode === 'DELETE' ? canDelete : canEdit;
    if (!ok) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN_ATTACHMENT_MUTATION',
        message: 'You do not have permission to manage attachments for this event.',
      };
    }
    return { allowed: true, access, parent };
  }

  if (parentType === 'KNOWLEDGE') {
    if (mode === 'VIEW') {
      if (!access.capabilities.has('knowledge.view')) {
        return { allowed: false, status: 403, code: 'FORBIDDEN', message: 'Missing knowledge.view capability.' };
      }
      return { allowed: true, access, parent };
    }

    const canEdit = access.capabilities.has('knowledge.edit') || access.capabilities.has('knowledge.create');
    const canDelete =
      access.capabilities.has('knowledge.delete') ||
      access.capabilities.has('knowledge.edit') ||
      (attachment && attachment.uploadedById?.toString() === uid && canEdit);

    const ok = mode === 'DELETE' ? canDelete : canEdit;
    if (!ok) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN_ATTACHMENT_MUTATION',
        message: 'You do not have permission to manage attachments for this knowledge document.',
      };
    }
    return { allowed: true, access, parent };
  }

  if (parentType === 'HANDOVER') {
    const isOutgoing = parent.outgoingLeaderId && parent.outgoingLeaderId.toString() === uid;
    const isIncoming = parent.incomingLeaderId && parent.incomingLeaderId.toString() === uid;
    const isCoordinator =
      access.isWorkspaceOwner ||
      access.capabilities.has('handover.manage_all') ||
      access.capabilities.has('handover.approve');

    if (mode === 'VIEW') {
      const canView =
        isOutgoing ||
        isIncoming ||
        isCoordinator ||
        access.isCampusAdmin ||
        access.isAssignedFaculty;
      if (!canView) {
        return {
          allowed: false,
          status: 403,
          code: 'FORBIDDEN_HANDOVER_ACCESS',
          message: 'Handover attachments are restricted to handover participants, coordinators, and advisors.',
        };
      }
      return { allowed: true, access, parent };
    }

    const canManageOwn = access.capabilities.has('handover.manage_own') && (isOutgoing || isIncoming);
    const canUpload = isCoordinator || canManageOwn;
    const canDelete =
      isCoordinator ||
      (attachment && attachment.uploadedById?.toString() === uid && canManageOwn);

    const ok = mode === 'DELETE' ? canDelete : canUpload;
    if (!ok) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN_ATTACHMENT_MUTATION',
        message: 'You do not have permission to manage attachments for this handover package.',
      };
    }
    return { allowed: true, access, parent };
  }

  return {
    allowed: false,
    status: 400,
    code: 'INVALID_PARENT_TYPE',
    message: 'Unsupported parent resource type.',
  };
}

export async function listAttachments(req, res, next) {
  try {
    const parentType = String(req.query.parentType || '').toUpperCase();
    const parentId = String(req.query.parentId || '');

    if (!['EVENT', 'KNOWLEDGE', 'HANDOVER'].includes(parentType) || !parentId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_PARENT_QUERY',
          message: 'Query parameters parentType (EVENT|KNOWLEDGE|HANDOVER) and parentId are required.',
        },
      });
    }

    const authz = await authorizeParentAction({
      club: req.club,
      user: req.user,
      parentType,
      parentId,
      mode: 'VIEW',
    });

    if (!authz.allowed) {
      return res.status(authz.status).json({
        success: false,
        error: { code: authz.code, message: authz.message },
      });
    }

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
    const includePending = req.query.includePending === 'true';

    const filter = {
      clubId: req.club._id,
      parentType,
      parentId,
      status: includePending
        ? { $ne: 'DELETED' }
        : { $in: ['AVAILABLE', 'PENDING_SCAN', 'UPLOADED', 'REJECTED', 'DELETE_PENDING'] },
    };

    const [docs, total] = await Promise.all([
      Attachment.find(filter)
        .populate('uploadedById', 'fullName email avatarUrl')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Attachment.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: {
        items: docs.map(sanitizeAttachmentDto),
        pagination: buildPaginationMeta({ page, limit, total }),
        policy: {
          maxFileSizeBytes: getMaxFileSizeBytes(),
          allowedMimeTypes: Array.from(getAllowedMimeTypes()),
          scanRequired: env.STORAGE_REQUIRE_SCAN === 'true',
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createUploadIntent(req, res, next) {
  try {
    const parsed = uploadIntentSchema.parse(req.body);

    const authz = await authorizeParentAction({
      club: req.club,
      user: req.user,
      parentType: parsed.parentType,
      parentId: parsed.parentId,
      mode: 'UPLOAD',
    });

    if (!authz.allowed) {
      return res.status(authz.status).json({
        success: false,
        error: { code: authz.code, message: authz.message },
      });
    }

    const validatedFile = validateUploadPolicy({
      originalName: parsed.originalName,
      mimeType: parsed.mimeType,
      sizeBytes: parsed.sizeBytes,
    });

    const storage = getStorageProvider();
    const objectKey = buildServerObjectKey({
      clubId: req.club._id,
      parentType: parsed.parentType,
      parentId: parsed.parentId,
      safeFileName: validatedFile.safeFileName,
    });

    const presigned = await storage.createPresignedUploadUrl({
      objectKey,
      mimeType: validatedFile.mimeType,
      sizeBytes: validatedFile.sizeBytes,
      expiresInSeconds: env.STORAGE_PRESIGNED_UPLOAD_TTL_SECONDS,
    });

    const requireScan = env.STORAGE_REQUIRE_SCAN === 'true';

    const attachment = await Attachment.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      uploadedById: req.user._id,
      uploaderId: req.user._id,
      parentType: parsed.parentType,
      parentId: parsed.parentId,
      storageProvider: storage.name,
      bucket: storage.bucket,
      objectKey,
      originalName: validatedFile.originalName,
      safeFileName: validatedFile.safeFileName,
      mimeType: validatedFile.mimeType,
      sizeBytes: validatedFile.sizeBytes,
      declaredSizeBytes: validatedFile.sizeBytes,
      status: 'PENDING_UPLOAD',
      scanStatus: requireScan ? 'PENDING' : 'NOT_REQUIRED',
    });

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'ATTACHMENT_UPLOAD_INTENT_CREATED',
      targetType: 'Attachment',
      targetId: attachment._id,
      metadata: {
        parentType: parsed.parentType,
        parentId: parsed.parentId,
        mimeType: validatedFile.mimeType,
        sizeBytes: validatedFile.sizeBytes,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        attachment: sanitizeAttachmentDto(attachment),
        upload: presigned,
        policy: {
          maxFileSizeBytes: getMaxFileSizeBytes(),
          allowedMimeTypes: Array.from(getAllowedMimeTypes()),
        },
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        error: { code: err.code || 'UPLOAD_INTENT_ERROR', message: err.message },
      });
    }
    next(err);
  }
}

export async function completeUpload(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.attachmentId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    const attachment = await Attachment.findOne({
      _id: req.params.attachmentId,
      clubId: req.club._id,
    });

    if (!attachment) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found in this organization.' },
      });
    }

    const authz = await authorizeParentAction({
      club: req.club,
      user: req.user,
      parentType: attachment.parentType,
      parentId: attachment.parentId,
      mode: 'UPLOAD',
      attachment,
    });

    if (!authz.allowed) {
      return res.status(authz.status).json({
        success: false,
        error: { code: authz.code, message: authz.message },
      });
    }

    if (attachment.status !== 'PENDING_UPLOAD') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'INVALID_ATTACHMENT_STATE',
          message: `Attachment upload cannot be completed from "${attachment.status}" state.`,
        },
      });
    }

    const storage = getStorageProvider();
    if (!isScopedClubRelayObjectKey(attachment.objectKey)) {
      attachment.status = 'FAILED';
      attachment.rejectionReason = 'Invalid storage object key scope.';
      await attachment.save();
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_OBJECT_KEY', message: 'Attachment object key is invalid.' },
      });
    }

    const head = await storage.headObject(attachment.objectKey);
    if (!head?.exists) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'UPLOAD_OBJECT_MISSING',
          message: 'Uploaded object was not found in storage yet. Complete the storage upload before confirming.',
        },
      });
    }

    const maxBytes = getMaxFileSizeBytes();
    if (!head.contentLength || head.contentLength <= 0 || head.contentLength > maxBytes) {
      await storage.deleteObject(attachment.objectKey).catch(() => {});
      attachment.status = 'REJECTED';
      attachment.rejectionReason = `Stored object size (${head.contentLength || 0} bytes) violates configured limit.`;
      await attachment.save();
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_UPLOADED_SIZE', message: attachment.rejectionReason },
      });
    }

    if (head.contentType && head.contentType !== attachment.mimeType) {
      await storage.deleteObject(attachment.objectKey).catch(() => {});
      attachment.status = 'REJECTED';
      attachment.rejectionReason = `Stored content-type (${head.contentType}) does not match declared MIME (${attachment.mimeType}).`;
      await attachment.save();
      return res.status(400).json({
        success: false,
        error: { code: 'MIME_TYPE_MISMATCH', message: attachment.rejectionReason },
      });
    }

    const headBytes = await storage.readObjectHeadBytes(attachment.objectKey, 8192);
    const inspection = await inspectUploadedBytes({
      buffer: headBytes,
      declaredMimeType: attachment.mimeType,
    });

    if (!inspection.valid) {
      await storage.deleteObject(attachment.objectKey).catch(() => {});
      attachment.status = 'REJECTED';
      attachment.detectedMimeType = inspection.detectedMimeType || '';
      attachment.rejectionReason = inspection.reason;
      await attachment.save();

      await AuditLog.create({
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        actorId: req.user._id,
        action: 'ATTACHMENT_REJECTED',
        targetType: 'Attachment',
        targetId: attachment._id,
        metadata: { reason: inspection.reason, detectedMimeType: inspection.detectedMimeType },
      });

      return res.status(400).json({
        success: false,
        error: { code: 'UNSAFE_FILE_CONTENT', message: inspection.reason },
      });
    }

    attachment.sizeBytes = head.contentLength;
    attachment.detectedMimeType = inspection.detectedMimeType || attachment.mimeType;
    attachment.etag = head.etag || '';
    attachment.checksum = head.checksumSha256 || '';
    attachment.uploadedAt = new Date();
    attachment.status = 'UPLOADED';

    const scanResult = await scanObjectContent({ attachment, buffer: headBytes });
    attachment.scanStatus = scanResult.scanStatus;
    attachment.scanDetails = scanResult.details || '';

    const requireScan = env.STORAGE_REQUIRE_SCAN === 'true';

    if (scanResult.scanStatus === 'INFECTED' || scanResult.scanStatus === 'FAILED') {
      await storage.deleteObject(attachment.objectKey).catch(() => {});
      attachment.status = 'REJECTED';
      attachment.rejectionReason = scanResult.details || 'Attachment rejected by security scanner.';
      attachment.scannedAt = new Date();
      await attachment.save();

      await AuditLog.create({
        campusId: req.club.campusId || null,
        clubId: req.club._id,
        actorId: req.user._id,
        action: 'ATTACHMENT_REJECTED_SCAN',
        targetType: 'Attachment',
        targetId: attachment._id,
        metadata: { scanStatus: scanResult.scanStatus, details: scanResult.details },
      });

      return res.status(422).json({
        success: false,
        error: { code: 'FILE_SECURITY_REJECTED', message: attachment.rejectionReason },
      });
    }

    if (
      requireScan &&
      scanResult.scanStatus !== 'CLEAN'
    ) {
      attachment.status = 'PENDING_SCAN';
      await attachment.save();
      return res.status(202).json({
        success: true,
        message: 'Upload verified and placed in quarantine pending malware scan.',
        data: { attachment: sanitizeAttachmentDto(attachment) },
      });
    }

    attachment.status = 'AVAILABLE';
    attachment.scannedAt = new Date();
    await attachment.save();

    await AuditLog.create({
      campusId: req.club.campusId || null,
      clubId: req.club._id,
      actorId: req.user._id,
      action: 'ATTACHMENT_AVAILABLE',
      targetType: 'Attachment',
      targetId: attachment._id,
      metadata: {
        parentType: attachment.parentType,
        parentId: attachment.parentId?.toString(),
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
    });

    return res.json({
      success: true,
      data: { attachment: sanitizeAttachmentDto(attachment) },
    });
  } catch (err) {
    next(err);
  }
}

export async function getAttachmentDownloadUrl(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.attachmentId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    const attachment = await Attachment.findOne({
      _id: req.params.attachmentId,
      clubId: req.club._id,
    });

    if (!attachment) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found in this organization.' },
      });
    }

    const authz = await authorizeParentAction({
      club: req.club,
      user: req.user,
      parentType: attachment.parentType,
      parentId: attachment.parentId,
      mode: 'VIEW',
      attachment,
    });

    if (!authz.allowed) {
      return res.status(authz.status).json({
        success: false,
        error: { code: authz.code, message: authz.message },
      });
    }

    if (attachment.status === 'PENDING_SCAN' || attachment.scanStatus === 'UNSCANNED_QUARANTINED') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'ATTACHMENT_QUARANTINED',
          message: 'Attachment is quarantined until security scanning completes cleanly.',
        },
      });
    }

    if (attachment.status !== 'AVAILABLE') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'ATTACHMENT_NOT_AVAILABLE',
          message: `Attachment cannot be downloaded while in "${attachment.status}" state.`,
        },
      });
    }

    if (env.STORAGE_REQUIRE_SCAN === 'true' && attachment.scanStatus !== 'CLEAN') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'ATTACHMENT_SCAN_REQUIRED',
          message: 'Security scan clearance is required before downloading.',
        },
      });
    }

    const storage = getStorageProvider();
    const head = await storage.headObject(attachment.objectKey);
    if (!head?.exists) {
      return res.status(404).json({
        success: false,
        error: { code: 'OBJECT_NOT_FOUND', message: 'Attachment binary is no longer present in storage.' },
      });
    }

    const signed = await storage.createPresignedDownloadUrl({
      objectKey: attachment.objectKey,
      safeFileName: attachment.safeFileName,
      mimeType: attachment.mimeType,
      expiresInSeconds: env.STORAGE_PRESIGNED_DOWNLOAD_TTL_SECONDS,
    });

    return res.json({
      success: true,
      data: {
        attachmentId: attachment._id,
        downloadUrl: signed.downloadUrl,
        expiresAt: signed.expiresAt,
        fileName: attachment.safeFileName,
        originalName: attachment.originalName,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        contentDisposition: `attachment; filename="${attachment.safeFileName}"`,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteAttachment(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.attachmentId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    const attachment = await Attachment.findOne({
      _id: req.params.attachmentId,
      clubId: req.club._id,
    });

    if (!attachment || attachment.status === 'DELETED') {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    const authz = await authorizeParentAction({
      club: req.club,
      user: req.user,
      parentType: attachment.parentType,
      parentId: attachment.parentId,
      mode: 'DELETE',
      attachment,
    });

    if (!authz.allowed) {
      return res.status(authz.status).json({
        success: false,
        error: { code: authz.code, message: authz.message },
      });
    }

    attachment.status = 'DELETE_PENDING';
    attachment.deletedById = req.user._id;
    await attachment.save();

    const result = await finalizeAttachmentDeletion(attachment, req.user._id);
    if (!result.deleted) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'STORAGE_DELETE_RETRY_REQUIRED',
          message: 'Marked attachment for deletion, but cloud storage removal failed and must be retried.',
          details: { status: attachment.status, deleteAttempts: attachment.deleteAttempts },
        },
      });
    }

    return res.json({
      success: true,
      message: 'Attachment permanently removed.',
      data: { attachment: sanitizeAttachmentDto(result.attachment) },
    });
  } catch (err) {
    next(err);
  }
}

const scanCallbackSchema = z
  .object({
    verdict: z.enum(['CLEAN', 'INFECTED', 'FAILED']),
    details: z.string().trim().max(500).optional(),
  })
  .strict();

export async function applyScanVerdict(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.attachmentId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    const { verdict, details } = scanCallbackSchema.parse(req.body);
    const attachment = await Attachment.findById(req.params.attachmentId);
    if (!attachment) {
      return res.status(404).json({
        success: false,
        error: { code: 'ATTACHMENT_NOT_FOUND', message: 'Attachment not found.' },
      });
    }

    if (attachment.status !== 'PENDING_SCAN' && attachment.status !== 'UPLOADED') {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_ATTACHMENT_STATE', message: 'Attachment is not awaiting a scan verdict.' },
      });
    }

    attachment.scanStatus = verdict;
    attachment.scanDetails = details || '';
    attachment.scannedAt = new Date();

    if (verdict === 'CLEAN') {
      attachment.status = 'AVAILABLE';
    } else {
      const storage = getStorageProvider();
      await storage.deleteObject(attachment.objectKey).catch(() => {});
      attachment.status = 'REJECTED';
      attachment.rejectionReason = details || `Scanner verdict: ${verdict}`;
    }

    await attachment.save();

    return res.json({
      success: true,
      data: { attachment: sanitizeAttachmentDto(attachment) },
    });
  } catch (err) {
    next(err);
  }
}

