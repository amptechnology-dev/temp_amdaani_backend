import mongoose from 'mongoose';

const productBatchSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    batchNo: { type: String, required: true, trim: true },
    mfgDate: { type: Date, default: null },
    expiryDate: { type: Date, default: null },
    quantity: { type: Number, default: 0 },
    purchaseRate: { type: Number, default: 0 }, // per unit, ex-GST (for stock value)
    mrp: { type: Number, default: 0 },
    isOpening: { type: Boolean, default: false },
  },
  { timestamps: true }
);

productBatchSchema.index({ store: 1, product: 1, batchNo: 1 }, { unique: true });
productBatchSchema.index({ store: 1, expiryDate: 1, quantity: 1 });

export const ProductBatch = mongoose.model('ProductBatch', productBatchSchema);