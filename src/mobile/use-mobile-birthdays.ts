import { useCallback, useEffect, useRef, useState } from 'react';

import {
  MobileBirthdayError,
  type MobileBirthdayMergeResult,
  type MobileBirthdayRepository,
  type MobileBirthdayState,
} from '../database/mobile-birthdays';
import type { BirthdayInput, BirthdayRecord } from '../models/birthday';
import type { BirthdayReminderChanges } from '../models/birthday-replica';
import {
  appBridge,
  BirthdayPublisher,
  notificationStatus,
  openAppSettings,
  requestNotifications,
  sendTestNotification,
  writeClipboard,
  type BirthdayPublishReport,
  type NativeAccess,
  type NotificationStatus,
} from './birthday-bridge';

/** What the birthday pages need from the phone's birthday store. */
export type MobileBirthdayRows = Pick<
  MobileBirthdayRepository,
  'load' | 'create' | 'update' | 'remove' | 'setFeature' | 'setReminders' | 'discardUnreadable'
>;

export interface MobileBirthdayServices {
  repository: MobileBirthdayRows;
  /** The Android app. Outside it nothing is published and the switch writes at once. */
  access?: NativeAccess;
}

export const SWITCH_OFF_FAILED = '提醒没关掉，请重试。';
export const BIRTHDAY_SAVE_FAILED = '生日没有保存，请重试。';
const SWITCH_FAILED = '开关没保存，请重试。';
const TEST_FAILED = '测试通知没发出，请重试。';
const SETTINGS_FAILED = '打不开系统设置，请重试。';

/** The store's own reason when it gave one; a failed write only says to try again. */
export function birthdayErrorText(error: unknown, fallback: string): string {
  return error instanceof MobileBirthdayError && error.code !== 'STORAGE_FAILED'
    ? error.message
    : fallback;
}

interface Options {
  services: MobileBirthdayServices | undefined;
  /** The phone's own date key: over the publish budget the farthest birthdays go first. */
  today: string;
  /** A local write the next sync should carry. */
  onChanged: () => void;
}

/**
 * The phone's birthdays for the pages: the stored rows, the reminder rules handed to the app, and
 * the notification permission. The rules are published after every load (a local change and a
 * sync merge both load again), on a foreground return and on 重试; never on a timer.
 *
 * Writes run one at a time. An action that returns undefined did not run because another was
 * still running.
 */
export function useMobileBirthdays({ services, today, onChanged }: Options) {
  const repository = services?.repository ?? null;
  const access = services?.access ?? appBridge;
  const [state, setState] = useState<MobileBirthdayState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());
  const [publishError, setPublishError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationStatus | null>(null);
  const [rejectedCount, setRejectedCount] = useState(0);
  const lock = useRef(false);
  const alive = useRef(true);
  const query = useRef(0);
  const publisher = useRef<BirthdayPublisher | null>(null);
  /** A switch-off publish is on its way: its report is read by the switch, not the page. */
  const switchingOff = useRef(false);
  /** A switch-off the person asked for failed: it is tried once more on the next return. */
  const retryOffOnResume = useRef(false);
  /** The switch value the shown switch error failed to reach. */
  const switchTarget = useRef<boolean | null>(null);
  const latest = useRef({ state, today, onChanged });
  latest.current = { state, today, onChanged };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      query.current++;
    };
  }, []);

  const reload = useCallback(async (): Promise<MobileBirthdayState | null> => {
    if (!repository) return null;
    const request = ++query.current;
    try {
      const next = await repository.load();
      if (alive.current && request === query.current) {
        setState(next);
        setLoadError('');
        // A sync brought the switch value a failed attempt was after: nothing is left to retry.
        if (switchTarget.current === next.settings.feature.enabled) {
          switchTarget.current = null;
          retryOffOnResume.current = false;
          setSwitchError(null);
        }
      }
      return next;
    } catch (error) {
      // A later read that fails keeps the rows already shown.
      if (alive.current && request === query.current)
        setLoadError(birthdayErrorText(error, '生日读取失败，请重试。'));
      return null;
    }
  }, [repository]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!repository) return;
    const writer = new BirthdayPublisher({
      access,
      onReport(report: BirthdayPublishReport) {
        if (!alive.current || switchingOff.current) return;
        setDropped(new Set(report.dropped));
        setPublishError(report.error);
      },
    });
    publisher.current = writer;
    return () => {
      writer.dispose();
      publisher.current = null;
    };
  }, [access, repository]);

  /** The app follows the stored rows; the publisher sends only when the rules changed. */
  const publishStored = useCallback(() => {
    const { state: current, today: day } = latest.current;
    if (!current || switchingOff.current) return;
    void publisher.current?.update({
      settings: current.settings,
      birthdays: current.birthdays,
      today: day,
    });
  }, []);

  useEffect(() => {
    publishStored();
  }, [state, today, publishStored]);

  const enabled = state?.settings.feature.enabled === true;
  const inApp = repository !== null && access.available();

  const refreshNotifications = useCallback(async (): Promise<NotificationStatus | null> => {
    try {
      const outcome = await notificationStatus(access);
      if (outcome.status !== 'done') return null;
      if (alive.current) setNotifications(outcome.value);
      return outcome.value;
    } catch {
      // The lines stay as they were; the next return asks again.
      return null;
    }
  }, [access]);

  useEffect(() => {
    if (enabled && inApp) void refreshNotifications();
  }, [enabled, inApp, refreshNotifications]);

  async function exclusive<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    try {
      return await work();
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function afterWrite() {
    await reload();
    latest.current.onChanged();
  }

  /** Runs a write and reports its failure as text: null once it is saved. */
  function attempt(work: () => Promise<unknown>, fallback: string) {
    return exclusive(async (): Promise<string | null> => {
      try {
        await work();
      } catch (error) {
        return birthdayErrorText(error, fallback);
      }
      await afterWrite();
      return null;
    });
  }

  /**
   * Switching off: the app gets the off rules first, and the switch is written only once it
   * stored them. On a failure the stored rules go to the app again, so it keeps reminding while
   * the switch reads on.
   */
  async function switchOff(byPerson: boolean): Promise<string | null> {
    const current = latest.current.state;
    if (!repository || !current) return SWITCH_FAILED;
    const writer = publisher.current;
    if (!writer || !access.available()) {
      try {
        await repository.setFeature(false);
      } catch (error) {
        return switchFailed(birthdayErrorText(error, SWITCH_FAILED), false);
      }
      switchSaved();
      await afterWrite();
      return null;
    }
    switchingOff.current = true;
    let report: BirthdayPublishReport | null = null;
    try {
      const input = {
        settings: { ...current.settings, feature: { ...current.settings.feature, enabled: false } },
        birthdays: current.birthdays,
        today: latest.current.today,
      };
      // Null means these rules were the last ones asked for; then they go out once more.
      report = (await writer.update(input)) ?? (await writer.retry());
    } finally {
      switchingOff.current = false;
    }
    let failure = SWITCH_OFF_FAILED;
    if (report?.stored && !report.rules.enabled) {
      try {
        await repository.setFeature(false);
        switchSaved();
        if (alive.current) {
          setPublishError(null);
          setDropped(new Set());
        }
        await afterWrite();
        return null;
      } catch (error) {
        failure = birthdayErrorText(error, SWITCH_FAILED);
      }
    } else if (report && latest.current.state?.settings.feature.enabled === false) {
      // A sync stored off while the app had not answered: the switch reads what was asked for,
      // and only the rules are left, behind the page's 重试.
      switchSaved();
      if (alive.current) {
        setDropped(new Set(report.dropped));
        setPublishError(report.error);
      }
      publishStored();
      return report.error;
    } else if (byPerson) retryOffOnResume.current = true;
    publishStored();
    return switchFailed(failure, false);
  }

  /**
   * Switch failures stay shown until the switch is saved here, or a sync stores the value the
   * failed attempt was after.
   */
  function switchFailed(text: string, target: boolean): string {
    switchTarget.current = target;
    if (alive.current) setSwitchError(text);
    return text;
  }

  function switchSaved(): void {
    switchTarget.current = null;
    retryOffOnResume.current = false;
    if (alive.current) setSwitchError(null);
  }

  async function switchOn(): Promise<string | null> {
    if (!repository) return SWITCH_FAILED;
    try {
      await repository.setFeature(true);
    } catch (error) {
      return switchFailed(birthdayErrorText(error, SWITCH_FAILED), true);
    }
    switchSaved();
    await afterWrite();
    return null;
  }

  /** The permission state after asking, or null when the app gave none. */
  async function askPermission(): Promise<NotificationStatus | null> {
    try {
      const outcome = await requestNotifications(access);
      if (outcome.status !== 'done') return null;
      if (alive.current) setNotifications(outcome.value);
      return outcome.value;
    } catch {
      return refreshNotifications();
    }
  }

  const resume = useRef<() => void>(() => undefined);
  resume.current = () => {
    const current = latest.current.state;
    // While another write runs, the switch-off waits for the return after this one.
    if (retryOffOnResume.current && !lock.current) {
      retryOffOnResume.current = false;
      if (current?.settings.feature.enabled) {
        void exclusive(() => switchOff(false));
        return;
      }
    }
    void publisher.current?.retry();
    if (current?.settings.feature.enabled && access.available()) void refreshNotifications();
  };
  useEffect(() => {
    if (!repository) return;
    const listener = () => resume.current();
    window.addEventListener('valrecall-app-resume', listener);
    return () => window.removeEventListener('valrecall-app-resume', listener);
  }, [repository]);

  return {
    available: repository !== null,
    state,
    loadError,
    /** The phone accepted a computer once, so birthdays can be read and written. */
    paired: state !== null && state.epoch !== null,
    enabled,
    busy,
    inApp,
    dropped,
    publishError,
    switchError,
    notifications,
    rejectedCount,
    reload,
    /** What this sync's pull merged, when it carried birthdays. */
    noteMerge(merge: MobileBirthdayMergeResult | undefined) {
      if (merge) setRejectedCount(merge.rejectedIds.length);
    },
    /** True once the app took the rules, so the publish error and its 重试 are gone. */
    async retryPublish(): Promise<boolean> {
      const report = await publisher.current?.retry();
      return report?.error === null;
    },
    has(id: string): boolean {
      return state?.birthdays.some((record) => record.id === id) ?? false;
    },
    /** The saved record, once the list shows it. Store errors are thrown with their reason. */
    create(input: BirthdayInput): Promise<BirthdayRecord | undefined> {
      return exclusive(async () => {
        const record = await repository!.create(input);
        await afterWrite();
        return record;
      });
    },
    update(id: string, input: BirthdayInput): Promise<BirthdayRecord | undefined> {
      return exclusive(async () => {
        const record = await repository!.update(id, input);
        await afterWrite();
        return record;
      });
    },
    remove(id: string) {
      return attempt(() => repository!.remove(id), '生日没删除，请重试。');
    },
    discardUnreadable() {
      return attempt(() => repository!.discardUnreadable(), '读取失败的生日没清除，请重试。');
    },
    setReminders(changes: BirthdayReminderChanges) {
      return attempt(() => repository!.setReminders(changes), '提醒没保存，请重试。');
    },
    /** Turning on is a tap, so it asks for the notification permission once the switch is on. */
    async setEnabled(next: boolean): Promise<string | null | undefined> {
      const result = await exclusive(() => (next ? switchOn() : switchOff(true)));
      // The system dialog may stay open for a while; the switch is already saved.
      if (next && result === null && access.available()) void askPermission();
      return result;
    },
    askPermission,
    /** An error to show, or null once the app posted the test notification. */
    async sendTest(): Promise<string | null> {
      try {
        const outcome = await sendTestNotification(access);
        return outcome.status === 'done' ? null : TEST_FAILED;
      } catch {
        return TEST_FAILED;
      }
    },
    /**
     * Opens the app's page in system settings. An error to show, or null once it is open; the
     * status is read again when the app comes back to the foreground.
     */
    async openAppSettings(): Promise<string | null> {
      try {
        const outcome = await openAppSettings(access);
        return outcome.status === 'done' ? null : SETTINGS_FAILED;
      } catch {
        return SETTINGS_FAILED;
      }
    },
    /** Through the app on a tap; in a browser preview, the page's own clipboard. */
    async copy(text: string): Promise<boolean> {
      try {
        const outcome = await writeClipboard(text, access);
        if (outcome.status === 'done') return true;
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export type MobileBirthdays = ReturnType<typeof useMobileBirthdays>;
