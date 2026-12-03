import { describe, expect, it, vi } from 'vitest';

import type { OpenDashboardResponse } from '../models/messages';
import { PREFERENCES_STORAGE_KEY } from '../shared/preferences';
import {
  BIRTHDAY_ALARM_NAME,
  BIRTHDAY_NOTIFICATION_ID,
  BIRTHDAY_RETRY_ALARM_NAME,
  BIRTHDAY_TEST_NOTIFICATION_ID,
  BIRTHDAY_WISH_ALARM_NAME,
} from './birthday-reminder-service';
import {
  DAILY_PLAN_ALARM_NAME,
  DAILY_PLAN_NOTIFICATION_ID,
  DAILY_PLAN_TEST_NOTIFICATION_ID,
} from './daily-plan-service';
import {
  NEXT_REVIEW_ALARM_NAME,
  NEXT_REVIEW_NOTIFICATION_ID,
  REMINDER_ALARM_NAME,
  REVIEW_NOTIFICATION_ID,
  TEST_NOTIFICATION_ID,
} from './reminder-service';
import {
  registerReminderRuntime,
  type ReminderRuntimeApi,
  type ReminderRuntimeDependencies,
} from './reminder-runtime';

interface Listeners {
  installed?: () => void;
  startup?: () => void;
  alarm?: (alarm: { name: string }) => void;
  notification?: (notificationId: string) => void;
  notificationButton?: (notificationId: string, buttonIndex: number) => void;
  storage?: (changes: Record<string, unknown>, areaName: string) => void;
}

function register() {
  const listeners: Listeners = {};
  const api: ReminderRuntimeApi = {
    alarms: {
      onAlarm: { addListener: (listener) => (listeners.alarm = listener) },
    },
    notifications: {
      onClicked: { addListener: (listener) => (listeners.notification = listener) },
      onButtonClicked: {
        addListener: (listener) => (listeners.notificationButton = listener),
      },
    },
    runtime: {
      onInstalled: { addListener: (listener) => (listeners.installed = listener) },
      onStartup: { addListener: (listener) => (listeners.startup = listener) },
    },
    storage: {
      onChanged: { addListener: (listener) => (listeners.storage = listener) },
    },
  };
  const dependencies: ReminderRuntimeDependencies = {
    service: {
      reconcile: vi.fn(async () => undefined),
      handleAlarm: vi.fn(async () => undefined),
    },
    dailyPlanService: {
      reconcile: vi.fn(async () => undefined),
      handleAlarm: vi.fn(async () => undefined),
    },
    birthdayService: {
      reconcile: vi.fn(async () => ({ enabled: true })),
      reconcileOnWorkerStart: vi.fn(async () => ({ enabled: true })),
      handleAlarm: vi.fn(async () => undefined),
    },
    openReviewDashboard: vi.fn(async (): Promise<OpenDashboardResponse> => ({ ok: true })),
    openHomeDashboard: vi.fn(async (): Promise<OpenDashboardResponse> => ({ ok: true })),
    openBirthdayDashboard: vi.fn(
      async (_birthdayId: string | null): Promise<OpenDashboardResponse> => ({ ok: true }),
    ),
    warn: vi.fn(),
  };
  registerReminderRuntime(api, dependencies);
  return { listeners, dependencies };
}

describe('registerReminderRuntime', () => {
  it('reconciles on worker evaluation, install, startup, and preference changes', async () => {
    const { listeners, dependencies } = register();

    listeners.installed?.();
    listeners.startup?.();
    listeners.storage?.({ unrelated: {} }, 'local');
    listeners.storage?.({ [PREFERENCES_STORAGE_KEY]: {} }, 'sync');
    listeners.storage?.({ [PREFERENCES_STORAGE_KEY]: {} }, 'local');

    await vi.waitFor(() => expect(dependencies.service.reconcile).toHaveBeenCalledTimes(4));
    expect(dependencies.dailyPlanService.reconcile).toHaveBeenCalledTimes(4);
    // Install and startup catch up at once; a preference change does not touch birthdays.
    expect(dependencies.birthdayService.reconcile).toHaveBeenCalledTimes(2);
    // The worker start, which an alarm may cause at night, holds a missed day.
    expect(dependencies.birthdayService.reconcileOnWorkerStart).toHaveBeenCalledOnce();
  });

  it('reports a failed birthday worker-start check without an unhandled rejection', async () => {
    const reconcileOnWorkerStart = vi.fn(async () => {
      throw new Error('db');
    });
    const warn = vi.fn();
    registerReminderRuntime(
      {
        alarms: { onAlarm: { addListener: () => undefined } },
        notifications: {
          onClicked: { addListener: () => undefined },
          onButtonClicked: { addListener: () => undefined },
        },
        runtime: {
          onInstalled: { addListener: () => undefined },
          onStartup: { addListener: () => undefined },
        },
        storage: { onChanged: { addListener: () => undefined } },
      },
      {
        service: { reconcile: vi.fn(async () => undefined), handleAlarm: vi.fn() },
        dailyPlanService: { reconcile: vi.fn(async () => undefined), handleAlarm: vi.fn() },
        birthdayService: {
          reconcile: vi.fn(async () => ({ enabled: true })),
          reconcileOnWorkerStart,
          handleAlarm: vi.fn(),
        },
        openReviewDashboard: vi.fn(async (): Promise<OpenDashboardResponse> => ({ ok: true })),
        openHomeDashboard: vi.fn(async (): Promise<OpenDashboardResponse> => ({ ok: true })),
        openBirthdayDashboard: vi.fn(async (): Promise<OpenDashboardResponse> => ({ ok: true })),
        warn,
      },
    );
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        '[ValRecall] Birthday reminder reconciliation failed.',
        expect.any(Error),
      ),
    );
  });

  it('routes the birthday alarms and the retry to the birthday service only', async () => {
    const { listeners, dependencies } = register();

    listeners.alarm?.({ name: BIRTHDAY_ALARM_NAME });
    listeners.alarm?.({ name: BIRTHDAY_WISH_ALARM_NAME });
    listeners.alarm?.({ name: BIRTHDAY_RETRY_ALARM_NAME });

    await vi.waitFor(() =>
      expect(dependencies.birthdayService.handleAlarm).toHaveBeenCalledTimes(3),
    );
    expect(dependencies.birthdayService.handleAlarm).toHaveBeenCalledWith(BIRTHDAY_ALARM_NAME);
    expect(dependencies.birthdayService.handleAlarm).toHaveBeenCalledWith(BIRTHDAY_WISH_ALARM_NAME);
    expect(dependencies.birthdayService.handleAlarm).toHaveBeenCalledWith(
      BIRTHDAY_RETRY_ALARM_NAME,
    );
    expect(dependencies.service.handleAlarm).not.toHaveBeenCalled();
    expect(dependencies.dailyPlanService.handleAlarm).not.toHaveBeenCalled();
  });

  it('opens the birthday list, or one birthday for its wish reminder', async () => {
    const { listeners, dependencies } = register();

    listeners.notification?.(BIRTHDAY_NOTIFICATION_ID);
    listeners.notification?.(BIRTHDAY_TEST_NOTIFICATION_ID);
    listeners.notification?.('valrecall.birthday-wish.birthday-one');
    listeners.notification?.('valrecall.birthday-wish.not valid');

    await vi.waitFor(() => expect(dependencies.openBirthdayDashboard).toHaveBeenCalledTimes(4));
    expect(vi.mocked(dependencies.openBirthdayDashboard).mock.calls).toEqual([
      [null],
      [null],
      ['birthday-one'],
      [null],
    ]);
    expect(dependencies.openHomeDashboard).not.toHaveBeenCalled();
    expect(dependencies.openReviewDashboard).not.toHaveBeenCalled();
  });

  it('reports a failed birthday check or open without an unhandled rejection', async () => {
    const { listeners, dependencies } = register();
    vi.mocked(dependencies.birthdayService.handleAlarm).mockRejectedValueOnce(new Error('db'));
    vi.mocked(dependencies.openBirthdayDashboard).mockResolvedValueOnce({
      ok: false,
      error: 'tab failed',
    });

    listeners.alarm?.({ name: BIRTHDAY_ALARM_NAME });
    listeners.notification?.(BIRTHDAY_NOTIFICATION_ID);

    await vi.waitFor(() => expect(dependencies.warn).toHaveBeenCalledTimes(2));
  });

  it('routes the two named alarms to separate services', async () => {
    const { listeners, dependencies } = register();

    listeners.alarm?.({ name: 'unrelated' });
    listeners.alarm?.({ name: REMINDER_ALARM_NAME });
    listeners.alarm?.({ name: NEXT_REVIEW_ALARM_NAME });
    listeners.alarm?.({ name: DAILY_PLAN_ALARM_NAME });

    await vi.waitFor(() =>
      expect(dependencies.service.handleAlarm).toHaveBeenCalledWith(REMINDER_ALARM_NAME),
    );
    expect(dependencies.service.handleAlarm).toHaveBeenCalledWith(NEXT_REVIEW_ALARM_NAME);
    expect(dependencies.service.handleAlarm).toHaveBeenCalledTimes(2);
    expect(dependencies.dailyPlanService.handleAlarm).toHaveBeenCalledWith(DAILY_PLAN_ALARM_NAME);
    expect(dependencies.dailyPlanService.handleAlarm).toHaveBeenCalledTimes(1);
  });

  it('opens Review for review notifications and Home for the Daily Plan only', async () => {
    const { listeners, dependencies } = register();

    listeners.notification?.('another-notification');
    listeners.notification?.(REVIEW_NOTIFICATION_ID);
    listeners.notification?.(TEST_NOTIFICATION_ID);
    listeners.notification?.(NEXT_REVIEW_NOTIFICATION_ID);
    listeners.notification?.(DAILY_PLAN_NOTIFICATION_ID);
    listeners.notification?.(DAILY_PLAN_TEST_NOTIFICATION_ID);

    listeners.notificationButton?.(NEXT_REVIEW_NOTIFICATION_ID, 0);
    listeners.notificationButton?.(NEXT_REVIEW_NOTIFICATION_ID, 1);

    await vi.waitFor(() => expect(dependencies.openReviewDashboard).toHaveBeenCalledTimes(4));
    expect(dependencies.openHomeDashboard).toHaveBeenCalledTimes(2);
  });

  it('contains reminder failures and reports them without an unhandled rejection', async () => {
    const { listeners, dependencies } = register();
    vi.mocked(dependencies.service.handleAlarm).mockRejectedValueOnce(new Error('db failed'));
    vi.mocked(dependencies.openReviewDashboard).mockRejectedValueOnce(new Error('tab failed'));
    vi.mocked(dependencies.dailyPlanService.handleAlarm).mockRejectedValueOnce(
      new Error('task db failed'),
    );
    vi.mocked(dependencies.openHomeDashboard).mockRejectedValueOnce(new Error('home failed'));

    listeners.alarm?.({ name: REMINDER_ALARM_NAME });
    listeners.alarm?.({ name: DAILY_PLAN_ALARM_NAME });
    listeners.notification?.(REVIEW_NOTIFICATION_ID);
    listeners.notification?.(DAILY_PLAN_NOTIFICATION_ID);

    await vi.waitFor(() => expect(dependencies.warn).toHaveBeenCalledTimes(4));
  });
});
