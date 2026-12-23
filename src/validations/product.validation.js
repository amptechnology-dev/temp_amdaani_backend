import yup from 'yup';
import { isValidObjectId } from 'mongoose';

const statusEnum = ['active', 'inactive', 'deleted'];

const batchesSchema = yup
  .array()
  // FormData theke JSON string ashle parse korbe
  .transform((value, originalValue) => {
    if (typeof originalValue !== 'string') return value;
    try {
      return JSON.parse(originalValue);
    } catch {
      return originalValue;
    }
  })
  // mixed() rakha hoyeche jate stripUnknown thakleo batch-er field muche na jay
  .of(yup.mixed().test('is-object', 'Invalid batch entry', (v) => !!v && typeof v === 'object' && !Array.isArray(v)))
  .optional();

export const createProductSchema = {
  body: yup.object().shape({
    name: yup
      .string()
      .required('Product name is required')
      .trim()
      .max(255, 'Product name must be at most 255 characters'),
    type: yup.string().oneOf(['product', 'service'], 'Invalid item type').default('product'),
    slug: yup.string().trim().max(255),
    category: yup
      .string()
      .trim()
      .transform((v) => (v?.trim() === '' ? undefined : v)),
    brand: yup.string().trim().max(255),
    sku: yup.string().trim().max(100),
    hsn: yup.string().trim().max(50),
    unit: yup.string().trim().max(50),
    costPrice: yup.number().typeError('Cost price must be a number').min(0, 'Cost price cannot be negative'),
    mrp: yup.number().nullable().positive('MRP must be positive').typeError('MRP must be a valid number'),
    sellingPrice: yup.number().typeError('Selling price must be a number').min(0, 'Selling price cannot be negative'),
    isTaxInclusive: yup.boolean().default(false),
    isPurchaseTaxInclusive: yup.boolean(),
    discountPrice: yup
      .number()
      .typeError('Discount price must be a number')
      .min(0, 'Discount price cannot be negative'),
    purchaseDiscount: yup
      .number()
      .typeError('Discount price must be a number')
      .min(0, 'Discount price cannot be negative'),
    discountType: yup.string().oneOf(['percentage', 'amount']),
    discountPercentage: yup
      .number()
      .typeError('Discount percentage must be a number')
      .min(0, 'Discount percentage cannot be negative')
      .max(100, 'Discount percentage cannot be more than 100'),
    purchaseDiscountType: yup.string().oneOf(['percentage', 'amount']),
    purchaseDiscountPercentage: yup
      .number()
      .typeError('Purchase discount percentage must be a number')
      .min(0, 'Purchase discount percentage cannot be negative')
      .max(100, 'Purchase discount percentage cannot be more than 100'),
    gstRate: yup
      .number()
      .typeError('GST rate must be a number')
      .min(0, 'GST rate cannot be negative')
      .max(28, 'GST rate cannot be more than 28'),
    openingStock: yup
      .number()
      .typeError('Opening stock must be a number')
      .min(0, 'Opening stock cannot be negative')
      .default(0),
    purchaseGstRate: yup
      .number()
      .typeError('GST rate must be a number')
      .min(0, 'GST rate cannot be negative')
      .max(28, 'GST rate cannot be more than 28'),
    weight: yup.number().typeError('Weight must be a number').min(0, 'Weight cannot be negative'),
    tags: yup.array().of(yup.string().trim().max(50)),
    status: yup.string().oneOf(statusEnum, 'Invalid status').default('active'),
    barcode: yup.string().trim().max(64).nullable(),
    barcodeGenerated: yup.boolean().nullable(),
    batchNo: yup
      .string()
      .trim()
      .max(50)
      .nullable()
      .matches(/[A-Za-z0-9]/, {
        message: 'Batch number must contain at least one letter or digit',
        excludeEmptyString: true,
      }),
    mfgDate: yup.date().nullable().typeError('Invalid manufacture date'),
    expiryDate: yup.date().nullable().typeError('Invalid expiry date'),
    batches: batchesSchema,
  }),
};

export const updateProductSchema = {
  body: yup
    .object()
    .shape({
      name: yup.string().trim().max(255),
      type: yup.string().oneOf(['product', 'service'], 'Invalid item type'),
      slug: yup.string().trim().max(255),
      category: yup
        .string()
        .trim()
        .transform((v) => (v?.trim() === '' ? undefined : v)),
      brand: yup.string().trim().max(255),
      sku: yup.string().trim().max(100),
      hsn: yup.string().trim().max(50),
      unit: yup.string().trim().max(50),
      openingStock: yup.number().typeError('Opening stock must be a number').min(0, 'Opening stock cannot be negative'),
      costPrice: yup.number().typeError('Cost price must be a number').min(0, 'Cost price cannot be negative'),
      mrp: yup.number().nullable().positive('MRP must be positive').typeError('MRP must be a valid number'),
      sellingPrice: yup.number().typeError('Selling price must be a number').min(0, 'Selling price cannot be negative'),
      isTaxInclusive: yup.boolean(),
      isPurchaseTaxInclusive: yup.boolean(),
      purchaseDiscount: yup
        .number()
        .typeError('Discount price must be a number')
        .min(0, 'Discount price cannot be negative'),
      discountPrice: yup
        .number()
        .typeError('Discount price must be a number')
        .min(0, 'Discount price cannot be negative'),
      discountType: yup.string().oneOf(['percentage', 'amount']),
      discountPercentage: yup
        .number()
        .typeError('Discount percentage must be a number')
        .min(0, 'Discount percentage cannot be negative')
        .max(100, 'Discount percentage cannot be more than 100'),
      purchaseDiscountType: yup.string().oneOf(['percentage', 'amount']),
      purchaseDiscountPercentage: yup
        .number()
        .typeError('Purchase discount percentage must be a number')
        .min(0, 'Purchase discount percentage cannot be negative')
        .max(100, 'Purchase discount percentage cannot be more than 100'),
      purchaseGstRate: yup
        .number()
        .typeError('GST rate must be a number')
        .min(0, 'GST rate cannot be negative')
        .max(28, 'GST rate cannot be more than 28'),
      gstRate: yup
        .number()
        .typeError('GST rate must be a number')
        .min(0, 'GST rate cannot be negative')
        .max(28, 'GST rate cannot be more than 28'),
      weight: yup.number().typeError('Weight must be a number').min(0, 'Weight cannot be negative'),
      tags: yup.array().of(yup.string().trim().max(50)),
      status: yup.string().oneOf(statusEnum, 'Invalid status'),
      barcode: yup.string().trim().max(64).nullable(),
      barcodeGenerated: yup.boolean().nullable(),
      batchNo: yup
        .string()
        .trim()
        .max(50)
        .nullable()
        .matches(/[A-Za-z0-9]/, {
          message: 'Batch number must contain at least one letter or digit',
          excludeEmptyString: true,
        }),
      mfgDate: yup.date().nullable().typeError('Invalid manufacture date'),
      expiryDate: yup.date().nullable().typeError('Invalid expiry date'),
      batches: batchesSchema,
    })
    .test('emty-body', 'At least one field must be updated', (v) => v && Object.keys(v).length > 0),
};

export const adjustStockSchema = {
  body: yup.object().shape({
    productId: yup
      .string()
      .test('isObjectId', 'Invalid product ID', (v) => isValidObjectId(v))
      .required('Product ID is required'),

    date: yup.date().required('Date is required'),

    transactionType: yup.string().trim().required('Transaction type is required'),

    quantity: yup
      .number()
      .typeError('Quantity must be a number')
      .notOneOf([0], 'Quantity cannot be zero')
      .required('Quantity is required'),

    rate: yup.number().typeError('Rate must be a number').required('Rate is required'),

    batchId: yup.string(),

    remarks: yup.string().trim().max(500),

    batchId: yup.string().nullable(),
    newBatch: yup.boolean().nullable(),
    batchNo: yup
      .string()
      .trim()
      .max(50)
      .nullable()
      .matches(/[A-Za-z0-9]/, {
        message: 'Batch number must contain at least one letter or digit',
        excludeEmptyString: true,
      }),
    barcode: yup.string().trim().max(64).nullable(),
    barcodeGenerated: yup.boolean().nullable(),
    mfgDate: yup.date().nullable().typeError('Invalid manufacture date'),
    expiryDate: yup.date().nullable().typeError('Invalid expiry date'),
  }),
};
