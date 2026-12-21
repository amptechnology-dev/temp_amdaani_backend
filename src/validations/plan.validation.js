import { isValidObjectId } from 'mongoose';
import yup from 'yup';

const usageLimits = yup.object().shape({
  invoices: yup
    .number()
    .nullable()
    .min(0, 'Invoice limit must be a non-negative number')
    .integer('Invoice limit must be a whole number'),
  unlimited: yup.boolean().default(false),
});

const features = yup.array().of(
  yup.object().shape({
    name: yup.string(),
    available: yup.boolean(),
    note: yup.string(),
  })
);

const enabledFeatures = yup.object().shape({
  manageStaff: yup.boolean(),
  stockManagement: yup.boolean(),
  orders: yup.boolean(),
  reports: yup.boolean(),
  purchaseManagement: yup.boolean(),
  batchTracking: yup.boolean(),
  batchNumberTracking: yup.boolean()
});

const planType = yup.string().oneOf(['regular', 'topup', 'ai'], 'Invalid plan type');

const ai = yup.object().shape({
  // Regular plans: bonus credit + free trial
  credit: yup.number().min(0),
  freeRequestLimit: yup.number().integer().min(0),
  freeDays: yup.number().integer().min(0),
  // AI plans: rate card
  audioUnit: yup.string().oneOf(['request', 'second', 'minute']),
  audioRate: yup.number().min(0),
  imageRate: yup.number().min(0),
  presetAmounts: yup.array().of(yup.number().min(0)),
  minAmount: yup.number().min(0),
  maxAmount: yup.number().min(0),
});

export const createPlan = {
  body: yup.object().shape({
    name: yup.string().trim().required('Plan name is required'),
    description: yup.string(),
    planType: planType.default('regular'),
    price: yup
      .number()
      .required('Price is required')
      .min(0, 'Price must be a positive number')
      .typeError('Price must be a number'),
    currency: yup.string().default('INR'),
    durationDays: yup
      .number()
      .required('Duration is required')
      .positive('Duration must be a positive number')
      .integer('Duration must be a whole number')
      .typeError('Duration must be a number'),
    usageLimits,
    enabledFeatures,
    features,
    ai,
    isActive: yup.boolean().default(true),
  }),
};

export const updatePlan = {
  params: yup.object().shape({
    id: yup.string().required('Plan ID is required').test('is-object-id', 'Invalid Plan ID', isValidObjectId),
  }),
  body: yup.object().shape({
    name: yup.string().trim(),
    description: yup.string(),
    planType,
    price: yup.number().min(0, 'Price must be a positive number').typeError('Price must be a number'),
    currency: yup.string().default('INR'),
    durationDays: yup
      .number()
      .positive('Duration must be a positive number')
      .integer('Duration must be a whole number')
      .typeError('Duration must be a number'),
    usageLimits,
    enabledFeatures,
    features,
    ai,
    isActive: yup.boolean(),
  }),
};