import { UserTracking } from '../models/userTracking.model.js';
import '../models/user.model.js'; // populate-er jonno model register korte hobe
import '../models/store.model.js';

const getTodayRange = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date();
  end.setHours(23, 59, 59, 999);

  return { start, end };
};

// UserTracking doc -> frontend-er jonno user + store shape
const mapTrackedUser = (item) => {
  const user = item.userId || {};
  const store = item.storeId || null;

  return {
    _id: user._id || null,
    name: user.name || '',
    phone: user.phone || item.contactNo,
    email: user.email || '',
    amdaaniId: user.amdaaniId || '',
    isActive: user.isActive,
    createdAt: user.createdAt || item.createdAt,
    store,
    registeredAt: item.registeredAt,
    planPurchased: item.planPurchased,
    planPurchasedAt: item.planPurchasedAt,
    currentStage: item.currentStage,
  };
};

export const getUserTrackingDashboard = async () => {
  const { start, end } = getTodayRange();

  const userPopulate = {
    path: 'userId',
    select: 'name phone email amdaaniId isActive createdAt',
  };
  const storePopulate = { path: 'storeId' };

  const [
    verifiedNotRegistered,
    todayVerifiedNotRegisteredCount,
    registeredNoPlan,
    todayRegisteredNoPlanCount,
    registeredWithPlan,
    todayRegisteredWithPlanCount,
  ] = await Promise.all([
    // 1. VERIFIED BUT NOT REGISTERED
    UserTracking.find({ otpVerified: true, registered: false })
      .select('contactNo otpVerifiedAt createdAt')
      .sort({ createdAt: -1 })
      .lean(),

    UserTracking.countDocuments({
      otpVerified: true,
      registered: false,
      otpVerifiedAt: { $gte: start, $lte: end },
    }),

    // 2. REGISTERED BUT NO PLAN
    UserTracking.find({
      registered: true,
      planPurchased: false,
      userId: { $ne: null },
    })
      .populate(userPopulate)
      .populate(storePopulate)
      .sort({ registeredAt: -1 })
      .lean(),

    UserTracking.countDocuments({
      registered: true,
      planPurchased: false,
      registeredAt: { $gte: start, $lte: end },
    }),

    // 3. REGISTERED + PLAN PURCHASED
    UserTracking.find({
      registered: true,
      planPurchased: true,
      userId: { $ne: null },
    })
      .populate(userPopulate)
      .populate(storePopulate)
      .sort({ planPurchasedAt: -1 })
      .lean(),

    UserTracking.countDocuments({
      registered: true,
      planPurchased: true,
      planPurchasedAt: { $gte: start, $lte: end },
    }),
  ]);

  return {
    verifiedNotRegistered: {
      count: verifiedNotRegistered.length,
      todayCount: todayVerifiedNotRegisteredCount,
      data: verifiedNotRegistered.map((item) => ({
        phone: item.contactNo,
        otpVerifiedAt: item.otpVerifiedAt,
      })),
    },

    registeredNoPlan: {
      count: registeredNoPlan.length,
      todayCount: todayRegisteredNoPlanCount,
      data: registeredNoPlan.map(mapTrackedUser),
    },

    registeredWithPlan: {
      count: registeredWithPlan.length,
      todayCount: todayRegisteredWithPlanCount,
      data: registeredWithPlan.map(mapTrackedUser),
    },
  };
};