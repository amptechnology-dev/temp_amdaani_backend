import mongoose from 'mongoose';

const docCounterSchema = new mongoose.Schema({
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
  key: { type: String, required: true }, // 'challan' | 'loadingSheet'
  seq: { type: Number, default: 0 },
});

docCounterSchema.index({ store: 1, key: 1 }, { unique: true });

export const DocCounter = mongoose.model('DocCounter', docCounterSchema);

export const nextSequence = async (store, key, session = null) => {
  const doc = await DocCounter.findOneAndUpdate(
    { store, key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) }
  );
  return doc.seq;
};