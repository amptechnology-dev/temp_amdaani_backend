import mongoose from 'mongoose';

const SubscriptionSchema = new mongoose.Schema(
  {
    store: { type: mongoose.SchemaTypes.ObjectId, ref: 'Store', required: true, index: true },
    plan: { type: mongoose.SchemaTypes.ObjectId, ref: 'Plan', required: true },
    planName: String,
    price: { type: Number, required: true },
    durationDays: { type: Number, required: true },
    baseUsageLimits: {
      invoices: { type: Number, default: 0 },
      unlimited: { type: Boolean, default: false },
    },
    enabledFeatures: {
      manageStaff: Boolean,
      stockManagement: Boolean,
      orders: Boolean,
      reports: Boolean,
      purchaseManagement: Boolean,
      batchTracking: Boolean,
      batchNumberTracking: Boolean,
    },
    topUps: [
      {
        plan: {
          type: mongoose.SchemaTypes.ObjectId,
          ref: 'Plan',
          required: true,
        },
        appliedAt: { type: Date, default: Date.now },
        expiresAt: Date,
        usageLimits: {
          invoices: { type: Number, default: 0 },
        },
        enabledFeatures: { type: Object, default: {} }, 
        aiCredit: { type: Number, default: 0 },
      },
    ],
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    settingsSyncedAt: Date,
    status: {
      type: String,
      enum: ['active', 'expired', 'canceled', 'upcoming'],
      index: true,
    },
  },
  {
    timestamps: true,
    toObject: { virtuals: true },
    toJSON: { virtuals: true },
  }
);

SubscriptionSchema.index({ status: 1, endDate: 1 });

// Ensure endDate is set to end of day
SubscriptionSchema.pre('save', function (next) {
  if (this.isModified('endDate') && this.endDate) {
    this.endDate = new Date(this.endDate);
    this.endDate.setHours(23, 59, 59, 999);
  }
  next();
});

// Virtual for total usage limits (base + all top-ups)
// FIX: plain object return kora hocche, jate baseUsageLimits mutate na hoy
SubscriptionSchema.virtual('usageLimits').get(function () {
  const total = {
    invoices: this.baseUsageLimits?.invoices || 0,
    unlimited: this.baseUsageLimits?.unlimited || false,
  };

  (this.topUps || []).forEach((topUp) => {
    // Jodi expired top-up bad dite chao, ei line uncomment koro:
    // if (topUp.expiresAt && topUp.expiresAt <= Date.now()) return;
    total.invoices += topUp.usageLimits?.invoices || 0;
  });

  return total;
});

const PaymentSchema = new mongoose.Schema(
  {
    store: { type: mongoose.SchemaTypes.ObjectId, ref: 'Store', required: true, index: true, sparse: true },
    subscription: { type: mongoose.SchemaTypes.ObjectId, ref: 'Subscription' },
    amount: { type: Number, required: true },
    currency: String,
    method: String,
    transactionId: String,
    status: { type: String, enum: ['success', 'pending', 'failed'], default: 'pending' },
    walletUsed: { type: Number, default: 0 },
    paidAt: Date,
    notes: String,
    kind: { type: String, enum: ['plan', 'topup', 'ai'], default: 'plan' },
    aiCredit: { type: Number, default: 0 },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: 'Plan' },
    platform: { type: String, enum: ['web', 'app'], default: 'web' },
  },
  { timestamps: true }
);

export const Payment = mongoose.model('Payment', PaymentSchema);
export const Subscription = mongoose.model('Subscription', SubscriptionSchema);
