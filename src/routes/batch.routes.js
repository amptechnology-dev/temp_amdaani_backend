import { Router } from 'express';
import * as batchController from '../controllers/batch.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requireFeature } from '../middlewares/feature.middleware.js';
import { requireBatchTracking } from '../middlewares/batchTracking.middleware.js';

const router = Router();

router.use(authenticate, requireBatchTracking);
router.get('/scan', batchController.scanBarcode);
router.get('/generate-barcode', batchController.generateBarcode);
router.get('/product/:productId/suggested', batchController.getSuggestedBatch); 
router.get('/product/:productId', batchController.getProductBatches);
router.post('/bootstrap', batchController.bootstrapBatches);
router.get('/expiry-report', requireFeature('reports'), batchController.getExpiryReport);
router.get('/stock-report', requireFeature('reports'), batchController.getBatchStockReport);

export default router;