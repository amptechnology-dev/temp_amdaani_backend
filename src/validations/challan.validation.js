import yup from 'yup';
import { isValidObjectId } from 'mongoose';

const objectId = (label) =>
  yup
    .string()
    .required(`${label} is required`)
    .test('is-valid-id', `Invalid ${label}`, (v) => isValidObjectId(v));

const optionalText = yup.string().trim().nullable();

export const invoiceIdParam = {
  params: yup.object().shape({ invoiceId: objectId('Invoice ID') }),
};

export const challanIdParam = {
  params: yup.object().shape({ id: objectId('Challan ID') }),
};

export const createChallanFromInvoice = {
  params: yup.object().shape({ invoiceId: objectId('Invoice ID') }),
  body: yup.object().shape({
    deliveredBy: yup.string().trim().required('Delivered By is required'),
    deliveredByPhone: yup
      .string()
      .trim()
      .required('Phone number is required')
      .matches(/^\d{10}$/, 'Enter a valid 10 digit phone number'),
    lorryNumber: optionalText,
    challanNo: optionalText.max(50, 'Challan no is too long'),
    deliveryAddress: optionalText.max(500),
    remarks: optionalText.max(500),
    challanDate: yup
      .date()
      .nullable()
      .transform((v, o) => (o === '' || o === null || o === undefined ? null : v))
      .typeError('Invalid challan date'),
    items: yup
      .array()
      .of(
        yup.object().shape({
          key: yup.string().required('Item key is required'),
          quantity: yup.number().required('Quantity is required').min(0, 'Quantity cannot be negative'),
        })
      )
      .nullable(),
  }),
};