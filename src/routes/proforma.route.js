import { Router } from 'express';
import * as c from '../controllers/proforma.controller.js';
import * as s from '../validations/quotation.validation.js';
import validate from '../middlewares/validate.middleware.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';

const router = Router();
router.use(authenticate);

router.route('/').post(checkActiveSubscription, validate(s.createQuotation), c.create).get(c.list);
router.get('/next-number', c.nextNumber);
router.route('/id/:id').get(validate(s.byId), c.getById).put(validate(s.updateQuotation), c.update);
router.post('/from-quotation/:id', checkActiveSubscription, validate(s.byId), c.fromQuotation);
router.post('/create-invoice/:id', checkActiveSubscription, validate(s.createInvoiceFromQuotation), c.createInvoice);

export default router;