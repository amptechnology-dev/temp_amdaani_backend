import mongoose from 'mongoose';
import { boolean } from 'yup';

const storeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, required: true },
    tagline: String,
    ownershipType: String,
    gstNumber: { type: String, trim: true, uppercase: true },
    panNumber: { type: String, trim: true, uppercase: true },
    registrationNo: { type: String, trim: true },
    contactNo: { type: String, trim: true },
    alternativeContactNo: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true },
    ewayBillCredentials: {
      username: { type: String, select: false },
      password: { type: String, select: false }, // AES encrypted
    },
    registeredFinancialYear: {
      type: String,
      required: true,
    },
    currentFinancialYear: {
      type: String,
      required: true,
    },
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
      mrpManagement: { type: Boolean, default: false },
      stockManagement: { type: Boolean, default: false },
      showGstPerUnit: { type: Boolean, default: false },
      showPurchaseRateInOrder: { type: Boolean, default: false },
      showPurchaseRateInSale: { type: Boolean, default: false },
      purchaseOrderManagement: { type: Boolean, default: false },
      batchTracking: { type: Boolean, default: false },
      batchNumberTracking: { type: Boolean, default: false },
      printMode: {
        type: String,
        enum: ['a4', 'a5', 'thermal'],
        default: 'a4',
      },
      watermarkText: { type: String, trim: true, maxlength: 40, default: '' },
      watermarkOrientation: {
        type: String,
        enum: ['diagonal', 'horizontal', 'vertical'],
        default: 'diagonal',
      },
      watermarkType: {
        type: String,
        enum: ['text', 'image'],
        default: 'text',
      },
    },
    currentSubscription: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'Subscription',
    },
    referralCode: {
      type: String,
      unique: true,
      index: true,
    },
    usedReferralCode: {
      type: String,
      default: null,
    },
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Store',
      default: null,
    },
    agentCode: {
      type: String,
      default: null,
    },
    registeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    logoUrl: String,
    signatureUrl: String,
    watermarkImageUrl: { type: String, default: '' },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
  }
);

export const Store = mongoose.model('Store', storeSchema);
