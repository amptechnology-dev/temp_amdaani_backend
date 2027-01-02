import { ValidationError } from 'yup';
import { ApiError } from '../utils/responseHandler.js';

const validate = (schema) => async (req, res, next) => {
  const errors = [];

  // Loop through each schema part (body, query, params) and validate
  for (const [key, validator] of Object.entries(schema)) {
    if (validator) {
      console.log(`Before [${key}]:`, req[key]);
      try {
        req[key] = await validator.validate(req[key], { abortEarly: false, stripUnknown: false });
        console.log(`After [${key}]:`, req[key]);
      } catch (err) {
        if (err instanceof ValidationError) {
          errors.push(
            ...err.inner.map((e) => ({
              source: key,
              field: e.path,
              message: e.message,
            }))
          );
        }
      }
    }
  }

  if (errors.length) {
    console.log('VALIDATION ERRORS:', errors);
    const detail = errors.map((e) => `${e.field}: ${e.message}`).join(', ');
    return next(new ApiError(400, `Validation Error - ${detail}`, errors));
  }
  next();
};

export default validate;
