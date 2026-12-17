import mongoose from 'mongoose';

// sob amount micro-rupee te (₹1 = 1,000,000), jate float error na hoy
const walletSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, unique: true },
    balanceMicro: { type: Number, default: 0 },
    freeUsed: { type: Number, default: 0 },
    freeStartedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const ledgerSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    type: { type: String, enum: ['credit', 'debit'], required: true },
    source: { type: String, enum: ['plan', 'credit', 'free'], required: true },
    feature: String, // voice | image
    amountMicro: { type: Number, default: 0 }, // wallet e joma / katа
    apiCostMicro: { type: Number, default: 0 }, // Google er actual cost
    inputTokens: Number,
    outputTokens: Number,
    aiModel: String,
    ref: String, // same payment e dubar credit atkay
  },
  { timestamps: true }
);

ledgerSchema.index({ store: 1, createdAt: -1 });
ledgerSchema.index({ ref: 1 }, { unique: true, sparse: true });

export const AiWallet = mongoose.model('AiWallet', walletSchema);
export const AiLedger = mongoose.model('AiLedger', ledgerSchema);