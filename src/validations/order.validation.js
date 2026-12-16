import yup from 'yup';
import { isValidObjectId } from 'mongoose';
import { ORDER_STATUS } from '../config/constants.js';
import { createInvoice } from './invoice.validation.js';

const orderItemSchema = yup.object().shape({
  product: yup
    .string()
    .required('Product ID is required')
    .test('is-valid-product-id', 'Invalid Product ID', (v) => isValidObjectId(v)),

  sellingPrice: yup
    .number()
    .required('Selling price is required')
    .min(0, 'Selling price must be greater than or equal to 0'),

  quantity: yup.number().required('Quantity is required').min(1, 'Quantity must be at least 1'),
});

export const createOrder = {
  body: yup.object().shape({
    customer: yup
      .string()
      .required('Customer is required')
      .test('is-valid-customer-id', 'Invalid Customer ID', (v) => isValidObjectId(v)),

    orderNumber: yup.string().trim().required('Order number is required'),
    deliveryAddress: yup.string().trim().max(150),

    orderDate: yup
      .date()
      .default(() => new Date())
      .typeError('Order date must be a valid date'),

    // Optional expected delivery date ("" / null / missing -> null)
    deliveryDate: yup
      .date()
      .nullable()
      .transform((value, originalValue) =>
        originalValue === '' || originalValue === null || originalValue === undefined ? null : value
      )
      .typeError('Delivery date must be a valid date')
      .min(yup.ref('orderDate'), 'Delivery date cannot be before order date')
      .default(null),

    items: yup.array().of(orderItemSchema).required('Items are required').min(1, 'At least one item is required'),
  }),
};

export const updateOrder = {
  params: yup.object().shape({
    id: yup
      .string()
      .required('Order ID is required')
      .test('is-valid-order-id', 'Invalid Order ID', (v) => isValidObjectId(v)),
  }),

  body: createOrder.body,
};

export const changeOrderStatus = {
  params: yup.object().shape({
    id: yup
      .string()
      .required('Order ID is required')
      .test('is-valid-order-id', 'Invalid Order ID', (v) => isValidObjectId(v)),
  }),

  body: yup.object().shape({
    status: yup.string().required('Status is required').oneOf(['approved'], 'Invalid order status'),
  }),
};

export const createInvoiceFromOrder = {
  params: yup.object().shape({
    orderId: yup
      .string()
      .required('Order ID is required')
      .test('is-valid-id', 'Invalid Order ID', (v) => isValidObjectId(v)),
  }),

  body: createInvoice.body,
};

export const deliverOrders = {
  body: yup.object().shape({
    deliveredBy: yup.string().trim().required('Delivered By is required'),

    deliveredByPhone: yup
      .string()
      .trim()
      .required('Phone number is required')
      .matches(/^\d{10}$/, 'Enter a valid 10 digit phone number'),

    // Vehicle number (backend naming: lorryNumber)
    lorryNumber: yup.string().trim().nullable(),
    challanNo: yup.string().trim().nullable(),
    challanDate: yup.date().nullable().typeError('Invalid challan date'),
    deliveryAddress: yup.string().trim().nullable(),

    orders: yup
      .array()
      .of(
        yup.object().shape({
          order: yup
            .string()
            .required('Order ID is required')
            .test('is-valid-order-id', 'Invalid Order ID', (v) => isValidObjectId(v)),
          items: yup
            .array()
            .of(
              yup.object().shape({
                product: yup
                  .string()
                  .required('Product ID is required')
                  .test('is-valid-product-id', 'Invalid Product ID', (v) => isValidObjectId(v)),
                quantity: yup.number().required('Quantity is required').min(0, 'Quantity cannot be negative'),
              })
            )
            .min(1, 'At least one item is required'),
        })
      )
      .required('Orders are required')
      .min(1, 'Select at least one order'),
  }),
};
