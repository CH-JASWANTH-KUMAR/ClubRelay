import mongoose from 'mongoose';

const eventTaskSchema = new mongoose.Schema(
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
    assigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    positionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubPosition',
      default: null,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubDepartment',
      default: null,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: ['TODO', 'IN_PROGRESS', 'REVIEW', 'BLOCKED', 'DONE'],
      default: 'TODO',
      required: true,
      index: true,
    },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      required: true,
    },
    dueDate: {
      type: Date,
      default: null,
    },
    prerequisiteTaskIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'EventTask',
      },
    ],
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

eventTaskSchema.index({ eventId: 1, status: 1 });
eventTaskSchema.index({ clubId: 1, assigneeId: 1, status: 1 });
eventTaskSchema.index({ clubId: 1, positionId: 1, status: 1 });
eventTaskSchema.index({ clubId: 1, departmentId: 1, status: 1 });

export const EventTask = mongoose.model('EventTask', eventTaskSchema);
