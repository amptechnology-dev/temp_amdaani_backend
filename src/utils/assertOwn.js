import { isValidObjectId } from 'mongoose';
import { ApiError } from './responseHandler.js';

export const assertOwn = async (Model, id, store) => {
  const doc = isValidObjectId(id) && (await Model.findOne({ _id: id, store }).select('status').lean());
  if (!doc) throw new ApiError(404, 'Record not found');
  return doc;
};