import yup from 'yup';
import { isValidObjectId } from 'mongoose';

// empty string -> undefined, so an empty mobile is treated as "not given"
const optionalMobile = () =>
  yup
    .string()
    .trim()
    .transform((v) => (v === '' ? undefined : v))
    .matches(/^[6-9]\d{9}$/, { message: 'Invalid mobile number', excludeEmptyString: true });

export const createCustomerSchema = {
  body: yup.object().shape({
    name: yup.string().trim().max(255, 'Customer name must be at most 255 characters'),
    mobile: optionalMobile(), // mobile is optional now (customers can be created from a voice order with only a name)
    address: yup.string().trim().max(150),
    deliveryAddress: yup.string().trim().max(150),
    city: yup.string().trim().max(50),
    state: yup.string().trim().max(100),
    country: yup.string().trim().max(100),
    postalCode: yup.string().trim().max(10),
    gstNumber: yup.string().trim().uppercase(),
    isActive: yup.boolean().default(true),
  }),
};

export const updateCustomerSchema = {
  params: yup.object().shape({
    id: yup.string().required('Customer ID is required').test('is-object-id', 'Invalid Customer ID', isValidObjectId),
  }),
  body: yup
    .object()
    .shape({
      name: yup.string().trim().max(255, 'Customer name must be at most 255 characters'),
      mobile: optionalMobile(),
      address: yup.string().trim().max(150),
      deliveryAddress: yup.string().trim().max(150),
      city: yup.string().trim().max(50),
      state: yup.string().trim().max(100),
      country: yup.string().trim().max(100),
      postalCode: yup.string().trim().max(10),
      gstNumber: yup.string().trim().uppercase(),
      isActive: yup.boolean(),
    })
    .test('emty-body', 'At least one field must be updated', (v) => v && Object.keys(v).length > 0),
};