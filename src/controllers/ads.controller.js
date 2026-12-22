import expressAsyncHandler from 'express-async-handler';
import * as adsService from '../services/ads.service.js';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';
import pick from '../utils/pick.js';

const adNotFound = () =>
  new ApiError(404, 'Ad not found!', [{ source: 'params', field: 'id', message: 'Ad not found' }]);

export const createAd = expressAsyncHandler(async (req, res) => {
  const ad = await adsService.createAd(req.body, req.files);
  return new ApiResponse(201, ad, 'Ad created successfully!').send(res);
});

export const getAds = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['isActive', 'running']);

  if (String(filters.running) === 'true') {
    const now = new Date();
    // a missing date means no limit on that side
    filters.$and = [
      { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      { $or: [{ endDate: null }, { endDate: { $gte: now } }] },
    ];
  }
  delete filters.running;

  const ads = await adsService.getAds(filters);
  return new ApiResponse(200, ads, 'Ads fetched successfully!').send(res);
});

export const updateAd = expressAsyncHandler(async (req, res) => {
  const ad = await adsService.updateAdById(req.params.id, req.body, req.files);
  if (!ad) throw adNotFound();
  return new ApiResponse(200, ad, 'Ad updated successfully!').send(res);
});

export const getAdById = expressAsyncHandler(async (req, res) => {
  const ad = await adsService.getAdById(req.params.id);
  if (!ad) throw adNotFound();
  return new ApiResponse(200, ad, 'Ad fetched successfully!').send(res);
});

export const getPublicAds = expressAsyncHandler(async (req, res) => {
  const now = new Date();
  const filters = {
    isActive: true,
    $and: [
      { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      { $or: [{ endDate: null }, { endDate: { $gte: now } }] },
      { $or: [{ imageUrl: { $nin: ['', null] } }, { videoUrl: { $nin: ['', null] } }] },
    ],
  };

  const positions = ['dashboard', 'invoice_header', 'invoice_footer'];
  if (positions.includes(req.query.position)) filters.position = req.query.position;

  const ads = await adsService.getAds(filters);
  const data = ads.map(({ _id, title, imageUrl, videoUrl, redirectUrl, position }) => ({
    _id,
    title,
    imageUrl,
    videoUrl,
    redirectUrl,
    position,
  }));

  return new ApiResponse(200, data, 'Ads fetched successfully!').send(res);
});
