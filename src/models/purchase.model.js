import mongoose from 'mongoose';
import mongooseAggregatePaginate from 'mongoose-aggregate-paginate-v2';

const purchaseItemSchema = new mongoose.Schema({
  product: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true,
  },
  name: String,
  hsn: String,
  unit: String,
  batchNo: String,
  saleSellingPrice: { type: Number, default: null },
  saleGstRate: { type: Number, default: null },
  saleIsTaxInclusive: { type: Boolean, default: null },
  saleDiscountType: { type: String, default: null },
  saleDiscountValue: { type: Number, default: null },
  expiryDate: Date,
  mfgDate: Date,
  barcode: String,
  barcodeAsBatch: { type: Boolean, default: false },
  rate: {
    type: Number,
    required: true,
  },
  gstRate: {
    type: Number,
    default: 0,
  },
  isPurchaseTaxInclusive: {
    type: Boolean,
    default: false,
  },
  isTaxInclusive: { type: Boolean, default: false },
  mrp: { type: Number, default: 0 },
  quantity: {
    type: Number,
    required: true,
  },
  purchaseDiscount: {
    type: Number,
    default: 0,
  },
  purchaseDiscountType: { type: String, enum: ['percentage', 'amount'] },

  purchaseDiscountPercentage: {
    type: Number,
    default: 0,
  },
  total: {
    type: Number,
    required: true,
  },
  discountType: { type: String, enum: ['percentage', 'amount'] },
  discountPrice: Number,
  discountPercentage: Number,
  sellingPrice: Number,
});

const purchaseSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    vendorName: String,
    vendorMobile: String,
    vendorAddress: String,
    vendorState: String,
    vendorGstNumber: String,
    vendorPanNumber: String,

    invoiceNumber: { type: String, required: true },
    date: { type: Date, default: Date.now },
    items: [purchaseItemSchema],
    // Totals
    subTotal: { type: Number, required: true },
    gstTotal: { type: Number, default: 0 },
    isIgst: { type: Boolean, default: false },
    discountTotal: { type: Number, default: 0 },
    roundOff: Number,
    grandTotal: { type: Number, required: true },
    // Metadata
    paymentStatus: { type: String, enum: ['paid', 'unpaid', 'partial'], default: 'unpaid' },
    amountPaid: { type: Number, default: 0 },
    amountDue: { type: Number, default: 0 },
    paymentMethod: String,
    paymentNote: String,
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
    returnedAmount: { type: Number, default: 0 },
    refundedAmount: { type: Number, default: 0 },
    edited: { type: Boolean, default: false },
  },
  { timestamps: true }
);

purchaseSchema.index({ store: 1, invoiceNumber: 1, vendor: 1 });
purchaseSchema.index({ store: 1, createdAt: -1 });
purchaseSchema.plugin(mongooseAggregatePaginate);
purchaseSchema.index({ store: 1, 'items.product': 1, createdAt: -1 });

export const Purchase = mongoose.model('Purchase', purchaseSchema);
