import mongoose from 'mongoose';

const encryptedPayloadSchema = new mongoose.Schema(
  {
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    ciphertext: { type: String, required: true },
  },
  { _id: false }
);

const emailOutboxSchema = new mongoose.Schema(
  {
    campusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campus',
      default: null,
      index: true,
    },
    clubId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Club',
      default: null,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    recipient: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    template: {
      type: String,
      enum: [
        'VERIFY_EMAIL',
        'RESET_PASSWORD',
        'CLUB_INVITATION',
        'INVITATION_REMINDER',
        'SECURITY_ALERT',
        'EVENT_REGISTRATION_CONFIRMED',
        'EVENT_WAITLISTED',
        'EVENT_WAITLIST_PROMOTED',
        'EVENT_REGISTRATION_CANCELLED',
        'EVENT_CANCELLED',
        'MEETING_INVITATION',
        'MEETING_SCHEDULE_UPDATED',
        'MEETING_CANCELLED',
        'PROJECT_TASK_ASSIGNED',
        'MEETING_ACTION_ASSIGNED',
      ],
      required: true,
      index: true,
    },
    dedupeKey: {
      type: String,
      default: undefined,
    },
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    encryptedPayload: {
      type: encryptedPayloadSchema,
      required: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'PROCESSING', 'SENT', 'FAILED'],
      default: 'PENDING',
      required: true,
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
      min: 1,
    },
    nextAttemptAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    processingLockedAt: {
      type: Date,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: '',
    },
    lastErrorMessage: {
      type: String,
      default: '',
      maxlength: 300,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    provider: {
      type: String,
      default: '',
    },
    providerMessageId: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

emailOutboxSchema.index({ status: 1, nextAttemptAt: 1 });
emailOutboxSchema.index({ processingLockedAt: 1, status: 1 });
emailOutboxSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

export const EmailOutbox = mongoose.model('EmailOutbox', emailOutboxSchema);

