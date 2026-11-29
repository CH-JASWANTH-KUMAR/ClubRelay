import mongoose from 'mongoose';

const knowledgeRevisionSchema = new mongoose.Schema(
  {
    campusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campus',
      default: null,
    },
    clubId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Club',
      required: true,
    },
    knowledgeItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'KnowledgeItem',
      required: true,
    },
    version: {
      type: Number,
      required: true,
      min: 1,
    },
    previousContent: {
      type: String,
      default: '',
    },
    titleSnapshot: {
      type: String,
      default: '',
      trim: true,
    },
    categorySnapshot: {
      type: String,
      default: '',
      trim: true,
    },
    changedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    changeSummary: {
      type: String,
      default: '',
      trim: true,
    },
    editedAt: {
      type: Date,
      default: Date.now,
    },
    source: {
      type: String,
      enum: ['INITIAL', 'LIVE_EDIT', 'MIGRATED_EMBEDDED'],
      default: 'LIVE_EDIT',
      required: true,
    },
    migratedFromIndex: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

knowledgeRevisionSchema.index({ knowledgeItemId: 1, version: 1 }, { unique: true });
knowledgeRevisionSchema.index({ clubId: 1, knowledgeItemId: 1, version: -1 });
knowledgeRevisionSchema.index({ clubId: 1, knowledgeItemId: 1, createdAt: -1 });
knowledgeRevisionSchema.index({ clubId: 1, createdAt: -1 });

export const KnowledgeRevision = mongoose.model('KnowledgeRevision', knowledgeRevisionSchema);

