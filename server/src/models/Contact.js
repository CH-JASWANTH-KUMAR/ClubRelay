import mongoose from 'mongoose';

const contactSchema = new mongoose.Schema(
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
    contactType: {
      type: String,
      enum: ['SPONSOR', 'VENDOR', 'SPEAKER', 'MENTOR'],
      required: true,
      index: true,
    },
    organizationName: {
      type: String,
      required: true,
      trim: true,
    },
    primaryContactName: {
      type: String,
      default: '',
      trim: true,
    },
    email: {
      type: String,
      default: '',
      trim: true,
      lowercase: true,
    },
    phone: {
      type: String,
      default: '',
    },
    servicesOffered: {
      type: String,
      default: '',
    },
    pricingNotes: {
      type: String,
      default: '',
    },
    leadTimeDays: {
      type: Number,
      default: 7,
    },
    rating: {
      type: Number,
      min: 1,
      max: 5,
      default: 5,
    },
    notes: {
      type: String,
      default: '',
    },
    // Continuity Intelligence ownership metadata
    ownerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    backupUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    linkedPositionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClubPosition',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

contactSchema.index({ clubId: 1, contactType: 1 });
contactSchema.index({ clubId: 1, ownerUserId: 1 });
contactSchema.index({ clubId: 1, linkedPositionId: 1 });

export const Contact = mongoose.model('Contact', contactSchema);
