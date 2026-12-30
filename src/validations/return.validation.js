import yup from 'yup';
import { isValidObjectId } from 'mongoose';

const id = yup.string().required().test('id', 'Invalid ID', (v) => isValidObjectId(v));

export const createReturn = {
  body: yup.object({
    type: yup.string().oneOf(['sale', 'purchase']).required(),
    refId: id,
    items: yup
      .array()
      .of(
        yup.object({
          itemId: id,
          quantity: yup.number().positive().required(),
          isDamaged: yup.boolean().default(false),
        })
      )
      .min(1, 'Select at least one item')
      .required(),
    reason: yup.string().trim().min(3).max(200).required('Reason is required'),
    refundMethod: yup.string().oneOf(['cash', 'card', 'upi', 'bank_transfer', 'cheque', '']),
  }),
};