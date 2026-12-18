import mongoose from 'mongoose';
import aggregatePaginate from 'mongoose-aggregate-paginate-v2';

const vendorSchema = new mongoose.Schema(
  {
    store: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'Store',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'User',
    },
    name: {
      type: String,
      trim: true,
    },
    mobile: {
      type: String,
      trim: true,
      set: (v) => String(v ?? '').trim() || undefined,
    },
    address: {
      type: String,
      trim: true,
    },
    city: {
      type: String,
      trim: true,
    },
    state: {
      type: String,
      trim: true,
    },
    country: {
      type: String,
      trim: true,
      default: 'IN',
    },
    postalCode: {
      type: String,
      trim: true,
    },
    gstNumber: {
      type: String,
      trim: true,
      uppercase: true,
    },
    panNumber: {
      type: String,
      trim: true,
      uppercase: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

vendorSchema.index({ store: 1, mobile: 1 }, { unique: true, sparse: true });
vendorSchema.index({ store: 1, name: 1 });
vendorSchema.plugin(aggregatePaginate);
vendorSchema.index({ store: 1, mobile: 1 }, { unique: true, partialFilterExpression: { mobile: { $type: 'string' } } });
vendorSchema.index({ store: 1, name: 1 });

export const Vendor = mongoose.model('Vendor', vendorSchema);
