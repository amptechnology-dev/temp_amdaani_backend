import mongoose from 'mongoose';
import { Transaction } from '../models/transaction.model.js';

export const createTransaction = async (transactionData, session = null) => {
  const transaction = new Transaction(transactionData);
  return await transaction.save(session ? { session } : undefined);
};

export const getTransactionsByInvoice = async (invoiceId) => {
  return Transaction.find({ invoice: invoiceId }).sort({ createdAt: -1 });
};

export const updateTransactionStatus = async (transactionId, status) => {
  return Transaction.findByIdAndUpdate(transactionId, { status }, { new: true });
};

export const getTransactionsByStore = async (storeId, startDate, endDate) => {
  startDate = new Date(startDate);
  startDate.setHours(0, 0, 0, 0);
  endDate = new Date(endDate);
  endDate.setHours(23, 59, 59, 999);

  return Transaction.find({ store: storeId, createdAt: { $gte: startDate, $lte: endDate } })
    .populate('invoice', 'invoiceNumber')
    .sort({ createdAt: -1 });
};

export const cancelTransaction = async (transactionId) => {
  return Transaction.findByIdAndUpdate(transactionId, { status: 'cancelled' }, { new: true });
};

export const deleteTransaction = async (transactionId) => {
  return await Transaction.findByIdAndDelete(transactionId).populate('invoice', 'paymentStatus amountPaid amountDue');
};

export const cancelAllTransactionsForInvoice = async (invoiceId) => {
  return await Transaction.updateMany(
    { invoice: invoiceId, status: { $ne: 'cancelled' } },
    {
      $set: {
        status: 'cancelled',
        cancelReason: 'Invoice cancelled',
        cancelledAt: new Date(),
      },
    }
  );
};

export const getTransactionsByInvoiceID = async (invoiceId, linkedIds = []) => {
  const invoiceObjectId = new mongoose.Types.ObjectId(invoiceId);

  // Invoice document-er transactions array-te ja ache (id ba populated object, duto-i handle hobe)
  const validLinkedIds = (linkedIds || [])
    .map((t) => t?._id ?? t)
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const conditions = [{ invoice: invoiceObjectId }];
  if (validLinkedIds.length > 0) {
    conditions.push({ _id: { $in: validLinkedIds } });
  }

  return Transaction.find({ $or: conditions }).sort({ createdAt: -1 }).lean();
};

/**
 * Ekta invoice er payment gulo initial / due e bhag kore.
 * - initial = isInitial === true, ba (flag nai && prothom transaction) [purono data]
 * - due     = baki gulo
 */
export const splitInvoicePayments = async (invoiceId, session = null) => {
  const query = Transaction.find({ invoice: invoiceId }).sort({ createdAt: 1, _id: 1 }).lean();
  if (session) query.session(session);
  const all = await query;

  const initials = [];
  const dues = [];

  all.forEach((tx, idx) => {
    const isInitial = tx.isInitial === true || (tx.isInitial == null && idx === 0);
    (isInitial ? initials : dues).push(tx);
  });

  // Ekhon je initial payment active (completed) ache
  const activeInitial = [...initials].reverse().find((t) => t.status === 'completed') || null;

  // Active due payment gulo (jegulo thakle edit lock hobe)
  const activeDues = dues.filter((t) => t.status === 'completed' && Number(t.amount) > 0);
  const dueCollectedAmount =
    Math.round(activeDues.reduce((sum, t) => sum + Number(t.amount || 0), 0) * 100) / 100;

  return { initials, activeInitial, dues, activeDues, dueCollectedAmount };
};
