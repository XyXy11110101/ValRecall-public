import {
  normalizeBirthdayReminderState,
  type BirthdayReminderState,
} from '../models/birthday-reminders';
import type {
  BirthdayFeatureMemory,
  BirthdayReminderPort,
  BirthdayReminderSource,
} from './birthday-reminder-service';
import { companionNotificationIcon, createWithIconFallback } from './notification-icon';

/** Ids and dates of what this browser already showed. Each device keeps its own. */
export const BIRTHDAY_REMINDER_STATE_STORAGE_KEY = 'valrecall.birthdayReminderState';
/** The switch as last announced to open pages; session storage, so a browser start forgets it. */
export const BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY = 'valrecall.birthdayFeatureAnnounced';

export interface BirthdaySessionStorageApi {
  storage: {
    session: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
}

/** Survives service worker restarts within one browser session. */
export function createBirthdayFeatureMemory(api: BirthdaySessionStorageApi): BirthdayFeatureMemory {
  return {
    async read() {
      const stored = await api.storage.session.get(BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY);
      const value = stored[BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY];
      return typeof value === 'boolean' ? value : null;
    },
    async write(enabled) {
      await api.storage.session.set({ [BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY]: enabled });
    },
  };
}

export interface BirthdayChromeApi {
  alarms: {
    create(name: string, alarmInfo: { when: number }): Promise<void> | void;
    clear(name: string): Promise<boolean>;
  };
  notifications: {
    create(
      notificationId: string,
      options: {
        type: 'basic';
        iconUrl: string;
        title: string;
        message: string;
      },
    ): Promise<string>;
    clear(notificationId: string): Promise<boolean>;
    getAll(): Promise<Record<string, unknown>>;
    getPermissionLevel(): Promise<string>;
  };
  runtime: {
    getURL(path: string): string;
  };
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
}

export interface BirthdayChromeDependencies {
  loadBirthdays(): Promise<BirthdayReminderSource>;
  now?: () => Date;
}

export function createBirthdayChromePort(
  api: BirthdayChromeApi,
  dependencies: BirthdayChromeDependencies,
): BirthdayReminderPort {
  const now = dependencies.now ?? (() => new Date());
  return {
    now,
    loadBirthdays: () => dependencies.loadBirthdays(),
    async loadState() {
      const stored = await api.storage.local.get(BIRTHDAY_REMINDER_STATE_STORAGE_KEY);
      return normalizeBirthdayReminderState(stored[BIRTHDAY_REMINDER_STATE_STORAGE_KEY]);
    },
    async saveState(state: BirthdayReminderState) {
      await api.storage.local.set({ [BIRTHDAY_REMINDER_STATE_STORAGE_KEY]: state });
    },
    async notificationsAllowed() {
      try {
        return (await api.notifications.getPermissionLevel()) === 'granted';
      } catch {
        return false;
      }
    },
    async createAlarm(name: string, when: number) {
      await api.alarms.create(name, { when });
    },
    async clearAlarm(name: string) {
      await api.alarms.clear(name);
    },
    async createNotification(id, notification) {
      await createWithIconFallback(
        (iconPath) =>
          api.notifications.create(id, {
            type: 'basic',
            iconUrl: api.runtime.getURL(iconPath),
            title: notification.title,
            message: notification.message,
          }),
        await companionNotificationIcon('default', (key) => api.storage.local.get(key), now()),
      );
    },
    async clearNotifications(prefix: string) {
      const shown = await api.notifications.getAll();
      await Promise.all(
        Object.keys(shown)
          .filter((id) => id.startsWith(prefix))
          .map((id) => api.notifications.clear(id)),
      );
    },
  };
}
