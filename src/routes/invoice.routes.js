import { Router } from 'express';
import * as invoiceController from '../controllers/invoice.controller.js';
import validate from '../middlewares/validate.middleware.js';
import * as invoiceSchema from '../validations/invoice.validation.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requireFeature } from '../middlewares/feature.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';
import multer from 'multer';
import * as ewayBillController from '../controllers/ewayBill.controller.js';
import * as ewayBillSchema from '../validations/ewayBill.validation.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB, enough for a short voice order
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

const dropNulls = (value) => {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value?.constructor !== Object) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, dropNulls(v)])
  );
};

const stripNullBody = (req, res, next) => {
  req.body = dropNulls(req.body);
  next();
};

const router = Router();

router.use(authenticate);
router
  .route('/')
  .post(checkActiveSubscription, stripNullBody, validate(invoiceSchema.createInvoice), invoiceController.createInvoice)
  .get(invoiceController.getInvoices);
router.route('/id/:id').get(invoiceController.getInvoiceById).put(invoiceController.updateInvoice);
router.route('/last').get(invoiceController.getLastInvoice);
router.get('/ai-credit', invoiceController.getAiCredit);
router.post('/voice-parse', checkActiveSubscription, upload.single('audio'), invoiceController.parseVoiceInvoice);
router.post('/voice-edit', checkActiveSubscription, upload.single('audio'), invoiceController.editVoiceInvoice);
router.post('/image-parse', checkActiveSubscription, imageUpload.single('image'), invoiceController.parseImageInvoice);
router.get('/product-wise', requireFeature('reports'), invoiceController.getProductWiseInvoices);
router.get('/gst-sales-report', requireFeature('reports'), invoiceController.getGstSalesReport);
router.get('/gst-sales-report/excel', requireFeature('reports'), invoiceController.exportGstSalesReportExcel);
router.get('/gst-purchase', requireFeature('reports'), invoiceController.getGstPurchaseReport);
router.get('/gst-purchase/excel', requireFeature('reports'), invoiceController.exportGstPurchaseReportExcel);
router.get('/profit-loss', requireFeature('reports'), invoiceController.getProfitLossReport);
router.get('/stock-report', requireFeature('reports'), invoiceController.getItemStockReport);
router.post('/add-payment/:invoiceId', validate(invoiceSchema.addPayment), invoiceController.addPayment);
router.put('/status/:id', validate(invoiceSchema.changeInvoiceStatus), invoiceController.changeInvoiceStatus);
router.get('/transactions', invoiceController.getTransactionsByStore);
router.get('/transactions/:invoiceId', invoiceController.getTransactionsByInvoice);
router.delete('/remove-payment/:paymentId', invoiceController.removePaymentFromInvoice);
router.put('/payment/:paymentId/reverse', invoiceController.reversePayment);
router.get('/customer-wise-report', requireFeature('reports'), invoiceController.getCustomerReport);
router.get('/due-collection-report', requireFeature('reports'), invoiceController.getDueCollectionReport);
router.get('/due-received/customers', invoiceController.getDueReceivedCustomers);
router.get('/due-received/customers/:customerId', invoiceController.getDueReceivedCustomerDetails);
router.get('/cancelled-report', requireFeature('reports'), invoiceController.getCancelledSalesReport);
router.post('/voice-navigate', checkActiveSubscription, upload.single('audio'), invoiceController.voiceNavigate);
router.get('/id/:id/eway-bill/prefill', validate(ewayBillSchema.getEwayPrefill), ewayBillController.getEwayPrefill);
router.post(
  '/id/:id/eway-bill',
  checkActiveSubscription,
  validate(ewayBillSchema.generateEwayBill),
  ewayBillController.generateEwayBill
);
router.post('/id/:id/eway-bill/manual', validate(ewayBillSchema.manualEwayBill), ewayBillController.saveManualEwayBill);
router.put('/id/:id/eway-bill/vehicle', validate(ewayBillSchema.updateEwayVehicle), ewayBillController.updateEwayVehicle);
router.put('/id/:id/eway-bill/cancel', validate(ewayBillSchema.cancelEwayBill), ewayBillController.cancelEwayBill);
router.put('/eway-bill/credentials', validate(ewayBillSchema.saveEwayCredentials), ewayBillController.saveEwayCredentials);

export default router;
