import { Router } from 'express';
import * as c from '../controllers/quotation.controller.js';
import * as s from '../validations/quotation.validation.js';
import validate from '../middlewares/validate.middleware.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';

const router = Router();
router.use(authenticate);

router.route('/').post(checkActiveSubscription, validate(s.createQuotation), c.createQuotation).get(c.getQuotations);
router.route('/id/:id').get(validate(s.byId), c.getQuotationById).put(validate(s.updateQuotation), c.updateQuotation);
router.put('/approve/:id', validate(s.byId), c.approveQuotation);
router.post(
  '/create-invoice/:id',
  checkActiveSubscription,
  validate(s.createInvoiceFromQuotation),
  c.createInvoiceFromQuotation
);
router.put('/proforma/:id', validate(s.byId), c.createProforma);
router.post(
  '/proforma-invoice/:id',
  checkActiveSubscription,
  validate(s.createInvoiceFromProforma),
  c.createInvoiceFromProforma
);

export default router;
