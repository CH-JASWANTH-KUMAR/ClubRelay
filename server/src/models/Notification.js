import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    campusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campus',
      default: null,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    type: {
      type: String,
      enum: [
        'APPROVAL',
        'TASK',
        'HANDOVER',
        'DECISION',
        'SYSTEM',
        'JOIN_REQUEST',
        'JOIN_APPROVED',
        'MEMBER_JOINED',
        'ORGANIZATION',
        'EVENT_REGISTRATION',
        'PROJECT',
        'MEETING',
      ],
      default: 'SYSTEM',
    },
    link: {
      type: String,
      default: '',
    },
    dedupeKey: {
      type: String,
      default: undefined,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

notificationSchema.index({ userId: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

export const Notification = mongoose.model('Notification', notificationSchema);
