import mongoose from 'mongoose';
import aggregatePaginate from 'mongoose-aggregate-paginate-v2';

const customerSchema = new mongoose.Schema(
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
      index: true,
    },
    name: {
      type: String,
      trim: true,
    },
    mobile: {
      type: String,
      trim: true,
      // empty value is never stored, so "no mobile" customers do not collide in the unique index
      set: (v) => String(v ?? '').trim() || undefined,
    },
    address: {
      type: String,
      trim: true,
    },
    deliveryAddress: { type: String, trim: true, default: '' },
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
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

// only customers WITH a mobile number take part in the unique rule
customerSchema.index(
  { store: 1, mobile: 1 },
  { unique: true, partialFilterExpression: { mobile: { $type: 'string' } } }
);
customerSchema.index({ store: 1, name: 1 });
customerSchema.plugin(aggregatePaginate);

export const Customer = mongoose.model('Customer', customerSchema);