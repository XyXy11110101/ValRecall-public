import { describe, expect, it, vi } from 'vitest';

import { companionIconPath, outfitForDate } from '../companion/wardrobe';
import { DEFAULT_BIRTHDAY_SETTINGS } from '../models/birthday-replica';
import {
  BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY,
  BIRTHDAY_REMINDER_STATE_STORAGE_KEY,
  createBirthdayChromePort,
  createBirthdayFeatureMemory,
  type BirthdayChromeApi,
  type BirthdaySessionStorageApi,
} from './birthday-chrome-port';

function chromeApi(stored: Record<string, unknown> = {}, shown: Record<string, true> = {}) {
  const values = { ...stored };
  const api = {
    alarms: {
      create: vi.fn(async (_name: string, _alarmInfo: { when: number }) => undefined),
      clear: vi.fn(async (_name: string) => true),
    },
    notifications: {
      create: vi.fn(async (id: string, _options: object) => id),
      clear: vi.fn(async (_id: string) => true),
      getAll: vi.fn(async () => shown),
      getPermissionLevel: vi.fn(async () => 'granted'),
    },
    runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` },
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key in values ? { [key]: values[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(values, items);
        }),
      },
    },
  } satisfies BirthdayChromeApi;
  return { api, values };
}

const now = () => new Date(2026, 10, 14, 9, 0);
const loadBirthdays = async () => ({ settings: DEFAULT_BIRTHDAY_SETTINGS, entries: [] });

describe('createBirthdayChromePort', () => {
  it('stores the reminder state under its own key and reads it back', async () => {
    const { api, values } = chromeApi();
    const port = createBirthdayChromePort(api, { loadBirthdays, now });
    const state = {
      version: 1 as const,
      lastEvaluationDate: '2026-11-14',
      milestones: { 'birthday-one|2026-11-15': 1 },
      wishes: ['birthday-one|2026-11-15'],
    };
    await port.saveState(state);
    expect(values[BIRTHDAY_REMINDER_STATE_STORAGE_KEY]).toEqual(state);
    expect(BIRTHDAY_REMINDER_STATE_STORAGE_KEY).toBe('valrecall.birthdayReminderState');
    await expect(port.loadState()).resolves.toEqual(state);
  });

  it('reads junk as an empty state, dropping only what is malformed', async () => {
    const { api } = chromeApi({
      [BIRTHDAY_REMINDER_STATE_STORAGE_KEY]: {
        version: 7,
        lastEvaluationDate: '2026-02-30',
        milestones: { 'birthday-one|2026-11-15': 1, 'no-date': 0, 'birthday-two|2026-11-21': 3 },
        wishes: ['birthday-one|2026-11-15', 5, 'a b|2026-11-15'],
        name: '妈妈',
      },
    });
    const port = createBirthdayChromePort(api, { loadBirthdays, now });
    await expect(port.loadState()).resolves.toEqual({
      version: 1,
      lastEvaluationDate: null,
      milestones: { 'birthday-one|2026-11-15': 1 },
      wishes: ['birthday-one|2026-11-15'],
    });
    for (const junk of [undefined, null, 'x', []]) {
      const fixture = chromeApi({ [BIRTHDAY_REMINDER_STATE_STORAGE_KEY]: junk });
      await expect(
        createBirthdayChromePort(fixture.api, { loadBirthdays, now }).loadState(),
      ).resolves.toEqual({ version: 1, lastEvaluationDate: null, milestones: {}, wishes: [] });
    }
  });

  it('clears only the shown notifications with the given prefix', async () => {
    const { api } = chromeApi(
      {},
      {
        'valrecall.birthday-reminder': true,
        'valrecall.birthday-wish.birthday-one': true,
        'valrecall.birthday-reminder-test': true,
        'valrecall.daily-plan-reminder': true,
        'valrecall.review-reminder': true,
      },
    );
    await createBirthdayChromePort(api, { loadBirthdays, now }).clearNotifications(
      'valrecall.birthday',
    );
    expect(api.notifications.clear.mock.calls.map(([id]) => id).sort()).toEqual([
      'valrecall.birthday-reminder',
      'valrecall.birthday-reminder-test',
      'valrecall.birthday-wish.birthday-one',
    ]);
  });

  it('shows the default head and falls back to the extension icon', async () => {
    const { api } = chromeApi();
    api.notifications.create
      .mockRejectedValueOnce(new Error('Unable to download all specified images.'))
      .mockResolvedValueOnce('valrecall.birthday-reminder');
    const port = createBirthdayChromePort(api, { loadBirthdays, now });
    await port.createNotification('valrecall.birthday-reminder', {
      title: 'ValRecall 生日',
      message: '明天是妈妈的生日。',
    });
    expect(api.notifications.create.mock.calls).toEqual([
      [
        'valrecall.birthday-reminder',
        {
          type: 'basic',
          iconUrl: `chrome-extension://fixture/${companionIconPath(outfitForDate('2026-11-14'), 'default')}`,
          title: 'ValRecall 生日',
          message: '明天是妈妈的生日。',
        },
      ],
      [
        'valrecall.birthday-reminder',
        {
          type: 'basic',
          iconUrl: 'chrome-extension://fixture/icons/icon128.png',
          title: 'ValRecall 生日',
          message: '明天是妈妈的生日。',
        },
      ],
    ]);
  });

  it('counts only a granted permission, and a failed check as not granted', async () => {
    const { api } = chromeApi();
    const port = createBirthdayChromePort(api, { loadBirthdays, now });
    await expect(port.notificationsAllowed()).resolves.toBe(true);
    api.notifications.getPermissionLevel.mockResolvedValueOnce('denied');
    await expect(port.notificationsAllowed()).resolves.toBe(false);
    api.notifications.getPermissionLevel.mockRejectedValueOnce(new Error('no api'));
    await expect(port.notificationsAllowed()).resolves.toBe(false);
  });

  it('passes alarms through and reads birthdays from the given loader', async () => {
    const { api } = chromeApi();
    const loader = vi.fn(loadBirthdays);
    const port = createBirthdayChromePort(api, { loadBirthdays: loader, now });
    await port.createAlarm('valrecall.birthday', 1234);
    await port.clearAlarm('valrecall.birthday-wish');
    expect(api.alarms.create).toHaveBeenCalledWith('valrecall.birthday', { when: 1234 });
    expect(api.alarms.clear).toHaveBeenCalledWith('valrecall.birthday-wish');
    await expect(port.loadBirthdays()).resolves.toEqual({
      settings: DEFAULT_BIRTHDAY_SETTINGS,
      entries: [],
    });
    expect(loader).toHaveBeenCalledOnce();
    expect(port.now()).toEqual(now());
  });
});

describe('createBirthdayFeatureMemory', () => {
  function sessionApi(stored: Record<string, unknown> = {}) {
    const values = { ...stored };
    const api = {
      storage: {
        session: {
          get: vi.fn(async (key: string) => (key in values ? { [key]: values[key] } : {})),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(values, items);
          }),
        },
      },
    } satisfies BirthdaySessionStorageApi;
    return { api, values };
  }

  it('keeps the announced switch in session storage under its own key', async () => {
    const { api, values } = sessionApi();
    const memory = createBirthdayFeatureMemory(api);
    await expect(memory.read()).resolves.toBeNull();
    await memory.write(true);
    expect(values).toEqual({ 'valrecall.birthdayFeatureAnnounced': true });
    expect(BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY).toBe('valrecall.birthdayFeatureAnnounced');
    await expect(createBirthdayFeatureMemory(api).read()).resolves.toBe(true);
  });

  it('reads anything but a boolean as unknown', async () => {
    for (const junk of [undefined, null, 'true', 1, {}]) {
      const { api } = sessionApi({ [BIRTHDAY_FEATURE_ANNOUNCED_STORAGE_KEY]: junk });
      await expect(createBirthdayFeatureMemory(api).read()).resolves.toBeNull();
    }
  });
});
