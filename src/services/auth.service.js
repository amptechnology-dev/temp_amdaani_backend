import { createUser, checkUserExists, getUserByPhone } from './user.services.js';
import { createStore } from './store.services.js';
import {
  generateAuthTokens,
  generateRegistrationToken,
  generateSuperAdminToken,
  verifyToken,
} from './token.service.js';
import mongoose from 'mongoose';
import { ApiError } from '../utils/responseHandler.js';
import crypto from 'crypto';
import redis from '../config/redis.js';
import { Token } from '../models/token.model.js';
import tokenTypes from '../config/tokens.js';
import { getUserById } from './user.services.js';
import logger from '../config/logger.js';
import { compressAndUpload, deleteFileFromR2 } from '../services/image.service.js';
import config from '../config/config.js';
import axios from 'axios';
import { roles } from '../config/roles.js';
import { Role } from '../models/role.model.js';
import { User } from '../models/user.model.js';
import { UserSession } from '../models/userSession.model.js';
import { generateAmdaaniId } from '../utils/generateAmdaaniId.js';
import { generateReferralCode } from '../utils/generateReferralCode.js';
import { validateReferralCode } from './referral.service.js';
import { Store } from '../models/store.model.js';
import { Referral } from '../models/referral.model.js';
import { saveLoginActivity } from './loginActivity.service.js';
import { createUserSession } from './userSession.service.js';
import { UserTracking } from '../models/userTracking.model.js';
import { UserStore } from '../models/UserStore.model.js';
import { Staff } from '../models/staff.model.js';
import jwt from 'jsonwebtoken';
import { sendOtpEmail, maskEmail } from '../utils/otpEmail.js';

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();
const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex');
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// SMS pathay. Je kono karone fail hole (network, timeout, non-success) false return kore, throw kore na.
const trySendSms = async (phone, otp) => {
  try {
    const message = `${otp} is your OTP to login into AMDANI. Please do not share this OTP with anyone.- AMPTECH`;

    const params = {
      username: 'MTECHTRANS',
      apikey: '38892-B2424',
      apirequest: 'Text',
      sender: 'AMPTCH',
      mobile: phone,
      message,
      route: 'TRANS',
      TemplateID: '1407172715834228636',
      format: 'JSON',
    };

    const smsResponse = await axios.get('http://text.mboxsolution.com/sms-panel/api/http/index.php', {
      params,
      timeout: 4000,
    });

    if (smsResponse.data?.status !== 'success') {
      console.error('Failed to send SMS:', smsResponse.data);
      return false;
    }
    return true;
  } catch (err) {
    console.error('SMS gateway error:', err.message);
    return false;
  }
};

/**
 * @returns {{channel: 'sms'|'email'|'email_required', maskedEmail?: string}}
 */
export const sendOtp = async (phone, email) => {
  if (!phone) {
    throw new ApiError(400, 'Phone number is required', [
      { source: 'body', field: 'phone', message: 'Phone is required' },
    ]);
  }

  const user = await User.findOne({ phone });
  if (user && !user.isActive) {
    throw new ApiError(403, 'You are not an active user', [
      { source: 'body', field: 'user', message: 'Your account is not active. OTP cannot be sent.' },
    ]);
  }

  if (phone === '9999999999') {
    return { channel: 'sms' };
  }

  const smsFailedKey = `otpSmsFailed:${phone}`;

  // ── NEW USER + email diyeche: shudhu tokhon-i allow jodi ager SMS sotti fail hoye thake ──
  if (!user && email) {
    const cleanEmail = String(email).trim().toLowerCase();

    if (!EMAIL_REGEX.test(cleanEmail)) {
      throw new ApiError(400, 'Enter a valid email address', [
        { source: 'body', field: 'email', message: 'Invalid email' },
      ]);
    }

    const smsFailed = await redis.get(smsFailedKey);
    if (!smsFailed) {
      throw new ApiError(400, 'Email verification is not available. Please request OTP on your mobile number.');
    }

    const otp = generateOtp();
    await redis.set(`otp:${phone}`, hashOtp(otp), 'EX', 60 * 5);

    try {
      await sendOtpEmail(cleanEmail, otp);
    } catch (err) {
      console.error('OTP email failed:', err.message);
      await redis.del(`otp:${phone}`);
      throw new ApiError(500, 'Failed to send OTP email. Please try again.');
    }

    return { channel: 'email', maskedEmail: maskEmail(cleanEmail) };
  }

  // ── Normal flow: age SMS ──
  const otp = generateOtp();
  await redis.set(`otp:${phone}`, hashOtp(otp), 'EX', 60 * 5);

  const smsOk = await trySendSms(phone, otp);
  if (smsOk) {
    return { channel: 'sms' };
  }

  // ── SMS fail → fallback ──

  // EXISTING USER: DB er registered email e pathao
  if (user) {
    if (!user.email) {
      await redis.del(`otp:${phone}`);
      throw new ApiError(500, 'Failed to send SMS and no registered email found for this account.');
    }

    try {
      await sendOtpEmail(user.email, otp);
    } catch (err) {
      console.error('OTP email failed:', err.message);
      await redis.del(`otp:${phone}`);
      throw new ApiError(500, 'Failed to send OTP. Please try again later.');
    }

    return { channel: 'email', maskedEmail: maskEmail(user.email) };
  }

  // NEW USER: email lagbe. SMS OTP bad, flag set (10 min)
  await redis.del(`otp:${phone}`);
  await redis.set(smsFailedKey, '1', 'EX', 60 * 10);
  return { channel: 'email_required' };
};

export const verifyOtp = async (phone, otp, req) => {
  const storedHash = await redis.get(`otp:${phone}`);

  if (!storedHash) {
    throw new ApiError(400, 'OTP expired or not found', [
      { source: 'body', field: 'otp', message: 'OTP not found or expired' },
    ]);
  }

  const incomingHash = crypto.createHash('sha256').update(String(otp)).digest('hex');

  if (incomingHash !== storedHash) {
    throw new ApiError(400, 'Invalid OTP!', [{ source: 'body', field: 'otp', message: 'Incorrect OTP' }]);
  }

  await UserTracking.findOneAndUpdate(
    { contactNo: phone },
    { contactNo: phone, otpVerified: true, otpVerifiedAt: new Date(), currentStage: 'otp_verified' },
    { upsert: true, new: true }
  );

  const user = await User.findOne({ phone });

  if (!user) {
    const tempToken = await generateRegistrationToken(phone);
    await redis.del(`otp:${phone}`);
    await redis.del(`otpSmsFailed:${phone}`);
    return { status: 'new_user', tempToken };
  }

  const memberships = await UserStore.find({ user: user._id, isActive: true })
    .populate('store', 'name logoUrl isActive')
    .populate('role', 'name');

  const activeMemberships = memberships.filter((m) => m.store?.isActive);

  // কোনো membership নাই (edge case — data inconsistency বা owner removed হয়ে গেছে)
  if (activeMemberships.length === 0) {
    throw new ApiError(403, 'No active store membership found for this account');
  }

  await redis.del(`otp:${phone}`);

  // একটাই store — সরাসরি login করিয়ে দাও, extra click লাগবে না
  if (activeMemberships.length === 1) {
    const membership = activeMemberships[0];
    return await loginToStore(user, membership, req);
  }

  // একাধিক store — selection ধাপ
  const storeSelectionToken = jwt.sign({ sub: user._id, purpose: 'store-selection' }, config.jwt.secret, {
    expiresIn: '5m',
  });

  return {
    status: 'select_store',
    storeSelectionToken,
    stores: activeMemberships.map((m) => ({
      storeId: m.store._id,
      name: m.store.name,
      logoUrl: m.store.logoUrl,
      role: m.role?.name,
    })),
  };
};

export const verifySuperAdminLogin = async (otp, req) => {
  const role = await Role.findOne({
    name: roles.SUPERADMIN,
  });

  if (!role) {
    throw new ApiError(400, 'Super Admin role not found');
  }

  const user = await User.findOne({
    role: role._id,
  });

  if (!user) {
    throw new ApiError(400, 'Super Admin user not found');
  }

  const phone = user.phone;

  // Get OTP from Redis
  const storedHash = await redis.get(`otp:${phone}`);

  if (!storedHash) {
    throw new ApiError(400, 'OTP expired or not found', [
      {
        source: 'body',
        field: 'otp',
        message: 'OTP not found or expired',
      },
    ]);
  }

  // Hash incoming OTP
  const incomingHash = crypto.createHash('sha256').update(String(otp)).digest('hex');

  // Compare OTP
  if (incomingHash !== storedHash) {
    throw new ApiError(400, 'Invalid OTP!', [
      {
        source: 'body',
        field: 'otp',
        message: 'Incorrect OTP',
      },
    ]);
  }

  const token = await generateSuperAdminToken(user._id, role._id, role.name);

  console.log('SUPER ADMIN TOKEN:', token);

  // Save login activity
  const loginInfo = await saveLoginActivity(user._id, req);

  // Extract token properly
  const accessToken = typeof token === 'string' ? token : token?.accessToken;

  // Validate token
  if (!accessToken) {
    throw new ApiError(500, 'Token generation failed');
  }

  // Save session
  await createUserSession({
    userId: user._id,

    accessToken,

    // super admin refresh token নাই
    refreshToken: 'super-admin',

    device: loginInfo?.device || 'Unknown',

    browser: loginInfo?.browser || 'Unknown',

    os: loginInfo?.os || 'Unknown',

    ipAddress: loginInfo?.ipAddress || 'Unknown',
  });

  // Delete OTP after success
  await redis.del(`otp:${phone}`);

  return {
    token,
  };
};

export const registerUserWithStore = async (storeData, userData, files, req) => {
  const uploadedKeys = [];

  try {
    let referredBy = null;
    let referrerStore = null;

    if (storeData.usedReferralCode) {
      referrerStore = await Store.findOne({
        referralCode: storeData.usedReferralCode,
      });

      if (!referrerStore) {
        throw new ApiError(400, 'Invalid referral code', [
          {
            source: 'body',
            field: 'storeData.usedReferralCode',
            message: 'Invalid referral code',
          },
        ]);
      }

      referredBy = referrerStore._id;
    }

    const newReferralCode = await generateReferralCode(Store);

    storeData.referralCode = newReferralCode;

    storeData.referredBy = referredBy;

    if (files?.logo) {
      const logoKey = await compressAndUpload(files.logo[0]?.buffer, {
        isPublic: true,
        height: 500,
        width: 500,
      });

      storeData.logoUrl = `${config.r2.publicEndpoint}/${logoKey}`;

      uploadedKeys.push(logoKey);
    }

    if (files?.signature) {
      const signatureKey = await compressAndUpload(files.signature[0]?.buffer, {
        isPublic: true,
        height: 200,
        width: 600,
      });

      storeData.signatureUrl = `${config.r2.publicEndpoint}/${signatureKey}`;

      uploadedKeys.push(signatureKey);
    }

    if (await checkUserExists(userData.phone)) {
      throw new ApiError(400, 'User already exists', [
        {
          source: 'body',
          field: 'userData.phone',
          message: 'User already exists',
        },
      ]);
    }

    const ownerRole = await Role.findOne({ name: roles.OWNER });
    if (!ownerRole) {
      throw new ApiError(500, 'Owner role not found');
    }

    const store = await createStore(storeData);

    if (referrerStore) {
      await Referral.create({ referrerStore: referrerStore._id, referredStore: store._id });
    }

    const amdaaniId = await generateAmdaaniId();

    // এখন createUser এ আর store/role পাস করার দরকার নাই (User model এ ওই field নাই)
    const user = await createUser({
      ...userData,
      amdaaniId,
    });

    // নতুন — UserStore membership তৈরি করো
    await UserStore.create({
      user: user._id,
      store: store._id,
      role: ownerRole._id,
      isDefault: true,
      isActive: true,
    });

    await UserTracking.findOneAndUpdate(
      { contactNo: userData.phone },
      {
        contactNo: userData.phone,
        userId: user._id,
        storeId: store._id,
        registered: true,
        registeredAt: new Date(),
        currentStage: 'registered',
      },
      { upsert: true, new: true }
    );

    const tokens = await generateAuthTokens(user, store._id, ownerRole._id, ownerRole.name);

    const loginInfo = await saveLoginActivity(user._id, req);

    const accessToken = tokens?.accessToken;
    const refreshToken = tokens?.refreshToken;

    if (!accessToken || !refreshToken) {
      throw new ApiError(500, 'Token generation failed');
    }

    await createUserSession({
      userId: user._id,
      accessToken,
      refreshToken,
      device: loginInfo?.device || 'Unknown',
      browser: loginInfo?.browser || 'Unknown',
      os: loginInfo?.os || 'Unknown',
      ipAddress: loginInfo?.ipAddress || 'Unknown',
    });

    return { user, store, tokens };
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

/**
 * Logout
 * @param {string} refreshToken
 * @returns {Promise}
 */
export const logout = async (refreshToken) => {
  const refreshTokenDoc = await Token.findOne({
    token: refreshToken,
    type: tokenTypes.REFRESH,
    blacklisted: false,
  });
  if (!refreshTokenDoc) {
    throw new ApiError(404, 'Not found', [
      { source: 'body', field: 'refreshToken', message: 'Refresh token not found' },
    ]);
  }
  await Token.findByIdAndDelete(refreshTokenDoc._id);
};

/**
 * Refresh authentication tokens
 * @param {string} refreshToken - The refresh token
 * @returns {Promise<{ accessToken: string; refreshToken: string }>} - Object containing the new access and refresh tokens
 */
export const refreshAuth = async (refreshToken) => {
  try {
    const refreshTokenDoc = await verifyToken(refreshToken, tokenTypes.REFRESH);

    // পুরনো refresh token এর payload থেকে store/role বের করো
    const decoded = jwt.verify(refreshToken, config.jwt.secret);

    const user = await User.findById(refreshTokenDoc.user);
    if (!user) {
      throw new ApiError(401, 'Invalid token');
    }

    const tokens = await generateAuthTokens(user, decoded.store, decoded.role, decoded.roleName);

    await UserSession.findOneAndUpdate(
      { refreshToken, isActive: true },
      {
        $set: {
          accessToken: tokens?.accessToken,
          refreshToken: tokens?.refreshToken,
          lastSeenAt: new Date(),
        },
      },
      { new: true }
    );

    await refreshTokenDoc.deleteOne();
    return tokens;
  } catch (error) {
    console.error('Error refreshing auth:', error);
    throw new ApiError(401, 'Token refresh failed! Please login again.');
  }
};

export const assignAgentCodeToStore = async (storeId, agentCode) => {
  if (!agentCode) {
    throw new ApiError(400, 'Agent code is required');
  }

  // Find staff by agent code (optional)
  const staff = await Staff.findOne({
    agentCode: agentCode.trim(),
    isActive: true,
  });

  // Update store
  const updatedStore = await Store.findByIdAndUpdate(
    storeId,
    {
      $set: {
        agentCode: agentCode.trim(),
        registeredBy: staff ? staff._id : null,
      },
    },
    {
      new: true,
      runValidators: true,
    }
  );

  if (!updatedStore) {
    throw new ApiError(404, 'Store not found');
  }

  return updatedStore;
};

const loginToStore = async (user, membership, req) => {
  const tokens = await generateAuthTokens(user, membership.store._id, membership.role._id, membership.role.name);

  const loginInfo = await saveLoginActivity(user._id, req);

  const accessToken = tokens?.accessToken;
  const refreshToken = tokens?.refreshToken;

  if (!accessToken || !refreshToken) {
    throw new ApiError(500, 'Token generation failed');
  }

  await createUserSession({
    userId: user._id,
    accessToken,
    refreshToken,
    device: loginInfo?.device || 'Unknown',
    browser: loginInfo?.browser || 'Unknown',
    os: loginInfo?.os || 'Unknown',
    ipAddress: loginInfo?.ipAddress || 'Unknown',
  });

  return {
    status: 'logged_in',
    user,
    store: membership.store,
    role: membership.role,
    tokens,
  };
};

export const selectStoreAndLogin = async (storeSelectionToken, storeId, req) => {
  let decoded;
  try {
    decoded = jwt.verify(storeSelectionToken, config.jwt.secret);
  } catch (err) {
    logger.error({ name: err.name, message: err.message }, 'Store selection token verify failed');

    if (err.name === 'TokenExpiredError') {
      throw new ApiError(401, 'Store selection session expired. Please login again.');
    }
    throw new ApiError(401, 'Invalid store selection token');
  }

  if (decoded.purpose !== 'store-selection') {
    throw new ApiError(400, 'Invalid token');
  }

  if (!mongoose.Types.ObjectId.isValid(storeId)) {
    throw new ApiError(400, 'Invalid storeId');
  }

  const membership = await UserStore.findOne({
    user: decoded.sub,
    store: storeId,
    isActive: true,
  })
    .populate('store', 'name logoUrl isActive')
    .populate('role', 'name');

  if (!membership || !membership.store?.isActive) {
    throw new ApiError(403, 'You do not have access to this store');
  }

  const user = await User.findById(decoded.sub);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  return await loginToStore(user, membership, req);
};

export const switchStore = async (userId, storeId, req) => {
  const membership = await UserStore.findOne({
    user: userId,
    store: storeId,
    isActive: true,
  })
    .populate('store', 'name logoUrl isActive')
    .populate('role', 'name');

  if (!membership || !membership.store?.isActive) {
    throw new ApiError(403, 'You do not have access to this store');
  }

  const user = await User.findById(userId);
  return await loginToStore(user, membership, req);
};

export const createAdditionalStore = async (userId, storeData, files) => {
  const uploadedKeys = [];

  try {
    const user = await User.findById(userId);
    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    const contactNo = String(storeData.contactNo || '').trim();
    const alternativeContactNo = String(storeData.alternativeContactNo || '').trim();

    if (alternativeContactNo) {
      if (!/^[6-9]\d{9}$/.test(alternativeContactNo)) {
        throw new ApiError(400, 'Alternative number must be a valid 10-digit number', [
          {
            source: 'body',
            field: 'alternativeContactNo',
            message: 'Alternative number must be a valid 10-digit number',
          },
        ]);
      }
      if (alternativeContactNo === contactNo) {
        throw new ApiError(400, 'Alternative number cannot be same as phone number', [
          {
            source: 'body',
            field: 'alternativeContactNo',
            message: 'Alternative number cannot be same as phone number',
          },
        ]);
      }
      storeData.alternativeContactNo = alternativeContactNo;
    }

    let referredBy = null;
    let referrerStore = null;

    if (storeData.usedReferralCode) {
      referrerStore = await Store.findOne({ referralCode: storeData.usedReferralCode });
      if (!referrerStore) {
        throw new ApiError(400, 'Invalid referral code', [
          { source: 'body', field: 'usedReferralCode', message: 'Invalid referral code' },
        ]);
      }
      referredBy = referrerStore._id;
    }

    const newReferralCode = await generateReferralCode(Store);
    storeData.referralCode = newReferralCode;
    storeData.referredBy = referredBy;

    if (files?.logo) {
      const logoKey = await compressAndUpload(files.logo[0]?.buffer, { isPublic: true, height: 500, width: 500 });
      storeData.logoUrl = `${config.r2.publicEndpoint}/${logoKey}`;
      uploadedKeys.push(logoKey);
    }

    if (files?.signature) {
      const signatureKey = await compressAndUpload(files.signature[0]?.buffer, {
        isPublic: true,
        height: 200,
        width: 600,
      });
      storeData.signatureUrl = `${config.r2.publicEndpoint}/${signatureKey}`;
      uploadedKeys.push(signatureKey);
    }

    const ownerRole = await Role.findOne({ name: roles.OWNER });
    if (!ownerRole) {
      throw new ApiError(500, 'Owner role not found');
    }

    const store = await createStore(storeData);

    if (referrerStore) {
      await Referral.create({ referrerStore: referrerStore._id, referredStore: store._id });
    }

    // এই user এর কি আগে থেকে কোনো store আছে? থাকলে এটা default হবে না
    const existingMembershipCount = await UserStore.countDocuments({ user: userId, isActive: true });

    const membership = await UserStore.create({
      user: userId,
      store: store._id,
      role: ownerRole._id,
      isDefault: existingMembershipCount === 0, // প্রথম store হলে default, নাহলে না
      isActive: true,
    });

    return { store, membership };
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

export const getStoresByStoreSelectionToken = async (storeSelectionToken) => {
  let decoded;
  try {
    decoded = jwt.verify(storeSelectionToken, config.jwt.secret);
  } catch (err) {
    throw new ApiError(401, 'Store selection token expired or invalid');
  }

  if (decoded.purpose !== 'store-selection') {
    throw new ApiError(400, 'Invalid token');
  }

  const user = await User.findById(decoded.sub);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const memberships = await UserStore.find({
    user: decoded.sub,
    isActive: true,
  })
    .populate('store', 'name logoUrl isActive type')
    .populate('role', 'name')
    .sort({ isDefault: -1, createdAt: 1 });

  const activeStores = memberships.filter((m) => m.store?.isActive);

  if (activeStores.length === 0) {
    throw new ApiError(403, 'No active store membership found for this account');
  }

  return activeStores.map((m) => ({
    storeId: m.store._id,
    name: m.store.name,
    logoUrl: m.store.logoUrl,
    type: m.store.type,
    role: m.role?.name,
    isDefault: m.isDefault,
    membershipId: m._id,
  }));
};
