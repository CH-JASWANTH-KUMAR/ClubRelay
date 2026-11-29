import mongoose from 'mongoose';

export const REGISTRATION_STATUSES = [
  'CONFIRMED',
  'WAITLISTED',
  'CANCELLED',
  'ATTENDED',
  'NO_SHOW',
];

export const ACTIVE_CAPACITY_STATUSES = ['CONFIRMED', 'ATTENDED', 'NO_SHOW'];

const eventRegistrationSchema = new mongoose.Schema(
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
      required: true,
      index: true,
    },
    eventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Event',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: REGISTRATION_STATUSES,
      required: true,
      index: true,
    },
    // Set true for non-cancelled lifecycle records; unset when CANCELLED so historical cancellations remain preserved
    isActiveRegistration: {
      type: Boolean,
      default: true,
    },
    registeredAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    waitlistEnteredAt: {
      type: Date,
      default: null,
    },
    promotedAt: {
      type: Date,
      default: null,
    },
    promotedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    promotedFromWaitlist: {
      type: Boolean,
      default: false,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancellationReason: {
      type: String,
      default: '',
      maxlength: 300,
    },
    attendanceMarkedAt: {
      type: Date,
      default: null,
    },
    attendanceMarkedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    attendanceNotes: {
      type: String,
      default: '',
      maxlength: 300,
    },
    // Store only SHA-256 hex digest of single-use digital ticket token (never plaintext secret)
    ticketDigest: {
      type: String,
      default: null,
      select: false,
    },
    ticketIssuedAt: {
      type: Date,
      default: null,
    },
    ticketUsedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Guarantees at most one active registration per user per event while allowing re-registration after cancellation
eventRegistrationSchema.index(
  { eventId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: { isActiveRegistration: true },
  }
);

// Deterministic FIFO waitlist promotion and ordered queries
eventRegistrationSchema.index({ eventId: 1, status: 1, waitlistEnteredAt: 1, _id: 1 });
eventRegistrationSchema.index({ clubId: 1, eventId: 1, status: 1, registeredAt: -1 });
eventRegistrationSchema.index({ userId: 1, registeredAt: -1 });
eventRegistrationSchema.index({ eventId: 1, ticketDigest: 1 });

export const EventRegistration = mongoose.model('EventRegistration', eventRegistrationSchema);
