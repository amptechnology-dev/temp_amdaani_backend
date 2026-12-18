import { Router } from 'express';
import * as purchaseController from '../controllers/purchase.controller.js';
import validate from '../middlewares/validate.middleware.js';
import * as purchaseSchema from '../validations/purchase.validation.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';
import multer from 'multer';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const router = Router();

router.use(authenticate);
router
  .route('/')
  .post(checkActiveSubscription, validate(purchaseSchema.createPurchase), purchaseController.createPurchase)
  .get(purchaseController.getPurchases);
router.put('/id/:id', validate(purchaseSchema.updatePurchase), purchaseController.updatePurchase);
router.route('/id/:id').get(purchaseController.getPurchaseById);
router.post('/add-payment/:purchaseId', validate(purchaseSchema.addPayment), purchaseController.addPayment);
router.delete('/remove-payment/:paymentId', purchaseController.removePaymentFromPurchase);
router.get('/transactions', purchaseController.getAllVendorPaymentsByStore);
router.get('/transactions/:purchaseId', purchaseController.getTransactionsByPurchase);
router.get('/due-paid/vendors', purchaseController.getDuePaidVendors);
router.get('/due-paid/vendors/:vendorId', purchaseController.getDuePaidVendorDetails);
//router.delete("/:id",)
//router.delete('/id/:id', purchaseController.deletePurchase);

//router.route('/last').get(purchaseController.getLastInvoice);
//router.get('/product-wise', purchaseController.getProductWiseInvoices);
//router.put('/status/:id', validate(purchaseSchema.changePurchaseStatus), purchaseController.changePurchaseStatus);
router.get('/report/suggestions', authenticate, purchaseController.getPurchaseSearchSuggestions);
router.put('/status/:id', validate(purchaseSchema.changePurchaseStatus), purchaseController.changePurchaseStatus);
router.get('/report', purchaseController.getPurchasesReport);
router.get('/vendor-wise-report', purchaseController.getVendorWisePurchaseReport);
router.put('/payment/:paymentId/reverse', purchaseController.reversePurchasePayment);
router.get('/cancelled-report', purchaseController.getCancelledPurchaseReport);
router.post('/voice-parse', checkActiveSubscription, upload.single('audio'), purchaseController.parseVoicePurchase);
router.post('/image-parse', checkActiveSubscription, imageUpload.single('image'), purchaseController.parseImagePurchase);

export default router;
