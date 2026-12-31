import yup from 'yup';
import { isValidObjectId } from 'mongoose';

// "2026-12-09", "2026-12-09T00:00:00.000Z" এমনকি malformed "…T00:00:00:00000Z"-ও নেয়
const looseDate = (label) =>
  yup
    .date()
    .nullable()
    .transform((value, original) => {
      if (original === '' || original === null || original === undefined) return null;
      if (typeof original === 'string') {
        const m = original.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
      }
      return value;
    })
    .typeError(`Invalid ${label}`);

const invoiceItemSchema = yup.object().shape({
  product: yup
    .string()
    .test('is-valid-product-id', 'Invalid Product ID', (v) => (v ? isValidObjectId(v) : true))
    .nullable(),
  name: yup.string().required('Item name is required'),
  hsn: yup.string().nullable(),
  unit: yup.string().nullable(),
  sellingPrice: yup.number().required('Price is required').min(0, 'Price must be >= 0'),
  mrp: yup.number().nullable().min(0, 'MRP must be 0 or greater').typeError('MRP must be a valid number'),
  gstRate: yup.number().min(0).default(0),
  isTaxInclusive: yup.boolean().default(false),
  quantity: yup.number().required('Quantity is required').moreThan(0, 'Quantity must be greater than 0'),
  discount: yup.number().min(0).default(0),
  baseRate: yup.number().min(0),
  makingRate: yup.number().min(0),
  makingChargeType: yup.string().oneOf(['perUnit', 'flat', 'percentage']),
  wastagePercent: yup.number().min(0),
  makingCharge: yup.number().min(0),
  billShare: yup.number().min(0).default(0),
  total: yup.number().required('Total is required').min(0),
  batch: yup
    .string()
    .test('is-valid-batch-id', 'Invalid Batch ID', (v) => (v ? isValidObjectId(v) : true))
    .nullable(),
  batchNo: yup.string().nullable(),
  mfgDate: looseDate('manufacture date'),
  expiryDate: looseDate('expiry date'),
});

export const createInvoice = {
  body: yup.object().shape({
    customer: yup
      .string()
      .test('is-valid-customer-id', 'Invalid Customer ID', (v) => (v ? isValidObjectId(v) : true))
      .nullable(),
    customerName: yup.string().trim().max(255),
    customerMobile: yup
      .string()
      .trim()
      .nullable()
      .test('is-valid-mobile', 'Customer mobile must be a valid 10-digit number', (value) => {
        if (!value) return true;
        return /^[0-9]{10}$/.test(value);
      }),
    customerAddress: yup.string().nullable().trim().max(255),
    deliveryAddress: yup.string().trim().max(150),
    customerCity: yup.string().nullable().trim().max(50),
    customerState: yup.string().nullable().trim().max(100),
    customerCountry: yup.string().nullable().trim().max(100),
    customerPostalCode: yup.string().nullable().trim().max(10),
    customerGstNumber: yup.string().nullable().trim().max(255).uppercase(),
    invoiceNumber: yup.string().required('Invoice number is required'),
    invoiceDate: yup
      .date()
      .default(() => new Date())
      .typeError('Invoice date must be a valid date'),
    type: yup.string().oneOf(['gst', 'non-gst']).default('gst'),
    items: yup.array().of(invoiceItemSchema).min(1, 'At least one item is required'),
    subTotal: yup.number().required('Sub total is required').min(0),
    gstTotal: yup.number().min(0).default(0),
    isIgst: yup.boolean().default(false),
    discountTotal: yup.number().min(0).default(0),
    billDiscount: yup.number().min(0).default(0),
    roundOff: yup.number().default(0),
    grandTotal: yup.number().required('Grand total is required').min(0),
    paymentStatus: yup.string().oneOf(['paid', 'unpaid', 'partial']).default('unpaid'),
    amountPaid: yup.number().min(0).default(0),
    amountDue: yup.number().min(0).default(0),
    paymentMethod: yup.string().default('cash'),
    paymentNote: yup.string(),
    remarks: yup.string(),
    status: yup.string().oneOf(['active', 'cancelled']).default('active'),
    allowNegativeStock: yup.boolean().default(false),
    billingSource: yup.string().oneOf(['manual', 'voice', 'image']).default('manual'),
  }),
};

export const addPayment = {
  params: yup.object().shape({
    invoiceId: yup
      .string()
      .required('Invoice ID is required')
      .test('is-valid-invoice-id', 'Invalid Invoice ID', (v) => isValidObjectId(v)),
  }),
  body: yup.object().shape({
    amount: yup.number().required('Amount is required').positive('Amount must be positive').round(),
    paymentMethod: yup
      .string()
      .oneOf(['cash', 'card', 'upi', 'bank_transfer', 'cheque']) // ✅ underscore
      .default('cash'),
    note: yup.string(),
    status: yup.string().oneOf(['pending', 'completed', 'failed', 'refunded']),
  }),
};

export const changeInvoiceStatus = {
  params: yup.object().shape({
    id: yup
      .string()
      .required('Invoice ID is required')
      .test('is-valid-invoice-id', 'Invalid Invoice ID', (v) => isValidObjectId(v)),
  }),
  body: yup.object().shape({
    status: yup.string().oneOf(['active', 'cancelled']).default('active'),
  }),
};
