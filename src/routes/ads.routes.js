import { Router } from 'express';
import * as adsController from '../controllers/ads.controller.js';
import validate from '../middlewares/validate.middleware.js';
import * as adsSchema from '../validations/ads.validation.js';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';
import { uploadAdMedia } from '../middlewares/multer.middleware.js';

const router = Router();

router.get('/public', adsController.getPublicAds);

router.use(authenticate);

router
  .route('/')
  .post(
    authorizeRoles('super-admin'),
    uploadAdMedia,
    validate(adsSchema.createAd),
    adsController.createAd
  )
  .get(adsController.getAds);

router
  .route('/id/:id')
  .get(adsController.getAdById)
  .put(
    authorizeRoles('super-admin'),
    uploadAdMedia,
    validate(adsSchema.updateAd),
    adsController.updateAd
  );

export default router;