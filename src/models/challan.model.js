import mongoose from 'mongoose';

const challanItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    name: { type: String, required: true },
    hsn: String,
    unit: String,
    quantity: { type: Number, required: true, min: 0 },
    addedInInvoice: { type: Boolean, default: false },
    batches: [{ batchNo: String, quantity: { type: Number, min: 0 }, _id: false }],
  },
  { _id: false }
);

const challanSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    challanNumber: { type: String, required: true, trim: true },
    challanDate: { type: Date, default: Date.now },
    source: { type: String, enum: ['invoice', 'order'], required: true },

    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' },
    invoiceNumber: String,
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    orderNumber: String,
    delivery: { type: mongoose.Schema.Types.ObjectId }, // order.deliveries._id
    loadingSheet: { type: mongoose.Schema.Types.ObjectId, ref: 'LoadingSheet' },

    // Customer snapshot
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    customerName: String,
    customerMobile: String,
    customerAddress: String,
    customerGstNumber: String,

    // Delivery details
    deliveredBy: { type: String, trim: true },
    deliveredByPhone: { type: String, trim: true },
    lorryNumber: { type: String, trim: true },
    deliveryAddress: { type: String, trim: true },
    remarks: String,

    items: [challanItemSchema],
    totalQty: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  },
  { timestamps: true }
);

challanSchema.index({ store: 1, challanNumber: 1 }, { unique: true });
challanSchema.index({ store: 1, invoice: 1 });
challanSchema.index({ store: 1, order: 1 });
challanSchema.index({ store: 1, createdAt: -1 });

export const Challan = mongoose.model('Challan', challanSchema);