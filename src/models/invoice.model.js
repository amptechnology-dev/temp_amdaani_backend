import mongoose from 'mongoose';
import mongooseAggregatePaginate from 'mongoose-aggregate-paginate-v2';

const ewayBillSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['generating', 'active', 'cancelled'], required: true },
    source: { type: String, enum: ['api', 'manual', 'mock'], default: 'api' },
    lockedAt: Date,
    ewayBillNo: String,
    generatedAt: Date,
    validUpto: Date,
    generatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    // Part A snapshot
    toGstin: String,
    toName: String,
    toAddr1: String,
    toPlace: String,
    toPincode: String,
    toStateCode: Number,
    actToStateCode: Number,
    fromPlace: String,
    fromPincode: String,
    fromStateCode: Number,
    totalValue: Number,
    totInvValue: Number,

    // Part B
    transMode: Number,
    transDistance: Number,
    vehicleNo: String,
    vehicleType: { type: String, enum: ['R', 'O'], default: 'R' },
    transporterId: String,
    transporterName: String,
    transDocNo: String,
    transDocDate: Date,
    vehicleHistory: [
      {
        vehicleNo: String,
        reasonCode: Number,
        remarks: String,
        fromPlace: String,
        updatedAt: Date,
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      },
    ],

    cancelReasonCode: Number,
    cancelRemarks: String,
    cancelledAt: Date,
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { _id: false }
);

const invoiceItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  name: { type: String, required: true },
  mrp: { type: Number, default: 0 },
  hsn: { type: String },
  unit: { type: String },
  sellingPrice: { type: Number, required: true },
  gstRate: { type: Number, default: 0 },
  isTaxInclusive: { type: Boolean, default: false },
  quantity: { type: Number, required: true },
  discount: { type: Number, default: 0 },
  batch: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductBatch', default: null },
  batchNo: { type: String },
  mfgDate: { type: Date },
  expiryDate: { type: Date },
  baseRate: { type: Number },
  makingRate: { type: Number },
  makingChargeType: { type: String },
  wastagePercent: { type: Number },
  makingCharge: { type: Number },
  billShare: { type: Number, default: 0 },
  stockQty: { type: Number },
  total: { type: Number, required: true },
});

const invoiceSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    customerName: { type: String },
    customerMobile: { type: String },
    customerAddress: { type: String },
    deliveryAddress: { type: String, trim: true, default: '' },
    customerGstNumber: { type: String },
    // Invoice Details
    invoiceNumber: { type: String, required: true },
    invoiceDate: { type: Date, default: Date.now },
    type: { type: String, enum: ['gst', 'non-gst'], default: 'gst' },
    items: [invoiceItemSchema],
    // Totals
    subTotal: { type: Number, required: true },
    gstTotal: { type: Number, default: 0 },
    isIgst: { type: Boolean, default: false },
    discountTotal: { type: Number, default: 0 },
    billDiscount: { type: Number, default: 0 },
    roundOff: Number,
    grandTotal: { type: Number, required: true },
    // Metadata
    paymentStatus: { type: String, enum: ['paid', 'unpaid', 'partial'], default: 'unpaid' },
    amountPaid: { type: Number, default: 0 },
    amountDue: { type: Number, default: 0 },
    paymentMethod: String,
    paymentNote: String,
    remarks: String,
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
    edited: { type: Boolean, default: false },
    name: { type: String, trim: true },
    type: { type: String },
    tagline: String,
    ownershipType: String,
    gstNumber: { type: String, trim: true, uppercase: true },
    panNumber: { type: String, trim: true, uppercase: true },
    registrationNo: { type: String, trim: true },
    contactNo: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    address: {
      street: String,
      city: String,
      state: String,
      country: { type: String, default: 'IN' },
      postalCode: String,
    },
    bankDetails: {
      bankName: String,
      accountNo: String,
      holderName: String,
      ifsc: String,
      branch: String,
      upiId: String,
    },
    settings: {
      invoicePrefix: { type: String, default: 'INV' },
      invoiceStartNumber: { type: Number, default: 1 },
      taxRates: [{ name: String, rate: Number }],
      invoiceTerms: String,
      stockManagement: { type: Boolean, default: false },
      purchaseOrderManagement: { type: Boolean, default: false },
    },
    logoUrl: String,
    signatureUrl: String,
    isActive: { type: Boolean, default: true },
    ewayBill: { type: ewayBillSchema, default: undefined },
    isLocked: { type: Boolean, default: false },
    returnedAmount: { type: Number, default: 0 },
    refundedAmount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

invoiceSchema.index({ store: 1, invoiceNumber: 1 }, { unique: true });
invoiceSchema.index({ store: 1, createdAt: -1 });
invoiceSchema.index({ store: 1, invoiceDate: -1 });
invoiceSchema.index({ store: 1, 'ewayBill.ewayBillNo': 1 }, { sparse: true });
invoiceSchema.plugin(mongooseAggregatePaginate);

export const Invoice = mongoose.model('Invoice', invoiceSchema);
