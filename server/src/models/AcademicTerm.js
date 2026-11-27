import mongoose from 'mongoose';

const academicTermSchema = new mongoose.Schema(
  {
    campusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campus',
      default: null,
    },
    clubId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Club',
      default: null,
    },
    name: {
      type: String, // e.g. "2025-2026", "Fall 2025"
      required: true,
      trim: true,
    },
    startDate: {
      type: Date,
      required: true,
    },
    endDate: {
      type: Date,
      required: true,
    },
    isCurrent: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

academicTermSchema.index({ campusId: 1, clubId: 1, name: 1 }, { unique: true });
academicTermSchema.index({ clubId: 1, startDate: -1 });
// Guarantee at most one current active term per club without colliding on null clubId
academicTermSchema.index(
  { clubId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      isCurrent: true,
      clubId: { $type: 'objectId' },
    },
  }
);
// Guarantee at most one current campus-wide term per campus (when clubId is null)
academicTermSchema.index(
  { campusId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      isCurrent: true,
      clubId: null,
      campusId: { $type: 'objectId' },
    },
  }
);

export const AcademicTerm = mongoose.model('AcademicTerm', academicTermSchema);
