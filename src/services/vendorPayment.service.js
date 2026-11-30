import { VendorPayment } from '../models/vendorPayment.model.js';
import { ApiError } from '../utils/responseHandler.js';
import mongoose from 'mongoose';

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
 * Purchase edit korar somoy call hoy.
 * - Purono payment DELETE/CANCEL kora hobe na (history thakbe)
 * - Shudhu extra paid amount (delta) er notun payment banabe
 * - Paid amount komano jabe na, komate hole "Reverse Payment" (reason soho) use korte hobe
 */
export const updateVendorPayment = async (data, session = null) => {
  const { store, purchase, amount, paymentMethod, note, userId } = data;
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  // Ekhon porjonto active (completed) payment er total
  const activePayments = await VendorPayment.find({ purchase, status: 'completed' })
    .select('amount')
    .session(session)
    .lean();

  const existingPaid = round2(activePayments.reduce((sum, p) => sum + Number(p.amount || 0), 0));
  const requestedPaid = round2(amount || 0);

  if (requestedPaid < existingPaid) {
    throw new ApiError(400, 'Paid amount cannot be reduced while editing a purchase.', [
      {
        source: 'body',
        field: 'amountPaid',
        message: `₹${existingPaid} already paid. To correct a payment, use "Reverse Payment" in All Transactions.`,
      },
    ]);
  }

  const extraPayment = round2(requestedPaid - existingPaid);

  if (extraPayment > 0) {
    const payment = new VendorPayment({
      store,
      purchase,
      userId,
      amount: extraPayment,
      paymentMethod,
      note: note || 'Payment added while editing purchase',
      status: 'completed',
      paymentDate: new Date(),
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