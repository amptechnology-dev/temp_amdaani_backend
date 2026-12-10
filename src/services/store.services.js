import mongoose from 'mongoose';
import { Store } from '../models/store.model.js';
import { Product } from '../models/product.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { compressAndUpload, deleteFileFromR2 } from '../services/image.service.js';
import config from '../config/config.js';
import { getUsage } from './usage.service.js';
import { getCurrentFinancialYear } from '../utils/getCurrentFinancialYear.js';
import logger from '../config/logger.js';
import { getCurrentSubscription, storeHasFeature } from './subscription.services.js';

export const createStore = async (data, session = null) => {
  const financialYear = getCurrentFinancialYear();
  const storeData = {
    ...data,
    registeredFinancialYear: data.registeredFinancialYear || financialYear,
    currentFinancialYear: data.currentFinancialYear || financialYear,
  };

  const store = new Store(storeData);

  await store.save(session ? { session } : undefined);

  return store;
};

export const getStoreById = async (id) => {
  return await Store.findById(id);
};

const flattenForSet = (prefix, obj, out = {}) => {
  for (const [key, value] of Object.entries(obj)) {
    const path = `${prefix}.${key}`;
    const isPlainObject = value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

    if (isPlainObject) {
      flattenForSet(path, value, out);
    } else {
      out[path] = value;
    }
  }
  return out;
};

export const updateStore = async (storeId, data, files, session = null) => {
  let uploadedKeys = [];
  let oldLogoUrl, oldSignatureUrl, oldWatermarkUrl;

  try {
    const store = await Store.findById(storeId, {}, { session });
    if (!store) {
      throw new ApiError(404, 'Store not found', [{ source: 'params', field: 'id', message: 'Invalid store id.' }]);
    }

    // ---- Plan feature gating ----
    // Shudhu tokhon block korbe jokhon feature notun kore OFF theke ON hocche.
    // Already ON thakle (ba onno setting jemon MRP change korle) kono check hobe na.
    if (data?.settings) {
      const currentSettings = store.settings || {};

      const turningOnStock = data.settings.stockManagement === true && !currentSettings.stockManagement;

      const turningOnPurchase =
        data.settings.purchaseOrderManagement === true && !currentSettings.purchaseOrderManagement;

      if (turningOnStock && !(await storeHasFeature(storeId, 'stockManagement'))) {
        throw new ApiError(403, 'Stock Management is not available in your plan', [
          { source: 'plan', field: 'stockManagement', message: 'FEATURE_LOCKED' },
        ]);
      }

      if (turningOnPurchase && !(await storeHasFeature(storeId, 'purchaseManagement'))) {
        throw new ApiError(403, 'Purchase Management is not available in your plan', [
          { source: 'plan', field: 'purchaseManagement', message: 'FEATURE_LOCKED' },
        ]);
      }

      // ✅ NEW: watermark normalize (trim + max 40 char, invalid orientation hole drop)
      if (typeof data.settings.watermarkText === 'string') {
        data.settings.watermarkText = data.settings.watermarkText.trim().slice(0, 40);
      }
      if (
        data.settings.watermarkOrientation !== undefined &&
        !['diagonal', 'horizontal', 'vertical'].includes(data.settings.watermarkOrientation)
      ) {
        delete data.settings.watermarkOrientation;
      }
      if (data.settings.watermarkType !== undefined && !['text', 'image'].includes(data.settings.watermarkType)) {
        delete data.settings.watermarkType;
      }
    }

    // file uploads
    if (files?.logo) {
      const logoKey = await compressAndUpload(files.logo[0]?.buffer, {
        isPublic: true,
        height: 500,
        width: 500,
      });
      data.logoUrl = `${config.r2.publicEndpoint}/${logoKey}`;
      uploadedKeys.push(logoKey);
      oldLogoUrl = store.logoUrl;
    }

    if (files?.signature) {
      const signatureKey = await compressAndUpload(files.signature[0]?.buffer, {
        isPublic: true,
        height: 200,
        width: 600,
      });
      data.signatureUrl = `${config.r2.publicEndpoint}/${signatureKey}`;
      uploadedKeys.push(signatureKey);
      oldSignatureUrl = store.signatureUrl;
    }

    // ✅ Watermark image upload / remove
    const removeWatermark = data.removeWatermarkImage === true || data.removeWatermarkImage === 'true';
    delete data.removeWatermarkImage;

    if (files?.watermarkImage) {
      const wmKey = await compressAndUpload(files.watermarkImage[0]?.buffer, {
        isPublic: true,
        height: 800,
        width: 800,
      });
      data.watermarkImageUrl = `${config.r2.publicEndpoint}/${wmKey}`;
      uploadedKeys.push(wmKey);
      oldWatermarkUrl = store.watermarkImageUrl;
    } else if (removeWatermark && store.watermarkImageUrl) {
      data.watermarkImageUrl = '';
      oldWatermarkUrl = store.watermarkImageUrl;
    }

    // Image type select kora hole image thaktei hobe
    const finalWmType = data.settings?.watermarkType ?? store.settings?.watermarkType ?? 'text';
    const finalWmImage = data.watermarkImageUrl !== undefined ? data.watermarkImageUrl : store.watermarkImageUrl;
    if (finalWmType === 'image' && !finalWmImage) {
      throw new ApiError(400, 'Watermark image is required', [
        {
          source: 'body',
          field: 'watermarkImage',
          message: 'Please upload a watermark image or switch to text watermark',
        },
      ]);
    }

    // enforce write-once fields
    if (store.gstNumber) delete data.gstNumber;
    if (store.panNumber) delete data.panNumber;
    if (store.registrationNo) delete data.registrationNo;

    // Flatten only the top-level nested groups that were actually sent.
    // Anything the client didn't include is never touched.
    const NESTED_GROUPS = ['address', 'bankDetails', 'settings'];
    const setPayload = {};

    for (const key of Object.keys(data)) {
      if (NESTED_GROUPS.includes(key) && data[key] && typeof data[key] === 'object') {
        flattenForSet(key, data[key], setPayload);
      } else {
        setPayload[key] = data[key];
      }
    }

    const updatedStore = await Store.findByIdAndUpdate(
      storeId,
      { $set: setPayload },
      { new: true, runValidators: true, session }
    );

    // cleanup old files if replaced
    if (oldLogoUrl) {
      await deleteFileFromR2(true, oldLogoUrl.split(`${config.r2.publicEndpoint}/`)[1]);
    }
    if (oldSignatureUrl) {
      await deleteFileFromR2(true, oldSignatureUrl.split(`${config.r2.publicEndpoint}/`)[1]);
    }

    if (oldWatermarkUrl) {
      await deleteFileFromR2(true, oldWatermarkUrl.split(`${config.r2.publicEndpoint}/`)[1]);
    }

    return updatedStore;
  } catch (error) {
    for (const key of uploadedKeys) {
      try {
        await deleteFileFromR2(true, key);
      } catch (cleanupErr) {
        logger.error(cleanupErr, 'Error deleting file from R2.');
      }
    }
    throw error;
  }
};

export const getAllStoresWithSubscription = async () => {
  const stores = await Store.aggregate([
    {
      $lookup: {
        from: 'staffs',
        localField: 'agentCode',
        foreignField: 'agentCode',
        as: 'staffInfo',
      },
    },
    {
      $unwind: {
        path: '$staffInfo',
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: 'store',
        as: 'userInfo',
      },
    },
    {
      $addFields: {
        userId: {
          $ifNull: [
            {
              $arrayElemAt: ['$userInfo._id', 0],
            },
            null,
          ],
        },
      },
    },
    {
      $project: {
        userInfo: 0,
      },
    },
    {
      $sort: {
        name: 1,
      },
    },
  ]);

  const result = await Promise.all(
    stores.map(async (store) => {
      const subscription = await getCurrentSubscription(store._id);

      let usage = null;

      if (subscription) {
        usage = await getUsage(subscription._id);
      }

      return {
        ...store,
        staff: store.staffInfo || null,
        subscription: subscription || null,
        usage,
      };
    })
  );

  return result;
};

export const getStoreFinancialYears = async (storeId) => {
  const financialYears = await Product.aggregate([
    {
      $match: {
        store: new mongoose.Types.ObjectId(storeId),
      },
    },

    {
      $unwind: '$financialYearStocks',
    },

    {
      $group: {
        _id: '$financialYearStocks.financialYear',
      },
    },

    {
      $project: {
        _id: 0,
        financialYear: '$_id',
      },
    },

    {
      $sort: {
        financialYear: -1,
      },
    },
  ]);

  return financialYears;
};
