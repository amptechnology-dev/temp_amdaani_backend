import * as yup from 'yup';

// yup-er built-in .url() localhost reject kore, tai custom validator
const isValidUrl = (value) => {
  if (!value) return true; // empty hole required() handle korbe
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
};

const urlString = (label) => yup.string().trim().test('is-url', `${label} must be a valid URL`, isValidUrl);

// trailing slash remove: https://amdaani.com/ -> https://amdaani.com
const stripTrailingSlash = (url) => (url ? url.replace(/\/+$/, '') : url);

// Define environment variable validation schema using yup
const envVarsSchema = yup.object({
  NODE_ENV: yup.string().oneOf(['production', 'development', 'test']).required(),
  PORT: yup.number().default(3000),

  // Production-e required + valid URL, dev/test-e optional
  APP_BASE_URL: urlString('APP_BASE_URL').when('NODE_ENV', {
    is: 'production',
    then: (schema) => schema.required('APP_BASE_URL is required in production'),
  }),
  FRONTEND_URL: urlString('FRONTEND_URL').required('FRONTEND_URL is required'),

  ALLOWED_ORIGINS: yup.string().required(),
  MONGODB_URL: yup.string().required('MongoDB URL is required'),
  JWT_SECRET: yup.string().required('JWT secret key is required'),
  JWT_ACCESS_EXPIRATION: yup.string().default('30m'),
  JWT_REFRESH_EXPIRATION: yup.string().default('30d'),
  JWT_REGISTRATION_EXPIRATION_MINUTES: yup.number().default(10),
  COOKIE_SECRET: yup.string().required('Cookie secret key is required'),
  COOKIE_DOMAIN: yup.string(),
  R2_BUCKET_NAME: yup.string().required(),
  R2_PUBLIC_BUCKET_NAME: yup.string().required(),
  R2_ENDPOINT: urlString('R2_ENDPOINT').required('R2_ENDPOINT is required'),
  R2_PUBLIC_ENDPOINT: urlString('R2_PUBLIC_ENDPOINT'),
  R2_ACCESS_KEY_ID: yup.string().required(),
  R2_SECRET_ACCESS_KEY: yup.string().required(),
  PAYU_TEST_MODE: yup.string().default('true'),
  PAYU_KEY: yup.string().required(),
  PAYU_SALT: yup.string().required(),

  // Email (SMTP)
  EMAIL_HOST: yup.string(),
  EMAIL_PORT: yup.number(),
  EMAIL_USER: yup.string(),
  EMAIL_PASS: yup.string(),
  EMAIL_FROM: yup.string(),
});

// Validate environment variables
const validateEnv = (schema, env) => {
  try {
    return schema.validateSync(env, { abortEarly: false });
  } catch (error) {
    const errorMessages = error.errors.join(', ');
    throw new Error(`Config validation error: ${errorMessages}`);
  }
};

// Parse and validate environment variables
const envVars = validateEnv(envVarsSchema, process.env);

const config = {
  env: envVars.NODE_ENV,
  port: envVars.PORT,
  // Production-e APP_BASE_URL always thakbe (schema guarantee kore),
  // tai localhost fallback sudhu dev/test-e kaj korbe
  appBaseUrl: stripTrailingSlash(envVars.APP_BASE_URL) || 'http://localhost:8080',
  frontendUrl: stripTrailingSlash(envVars.FRONTEND_URL), // <-- eta missing chilo
  mongoose: {
    url: `${envVars.MONGODB_URL}${envVars.NODE_ENV === 'test' ? '-test' : ''}`,
  },
  cors: {
    origin: envVars.ALLOWED_ORIGINS?.split(',').map((origin) => origin.trim()),
    credentials: true,
  },
  jwt: {
    secret: envVars.JWT_SECRET,
    accessExpiration: envVars.JWT_ACCESS_EXPIRATION,
    refreshExpiration: envVars.JWT_REFRESH_EXPIRATION,
    registrationExpiration: envVars.JWT_REGISTRATION_EXPIRATION_MINUTES || 10,
  },
  cookieSecret: envVars.COOKIE_SECRET,
  cookieDomain: envVars.COOKIE_DOMAIN,
  r2: {
    bucketName: envVars.R2_BUCKET_NAME,
    publicBucketName: envVars.R2_PUBLIC_BUCKET_NAME,
    endpoint: envVars.R2_ENDPOINT,
    publicEndpoint: envVars.R2_PUBLIC_ENDPOINT,
    accessKeyId: envVars.R2_ACCESS_KEY_ID,
    secretAccessKey: envVars.R2_SECRET_ACCESS_KEY,
  },
  payu: {
    key: envVars.PAYU_KEY,
    salt: envVars.PAYU_SALT,
    testMode: String(envVars.PAYU_TEST_MODE).toLowerCase() === 'true',
  },
  email: {
    host: envVars.EMAIL_HOST,
    port: envVars.EMAIL_PORT,
    user: envVars.EMAIL_USER,
    pass: envVars.EMAIL_PASS,
    from: envVars.EMAIL_FROM,
  },
};

export default config;