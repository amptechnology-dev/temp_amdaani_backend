import mongoose from 'mongoose';

const AdSchema = new mongoose.Schema(
  {
    title: { type: String, trim: true, default: '' },
    imageUrl: { type: String, default: '' },
    videoUrl: { type: String, default: '' },
    redirectUrl: { type: String, trim: true, default: '' },
    position: {
      type: String,
      enum: ['dashboard', 'invoice_footer', 'invoice_header'],
      default: 'dashboard',
    },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
    priority: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    // tracking
    impressions: { type: Number, default: 0 },
    clicks: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const Ad = mongoose.model('Ad', AdSchema);