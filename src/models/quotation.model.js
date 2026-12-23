import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const itemSchema = new mongoose.Schema(
  {
    product: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    hsn: String,
    unit: String,
    gstRate: { type: Number, default: 0 },
    isTaxInclusive: { type: Boolean, default: false },
    productPrice: { type: Number, default: 0 },
    sellingPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true },
  },
  { _id: false }
);

const quotationSchema = new mongoose.Schema(
  {
    store: { type: ObjectId, ref: 'Store', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    customer: { type: ObjectId, ref: 'Customer', required: true },
    customerName: String,
    customerMobile: String,
    customerAddress: String,
    deliveryAddress: { type: String, trim: true, default: '' },
    customerGstNumber: String,
    quotationNumber: { type: String, required: true },
    quotationDate: { type: Date, default: Date.now },
    validTill: Date,
    items: [itemSchema],
    grandTotal: { type: Number, default: 0 },
    status: { type: String, enum: ['pending', 'approved', 'proforma', 'invoiced'], default: 'pending' },
    proformaNumber: String,
    proformaAt: Date,
    proformaBy: { type: ObjectId, ref: 'User' },
    invoice: { type: ObjectId, ref: 'Invoice' },
    isInvoiceCreated: { type: Boolean, default: false },
    approvedBy: { type: ObjectId, ref: 'User' },
    approvedAt: Date,
    invoicedAt: Date,
  },
  { timestamps: true }
);

quotationSchema.index({ store: 1, quotationNumber: 1 }, { unique: true });
quotationSchema.index({ store: 1, createdAt: -1 });

export const Quotation = mongoose.model('Quotation', quotationSchema);