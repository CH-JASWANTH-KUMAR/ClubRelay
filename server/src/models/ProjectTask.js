import mongoose from 'mongoose';

const projectTaskSchema = new mongoose.Schema(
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
    milestoneId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProjectMilestone',
      default: null,
    },
    sourceMeetingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Meeting',
      default: null,
      index: true,
    },
    linkedDecisionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Decision',
      default: null,
    },
    assigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    positionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubPosition',
      default: null,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubDepartment',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    description: {
      type: String,
      default: '',
      maxlength: 3000,
    },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      required: true,
    },
    status: {
      type: String,
      enum: ['TODO', 'IN_PROGRESS', 'REVIEW', 'BLOCKED', 'DONE'],
      default: 'TODO',
      required: true,
      index: true,
    },
    dueDate: {
      type: Date,
      default: null,
    },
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
    updatedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    idempotencyKey: {
      type: String,
      default: undefined,
      trim: true,
    },
    rolloverMetadata: {
      lastRolloverHandoverId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Handover',
        default: null,
      },
      rolledOverAt: {
        type: Date,
        default: null,
      },
      rolledOverFromUserId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
      rolledOverToUserId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
      },
      positionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'ClubPosition',
        default: null,
      },
    },
    assignmentHistory: [
      {
        previousAssigneeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        newAssigneeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        changedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        handoverId: { type: mongoose.Schema.Types.ObjectId, ref: 'Handover', default: null },
        reason: { type: String, default: '' },
        changedAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
  }
);

projectTaskSchema.index({ clubId: 1, academicTermId: 1, status: 1, dueDate: 1 });
projectTaskSchema.index({ clubId: 1, projectId: 1, status: 1 });
projectTaskSchema.index({ clubId: 1, sourceMeetingId: 1, status: 1 });
projectTaskSchema.index({ clubId: 1, assigneeId: 1, status: 1 });
projectTaskSchema.index({ clubId: 1, positionId: 1, status: 1 });
projectTaskSchema.index(
  { clubId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const ProjectTask = mongoose.model('ProjectTask', projectTaskSchema);
