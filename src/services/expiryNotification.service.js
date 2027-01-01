import { Subscription } from '../models/subscription.model.js';
import { NotificationSetting } from '../models/notificationSetting.model.js';
import { NotificationLog } from '../models/notificationLog.model.js';
import { sendPushNotification } from './push.service.js';
import logger from '../config/logger.js';
import { Plan } from "../models/plan.model.js";

const DAY = 24 * 60 * 60 * 1000;
const IST = 5.5 * 60 * 60 * 1000;

const dayRange = (offset) => {
  const today = Math.floor((Date.now() + IST) / DAY) * DAY - IST;
  const start = today + offset * DAY;
  return { $gte: new Date(start), $lt: new Date(start + DAY) };
};

export const buildMessage = (setting, plan, days) => {
  const key = days > 0 ? 'before' : days === 0 ? 'today' : 'after';
  return setting.messages[key].replaceAll('{plan}', plan).replaceAll('{days}', Math.abs(days));
};

export const getPlanConfig = (plan, setting) => {
  const reminder = plan?.reminder;
  if (reminder?.mode === "off") return null;
  return reminder?.mode === "custom" ? reminder : setting;
};

export const sendExpiryNotifications = async ({ force = false } = {}) => {
  const setting = await NotificationSetting.findOne({ type: "subscription_expiry", enabled: true });
  if (!setting) return { sent: 0 };

  const customPlans = await Plan.find({ "reminder.mode": "custom" }).select("reminder").lean();
  const allDays = new Set([...setting.daysBefore, ...customPlans.flatMap((p) => p.reminder.daysBefore)]);
  const hour = new Date(Date.now() + IST).getUTCHours();
  let sent = 0;

  for (const days of allDays) {
    const subs = await Subscription.find({ endDate: dayRange(days), status: { $in: ["active", "expired"] } })
      .populate("plan", "reminder")
      .lean();

    for (const sub of subs) {
      const config = getPlanConfig(sub.plan, setting);
      if (!config || !config.daysBefore.includes(days)) continue;
      if (!force && (hour < config.startHour || hour >= config.endHour)) continue;

      const renewed = await Subscription.exists({
        store: sub.store,
        status: { $in: ["active", "upcoming"] },
        endDate: { $gt: sub.endDate },
      });
      if (renewed) continue;

      let log;
      try {
        log = await NotificationLog.create({ subscription: sub._id, endDate: sub.endDate, daysBefore: days });
      } catch (err) {
        if (err.code === 11000) continue;
        throw err;
      }

      try {
        const result = await sendPushNotification(sub.store, config.title, buildMessage(config, sub.planName, days));
        if (result.sent) sent += 1;
        else await log.deleteOne();
      } catch (err) {
        await log.deleteOne();
        logger.error({ subscriptionId: String(sub._id), msg: err.message }, "expiry notification failed");
      }
    }
  }

  return { sent };
};


