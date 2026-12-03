import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BirthdayRecord } from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS, type BirthdaySettings } from '../models/birthday-replica';
import { birthdayReminderRules, sanitizeBirthdayRules } from '../models/birthday-reminders';
import { NativeBridgeError, type nativeRequest } from './bridge';
import {
  BirthdayPublisher,
  appBridge,
  notificationStatus,
  openAppSettings,
  publishBirthdayRules,
  readNotificationStatus,
  readRulesReceipt,
  requestNotifications,
  sendTestNotification,
  writeClipboard,
  type BirthdayPublishReport,
  type NativeAccess,
} from './birthday-bridge';

const T0 = '2026-11-14T09:00:00.000Z';
const TODAY = '2026-11-14';
const status = {
  permission: 'granted',
  exact: true,
  channels: { birthdays: true, wish: false },
  hibernation: true,
};

function record(changes: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id: 'birthday-one',
    schemaVersion: 1,
    deleted: false,
    createdAt: T0,
    updatedAt: T0,
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: 1970,
    wish: '生日快乐',
    note: '不吃辣',
    wishReminder: true,
    ...changes,
  };
}

const enabled: BirthdaySettings = {
  ...DEFAULT_BIRTHDAY_SETTINGS,
  feature: { enabled: true, updatedAt: T0 },
};

function access(request: typeof nativeRequest, available = true): NativeAccess {
  return { available: () => available, request };
}

function counter() {
  let value = 0;
  return () => ++value;
}

function errorCode(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof NativeBridgeError ? error.code : 'not a bridge error';
  }
}

afterEach(() => {
  delete window.ValRecallNative;
});

describe('birthday requests to the app', () => {
  it('answers "not in the app" without a bridge and sends nothing', async () => {
    expect(appBridge.available()).toBe(false);
    const rules = birthdayReminderRules(enabled, [record()]);
    await expect(notificationStatus()).resolves.toEqual({ status: 'not-in-app' });
    await expect(requestNotifications()).resolves.toEqual({ status: 'not-in-app' });
    await expect(sendTestNotification()).resolves.toEqual({ status: 'not-in-app' });
    await expect(openAppSettings()).resolves.toEqual({ status: 'not-in-app' });
    await expect(writeClipboard('生日快乐')).resolves.toEqual({ status: 'not-in-app' });
    await expect(publishBirthdayRules(1, rules)).resolves.toEqual({ status: 'not-in-app' });
    window.ValRecallNative = { request: vi.fn() };
    expect(appBridge.available()).toBe(true);
  });

  it('sends each request with its payload and reads the reply', async () => {
    const request = vi
      .fn<typeof nativeRequest>()
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce({ ...status, permission: 'denied' })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ stored: true, dropped: ['birthday-one'] });
    const app = access(request);
    expect(await notificationStatus(app)).toEqual({ status: 'done', value: status });
    expect(await requestNotifications(app)).toMatchObject({ value: { permission: 'denied' } });
    expect(await sendTestNotification(app)).toEqual({ status: 'done', value: null });
    expect(await openAppSettings(app)).toEqual({ status: 'done', value: null });
    expect(await writeClipboard('生日快乐 🎂', app)).toEqual({ status: 'done', value: null });
    const rules = birthdayReminderRules(enabled, [record()]);
    expect(await publishBirthdayRules(3, rules, app)).toEqual({
      status: 'done',
      value: { stored: true, dropped: ['birthday-one'] },
    });
    expect(request.mock.calls).toEqual([
      ['notifications.status', {}],
      ['notifications.request', {}],
      ['notifications.test', {}],
      ['notifications.settings', {}],
      ['clipboard.write', { text: '生日快乐 🎂' }],
      ['birthdays.publish', { sequence: 3, rules }],
    ]);
    // The rules leave out the wish, the note and the birth year.
    expect(JSON.stringify(request.mock.calls[5])).not.toMatch(/生日快乐|不吃辣|1970/u);
  });

  it('reads the notification status strictly', () => {
    expect(readNotificationStatus({ ...status, permission: 'default' }).permission).toBe('default');
    expect(readNotificationStatus({ ...status, hibernation: false }).hibernation).toBe(false);
    const withoutHibernation = {
      permission: 'granted',
      exact: true,
      channels: { birthdays: true, wish: false },
    };
    for (const value of [
      null,
      [],
      { ...status, permission: 'prompt' },
      { ...status, exact: 'yes' },
      { ...status, hibernation: 'yes' },
      { ...status, hibernation: null },
      withoutHibernation,
      { permission: 'granted', exact: true },
      { ...status, extra: true },
      { ...status, channels: { birthdays: true } },
      { ...status, channels: { birthdays: true, wish: 1 } },
      { ...status, channels: { birthdays: true, wish: true, other: true } },
    ])
      expect(errorCode(() => readNotificationStatus(value))).toBe('INVALID_REPLY');
  });

  it('reads the publish receipt strictly against the published ids', () => {
    const ids = new Set(['birthday-one', 'birthday-two']);
    expect(readRulesReceipt({ stored: false, dropped: [] }, ids)).toEqual({
      stored: false,
      dropped: [],
    });
    for (const value of [
      { stored: true },
      { stored: 'true', dropped: [] },
      { stored: true, dropped: ['birthday-three'] },
      { stored: true, dropped: ['birthday-one', 'birthday-one'] },
      { stored: true, dropped: ['not a sync id'] },
      { stored: true, dropped: [], more: 1 },
      { stored: true, dropped: 'birthday-one' },
    ])
      expect(errorCode(() => readRulesReceipt(value, ids))).toBe('INVALID_REPLY');
  });

  it('copies 1 to 500 units and refuses any other text before sending', async () => {
    const request = vi.fn<typeof nativeRequest>().mockResolvedValue({});
    const app = access(request);
    await expect(writeClipboard('', app)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(writeClipboard('字'.repeat(501), app)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(request).not.toHaveBeenCalled();
    await expect(writeClipboard('字'.repeat(500), app)).resolves.toMatchObject({ status: 'done' });
    request.mockResolvedValueOnce({ copied: true });
    await expect(writeClipboard('Alex', app)).rejects.toMatchObject({ code: 'INVALID_REPLY' });
  });

  it('turns every bridge failure into a typed error', async () => {
    const timeout = access(
      vi.fn<typeof nativeRequest>().mockRejectedValue(new Error('连接超时，请重试。')),
    );
    await expect(notificationStatus(timeout)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: '连接超时，请重试。',
    });
    const refused = access(
      vi
        .fn<typeof nativeRequest>()
        .mockRejectedValue(new NativeBridgeError('通知没开。', 'NOTIFICATIONS_OFF')),
    );
    await expect(sendTestNotification(refused)).rejects.toMatchObject({
      code: 'NOTIFICATIONS_OFF',
    });
    const noSettings = access(
      vi
        .fn<typeof nativeRequest>()
        .mockRejectedValueOnce(new NativeBridgeError('打不开系统设置。', 'SETTINGS_UNAVAILABLE'))
        .mockResolvedValueOnce({ opened: true }),
    );
    await expect(openAppSettings(noSettings)).rejects.toMatchObject({
      code: 'SETTINGS_UNAVAILABLE',
    });
    await expect(openAppSettings(noSettings)).rejects.toMatchObject({ code: 'INVALID_REPLY' });
    await expect(
      publishBirthdayRules(0, birthdayReminderRules(enabled, []), refused),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('the birthday rules publisher', () => {
  it('publishes changed rules only, with a growing sequence', async () => {
    const request = vi.fn<typeof nativeRequest>().mockResolvedValue({ stored: true, dropped: [] });
    const reports: BirthdayPublishReport[] = [];
    const publisher = new BirthdayPublisher({
      access: access(request),
      nextSequence: counter(),
      onReport: (report) => reports.push(report),
    });
    const first = await publisher.update({
      settings: enabled,
      birthdays: [record()],
      today: TODAY,
    });
    expect(first).toEqual({
      rules: birthdayReminderRules(enabled, [record()]),
      stored: true,
      dropped: [],
      error: null,
    });
    // A new wish or note does not change what the app gets.
    expect(
      await publisher.update({
        settings: enabled,
        birthdays: [record({ wish: '新年快乐', note: null })],
        today: '2026-11-15',
      }),
    ).toBeNull();
    const renamed = [record({ name: 'Alex' })];
    await publisher.update({ settings: enabled, birthdays: renamed, today: TODAY });
    expect(request.mock.calls.map(([, payload]) => payload)).toEqual([
      { sequence: 1, rules: birthdayReminderRules(enabled, [record()]) },
      { sequence: 2, rules: birthdayReminderRules(enabled, renamed) },
    ]);
    expect(reports).toHaveLength(2);
    expect(publisher.report).toBe(reports[1]);
    publisher.dispose();
  });

  it('reports the ids the sanitiser and the app left out, each once', async () => {
    const birthdays = [
      record(),
      record({ id: 'birthday-two', name: '小林', month: 11, day: 20 }),
      record({ id: 'birthday-three', name: 'Alex', month: 12, day: 1 }),
    ];
    const expected = sanitizeBirthdayRules(birthdayReminderRules(enabled, birthdays), {
      today: TODAY,
      maxBytes: 300,
    });
    expect(expected.dropped.length).toBeGreaterThan(0);
    const kept = expected.rules.birthdays.map((row) => row.id);
    const request = vi
      .fn<typeof nativeRequest>()
      .mockResolvedValue({ stored: true, dropped: [kept[0]] });
    const publisher = new BirthdayPublisher({
      access: access(request),
      nextSequence: counter(),
      maxBytes: 300,
    });
    const report = await publisher.update({ settings: enabled, birthdays, today: TODAY });
    expect(report).toMatchObject({
      stored: true,
      error: null,
      rules: expected.rules,
      dropped: [...expected.dropped, kept[0]],
    });
  });

  it('never retries on its own: only a change or retry() publishes again', async () => {
    const request = vi
      .fn<typeof nativeRequest>()
      .mockRejectedValueOnce(new NativeBridgeError('存储失败。', 'NATIVE_ERROR'))
      .mockResolvedValueOnce({ stored: false, dropped: [] })
      .mockResolvedValueOnce({ stored: true })
      .mockResolvedValue({ stored: true, dropped: [] });
    const publisher = new BirthdayPublisher({ access: access(request), nextSequence: counter() });
    const input = { settings: enabled, birthdays: [record()], today: TODAY };
    expect(await publisher.update(input)).toMatchObject({
      stored: false,
      error: '提醒没更新，请重试。',
    });
    expect(await publisher.update(input)).toBeNull();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    // The app answered that a newer publish replaced this one.
    expect(await publisher.retry()).toMatchObject({ stored: false, error: '提醒没更新，请重试。' });
    // An unreadable answer counts as not stored.
    expect(await publisher.retry()).toMatchObject({ stored: false, error: '提醒没更新，请重试。' });
    expect(await publisher.retry()).toMatchObject({ stored: true, error: null });
    expect(
      request.mock.calls.map(([, payload]) => (payload as { sequence: number }).sequence),
    ).toEqual([1, 2, 3, 4]);
  });

  it('keeps one publish in flight and then sends only the latest change', async () => {
    let finish!: (value: unknown) => void;
    const request = vi
      .fn<typeof nativeRequest>()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue({ stored: true, dropped: [] });
    const publisher = new BirthdayPublisher({ access: access(request), nextSequence: counter() });
    const first = publisher.update({ settings: enabled, birthdays: [record()], today: TODAY });
    const middle = publisher.update({
      settings: enabled,
      birthdays: [record({ name: '小林' })],
      today: TODAY,
    });
    const off = { ...enabled, feature: { enabled: false, updatedAt: '2026-11-14T10:00:00.000Z' } };
    const last = publisher.update({ settings: off, birthdays: [record()], today: TODAY });
    expect(request).toHaveBeenCalledTimes(1);
    finish({ stored: true, dropped: [] });
    expect((await first)?.rules.enabled).toBe(true);
    const [middleReport, lastReport] = await Promise.all([middle, last]);
    expect(middleReport).toBe(lastReport);
    expect(lastReport).toMatchObject({ stored: true, rules: { enabled: false, birthdays: [] } });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does nothing and reports nothing outside the app', async () => {
    const request = vi.fn<typeof nativeRequest>();
    const onReport = vi.fn();
    const publisher = new BirthdayPublisher({ access: access(request, false), onReport });
    expect(
      await publisher.update({ settings: enabled, birthdays: [record()], today: TODAY }),
    ).toBeNull();
    expect(await publisher.retry()).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(onReport).not.toHaveBeenCalled();
    expect(publisher.report).toBeNull();
  });

  it('drops waiting work when disposed', async () => {
    let finish!: (value: unknown) => void;
    const request = vi.fn<typeof nativeRequest>().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onReport = vi.fn();
    const publisher = new BirthdayPublisher({
      access: access(request),
      nextSequence: counter(),
      onReport,
    });
    const first = publisher.update({ settings: enabled, birthdays: [record()], today: TODAY });
    const waiting = publisher.update({ settings: enabled, birthdays: [], today: TODAY });
    publisher.dispose();
    await expect(waiting).resolves.toBeNull();
    finish({ stored: true, dropped: [] });
    await expect(first).resolves.toBeNull();
    expect(await publisher.retry()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(onReport).not.toHaveBeenCalled();
  });
});
