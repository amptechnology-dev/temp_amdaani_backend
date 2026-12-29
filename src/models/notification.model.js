import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    store: { type: mongoose.SchemaTypes.ObjectId, ref: "Store", required: true, index: true },
    title: String,
    body: String,
    readBy: [{ type: mongoose.SchemaTypes.ObjectId, ref: "User" }],
    deletedBy: [{ type: mongoose.SchemaTypes.ObjectId, ref: "User" }],
  },
  { timestamps: true }
);

export const Notification = mongoose.model("Notification", schema);