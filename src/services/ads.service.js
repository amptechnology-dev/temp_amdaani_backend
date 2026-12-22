import { Ad } from '../models/ads.model.js';
import { compressAndUpload, uploadVideo, deleteFileFromR2 } from '../services/image.service.js';
import { ApiError } from '../utils/responseHandler.js';
import config from '../config/config.js';

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const toUrl = (key) => `${config.r2.publicEndpoint}/${key}`;

const deleteByUrl = async (url) => {
  if (!url) return;
  await deleteFileFromR2(true, url.replace(`${config.r2.publicEndpoint}/`, ''));
};

const sanitize = (data = {}) => {
  const clean = { ...data };
  // media URLs are set by the server only
  ['imageUrl', 'videoUrl', 'image', 'video', 'removeImage', 'removeVideo'].forEach(
    (field) => delete clean[field]
  );

  if (clean.position === '') clean.position = 'dashboard';
  if (clean.startDate === '') clean.startDate = null;
  if (clean.endDate === '') clean.endDate = null;
  if (clean.priority === '' || clean.priority === null) clean.priority = 0;

  return clean;
};

const assertDateRange = (startDate, endDate) => {
  if (startDate && endDate && new Date(endDate) <= new Date(startDate)) {
    throw new ApiError(400, 'End date must be after start date.');
  }
};

const uploadMedia = async (files = {}) => {
  const image = files.image?.[0];
  const video = files.video?.[0];

  if (image && image.size > MAX_IMAGE_SIZE) {
    throw new ApiError(400, 'Image must be 5MB or smaller.');
  }

  const media = {};
  try {
    if (image) {
      media.imageUrl = toUrl(await compressAndUpload(image.buffer, { isPublic: true }));
    }
    if (video) {
      media.videoUrl = toUrl(await uploadVideo(video));
    }
    return media;
  } catch (error) {
    await deleteByUrl(media.imageUrl);
    throw error;
  }
};

const rollbackMedia = (media) =>
  Promise.all([deleteByUrl(media.imageUrl), deleteByUrl(media.videoUrl)]);

export const createAd = async (data, files) => {
  const payload = sanitize(data);
  assertDateRange(payload.startDate, payload.endDate);

  const media = await uploadMedia(files);
  try {
    return await Ad.create({ ...payload, ...media });
  } catch (error) {
    await rollbackMedia(media);
    throw error;
  }
};

export const updateAdById = async (id, data, files) => {
  const existing = await Ad.findById(id);
  if (!existing) return null;

  const payload = sanitize(data);
  assertDateRange(
    payload.startDate !== undefined ? payload.startDate : existing.startDate,
    payload.endDate !== undefined ? payload.endDate : existing.endDate
  );

  if (String(data.removeImage) === 'true') payload.imageUrl = '';
  if (String(data.removeVideo) === 'true') payload.videoUrl = '';

  const media = await uploadMedia(files);
  Object.assign(payload, media);

  let updated;
  try {
    updated = await Ad.findByIdAndUpdate(id, payload, { new: true, runValidators: true });
  } catch (error) {
    await rollbackMedia(media);
    throw error;
  }

  if (!updated) {
    await rollbackMedia(media);
    return null;
  }

  // delete old files only after the database update succeeds
  if (payload.imageUrl !== undefined) await deleteByUrl(existing.imageUrl);
  if (payload.videoUrl !== undefined) await deleteByUrl(existing.videoUrl);

  return updated;
};

export const getAdById = async (id) => Ad.findById(id);

export const getAds = async (filters = {}) =>
  Ad.find(filters).sort({ priority: -1, createdAt: -1 });