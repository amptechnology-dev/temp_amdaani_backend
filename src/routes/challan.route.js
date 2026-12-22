import { Router } from 'express';
import * as challanController from '../controllers/challan.controller.js';
import validate from '../middlewares/validate.middleware.js';
import * as challanSchema from '../validations/challan.validation.js';
import { authenticate } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(authenticate);

router.get('/loading-sheet-report', challanController.getLoadingSheetReport);
router.get('/', challanController.getChallans);
router.get('/id/:id', validate(challanSchema.challanIdParam), challanController.getChallanById);
router
  .route('/invoice/:invoiceId')
  .get(validate(challanSchema.invoiceIdParam), challanController.getInvoiceChallanInfo)
  .post(validate(challanSchema.createChallanFromInvoice), challanController.createChallanFromInvoice);

export default router;