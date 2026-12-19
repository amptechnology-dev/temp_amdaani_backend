import expressAsyncHandler from 'express-async-handler';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';
import {
  enrollVoiceProfile,
  getVoiceStatus,
  deleteVoiceProfile,
  verifyVoice,
} from '../services/voiceAuth.service.js';

export const enrollVoice = expressAsyncHandler(async (req, res) => {
  const data = await enrollVoiceProfile({ userId: req.user.id, storeId: req.user.store, files: req.files });
  return new ApiResponse(201, data, 'Voice registered successfully').send(res);
});

export const voiceStatus = expressAsyncHandler(async (req, res) => {
  const data = await getVoiceStatus(req.user.id);
  return new ApiResponse(200, data, 'Voice status fetched successfully').send(res);
});

// test endpoint: tells if a clip matches, without opening any screen
export const testVoice = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Audio file is required (field name: audio)');

  const data = await verifyVoice({ userId: req.user.id, file: req.file });
  return new ApiResponse(200, data, data.verified ? 'Voice matched' : 'Voice did not match').send(res);
});

export const removeVoice = expressAsyncHandler(async (req, res) => {
  const data = await deleteVoiceProfile(req.user.id);
  return new ApiResponse(200, data, 'Voice registration removed').send(res);
});