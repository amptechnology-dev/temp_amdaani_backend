import { Router } from "express";
import expressAsyncHandler from "express-async-handler";
import mongoose from "mongoose";
import { authenticate } from "../middlewares/auth.middleware.js";
import { Notification } from "../models/notification.model.js";
import { ApiError, ApiResponse } from "../utils/responseHandler.js";

const router = Router();
router.use(authenticate);

const visible = (req) => ({ store: req.user.store, deletedBy: { $ne: req.user._id } });

const updateOne = async (req, field) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, "Invalid notification id");
  const doc = await Notification.findOneAndUpdate(
    { _id: req.params.id, ...visible(req) },
    { $addToSet: { [field]: req.user._id } }
  );
  if (!doc) throw new ApiError(404, "Notification not found");
};

router.get("/", expressAsyncHandler(async (req, res) => {
  const [list, unreadCount] = await Promise.all([
    Notification.find(visible(req)).sort({ createdAt: -1 }).limit(50).lean(),
    Notification.countDocuments({ ...visible(req), readBy: { $ne: req.user._id } }),
  ]);
  const items = list.map(({ _id, title, body, createdAt, readBy }) => ({
    _id, title, body, createdAt,
    read: readBy.some((id) => String(id) === String(req.user._id)),
  }));
  return new ApiResponse(200, { items, unreadCount }, "Notifications fetched").send(res);
}));

router.patch("/read-all", expressAsyncHandler(async (req, res) => {
  await Notification.updateMany(visible(req), { $addToSet: { readBy: req.user._id } });
  return new ApiResponse(200, null, "All marked as read").send(res);
}));

router.patch("/:id/read", expressAsyncHandler(async (req, res) => {
  await updateOne(req, "readBy");
  return new ApiResponse(200, null, "Marked as read").send(res);
}));

router.delete("/", expressAsyncHandler(async (req, res) => {
  await Notification.updateMany(visible(req), { $addToSet: { deletedBy: req.user._id } });
  return new ApiResponse(200, null, "All notifications deleted").send(res);
}));

router.delete("/:id", expressAsyncHandler(async (req, res) => {
  await updateOne(req, "deletedBy");
  return new ApiResponse(200, null, "Notification deleted").send(res);
}));

export default router;