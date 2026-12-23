import mongoose from 'mongoose';
import { itemSchema } from './quotation.model.js';

const { ObjectId } = mongoose.Schema.Types;

const proformaSchema = new mongoose.Schema(
  {
    store: { type: ObjectId, ref: 'Store', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    customer: { type: ObjectId, ref: 'Customer', required: true },
    customerName: String,
    customerMobile: String,
    customerAddress: String,
    deliveryAddress: { type: String, trim: true, default: '' },
    customerGstNumber: String,
    proformaNumber: { type: String, required: true },
    proformaDate: { type: Date, default: Date.now },
    validTill: Date,
    items: [itemSchema],
    grandTotal: { type: Number, default: 0 },
    status: { type: String, enum: ['open', 'invoiced'], default: 'open' },
    sourceQuotation: { type: ObjectId, ref: 'Quotation' },
    sourceQuotationNumber: String,
    invoice: { type: ObjectId, ref: 'Invoice' },
    isInvoiceCreated: { type: Boolean, default: false },
    invoicedAt: Date,
  },
  { timestamps: true }
);

proformaSchema.index({ store: 1, proformaNumber: 1 }, { unique: true });
proformaSchema.index({ store: 1, createdAt: -1 });
// ek quotation theke ektai proforma
proformaSchema.index(
  { sourceQuotation: 1 },
  { unique: true, partialFilterExpression: { sourceQuotation: { $exists: true } } }
);

export const Proforma = mongoose.model('Proforma', proformaSchema);