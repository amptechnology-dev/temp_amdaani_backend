import yup from 'yup';

const optionalDate = yup
  .date()
  .nullable()
  .transform((value, original) => (original === '' ? null : value));

const optionalNumber = yup
  .number()
  .nullable()
  .transform((value, original) => (original === '' ? null : value));

const adFields = {
  title: yup.string().trim(),
  redirectUrl: yup.string().trim().url(),
  position: yup.string().oneOf(['', 'dashboard', 'invoice_footer', 'invoice_header']),
  startDate: optionalDate,
  endDate: optionalDate,
  priority: optionalNumber,
  isActive: yup.boolean(),
};

export const createAd = {
  body: yup.object().shape(adFields),
};

export const updateAd = {
  params: yup.object().shape({
    id: yup.string().required('Ad ID is required'),
  }),
  body: yup.object().shape({
    ...adFields,
    removeImage: yup.boolean(),
    removeVideo: yup.boolean(),
  }),
};