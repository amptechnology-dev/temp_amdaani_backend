import { Router } from 'express';
import * as batchController from '../controllers/batch.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requireFeature } from '../middlewares/feature.middleware.js';
import { requireBatchTracking, requireBarcodeTracking } from '../middlewares/batchTracking.middleware.js';

const router = Router();

router.use(authenticate, requireBatchTracking);

// শুধু Barcode mode
router.get('/scan', requireBarcodeTracking, batchController.scanBarcode);
router.get('/generate-barcode', requireBarcodeTracking, batchController.generateBarcode);

// দুই mode-এই
router.get('/generate-batch-no', batchController.generateBatchNo);
router.get('/product/:productId/suggested', batchController.getSuggestedBatch);
router.get('/product/:productId', batchController.getProductBatches);
router.post('/bootstrap', batchController.bootstrapBatches);
router.get('/expiry-report', requireFeature('reports'), batchController.getExpiryReport);
router.get('/stock-report', requireFeature('reports'), batchController.getBatchStockReport);

export default router;