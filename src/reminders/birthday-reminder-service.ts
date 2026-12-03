import { upcomingBirthdays, type BirthdayEntry } from '../models/birthday';
import type { BirthdaySettings } from '../models/birthday-replica';
import {
  BIRTHDAY_REMINDER_TITLE,
  birthdayMilestoneMessage,
  birthdayReminderRules,
  evaluateBirthdayReminders,
  nextBirthdayWakes,
  reminderKey,
  type BirthdayMoment,
  type BirthdayWishNotice,
  type BirthdayReminderEvaluation,
  type BirthdayReminderState,
  type BirthdayWakes,
} from '../models/birthday-reminders';
import { addLocalCalendarDays, localDateKey } from '../models/daily-task';
import { isSyncId } from '../sync/protocol';
import type { ReminderNotification } from './reminder-service';

/** The daily wake: the daily time, or 00:01 to tidy up. */
export const BIRTHDAY_ALARM_NAME = 'valrecall.birthday';
/** The wish wake: the next ticked birthday's moment before midnight. */
export const BIRTHDAY_WISH_ALARM_NAME = 'valrecall.birthday-wish';
/** One more try after a daily or wish wake could not read; it is never set again by itself. */
export const BIRTHDAY_RETRY_ALARM_NAME = 'valrecall.birthday-retry';
export const BIRTHDAY_NOTIFICATION_ID = 'valrecall.birthday-reminder';
/** Followed by the birthday's id, so each wish is its own notification. */
export const BIRTHDAY_WISH_NOTIFICATION_PREFIX = 'valrecall.birthday-wish.';
export const BIRTHDAY_TEST_NOTIFICATION_ID = 'valrecall.birthday-reminder-test';
/** Every birthday notification id starts with this; switching off clears them all. */
export const BIRTHDAY_NOTIFICATION_ID_PREFIX = 'valrecall.birthday';
/** After a failed read, the one retry comes this much later. */
export const BIRTHDAY_RETRY_DELAY_MS = 15 * 60_000;
/** After a failed daily wake, the daily wake waits for this minute of the next day. */
const FALLBACK_DAILY_MINUTE = 1;
/** A wake that has already passed is set this far ahead instead. */
const LATE_WAKE_DELAY_MS = 60_000;
const NO_BIRTHDAYS_MESSAGE = '还没有添加生日。';

export interface BirthdayReminderSource {
  settings: BirthdaySettings;
  entries: readonly BirthdayEntry[];
}

export interface BirthdayReminderPort {
  now(): Date;
  loadBirthdays(): Promise<BirthdayReminderSource>;
  loadState(): Promise<BirthdayReminderState>;
  saveState(state: BirthdayReminderState): Promise<void>;
  /** Whether this browser lets the extension show notifications at all. */
  notificationsAllowed(): Promise<boolean>;
  createAlarm(name: string, when: number): Promise<void>;
  clearAlarm(name: string): Promise<void>;
  createNotification(id: string, notification: ReminderNotification): Promise<void>;
  /** Clears every shown notification whose id starts with `prefix`. */
  clearNotifications(prefix: string): Promise<void>;
}

export interface BirthdayReconcileResult {
  enabled: boolean;
}

type Trigger = 'daily' | 'wish' | 'retry' | 'start' | 'other';

/** Where a page change to the switch was last announced; it outlives the service worker. */
export interface BirthdayFeatureMemory {
  /** The switch as last announced, or null when nothing readable is stored. */
  read(): Promise<boolean | null>;
  write(enabled: boolean): Promise<void>;
}

/** The local date and minute of the day the shared rules work in. */
export function birthdayMoment(now: Date): BirthdayMoment {
  return { date: localDateKey(now), minuteOfDay: now.getHours() * 60 + now.getMinutes() };
}

/** A rules moment back as a local time. One that has already passed is set a minute ahead. */
export function birthdayWakeTime(moment: BirthdayMoment, now: Date): number {
  const when = new Date(
    Number(moment.date.slice(0, 4)),
    Number(moment.date.slice(5, 7)) - 1,
    Number(moment.date.slice(8, 10)),
    Math.floor(moment.minuteOfDay / 60),
    moment.minuteOfDay % 60,
  ).getTime();
  return when > now.getTime() ? when : now.getTime() + LATE_WAKE_DELAY_MS;
}

/** The notification id of one birthday's wish reminder. */
export function birthdayWishNotificationId(birthdayId: string): string {
  return `${BIRTHDAY_WISH_NOTIFICATION_PREFIX}${birthdayId}`;
}

/** The birthday a wish notification is about, or null for any other id. */
export function birthdayIdFromWishNotification(notificationId: string): string | null {
  if (!notificationId.startsWith(BIRTHDAY_WISH_NOTIFICATION_PREFIX)) return null;
  const id = notificationId.slice(BIRTHDAY_WISH_NOTIFICATION_PREFIX.length);
  return isSyncId(id) ? id : null;
}

/** The test's text: the real nearest birthday, said the way the daily notice says it. */
export function birthdayTestMessage(entries: readonly BirthdayEntry[], today: string): string {
  const upcoming = upcomingBirthdays(entries, today);
  const first = upcoming[0];
  if (first === undefined) return NO_BIRTHDAYS_MESSAGE;
  return birthdayMilestoneMessage(
    upcoming
      .filter((item) => item.daysUntil === first.daysUntil)
      .map((item) => ({ id: item.record.id, name: item.record.name, daysUntil: item.daysUntil })),
  );
}

/**
 * Tells open pages when a refresh found the switch changed, so a second page follows it. The last
 * value is kept in `memory`, so a restarted service worker does not count an ordinary edit as a
 * change; when the memory cannot be read, it announces. With `alreadyTold`, pages have already
 * been told (a sync merge broadcasts by itself), so the value is only remembered. Never throws.
 */
export function createBirthdayFeatureAnnouncer(
  announce: () => void,
  memory: BirthdayFeatureMemory,
): (result: BirthdayReconcileResult, alreadyTold?: boolean) => Promise<void> {
  return async ({ enabled }, alreadyTold = false) => {
    const last = await memory.read().catch(() => null);
    if (last === enabled) return;
    if (!alreadyTold) announce();
    await memory.write(enabled).catch(() => undefined);
  };
}

/**
 * Desktop birthday reminders, with the same rules as the phone. Two one-shot alarms are rebuilt
 * after every evaluation. Evaluations run one at a time. The state is saved before anything is
 * shown, so a notification that went out is never sent twice. When the switch is off, both
 * alarms and every shown birthday notification are cleared and nothing is evaluated.
 */
export class BirthdayReminderService {
  private pendingOperation: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly port: BirthdayReminderPort,
    private readonly waitToRetryWish = () =>
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
  ) {}

  /** Install, browser start, a refresh from a page, a sync merge. A missed day catches up at once. */
  reconcile(): Promise<BirthdayReconcileResult> {
    return this.runOperation(() => this.evaluate('other'));
  }

  /**
   * A service worker start. An alarm usually starts the worker, so this runs just before onAlarm,
   * at any hour. Like the daily wake, it leaves a missed day to the daily time, so a night-time
   * wake never sends one.
   */
  reconcileOnWorkerStart(): Promise<BirthdayReconcileResult> {
    return this.runOperation(() => this.evaluate('start'));
  }

  async handleAlarm(name: string): Promise<void> {
    const trigger: Trigger | null =
      name === BIRTHDAY_ALARM_NAME
        ? 'daily'
        : name === BIRTHDAY_WISH_ALARM_NAME
          ? 'wish'
          : name === BIRTHDAY_RETRY_ALARM_NAME
            ? 'retry'
            : null;
    if (trigger === null) return;
    await this.runOperation(() => this.evaluate(trigger));
  }

  /** Reads the birthdays but no reminder state, and changes nothing. */
  async sendTestNotification(): Promise<void> {
    const { entries } = await this.port.loadBirthdays();
    await this.port.createNotification(BIRTHDAY_TEST_NOTIFICATION_ID, {
      title: BIRTHDAY_REMINDER_TITLE,
      message: birthdayTestMessage(entries, localDateKey(this.port.now())),
    });
  }

  private runOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pendingOperation.then(operation, operation);
    this.pendingOperation = result.catch(() => undefined);
    return result;
  }

  private async evaluate(trigger: Trigger): Promise<BirthdayReconcileResult> {
    const now = this.port.now();
    let source: BirthdayReminderSource;
    try {
      source = await this.port.loadBirthdays();
    } catch (error) {
      await this.keepWake(trigger, now);
      throw error;
    }
    if (!source.settings.feature.enabled) {
      await this.switchOff();
      return { enabled: false };
    }

    let state: BirthdayReminderState;
    let allowed: boolean;
    try {
      [state, allowed] = await Promise.all([
        this.port.loadState(),
        this.port.notificationsAllowed(),
      ]);
    } catch (error) {
      await this.keepWake(trigger, now);
      throw error;
    }
    const rules = birthdayReminderRules(source.settings, source.entries);
    const { date: today, minuteOfDay } = birthdayMoment(now);
    // Without permission neither part runs, so no marker is written and nothing is used up.
    const canNotify = { daily: allowed, wish: allowed };
    const result = evaluateBirthdayReminders({
      rules,
      state,
      today,
      minuteOfDay,
      canNotify,
      // A retry stands in for a wake and a worker start may be one, so they hold a night-time
      // catch-up the same way.
      housekeeping: trigger === 'daily' || trigger === 'retry' || trigger === 'start',
    });
    let saved = state;
    try {
      await this.port.saveState(result.state);
      saved = result.state;
      await this.notify(result, state);
    } finally {
      await this.schedule(
        nextBirthdayWakes({ rules, state: saved, today, minuteOfDay, canNotify }),
        now,
      );
    }
    return { enabled: true };
  }

  private postWish(wish: BirthdayWishNotice): Promise<void> {
    return this.port.createNotification(birthdayWishNotificationId(wish.birthdayId), {
      title: wish.title,
      message: wish.message,
    });
  }

  private async notify(
    result: BirthdayReminderEvaluation,
    previous: BirthdayReminderState,
  ): Promise<void> {
    const failures: unknown[] = [];
    if (result.milestone) {
      try {
        await this.port.createNotification(BIRTHDAY_NOTIFICATION_ID, {
          title: result.milestone.title,
          message: result.milestone.message,
        });
      } catch (error) {
        failures.push(error);
      }
    }
    const retry = new Set<string>();
    for (const wish of result.wishes) {
      try {
        await this.postWish(wish);
      } catch {
        retry.add(reminderKey(wish.birthdayId, wish.date));
      }
    }
    if (retry.size > 0) {
      await this.waitToRetryWish();
      if (await this.port.notificationsAllowed()) {
        const { settings, entries } = await this.port.loadBirthdays();
        const { date, minuteOfDay } = birthdayMoment(this.port.now());
        // Recheck edits, the switch and the time window. Persisted markers still protect later wakes.
        const due = evaluateBirthdayReminders({
          rules: birthdayReminderRules(settings, entries),
          state: previous,
          today: date,
          minuteOfDay,
          canNotify: { daily: false, wish: true },
        });
        for (const wish of due.wishes) {
          if (!retry.has(reminderKey(wish.birthdayId, wish.date))) continue;
          try {
            await this.postWish(wish);
          } catch (error) {
            failures.push(error);
          }
        }
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  private async schedule(wakes: BirthdayWakes, now: Date): Promise<void> {
    await this.port.createAlarm(BIRTHDAY_ALARM_NAME, birthdayWakeTime(wakes.daily, now));
    if (wakes.wish) {
      await this.port.createAlarm(BIRTHDAY_WISH_ALARM_NAME, birthdayWakeTime(wakes.wish, now));
    } else {
      await this.port.clearAlarm(BIRTHDAY_WISH_ALARM_NAME);
    }
  }

  /**
   * A failed read uses up nothing and keeps the alarms. A daily or wish wake that fails sets one
   * retry. A failed daily wake is gone, so it is also set for 00:01 the next day; the wish wake
   * needs no stand-in, because the daily wake comes by that time and sends a wish still due. A
   * failed retry sets nothing, so failures never chain.
   */
  private async keepWake(trigger: Trigger, now: Date): Promise<void> {
    if (trigger === 'other' || trigger === 'retry' || trigger === 'start') return;
    await this.port
      .createAlarm(BIRTHDAY_RETRY_ALARM_NAME, now.getTime() + BIRTHDAY_RETRY_DELAY_MS)
      .catch(() => undefined);
    if (trigger !== 'daily') return;
    const tomorrow = addLocalCalendarDays(localDateKey(now), 1);
    await this.port
      .createAlarm(
        BIRTHDAY_ALARM_NAME,
        birthdayWakeTime({ date: tomorrow, minuteOfDay: FALLBACK_DAILY_MINUTE }, now),
      )
      .catch(() => undefined);
  }

  private async switchOff(): Promise<void> {
    await Promise.all([
      this.port.clearAlarm(BIRTHDAY_ALARM_NAME),
      this.port.clearAlarm(BIRTHDAY_WISH_ALARM_NAME),
      this.port.clearAlarm(BIRTHDAY_RETRY_ALARM_NAME),
      this.port.clearNotifications(BIRTHDAY_NOTIFICATION_ID_PREFIX),
    ]);
  }
}
