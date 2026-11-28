import mongoose from 'mongoose';

export const ATTACHMENT_PARENT_TYPES = ['EVENT', 'KNOWLEDGE', 'HANDOVER'];

export const ATTACHMENT_STATUSES = [
  'PENDING_UPLOAD',
  'UPLOADED',
  'PENDING_SCAN',
  'AVAILABLE',
  'REJECTED',
  'DELETE_PENDING',
  'DELETED',
  'FAILED',
];

export const ATTACHMENT_SCAN_STATUSES = [
  'NOT_REQUIRED',
  'PENDING',
  'CLEAN',
  'INFECTED',
  'FAILED',
  'UNSCANNED_QUARANTINED',
];

const attachmentSchema = new mongoose.Schema(
  {
    campusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campus',
      default: null,
    },
    clubId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Club',
      required: true,
    },
    uploadedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    // Compatibility mirror kept aligned for cleanup scripts; use uploadedById canonically
    uploaderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    parentType: {
      type: String,
      enum: ATTACHMENT_PARENT_TYPES,
      required: true,
    },
    parentId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    storageProvider: {
      type: String,
      enum: ['mock', 's3', 'r2'],
      default: 'mock',
      required: true,
    },
    bucket: {
      type: String,
      required: true,
      trim: true,
    },
    objectKey: {
      type: String,
      required: true,
      trim: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
    },
    safeFileName: {
      type: String,
      required: true,
      trim: true,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
    },
    detectedMimeType: {
      type: String,
      default: '',
      trim: true,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 0,
    },
    declaredSizeBytes: {
      type: Number,
      default: 0,
      min: 0,
    },
    checksum: {
      type: String,
      default: '',
      trim: true,
    },
    etag: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ATTACHMENT_STATUSES,
      default: 'PENDING_UPLOAD',
      required: true,
    },
    scanStatus: {
      type: String,
      enum: ATTACHMENT_SCAN_STATUSES,
      default: 'PENDING',
      required: true,
    },
    scanDetails: {
      type: String,
      default: '',
    },
    rejectionReason: {
      type: String,
      default: '',
    },
    deleteAttempts: {
      type: Number,
      default: 0,
    },
    lastDeleteError: {
      type: String,
      default: '',
    },
    uploadedAt: {
      type: Date,
      default: null,
    },
    scannedAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

attachmentSchema.pre('validate', function (next) {
  if (!this.uploadedById && this.uploaderId) {
    this.uploadedById = this.uploaderId;
  } else if (this.uploadedById && !this.uploaderId) {
    this.uploaderId = this.uploadedById;
  }
  if (!this.safeFileName && this.originalName) {
    this.safeFileName = this.originalName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'attachment';
  }
  next();
});

attachmentSchema.index({ clubId: 1, parentType: 1, parentId: 1, status: 1 });
attachmentSchema.index({ clubId: 1, createdAt: -1 });
attachmentSchema.index({ objectKey: 1 }, { unique: true });
attachmentSchema.index({ status: 1, createdAt: 1 });
attachmentSchema.index({ campusId: 1, status: 1 });

export const Attachment = mongoose.model('Attachment', attachmentSchema);
