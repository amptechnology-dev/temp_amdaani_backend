import { Router } from 'express';
import * as storeController from '../controllers/store.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import * as storeSchema from '../validations/store.validation.js';
import { uploadImage } from '../middlewares/multer.middleware.js';
import { authorizeRoles } from '../middlewares/auth.middleware.js';
import { roles } from '../config/roles.js';
import { storeHasFeature } from '../services/subscription.services.js';
import { ApiError } from '../utils/responseHandler.js';

const router = Router();

router.use(authenticate);
const checkBatchPlan = async (req, res, next) => {
  try {
    for (const key of ['batchTracking', 'batchNumberTracking']) {
      const turningOn = String(req.body?.settings?.[key]) === 'true';
      if (turningOn && !(await storeHasFeature(req.user.store, key))) {
        return next(new ApiError(403, 'This feature is not included in your plan.'));
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
router.route('/update-my-store').put(
  uploadImage.fields([
    { name: 'logo', maxCount: 1 },
    { name: 'signature', maxCount: 1 },
    { name: 'watermarkImage', maxCount: 1 },
  ]),
  validate(storeSchema.updateStore),
  checkBatchPlan,
  storeController.updateStore
);
router
  .route('/users')
  .post(authorizeRoles(roles.OWNER), validate(storeSchema.createStoreUser), storeController.addNewStoreUser)
  .get(authorizeRoles(roles.OWNER), storeController.getAllStoreUsers);
router.route('/users/:id').delete(authorizeRoles(roles.OWNER), storeController.deleteStoreUserById);

router.route('/all').get(authorizeRoles('super-admin'), storeController.getAllStoresWithSubscription);
router.route('/ai-usage').get(authorizeRoles('super-admin'), storeController.getAiUsage);
router.route('/ai-usage/:storeId').get(authorizeRoles('super-admin'), storeController.getAiUsageDetails);
router.route('/ai-usage').get(authorizeRoles('super-admin'), storeController.getAiUsage);
router.route('/ai-usage/:storeId').get(authorizeRoles('super-admin'), storeController.getAiUsageDetails);

router.route('/financial-years').get(storeController.getStoreFinancialYears);

router.route('/').get(storeController.getSingleStoreById);

export default router;
