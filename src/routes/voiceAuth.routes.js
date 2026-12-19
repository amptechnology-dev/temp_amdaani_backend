import { Router } from 'express';
import multer from 'multer';
import * as voiceAuthController from '../controllers/voiceAuth.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { checkActiveSubscription } from '../middlewares/subscription.middleware.js';

// a short voice clip is small; mono 16 kHz recording is recommended
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 3 } });

const router = Router();

router.use(authenticate);
router.get('/status', voiceAuthController.voiceStatus);
router.post('/enroll', checkActiveSubscription, upload.array('audio', 3), voiceAuthController.enrollVoice);
router.post('/verify', checkActiveSubscription, upload.single('audio'), voiceAuthController.testVoice);
router.delete('/', voiceAuthController.removeVoice);

export default router;