import mongoose from 'mongoose';

export const MEETING_TYPE_VALUES = [
  'GENERAL',
  'DEPARTMENT',
  'PROJECT_REVIEW',
  'PLANNING',
  'FACULTY_COORDINATION',
  'HANDOVER',
  'OTHER',
];

export const MEETING_STATUS_VALUES = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];

const agendaItemSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, default: '', maxlength: 1500 },
    presenterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    sortOrder: { type: Number, default: 0, min: 0 },
    completed: { type: Boolean, default: false },
    outcome: { type: String, default: '', maxlength: 1500 },
  },
  { _id: true }
);

const minutesRevisionSchema = new mongoose.Schema(
  {
    summary: { type: String, default: '' },
    discussionNotes: { type: String, default: '' },
    amendmentReason: { type: String, default: '', maxlength: 500 },
    editedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    editedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const meetingSchema = new mongoose.Schema(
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
    academicTermId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AcademicTerm',
      required: true,
      index: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      default: null,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubDepartment',
      default: null,
    },
    organizerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    purpose: {
      type: String,
      default: '',
      maxlength: 500,
    },
    description: {
      type: String,
      default: '',
      maxlength: 4000,
    },
    meetingType: {
      type: String,
      enum: MEETING_TYPE_VALUES,
      default: 'GENERAL',
      required: true,
      index: true,
    },
    visibility: {
      type: String,
      enum: ['CLUB_MEMBERS', 'PRIVATE'],
      default: 'CLUB_MEMBERS',
      required: true,
      index: true,
    },
    scheduledStart: {
      type: Date,
      required: true,
      index: true,
    },
    scheduledEnd: {
      type: Date,
      required: true,
    },
    timezone: {
      type: String,
      default: 'UTC',
      trim: true,
      maxlength: 64,
    },
    location: {
      type: String,
      default: '',
      trim: true,
      maxlength: 250,
    },
    meetingUrl: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500,
    },
    status: {
      type: String,
      enum: MEETING_STATUS_VALUES,
      default: 'SCHEDULED',
      required: true,
      index: true,
    },
    agendaItems: {
      type: [agendaItemSchema],
      default: [],
      validate: {
        validator: (arr) => !Array.isArray(arr) || arr.length <= 100,
        message: 'A meeting cannot exceed 100 agenda items.',
      },
    },
    minutesStatus: {
      type: String,
      enum: ['DRAFT', 'FINALIZED'],
      default: 'DRAFT',
      required: true,
      index: true,
    },
    minutesSummary: {
      type: String,
      default: '',
      maxlength: 8000,
    },
    discussionNotes: {
      type: String,
      default: '',
      maxlength: 20000,
    },
    minutesFinalizedAt: {
      type: Date,
      default: null,
    },
    minutesFinalizedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    minutesLastEditedAt: {
      type: Date,
      default: null,
    },
    minutesLastEditedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    minutesRevisions: {
      type: [minutesRevisionSchema],
      default: [],
      validate: {
        validator: (arr) => !Array.isArray(arr) || arr.length <= 100,
        message: 'Minutes revision history cap exceeded.',
      },
    },
    completedAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      default: '',
      maxlength: 400,
    },
    createdById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    updatedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

meetingSchema.index({ clubId: 1, scheduledStart: -1 });
meetingSchema.index({ clubId: 1, projectId: 1, scheduledStart: -1 });
meetingSchema.index({ clubId: 1, status: 1, scheduledStart: 1 });
meetingSchema.index({ clubId: 1, minutesStatus: 1, minutesFinalizedAt: -1 });

export const Meeting = mongoose.model('Meeting', meetingSchema);
