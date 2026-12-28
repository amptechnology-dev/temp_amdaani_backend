import { HsnCode } from '../models/hsncode.model.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';

export const createHsnCode = async (data) => {
  try {
    return await HsnCode.create(data);
  } catch (error) {
    throw handleDuplicateKeyError(error, HsnCode) || error;
  }
};

export const getHsnCodes = async (store) => {
  return HsnCode.find({ store });
};

export const getHsnCodeByCode = async (code) => {
  return HsnCode.findOne({ code });
};

export const updateHsnCodeById = async (id, store, { code, description, gstRate }) => {
  try {
    return await HsnCode.findOneAndUpdate(
      { _id: id, store },
      { code, description, gstRate },
      { new: true, runValidators: true }
    );
  } catch (error) {
    throw handleDuplicateKeyError(error, HsnCode) || error;
  }
};

export const deleteHsnCodeById = async (id) => {
  return HsnCode.findByIdAndDelete(id);
};
