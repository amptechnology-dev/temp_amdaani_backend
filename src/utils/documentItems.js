import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { ApiError } from './responseHandler.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const buildDocumentData = async (data, store) => {
  const customer = await Customer.findOne({ _id: data.customer, store, isActive: true }).lean();
  if (!customer) throw new ApiError(404, 'Customer not found');

  const items = [];
  for (const item of data.items) {
    const p = await Product.findOne({ _id: item.product, store }).lean();
    if (!p) throw new ApiError(404, 'Product not found');

    const gstRate = Number(p.gstRate || 0);
    const net = item.sellingPrice * item.quantity;

    items.push({
      product: p._id,
      name: p.name,
      hsn: p.hsn,
      unit: p.unit,
      gstRate,
      isTaxInclusive: p.isTaxInclusive,
      productPrice: Number(p.sellingPrice || 0),
      sellingPrice: item.sellingPrice,
      quantity: item.quantity,
      total: round2(p.isTaxInclusive ? net : net * (1 + gstRate / 100)),
    });
  }

  return {
    customer: customer._id,
    customerName: customer.name,
    customerMobile: customer.mobile,
    customerAddress: customer.address,
    deliveryAddress: String(data.deliveryAddress || '').trim(),
    customerGstNumber: customer.gstNumber,
    validTill: data.validTill || null,
    items,
    grandTotal: Math.round(items.reduce((s, i) => s + i.total, 0)),
  };
};