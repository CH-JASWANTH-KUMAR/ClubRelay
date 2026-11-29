import mongoose from 'mongoose';

export const PARTICIPANT_ATTENDANCE_VALUES = [
  'INVITED',
  'ATTENDED',
  'ABSENT',
  'EXCUSED',
];

const meetingParticipantSchema = new mongoose.Schema(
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
    meetingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Meeting',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    roleLabel: {
      type: String,
      default: 'Participant',
      trim: true,
      maxlength: 80,
    },
    attendanceStatus: {
      type: String,
      enum: PARTICIPANT_ATTENDANCE_VALUES,
      default: 'INVITED',
      required: true,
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
    notes: {
      type: String,
      default: '',
      maxlength: 300,
    },
    addedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

meetingParticipantSchema.index({ meetingId: 1, userId: 1 }, { unique: true });
meetingParticipantSchema.index({ clubId: 1, meetingId: 1, attendanceStatus: 1 });

export const MeetingParticipant = mongoose.model('MeetingParticipant', meetingParticipantSchema);
