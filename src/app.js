import express from 'express';
import helmet from 'helmet';
import expressSanitize from '@exortek/express-mongo-sanitize';
import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import passport from 'passport';
import { jwtStrategy } from './config/passport.js';
import config from './config/config.js';
// import { authLimiter } from './middlewares/rateLimiter.js';
import { errorConverter, errorHandler } from './middlewares/error.middleware.js';
import { ApiError } from './utils/responseHandler.js';

const app = express();

// set security HTTP headers
app.use(helmet());
// parse json request body
app.use(express.json());
// parse urlencoded request body
app.use(express.urlencoded({ extended: true }));
// set static files
app.use(express.static('public'));
// sanitize request data
app.use((req, res, next) => {
  const skipRoutes = [
    '/api/auth/logout',
    '/api/auth/refresh-tokens',
    '/api/subscription/verify-payment', // PayU callback: amount-er dot lagbe
    '/api/subscription/payment-result',
  ];

  if (
    skipRoutes.includes(req.path) ||
    req.path.startsWith('/api/testimonial') ||
    req.path.startsWith('/api/how-to-videos') ||
    req.path.startsWith('/api/helpline') ||
    req.path.startsWith('/api/herobutton')
  ) {
    return next();
  }

  return expressSanitize()(req, res, next);
});

// gzip compression
app.use(compression());
// enable cors
app.use(cors(config.cors));
// cookie parser
app.use(cookieParser(config.cookieSecret));

// jwt authentication
app.use(passport.initialize());
passport.use('jwt', jwtStrategy);

app.set('trust proxy', true);

// limit repeated failed requests to auth endpoints
// app.use('/v1/auth', authLimiter);

// API routes

app.get('/test', (req, res) => {
  res.status(200).json({
    message: 'Amdaani Backend is running! from mousom',
    version: '1.0.0',
    timestamp: new Date(),
  });
});
import apiRouter from './routes/api.routes.js';
app.use('/api', apiRouter);

// healthcheck
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime(), timestamp: new Date() });
});

// send back a 404 error for any unknown api request
app.use((req, res, next) => {
  next(new ApiError(404, 'Not found'));
});

// convert error to ApiError, if needed
app.use(errorConverter);
// handle error
app.use(errorHandler);

export default app;
