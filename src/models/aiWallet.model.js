import mongoose from 'mongoose';

// All amounts are stored in micro-rupees (₹1 = 1,000,000) to avoid float errors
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
    amountMicro: { type: Number, default: 0 }, // amount added to / deducted from the wallet
    apiCostMicro: { type: Number, default: 0 }, // actual Google cost
    inputTokens: Number,
    outputTokens: Number,
    seconds: Number, // audio length
    aiModel: String,
    ref: String, // prevents crediting the same payment twice
  },
  { timestamps: true }
);

ledgerSchema.index({ store: 1, createdAt: -1 });
ledgerSchema.index({ ref: 1 }, { unique: true, sparse: true });
ledgerSchema.index({ type: 1, createdAt: -1 });

export const AiWallet = mongoose.model('AiWallet', walletSchema);
export const AiLedger = mongoose.model('AiLedger', ledgerSchema);