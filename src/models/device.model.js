import mongoose from "mongoose";

const DeviceSchema = new mongoose.Schema(
  {
    store: { type: mongoose.SchemaTypes.ObjectId, ref: "Store", required: true, index: true },
    user: { type: mongoose.SchemaTypes.ObjectId, ref: "User", required: true },
    fid: { type: String, unique: true, sparse: true },
  },
  { timestamps: true }
);

export const Device = mongoose.model("Device", DeviceSchema);