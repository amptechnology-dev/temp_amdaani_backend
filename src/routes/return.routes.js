import { Router } from 'express';
import * as controller from '../controllers/return.controller.js';
import validate from '../middlewares/validate.middleware.js';
import * as schema from '../validations/return.validation.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';

const router = Router();
router.use(authenticate);

router.route('/').get(controller.list).post(checkActiveSubscription, validate(schema.createReturn), controller.create);
router.get('/refunds', controller.refunds);
router.get('/bills', controller.searchBills);
router.get('/bills/:id', controller.getBill);
router.put('/:id/cancel', controller.cancel);

export default router;
