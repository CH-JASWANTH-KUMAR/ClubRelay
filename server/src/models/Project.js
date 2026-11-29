import mongoose from 'mongoose';

export const PROJECT_STATUS_VALUES = [
  'PLANNED',
  'ACTIVE',
  'ON_HOLD',
  'COMPLETED',
  'CANCELLED',
  'ARCHIVED',
];

const projectSchema = new mongoose.Schema(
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
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubDepartment',
      default: null,
      index: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    ownerPositionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubPosition',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    description: {
      type: String,
      default: '',
      maxlength: 4000,
    },
    objectives: {
      type: String,
      default: '',
      maxlength: 2000,
    },
    expectedOutcomes: {
      type: String,
      default: '',
      maxlength: 2000,
    },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: PROJECT_STATUS_VALUES,
      default: 'PLANNED',
      required: true,
      index: true,
    },
    startDate: {
      type: Date,
      default: null,
    },
    targetDate: {
      type: Date,
      default: null,
    },
    actualCompletedAt: {
      type: Date,
      default: null,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    closureNotes: {
      type: String,
      default: '',
      maxlength: 1000,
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

projectSchema.index({ clubId: 1, academicTermId: 1, status: 1, updatedAt: -1 });
projectSchema.index({ clubId: 1, ownerId: 1, status: 1 });
projectSchema.index({ clubId: 1, departmentId: 1, status: 1 });

export const Project = mongoose.model('Project', projectSchema);
