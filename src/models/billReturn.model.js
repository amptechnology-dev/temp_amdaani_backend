import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const returnItemSchema = new mongoose.Schema(
  {
    itemId: { type: ObjectId, required: true }, // original bill er item _id
    product: { type: ObjectId, ref: 'Product' },
    name: String,
    hsn: String,
    unit: String,
    quantity: { type: Number, required: true },
    gstRate: { type: Number, default: 0 },
    taxableValue: Number,
    gstAmount: Number,
    total: Number,
    isDamaged: { type: Boolean, default: false },
  },
  { _id: false }
);

const billReturnSchema = new mongoose.Schema(
  {
    store: { type: ObjectId, ref: 'Store', required: true },
    userId: { type: ObjectId, ref: 'User' },
    type: { type: String, enum: ['sale', 'purchase'], required: true },
    returnNumber: { type: String, required: true },
    refId: { type: ObjectId, required: true },
    refNumber: String,
    partyName: String,
    isIgst: Boolean,
    items: [returnItemSchema],
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
    cancelledBy: { type: ObjectId, ref: 'User' },
    cancelledAt: Date,
    refDate: Date,
    partyGst: String,
    partyState: String,
    gstAdjustable: { type: Boolean, default: true },
    stockTracked: Boolean,
    stockMoves: [{ _id: false, txnId: ObjectId, product: ObjectId, batch: ObjectId, delta: Number }],
    totalAmount: { type: Number, required: true },
    gstTotal: Number,
    dueAdjusted: Number,
    refundAmount: Number,
    refundMethod: String,
    reason: { type: String, trim: true, maxlength: 200 },
  },
  { timestamps: true }
);

billReturnSchema.index({ store: 1, type: 1, returnNumber: 1 }, { unique: true });
billReturnSchema.index({ store: 1, refId: 1 });

export const BillReturn = mongoose.model('BillReturn', billReturnSchema);
