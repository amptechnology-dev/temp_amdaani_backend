import mongoose from 'mongoose';

const sheetItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    name: String,
    unit: String,
    hsn: String,
    quantity: { type: Number, default: 0 },
    addedInInvoice: { type: Boolean, default: false },
    batches: [{ batchNo: String, quantity: Number, _id: false }],
  },
  { _id: false }
);

const sheetOrderSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    orderNumber: String,
    customerName: String,
    customerMobile: String,
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' },
    invoiceNumber: String,
    challan: { type: mongoose.Schema.Types.ObjectId, ref: 'Challan' },
    challanNumber: String,
    items: [sheetItemSchema],
  },
  { _id: false }
);

const loadingSheetSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    sheetNumber: { type: String, required: true },
    source: { type: String, enum: ['order', 'invoice'], default: 'order' },
    deliveredAt: { type: Date, default: Date.now },
    deliveredBy: String,
    deliveredByPhone: String,
    lorryNumber: String,
    challanDate: Date,
    deliveryAddress: String,
    orders: [sheetOrderSchema],
    totalOrders: { type: Number, default: 0 },
    totalQty: { type: Number, default: 0 },
  },
  { timestamps: true }
);

loadingSheetSchema.index({ store: 1, sheetNumber: 1 }, { unique: true });
loadingSheetSchema.index({ store: 1, deliveredAt: -1 });

export const LoadingSheet = mongoose.model('LoadingSheet', loadingSheetSchema);
