import { ApiError } from './responseHandler.js';

// Frontend theke startDate / endDate timestamp (ms) ba ISO string ashe
export const parseTimestampRange = (query = {}) => {
  const toDate = (raw) => {
    if (raw === undefined || raw === null || raw === '') return null;
    const v = Array.isArray(raw) ? raw[0] : raw;
    const d = new Date(/^\d+$/.test(String(v)) ? Number(v) : v);
    if (isNaN(d.getTime())) throw new ApiError(400, 'Invalid date format.');
    return d;
  };
  return { startDate: toDate(query.startDate), endDate: toDate(query.endDate) };
};