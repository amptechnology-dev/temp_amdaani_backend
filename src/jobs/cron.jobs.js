import Baker from 'cronbake';
import { Subscription } from '../models/subscription.model';
import { sendExpiryNotifications } from '../services/expiryNotification.service.js';
import logger from '../config/logger';

const baker = Baker.create();

// Check subscriptions
baker.add({
  name: 'checkSubscriptions',
  cron: '@daily',
  callback: async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Expire old subscriptions
    const expired = await Subscription.updateMany(
      { endDate: { $lt: today }, status: 'active' },
      { $set: { status: 'expired' } }
    );

    // Activate upcoming subscriptions
    const activated = await Subscription.updateMany(
      { startDate: { $lte: today }, endDate: { $gte: today }, status: 'upcoming' },
      { $set: { status: 'active' } }
    );

    logger.info(`Subscription Checked: Expired ${expired.modifiedCount}, Activated ${activated.modifiedCount}`);
  },
  onError: (error) => {
    logger.error('Subscription Check Error:', error);
  },
});

baker.add({
  name: 'expiryNotifications',
  cron: '@hourly',
  callback: async () => {
    const hour = new Date(Date.now() + 5.5 * 60 * 60 * 1000).getUTCHours();
    if (hour < 10 || hour >= 20) return;
    await sendExpiryNotifications();
  },
  onError: (error) => logger.error('Expiry notification error:', error),
});

export default baker;
