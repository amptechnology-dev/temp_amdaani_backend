import mongoose from 'mongoose';

const PlanSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: String,
  price: { type: Number, required: true },
  currency: { type: String, default: 'INR' },
  durationDays: { type: Number, required: true, default: 0 },
  planType: {
    type: String,
    enum: ['regular', 'topup', 'ai'],
    default: 'regular',
  },
  usageLimits: {
    invoices: Number,
    unlimited: { type: Boolean, default: false },
  },
  features: [
    {
      name: String,
      available: Boolean,
      note: String,
    },
  ],
  enabledFeatures: {
    manageStaff: { type: Boolean, default: false },
    stockManagement: { type: Boolean, default: false },
    orders: { type: Boolean, default: false },
    reports: { type: Boolean, default: false },
    purchaseManagement: { type: Boolean, default: false },
    batchTracking: { type: Boolean, default: false },
    batchNumberTracking: { type: Boolean, default: false },
  },
  ai: {
    // Regular plans: bonus credit + free trial
    credit: { type: Number, default: 0, min: 0 },
    freeRequestLimit: { type: Number, default: 0, min: 0 },
    freeDays: { type: Number, default: 0, min: 0 },

    // AI plans only (rate card)
    audioUnit: { type: String, enum: ['request', 'second', 'minute'], default: 'minute' },
    audioRate: { type: Number, default: 0, min: 0 },
    imageRate: { type: Number, default: 0, min: 0 },
    presetAmounts: { type: [Number], default: [] },
    minAmount: { type: Number, default: 0, min: 0 },
    maxAmount: { type: Number, default: 0, min: 0 },
  },
  isActive: { type: Boolean, default: true },
  reminder: {
    mode: { type: String, enum: ['default', 'custom', 'off'], default: 'default' },
    daysBefore: { type: [Number], default: [2, 0, -1] },
    startHour: { type: Number, default: 10, min: 0, max: 23 },
    endHour: { type: Number, default: 20, min: 1, max: 24 },
    title: { type: String, default: 'Subscription reminder', trim: true },
    messages: {
      before: { type: String, default: 'Your {plan} plan expires in {days} day(s). Renew now.' },
      today: { type: String, default: 'Your {plan} plan expires today. Renew now.' },
      after: { type: String, default: 'Your {plan} plan has expired. Renew to continue.' },
    },
  },
});

export const Plan = mongoose.model('Plan', PlanSchema);
