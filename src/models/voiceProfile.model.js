import mongoose from 'mongoose';

const sampleSchema = new mongoose.Schema(
  {
    data: { type: Buffer, required: true },
    mimeType: { type: String, required: true },
    seconds: { type: Number, default: 0 },
  },
  { _id: false }
);

const voiceProfileSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    samples: { type: [sampleSchema], default: [] },
    enrolledAt: Date,
    lastVerifiedAt: Date,
  },
  { timestamps: true }
);

export const VoiceProfile = mongoose.model('VoiceProfile', voiceProfileSchema);