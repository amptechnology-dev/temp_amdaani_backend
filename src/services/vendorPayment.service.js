import mongoose from 'mongoose';
import { VendorPayment } from '../models/vendorPayment.model.js';
import { ApiError } from '../utils/responseHandler.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const createVendorPayment = async (paymentData, session = null) => {
  const payment = new VendorPayment(paymentData);
  return await payment.save(session ? { session } : undefined);
};

export const getVendorPaymentsByPurchase = async (purchaseId) => {
  return VendorPayment.find({ purchase: purchaseId }).sort({ paymentDate: -1 });
};

export const updateVendorPaymentStatus = async (paymentId, status) => {
  return VendorPayment.findByIdAndUpdate(paymentId, { status }, { new: true });
};

export const getVendorPaymentsByStore = async (storeId, startDate, endDate) => {
  const filter = {
    store: storeId,
  };

  // Date filter only if dates exist
  if (startDate && endDate) {
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);

    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);

    filter.paymentDate = {
      $gte: start,
      $lte: end,
    };
  }

  return VendorPayment.find(filter).populate('purchase', 'invoiceNumber vendorName vendorMobile').sort({
    paymentDate: -1,
  });
};

export const cancelVendorPayment = async (paymentId) => {
  return VendorPayment.findByIdAndUpdate(paymentId, { status: 'cancelled' }, { new: true });
};

export const deleteVendorPayment = async (paymentId) => {
  return await VendorPayment.findByIdAndDelete(paymentId).populate('purchase', 'totalAmount amountPaid amountDue');
};

// Purchase cancel hole sob active payment cancel hobe (already reversed gulor reason overwrite hobe na)
export const cancelAllPaymentsForPurchase = async (purchaseId, session = null, reason = 'Purchase cancelled') => {
  return await VendorPayment.updateMany(
    { purchase: purchaseId, status: { $ne: 'cancelled' } },
    { $set: { status: 'cancelled', cancelReason: reason, cancelledAt: new Date() } },
    session ? { session } : undefined
  );
};

/**
 * Ekta purchase er payment gulo initial / due e bhag kore.
 * - initial = isInitial === true, ba (flag nai && prothom payment) [purono data]
 */
export const splitPurchasePayments = async (purchaseId, session = null) => {
  const query = VendorPayment.find({ purchase: purchaseId }).sort({ createdAt: 1, _id: 1 }).lean();
  if (session) query.session(session);
  const all = await query;

  const initials = [];
  const dues = [];

  all.forEach((pay, idx) => {
    const isInitial = pay.isInitial === true || (pay.isInitial == null && idx === 0);
    (isInitial ? initials : dues).push(pay);
  });

  const activeInitial = [...initials].reverse().find((p) => p.status === 'completed') || null;
  const activeDues = dues.filter((p) => p.status === 'completed' && Number(p.amount) > 0);
  const dueCollectedAmount = round2(activeDues.reduce((sum, p) => sum + Number(p.amount || 0), 0));

  return { initials, activeInitial, dues, activeDues, dueCollectedAmount };
};

// Due payment kora thakle edit block
export const assertPurchaseEditable = async (purchaseId, session = null) => {
  const { activeDues, dueCollectedAmount } = await splitPurchasePayments(purchaseId, session);

  if (activeDues.length > 0) {
    throw new ApiError(400, 'This purchase cannot be edited because a due payment has already been made.', [
      {
        source: 'params',
        field: 'id',
        message: `₹${dueCollectedAmount} due payment already paid. Cancel those due payments first to edit this purchase.`,
      },
    ]);
  }
};

/**
 * Purchase edit korar somoy call hoy.
 * Initial payment IN-PLACE update hoy (500 -> 600 hole oi payment ta 600 hoye jay, 0 hole 0).
 * (assertPurchaseEditable ager e call kora thake, tai ekhane due payment nai)
 */
export const updateVendorPayment = async (data, session = null) => {
  const { store, purchase, amount, paymentMethod, note, userId } = data;
  const requestedPaid = round2(amount || 0);

  const { initials, activeInitial } = await splitPurchasePayments(purchase, session);

  if (activeInitial) {
    const $set = { amount: requestedPaid, isInitial: true };
    if (paymentMethod) $set.paymentMethod = paymentMethod;
    if (note !== undefined) $set.note = note || '';

    await VendorPayment.updateOne({ _id: activeInitial._id }, { $set }, session ? { session } : undefined);
    return;
  }

  // initial payment cancel/reverse hoye gechilo ba chhilo na
  if (requestedPaid > 0 || initials.length === 0) {
    const payment = new VendorPayment({
      store,
      purchase,
      userId,
      amount: requestedPaid,
      paymentMethod: paymentMethod || undefined,
      note: note || '',
      status: 'completed',
      paymentDate: new Date(),
      isInitial: true,
    });
    await payment.save(session ? { session } : undefined);
  }
};

export const getVendorPaymentsByPurchaseID = async (purchaseId, linkedIds = []) => {
  const purchaseObjectId = new mongoose.Types.ObjectId(purchaseId);

  const validLinkedIds = (linkedIds || [])
    .map((t) => t?._id ?? t)
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const conditions = [{ purchase: purchaseObjectId }];
  if (validLinkedIds.length > 0) {
    conditions.push({ _id: { $in: validLinkedIds } });
  }

  return VendorPayment.find({ $or: conditions }).sort({ createdAt: -1 }).lean();
};