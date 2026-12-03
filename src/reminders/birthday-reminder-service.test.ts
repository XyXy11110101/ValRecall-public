import { describe, expect, it, vi } from 'vitest';

import type { BirthdayEntry, BirthdayRecord } from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS, setBirthdayFeature } from '../models/birthday-replica';
import type { BirthdayReminderState } from '../models/birthday-reminders';
import {
  BIRTHDAY_ALARM_NAME,
  BIRTHDAY_NOTIFICATION_ID,
  BIRTHDAY_NOTIFICATION_ID_PREFIX,
  BIRTHDAY_RETRY_ALARM_NAME,
  BIRTHDAY_RETRY_DELAY_MS,
  BIRTHDAY_TEST_NOTIFICATION_ID,
  BIRTHDAY_WISH_ALARM_NAME,
  BirthdayReminderService,
  birthdayIdFromWishNotification,
  birthdayTestMessage,
  birthdayWakeTime,
  birthdayWishNotificationId,
  createBirthdayFeatureAnnouncer,
  type BirthdayReminderPort,
  type BirthdayReminderSource,
} from './birthday-reminder-service';
import type { ReminderNotification } from './reminder-service';

const ON = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date(2026, 10, 1, 12));

function record(id: string, overrides: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    name: '妈妈',
    month: 11,
    day: 15,
    birthYear: null,
    wish: '生日快乐',
    note: null,
    wishReminder: true,
    ...overrides,
  };
}

/** 妈妈 tomorrow with the wish reminder ticked, 小林 in seven days without it. */
const ENTRIES: BirthdayEntry[] = [
  record('birthday-one'),
  record('birthday-two', { name: '小林', day: 21, wishReminder: false }),
];

function state(overrides: Partial<BirthdayReminderState> = {}): BirthdayReminderState {
  return { version: 1, lastEvaluationDate: null, milestones: {}, wishes: [], ...overrides };
}

interface FakePort extends BirthdayReminderPort {
  time: Date;
  source: BirthdayReminderSource;
  stored: BirthdayReminderState;
  allowed: boolean;
  events: string[];
  notifications: Array<[string, ReminderNotification]>;
}

function createPort(
  time: Date,
  options: { source?: BirthdayReminderSource; stored?: BirthdayReminderState } = {},
): FakePort {
  const port: FakePort = {
    time,
    source: options.source ?? { settings: ON, entries: ENTRIES },
    stored: options.stored ?? state({ lastEvaluationDate: '2026-11-13' }),
    allowed: true,
    events: [],
    notifications: [],
    now: vi.fn(() => new Date(port.time)),
    loadBirthdays: vi.fn(async () => port.source),
    loadState: vi.fn(async () => structuredClone(port.stored)),
    saveState: vi.fn(async (next: BirthdayReminderState) => {
      port.events.push('save');
      port.stored = structuredClone(next);
    }),
    notificationsAllowed: vi.fn(async () => port.allowed),
    createAlarm: vi.fn(async (name: string) => {
      port.events.push(`alarm ${name}`);
    }),
    clearAlarm: vi.fn(async (name: string) => {
      port.events.push(`clear ${name}`);
    }),
    createNotification: vi.fn(async (id: string, notification: ReminderNotification) => {
      port.events.push(`notify ${id}`);
      port.notifications.push([id, notification]);
    }),
    clearNotifications: vi.fn(async (prefix: string) => {
      port.events.push(`clear notifications ${prefix}`);
    }),
  };
  return port;
}

const at = (day: number, hours: number, minutes = 0) => new Date(2026, 10, day, hours, minutes);

describe('BirthdayReminderService', () => {
  it('clears both alarms and every shown birthday notification while switched off', async () => {
    const port = createPort(at(14, 9), {
      source: { settings: DEFAULT_BIRTHDAY_SETTINGS, entries: ENTRIES },
    });
    const service = new BirthdayReminderService(port);

    await expect(service.reconcile()).resolves.toEqual({ enabled: false });
    await service.handleAlarm(BIRTHDAY_ALARM_NAME);

    expect(port.clearAlarm).toHaveBeenCalledWith(BIRTHDAY_ALARM_NAME);
    expect(port.clearAlarm).toHaveBeenCalledWith(BIRTHDAY_WISH_ALARM_NAME);
    expect(port.clearAlarm).toHaveBeenCalledWith(BIRTHDAY_RETRY_ALARM_NAME);
    expect(port.clearNotifications).toHaveBeenCalledWith('valrecall.birthday');
    expect(BIRTHDAY_NOTIFICATION_ID_PREFIX).toBe('valrecall.birthday');
    expect(port.loadState).not.toHaveBeenCalled();
    expect(port.saveState).not.toHaveBeenCalled();
    expect(port.createAlarm).not.toHaveBeenCalled();
    expect(port.createNotification).not.toHaveBeenCalled();
  });

  it('saves the state before it shows the daily notice', async () => {
    const port = createPort(at(14, 9));
    await expect(new BirthdayReminderService(port).reconcile()).resolves.toEqual({
      enabled: true,
    });

    expect(port.events.slice(0, 2)).toEqual(['save', `notify ${BIRTHDAY_NOTIFICATION_ID}`]);
    expect(port.notifications).toEqual([
      [
        'valrecall.birthday-reminder',
        { title: 'ValRecall 生日', message: '明天是妈妈的生日，7 天后是小林的生日。' },
      ],
    ]);
    expect(port.stored).toMatchObject({
      lastEvaluationDate: '2026-11-14',
      milestones: { 'birthday-one|2026-11-15': 1, 'birthday-two|2026-11-21': 7 },
    });
  });

  it('notifies nothing new when the same day is evaluated again', async () => {
    const port = createPort(at(14, 9));
    const service = new BirthdayReminderService(port);
    await service.reconcile();
    port.time = at(14, 15);
    await service.reconcile();
    expect(port.createNotification).toHaveBeenCalledOnce();
  });

  it('keeps the day and the alarms when the birthdays cannot be read', async () => {
    const port = createPort(at(14, 9));
    vi.mocked(port.loadBirthdays).mockRejectedValue(new Error('数据库打不开。'));
    const service = new BirthdayReminderService(port);

    await expect(service.reconcile()).rejects.toThrow('数据库打不开。');
    expect(port.saveState).not.toHaveBeenCalled();
    expect(port.createNotification).not.toHaveBeenCalled();
    expect(port.createAlarm).not.toHaveBeenCalled();
    expect(port.clearAlarm).not.toHaveBeenCalled();
    expect(port.clearNotifications).not.toHaveBeenCalled();

    // A fired one-shot alarm is gone: one retry, and the daily wake waits for 00:01 tomorrow.
    await expect(service.handleAlarm(BIRTHDAY_ALARM_NAME)).rejects.toThrow('数据库打不开。');
    expect(vi.mocked(port.createAlarm).mock.calls).toEqual([
      [BIRTHDAY_RETRY_ALARM_NAME, at(14, 9).getTime() + BIRTHDAY_RETRY_DELAY_MS],
      [BIRTHDAY_ALARM_NAME, at(15, 0, 1).getTime()],
    ]);
    // The daily wake still comes, so a failed wish wake sets only the retry.
    vi.mocked(port.createAlarm).mockClear();
    await expect(service.handleAlarm(BIRTHDAY_WISH_ALARM_NAME)).rejects.toThrow();
    expect(vi.mocked(port.createAlarm).mock.calls).toEqual([
      [BIRTHDAY_RETRY_ALARM_NAME, at(14, 9).getTime() + BIRTHDAY_RETRY_DELAY_MS],
    ]);
    expect(port.saveState).not.toHaveBeenCalled();

    vi.mocked(port.loadBirthdays).mockResolvedValue(port.source);
    await service.reconcile();
    expect(port.notifications.map(([, notification]) => notification.message)).toEqual([
      '明天是妈妈的生日，7 天后是小林的生日。',
    ]);
  });

  it('keeps the day when the reminder state cannot be read', async () => {
    const port = createPort(at(14, 9));
    vi.mocked(port.loadState).mockRejectedValueOnce(new Error('storage'));
    await expect(
      new BirthdayReminderService(port).handleAlarm(BIRTHDAY_ALARM_NAME),
    ).rejects.toThrow('storage');
    expect(port.saveState).not.toHaveBeenCalled();
    expect(port.createNotification).not.toHaveBeenCalled();
    expect(vi.mocked(port.createAlarm).mock.calls).toEqual([
      [BIRTHDAY_RETRY_ALARM_NAME, at(14, 9).getTime() + BIRTHDAY_RETRY_DELAY_MS],
      [BIRTHDAY_ALARM_NAME, at(15, 0, 1).getTime()],
    ]);
  });

  it('tries once more after a failed wake and never chains retries', async () => {
    const port = createPort(at(14, 9));
    vi.mocked(port.loadBirthdays).mockRejectedValue(new Error('数据库打不开。'));
    const service = new BirthdayReminderService(port);

    await expect(service.handleAlarm(BIRTHDAY_ALARM_NAME)).rejects.toThrow();
    expect(port.createAlarm).toHaveBeenCalledWith(
      BIRTHDAY_RETRY_ALARM_NAME,
      at(14, 9).getTime() + BIRTHDAY_RETRY_DELAY_MS,
    );
    vi.mocked(port.createAlarm).mockClear();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      port.time = new Date(port.time.getTime() + BIRTHDAY_RETRY_DELAY_MS);
      await expect(service.handleAlarm(BIRTHDAY_RETRY_ALARM_NAME)).rejects.toThrow();
    }
    expect(port.createAlarm).not.toHaveBeenCalled();
    expect(port.clearAlarm).not.toHaveBeenCalled();
  });

  it('runs a retry like the daily wake, and rebuilds the alarms when it works', async () => {
    // The 00:01 wake failed; the retry at 00:16 holds the missed day for the daily time.
    const port = createPort(at(14, 0, 16), { stored: state({ lastEvaluationDate: '2026-11-10' }) });
    await new BirthdayReminderService(port).handleAlarm(BIRTHDAY_RETRY_ALARM_NAME);
    expect(port.createNotification).not.toHaveBeenCalled();
    expect(port.createAlarm).toHaveBeenCalledWith(BIRTHDAY_ALARM_NAME, at(14, 9).getTime());

    port.time = at(14, 9);
    await new BirthdayReminderService(port).handleAlarm(BIRTHDAY_ALARM_NAME);
    expect(port.notifications.map(([, notification]) => notification.message)).toEqual([
      '明天是妈妈的生日，7 天后是小林的生日。',
    ]);
  });

  it('uses nothing up without notification permission, and catches up once it is given', async () => {
    const before = state({ lastEvaluationDate: '2026-11-13' });
    const port = createPort(at(14, 9), { stored: before });
    port.allowed = false;
    const service = new BirthdayReminderService(port);

    await service.reconcile();
    expect(port.createNotification).not.toHaveBeenCalled();
    expect(port.stored).toEqual(before);

    port.allowed = true;
    port.time = at(14, 10);
    await service.reconcile();
    expect(port.notifications.map(([id]) => id)).toEqual([BIRTHDAY_NOTIFICATION_ID]);
  });

  it('holds a missed day for the daily time when the daily alarm or a worker start ran', async () => {
    // Last run four days ago; it is 00:01, before the 09:00 daily time.
    const missed = state({ lastEvaluationDate: '2026-11-10' });
    const fromAlarm = createPort(at(14, 0, 1), { stored: missed });
    await new BirthdayReminderService(fromAlarm).handleAlarm(BIRTHDAY_ALARM_NAME);
    expect(fromAlarm.createNotification).not.toHaveBeenCalled();

    const fromStart = createPort(at(14, 0, 1), { stored: missed });
    await new BirthdayReminderService(fromStart).reconcile();
    expect(fromStart.notifications.map(([, notification]) => notification.message)).toEqual([
      '明天是妈妈的生日，7 天后是小林的生日。',
    ]);
  });

  it('holds a missed day on a night-time worker start, and the browser start still catches up', async () => {
    // An overdue alarm starts the worker at 02:00 after a missed day; nothing is sent at night.
    const port = createPort(at(14, 2), { stored: state({ lastEvaluationDate: '2026-11-10' }) });
    const service = new BirthdayReminderService(port);
    await expect(service.reconcileOnWorkerStart()).resolves.toEqual({ enabled: true });
    await service.handleAlarm(BIRTHDAY_ALARM_NAME);
    expect(port.createNotification).not.toHaveBeenCalled();
    expect(port.stored.lastEvaluationDate).toBe('2026-11-10');
    expect(port.createAlarm).toHaveBeenLastCalledWith(BIRTHDAY_WISH_ALARM_NAME, expect.any(Number));
    expect(port.createAlarm).toHaveBeenCalledWith(BIRTHDAY_ALARM_NAME, at(14, 9).getTime());

    // At a browser start, the worker start runs first and onStartup then catches up at once.
    port.time = at(14, 7);
    await service.reconcileOnWorkerStart();
    expect(port.createNotification).not.toHaveBeenCalled();
    await service.reconcile();
    expect(port.notifications.map(([, notification]) => notification.message)).toEqual([
      '明天是妈妈的生日，7 天后是小林的生日。',
    ]);
  });

  it('sets no retry when a worker start cannot read', async () => {
    const port = createPort(at(14, 2));
    vi.mocked(port.loadBirthdays).mockRejectedValue(new Error('数据库打不开。'));
    await expect(new BirthdayReminderService(port).reconcileOnWorkerStart()).rejects.toThrow();
    expect(port.createAlarm).not.toHaveBeenCalled();
    expect(port.clearAlarm).not.toHaveBeenCalled();
  });

  it('sends one wish notification per ticked birthday, each under its own id', async () => {
    const port = createPort(at(14, 23, 55), {
      source: {
        settings: ON,
        entries: [
          record('birthday-one'),
          record('birthday-two', { name: '小林' }),
          record('birthday-three', { name: 'Alex', wishReminder: false }),
        ],
      },
      stored: state({ lastEvaluationDate: '2026-11-14' }),
    });
    await new BirthdayReminderService(port).handleAlarm(BIRTHDAY_WISH_ALARM_NAME);

    expect(port.events.slice(0, 3)).toEqual([
      'save',
      'notify valrecall.birthday-wish.birthday-one',
      'notify valrecall.birthday-wish.birthday-two',
    ]);
    expect(port.notifications).toEqual([
      [
        'valrecall.birthday-wish.birthday-one',
        { title: 'ValRecall 生日', message: '还有 5 分钟就是妈妈的生日。' },
      ],
      [
        'valrecall.birthday-wish.birthday-two',
        { title: 'ValRecall 生日', message: '还有 5 分钟就是小林的生日。' },
      ],
    ]);
    expect(port.stored.wishes).toEqual(['birthday-one|2026-11-15', 'birthday-two|2026-11-15']);
  });

  it('retries only the failed wish once after the other wishes have gone out', async () => {
    const port = createPort(at(14, 23, 55), {
      source: {
        settings: ON,
        entries: [record('birthday-one'), record('birthday-two', { name: '小林' })],
      },
      stored: state({ lastEvaluationDate: '2026-11-14' }),
    });
    vi.mocked(port.createNotification).mockRejectedValueOnce(new Error('shown nothing'));
    const wait = vi.fn(async () => undefined);
    const service = new BirthdayReminderService(port, wait);
    await service.reconcile();
    await service.reconcile();
    const first = birthdayWishNotificationId('birthday-one');
    expect(wait).toHaveBeenCalledOnce();
    expect(vi.mocked(port.createNotification).mock.calls.map(([id]) => id)).toEqual([
      first,
      birthdayWishNotificationId('birthday-two'),
      first,
    ]);
    expect(port.stored.wishes).toHaveLength(2);
    expect(port.createAlarm).toHaveBeenCalledWith(BIRTHDAY_ALARM_NAME, expect.any(Number));
  });

  it('stops after a second rejected wish even if another wake follows', async () => {
    const port = createPort(at(14, 23, 55), {
      stored: state({ lastEvaluationDate: '2026-11-14' }),
    });
    vi.mocked(port.createNotification).mockRejectedValue(new Error('still unavailable'));
    const service = new BirthdayReminderService(port, async () => undefined);
    await expect(service.reconcile()).rejects.toThrow('still unavailable');
    await service.reconcile();
    expect(port.createNotification).toHaveBeenCalledTimes(2);
  });

  it('skips the retry if notifications were switched off after the first attempt', async () => {
    const port = createPort(at(14, 23, 55), {
      stored: state({ lastEvaluationDate: '2026-11-14' }),
    });
    vi.mocked(port.createNotification).mockImplementationOnce(async () => {
      port.allowed = false;
      throw new Error('no permission');
    });
    await new BirthdayReminderService(port, async () => undefined).reconcile();
    expect(port.createNotification).toHaveBeenCalledOnce();
  });

  it('honours a birthday switch turned off during the retry delay', async () => {
    const port = createPort(at(14, 23, 55), {
      stored: state({ lastEvaluationDate: '2026-11-14' }),
    });
    vi.mocked(port.createNotification).mockRejectedValueOnce(new Error('not shown'));
    const service = new BirthdayReminderService(port, async () => {
      port.source.settings = DEFAULT_BIRTHDAY_SETTINGS;
    });
    await service.reconcile();
    expect(port.createNotification).toHaveBeenCalledOnce();
  });

  it('rebuilds both alarms from the next wakes after every evaluation', async () => {
    const morning = createPort(at(14, 8), { stored: state({ lastEvaluationDate: '2026-11-13' }) });
    await new BirthdayReminderService(morning).reconcile();
    expect(vi.mocked(morning.createAlarm).mock.calls).toEqual([
      [BIRTHDAY_ALARM_NAME, at(14, 9).getTime()],
      [BIRTHDAY_WISH_ALARM_NAME, at(14, 23, 55).getTime()],
    ]);

    const afterDaily = createPort(at(14, 9));
    await new BirthdayReminderService(afterDaily).handleAlarm(BIRTHDAY_ALARM_NAME);
    expect(vi.mocked(afterDaily.createAlarm).mock.calls).toEqual([
      [BIRTHDAY_ALARM_NAME, at(15, 0, 1).getTime()],
      [BIRTHDAY_WISH_ALARM_NAME, at(14, 23, 55).getTime()],
    ]);

    const noWish = createPort(at(14, 9), {
      source: { settings: ON, entries: [record('birthday-one', { wishReminder: false })] },
    });
    await new BirthdayReminderService(noWish).reconcile();
    expect(noWish.createAlarm).toHaveBeenCalledExactlyOnceWith(
      BIRTHDAY_ALARM_NAME,
      at(15, 0, 1).getTime(),
    );
    expect(noWish.clearAlarm).toHaveBeenCalledExactlyOnceWith(BIRTHDAY_WISH_ALARM_NAME);
  });

  it('sends the test with the real nearest birthday, and changes nothing', async () => {
    const port = createPort(at(14, 9));
    const service = new BirthdayReminderService(port);
    await service.sendTestNotification();
    expect(port.notifications).toEqual([
      [BIRTHDAY_TEST_NOTIFICATION_ID, { title: 'ValRecall 生日', message: '明天是妈妈的生日。' }],
    ]);
    expect(BIRTHDAY_TEST_NOTIFICATION_ID).toBe('valrecall.birthday-reminder-test');
    expect(port.loadState).not.toHaveBeenCalled();
    expect(port.saveState).not.toHaveBeenCalled();
    expect(port.createAlarm).not.toHaveBeenCalled();

    port.source = { settings: ON, entries: [] };
    await service.sendTestNotification();
    expect(port.notifications.at(-1)?.[1].message).toBe('还没有添加生日。');
  });

  it('never runs two evaluations at once', async () => {
    const port = createPort(at(14, 9));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(port.loadBirthdays).mockImplementationOnce(async () => {
      await gate;
      return port.source;
    });
    const service = new BirthdayReminderService(port);
    const first = service.reconcile();
    const second = service.handleAlarm(BIRTHDAY_WISH_ALARM_NAME);
    const third = service.reconcile();
    await vi.waitFor(() => expect(port.loadBirthdays).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(port.loadBirthdays).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second, third]);
    expect(port.loadBirthdays).toHaveBeenCalledTimes(3);
    expect(port.createNotification).toHaveBeenCalledOnce();
  });

  it('ignores alarms that are not its own', async () => {
    const port = createPort(at(14, 9));
    await new BirthdayReminderService(port).handleAlarm('valrecall.daily-plan');
    expect(port.loadBirthdays).not.toHaveBeenCalled();
  });
});

describe('birthday reminder helpers', () => {
  it('turns a rules moment into local time, and a passed one into a minute from now', () => {
    const now = at(14, 9);
    expect(birthdayWakeTime({ date: '2026-11-15', minuteOfDay: 1 }, now)).toBe(
      at(15, 0, 1).getTime(),
    );
    expect(birthdayWakeTime({ date: '2026-11-14', minuteOfDay: 1435 }, now)).toBe(
      at(14, 23, 55).getTime(),
    );
    expect(birthdayWakeTime({ date: '2026-11-14', minuteOfDay: 540 }, now)).toBe(
      now.getTime() + 60_000,
    );
  });

  it('names wish notifications by birthday and reads the id back', () => {
    expect(birthdayWishNotificationId('birthday-one')).toBe('valrecall.birthday-wish.birthday-one');
    expect(birthdayIdFromWishNotification('valrecall.birthday-wish.birthday-one')).toBe(
      'birthday-one',
    );
    for (const id of [
      'valrecall.birthday-reminder',
      'valrecall.birthday-wish.',
      'valrecall.birthday-wish.a b',
      'valrecall.daily-plan-reminder',
    ]) {
      expect(birthdayIdFromWishNotification(id)).toBeNull();
    }
  });

  it('says every birthday on the nearest day in the test', () => {
    expect(
      birthdayTestMessage(
        [
          record('birthday-one', { day: 20 }),
          record('birthday-two', { name: '小林', day: 20 }),
          record('birthday-three', { name: 'Alex', day: 25 }),
          {
            id: 'birthday-four',
            schemaVersion: 1,
            deleted: true,
            updatedAt: '2026-11-02T00:00:00Z',
          },
        ],
        '2026-11-14',
      ),
    ).toBe('6 天后是妈妈、小林的生日。');
    expect(birthdayTestMessage([], '2026-11-14')).toBe('还没有添加生日。');
  });

  function memory(initial: boolean | null = null) {
    let stored = initial;
    return {
      read: vi.fn(async () => stored),
      write: vi.fn(async (enabled: boolean) => {
        stored = enabled;
      }),
    };
  }

  it('announces the switch the first time and then only when it changes', async () => {
    const announce = vi.fn();
    const heard = createBirthdayFeatureAnnouncer(announce, memory());
    await heard({ enabled: true });
    await heard({ enabled: true });
    expect(announce).toHaveBeenCalledTimes(1);
    await heard({ enabled: false });
    await heard({ enabled: false });
    await heard({ enabled: true });
    expect(announce).toHaveBeenCalledTimes(3);
  });

  it('keeps what it announced across service worker restarts', async () => {
    const announce = vi.fn();
    const kept = memory();
    await createBirthdayFeatureAnnouncer(announce, kept)({ enabled: true });
    // A new worker: an ordinary edit with the switch unchanged tells no page again.
    await createBirthdayFeatureAnnouncer(announce, kept)({ enabled: true });
    expect(announce).toHaveBeenCalledOnce();
    await createBirthdayFeatureAnnouncer(announce, kept)({ enabled: false });
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('only remembers a change the pages already heard, and announces when it cannot read', async () => {
    const announce = vi.fn();
    const kept = memory(false);
    const heard = createBirthdayFeatureAnnouncer(announce, kept);
    await heard({ enabled: true }, true);
    expect(announce).not.toHaveBeenCalled();
    expect(kept.write).toHaveBeenCalledExactlyOnceWith(true);
    await heard({ enabled: true });
    expect(announce).not.toHaveBeenCalled();

    const broken = memory();
    broken.read.mockRejectedValue(new Error('session'));
    broken.write.mockRejectedValue(new Error('session'));
    await expect(createBirthdayFeatureAnnouncer(announce, broken)({ enabled: true })).resolves.toBe(
      undefined,
    );
    expect(announce).toHaveBeenCalledOnce();
  });
});
