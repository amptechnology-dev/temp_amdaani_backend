import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    subscription: { type: mongoose.SchemaTypes.ObjectId, ref: 'Subscription', required: true },
    endDate: { type: Date, required: true },
    daysBefore: { type: Number, required: true },
  },
  { timestamps: true }
);

schema.index({ subscription: 1, endDate: 1, daysBefore: 1 }, { unique: true });

export const NotificationLog = mongoose.model('NotificationLog', schema);
