import mongoose from 'mongoose';

const NotificationSettingSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['subscription_expiry'],
  },

  daysBefore: {
    type: [Number],
    default: [2, 0, -1],
  },

  enabled: {
    type: Boolean,
    default: true,
  },
  startHour: { type: Number, default: 10, min: 0, max: 23 },
  endHour: { type: Number, default: 20, min: 1, max: 24 },
  title: { type: String, default: 'Subscription reminder', trim: true },
  messages: {
    before: { type: String, default: 'Your {plan} plan expires in {days} day(s). Renew now.' },
    today: { type: String, default: 'Your {plan} plan expires today. Renew now.' },
    after: { type: String, default: 'Your {plan} plan has expired. Renew to continue.' },
  },
});

export const NotificationSetting = mongoose.model('NotificationSetting', NotificationSettingSchema);
