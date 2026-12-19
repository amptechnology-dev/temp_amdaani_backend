import yup from 'yup';
import { isValidObjectId } from 'mongoose';
import { GSTIN_REGEX, VEHICLE_REGEX } from '../utils/ewayBill.util.js';

const idParams = yup.object().shape({
  id: yup
    .string()
    .required('Invoice ID is required')
    .test('is-valid-invoice-id', 'Invalid Invoice ID', (v) => isValidObjectId(v)),
});

const vehicleNo = yup
  .string()
  .transform((_, original) => (original ? String(original).replace(/[\s-]/g, '').toUpperCase() : original))
  .nullable()
  .test('is-valid-vehicle', 'Invalid vehicle number', (v) => !v || VEHICLE_REGEX.test(v));

const transportFields = {
  transMode: yup.number().oneOf([1, 2, 3, 4], 'Invalid transport mode').default(1),
  transDistance: yup.number().min(0).max(4000, 'Distance cannot exceed 4000 km').default(0),
  vehicleNo,
  vehicleType: yup.string().oneOf(['R', 'O']).default('R'),
  transporterId: yup
    .string()
    .trim()
    .uppercase()
    .nullable()
    .test('is-valid-transporter', 'Transporter ID must be a 15 character GSTIN', (v) => !v || /^[0-9A-Z]{15}$/.test(v)),
  transporterName: yup.string().trim().max(100).nullable(),
  transDocNo: yup.string().trim().max(15).nullable(),
  transDocDate: yup.date().nullable().typeError('Invalid transport document date'),
};

export const getEwayPrefill = { params: idParams };

export const generateEwayBill = {
  params: idParams,
  body: yup.object().shape({
    toGstin: yup
      .string()
      .trim()
      .uppercase()
      .nullable()
      .test('is-valid-gstin', 'Invalid customer GSTIN', (v) => !v || GSTIN_REGEX.test(v)),
    toName: yup.string().trim().max(100).required('Customer name is required'),
    toAddr1: yup.string().trim().max(120).required('Delivery address is required'),
    toPlace: yup.string().trim().max(50).required('Delivery place is required'),
    toPincode: yup
      .string()
      .trim()
      .required('Delivery pincode is required')
      .matches(/^[1-9][0-9]{5}$/, 'Pincode must be 6 digits'),
    toState: yup.string().trim().required('Delivery state is required'),
    ...transportFields,
  }),
};

export const manualEwayBill = {
  params: idParams,
  body: yup.object().shape({
    ewayBillNo: yup
      .string()
      .trim()
      .required('E-way bill number is required')
      .matches(/^\d{12}$/, 'E-way bill number must be 12 digits'),
    generatedAt: yup.date().nullable().typeError('Invalid generated date'),
    validUpto: yup.date().nullable().typeError('Invalid valid-upto date'),
    transMode: transportFields.transMode,
    transDistance: transportFields.transDistance,
    vehicleNo,
    vehicleType: transportFields.vehicleType,
  }),
};

export const updateEwayVehicle = {
  params: idParams,
  body: yup.object().shape({
    vehicleNo: vehicleNo.required('Vehicle number is required'),
    vehicleType: yup.string().oneOf(['R', 'O']).default('R'),
    reasonCode: yup.number().oneOf([1, 2, 3, 4]).default(3),
    remarks: yup.string().trim().max(50).nullable(),
    fromPlace: yup.string().trim().max(50).nullable(),
    fromState: yup.string().trim().nullable(),
  }),
};

export const cancelEwayBill = {
  params: idParams,
  body: yup.object().shape({
    reasonCode: yup.number().oneOf([1, 2, 3, 4], 'Invalid cancel reason').required('Cancel reason is required'),
    remarks: yup.string().trim().max(50).nullable(),
  }),
};

export const saveEwayCredentials = {
  body: yup.object().shape({
    username: yup.string().trim().required('Username is required'),
    password: yup.string().required('Password is required'),
  }),
};