import yup from 'yup';
import { isValidObjectId } from 'mongoose';
import { createInvoice } from './invoice.validation.js';

const id = () =>
  yup
    .string()
    .required()
    .test('id', 'Invalid ID', (v) => isValidObjectId(v));

const body = yup.object().shape({
  customer: id(),
  quotationNumber: yup.string().trim().required('Quotation number is required'),
  quotationDate: yup.date().required(),
  deliveryAddress: yup.string().trim().max(150),
  validTill: yup
    .date()
    .nullable()
    .transform((v, o) => (o ? v : null))
    .min(yup.ref('quotationDate'), 'Valid till cannot be before quotation date'),
  items: yup
    .array()
    .of(
      yup.object().shape({
        product: id(),
        sellingPrice: yup.number().required().min(0),
        quantity: yup.number().required().min(1),
      })
    )
    .required()
    .min(1, 'At least one item is required'),
});

export const createQuotation = { body };
export const updateQuotation = { params: yup.object().shape({ id: id() }), body };
export const byId = { params: yup.object().shape({ id: id() }) };
export const createInvoiceFromQuotation = {
  params: yup.object().shape({ id: id() }),
  body: createInvoice.body,
};
export const createInvoiceFromProforma = {
  params: yup.object().shape({ id: id() }),
  body: yup.object().shape({
    amountPaid: yup.number().min(0),
    paymentMethod: yup.string().oneOf(['cash', 'upi', 'card', 'bank_transfer', 'cheque']),
    paymentNote: yup.string().trim().max(100),
    remarks: yup.string().trim().max(500),
  }),
};
