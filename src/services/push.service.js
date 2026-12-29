import { messaging } from '../config/firebase.js';
import { Device } from '../models/device.model.js';
import {Notification} from '../models/notification.model.js'

export const sendPushNotification = async (storeId, title, body) => {
  const devices = await Device.find({ store: storeId, fid: { $exists: true } }).lean();
  const fids = devices.map((d) => d.fid);
  const result = { sent: 0, failed: 0 };
  const stale = [];

  // FCM allows 500 targets per call
  for (let i = 0; i < fids.length; i += 500) {
    const batch = fids.slice(i, i + 500);
    const response = await messaging.sendEachForMulticast({
      fids: batch,
      notification: { title, body },
    });

    result.sent += response.successCount;
    result.failed += response.failureCount;
    response.responses.forEach((r, index) => {
      if (r.error?.code === 'messaging/registration-token-not-registered') stale.push(batch[index]);
    });
  }

  if (stale.length) await Device.deleteMany({ fid: { $in: stale } });
  if (result.sent) await Notification.create({ store: storeId, title, body });
  return result;
};
