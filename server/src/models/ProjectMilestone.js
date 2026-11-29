import mongoose from 'mongoose';

export const MILESTONE_STATUS_VALUES = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'BLOCKED',
  'COMPLETED',
  'CANCELLED',
];

const projectMilestoneSchema = new mongoose.Schema(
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
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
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
      maxlength: 2000,
    },
    plannedStartDate: {
      type: Date,
      default: null,
    },
    dueDate: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: MILESTONE_STATUS_VALUES,
      default: 'NOT_STARTED',
      required: true,
      index: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    ownerPositionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubPosition',
      default: null,
    },
    sortOrder: {
      type: Number,
      default: 0,
      min: 0,
    },
    dependsOnMilestoneIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'ProjectMilestone',
      },
    ],
    completedAt: {
      type: Date,
      default: null,
    },
    completedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

projectMilestoneSchema.index({ clubId: 1, projectId: 1, sortOrder: 1, dueDate: 1 });
projectMilestoneSchema.index({ clubId: 1, status: 1, dueDate: 1 });

export const ProjectMilestone = mongoose.model('ProjectMilestone', projectMilestoneSchema);
