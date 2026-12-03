import type { BirthdayEntry } from '../models/birthday';
import type { BirthdaySettings } from '../models/birthday-replica';
import {
  BIRTHDAY_RULES_MAX_ROWS,
  birthdayReminderRules,
  sanitizeBirthdayRules,
  type BirthdayReminderRules,
} from '../models/birthday-reminders';
import { isRecord, isSyncId } from '../sync/protocol';
import { NativeBridgeError, nativeRequest } from './bridge';

/** The longest text the app copies, in UTF-16 code units, the same as a wish. */
export const CLIPBOARD_TEXT_MAX = 500;

/** How a module reaches the Android app. Tests pass their own. */
export interface NativeAccess {
  /** False in a browser preview, where no app answers. */
  available(): boolean;
  request: typeof nativeRequest;
}

export const appBridge: NativeAccess = {
  available: () => typeof window !== 'undefined' && window.ValRecallNative !== undefined,
  request: nativeRequest,
};

/** A request's result, or a sign that the page runs outside the app and nothing was sent. */
export type NativeOutcome<T> = { status: 'done'; value: T } | { status: 'not-in-app' };

export type NotificationPermissionState = 'granted' | 'denied' | 'default';

export interface NotificationStatus {
  permission: NotificationPermissionState;
  /** Whether exact alarms are available, so the wish reminder can arrive on time. */
  exact: boolean;
  /** Whether each notification channel is turned on. */
  channels: { birthdays: boolean; wish: boolean };
  /** Android 12+ pauses the app after a few unused months, which stops the reminders. */
  hibernation: boolean;
}

export interface BirthdayRulesReceipt {
  /** False when a newer publish already replaced these rules. */
  stored: boolean;
  /** Ids of rows the app refused. */
  dropped: string[];
}

const NOT_IN_APP: NativeOutcome<never> = Object.freeze({ status: 'not-in-app' });

function invalidReply(): never {
  throw new NativeBridgeError('App 回复无效，请重试。', 'INVALID_REPLY');
}

function hasKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

/** Bridge failures arrive as NativeBridgeError; a timeout or a closed bridge is one too. */
async function call(
  access: NativeAccess,
  type: Parameters<typeof nativeRequest>[0],
  payload: unknown,
): Promise<unknown> {
  try {
    return await access.request(type, payload);
  } catch (error) {
    if (error instanceof NativeBridgeError) throw error;
    throw new NativeBridgeError(
      error instanceof Error && error.message ? error.message : '连接失败，请重试。',
    );
  }
}

/** `{ stored, dropped }`, where every dropped id is one of the published rows. */
export function readRulesReceipt(
  value: unknown,
  publishedIds: ReadonlySet<string>,
): BirthdayRulesReceipt {
  if (!isRecord(value) || !hasKeys(value, ['dropped', 'stored'])) invalidReply();
  const { stored, dropped } = value;
  if (
    typeof stored !== 'boolean' ||
    !Array.isArray(dropped) ||
    dropped.length > BIRTHDAY_RULES_MAX_ROWS
  )
    invalidReply();
  const ids: string[] = [];
  for (const id of dropped as unknown[]) {
    if (!isSyncId(id) || !publishedIds.has(id) || ids.includes(id)) invalidReply();
    ids.push(id);
  }
  return { stored, dropped: ids };
}

export function readNotificationStatus(value: unknown): NotificationStatus {
  if (!isRecord(value) || !hasKeys(value, ['channels', 'exact', 'hibernation', 'permission']))
    invalidReply();
  const { permission, exact, channels, hibernation } = value;
  if (
    (permission !== 'granted' && permission !== 'denied' && permission !== 'default') ||
    typeof exact !== 'boolean' ||
    typeof hibernation !== 'boolean' ||
    !isRecord(channels) ||
    !hasKeys(channels, ['birthdays', 'wish']) ||
    typeof channels.birthdays !== 'boolean' ||
    typeof channels.wish !== 'boolean'
  )
    invalidReply();
  return {
    permission,
    exact,
    channels: { birthdays: channels.birthdays, wish: channels.wish },
    hibernation,
  };
}

function readEmptyReply(value: unknown): null {
  if (!isRecord(value) || Object.keys(value).length > 0) invalidReply();
  return null;
}

/** Hands the reminder rules to the app, which schedules the alarms. */
export async function publishBirthdayRules(
  sequence: number,
  rules: BirthdayReminderRules,
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<BirthdayRulesReceipt>> {
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw new NativeBridgeError('提醒序号无效。', 'INVALID_REQUEST');
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'birthdays.publish', { sequence, rules });
  const ids = new Set(rules.birthdays.map((row) => row.id));
  return { status: 'done', value: readRulesReceipt(reply, ids) };
}

export async function notificationStatus(
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<NotificationStatus>> {
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'notifications.status', {});
  return { status: 'done', value: readNotificationStatus(reply) };
}

/** Shows the system permission dialog where the system has one; answers with the new status. */
export async function requestNotifications(
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<NotificationStatus>> {
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'notifications.request', {});
  return { status: 'done', value: readNotificationStatus(reply) };
}

/** Opens the app's page in system settings; answers once it is open, not when it closes. */
export async function openAppSettings(
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<null>> {
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'notifications.settings', {});
  return { status: 'done', value: readEmptyReply(reply) };
}

export async function sendTestNotification(
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<null>> {
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'notifications.test', {});
  return { status: 'done', value: readEmptyReply(reply) };
}

/** Copies 1..500 UTF-16 units of text. Only call it from a tap. */
export async function writeClipboard(
  text: string,
  access: NativeAccess = appBridge,
): Promise<NativeOutcome<null>> {
  if (typeof text !== 'string' || text.length === 0)
    throw new NativeBridgeError('没有可复制的文字。', 'INVALID_REQUEST');
  if (text.length > CLIPBOARD_TEXT_MAX)
    throw new NativeBridgeError('文字太长，不能复制。', 'INVALID_REQUEST');
  if (!access.available()) return NOT_IN_APP;
  const reply = await call(access, 'clipboard.write', { text });
  return { status: 'done', value: readEmptyReply(reply) };
}

export interface BirthdayPublishInput {
  settings: BirthdaySettings;
  birthdays: readonly BirthdayEntry[];
  /** The phone's local date key; over the byte budget the farthest birthdays are left out first. */
  today: string;
}

export interface BirthdayPublishReport {
  /** The rules this publish sent. */
  rules: BirthdayReminderRules;
  /** True when the app stored these rules. */
  stored: boolean;
  /** Ids left out by the sanitiser or refused by the app, each once. */
  dropped: string[];
  /** What to show when the rules did not reach the app, otherwise null. */
  error: string | null;
}

export interface BirthdayPublisherOptions {
  access?: NativeAccess;
  /** Called after every finished publish. */
  onReport?: (report: BirthdayPublishReport) => void;
  /** The sanitiser's byte budget; the shared default unless a test needs a small one. */
  maxBytes?: number;
  /** The next sequence number; must grow on every call. */
  nextSequence?: () => number;
}

interface PreparedRules {
  rules: BirthdayReminderRules;
  dropped: string[];
  key: string;
}

let pageSequence = 0;
/** One counter for the page, so a publisher made later never reuses a lower number. */
function nextPageSequence(): number {
  pageSequence += 1;
  return pageSequence;
}

const PUBLISH_FAILED = '提醒没更新，请重试。';

/**
 * Keeps the app's reminder rules equal to the phone's birthdays. It publishes when the rules
 * change, and again only on retry(), which the page calls on a foreground return or a tap. There
 * is no timer and no retry loop: one publish runs at a time, and a change that arrives meanwhile
 * replaces any waiting one. Outside the app it sends nothing and reports nothing.
 */
export class BirthdayPublisher {
  private readonly access: NativeAccess;
  private readonly onReport: (report: BirthdayPublishReport) => void;
  private readonly maxBytes: number | undefined;
  private readonly nextSequence: () => number;
  private requestedKey: string | null = null;
  private latest: PreparedRules | null = null;
  private waiting: PreparedRules | null = null;
  private waiters: ((report: BirthdayPublishReport | null) => void)[] = [];
  private running = false;
  private disposed = false;
  private lastReport: BirthdayPublishReport | null = null;

  constructor(options: BirthdayPublisherOptions = {}) {
    this.access = options.access ?? appBridge;
    this.onReport = options.onReport ?? (() => undefined);
    this.maxBytes = options.maxBytes;
    this.nextSequence = options.nextSequence ?? nextPageSequence;
  }

  /** The latest finished publish, or null before the first one. */
  get report(): BirthdayPublishReport | null {
    return this.lastReport;
  }

  /**
   * Publishes when the rules differ from the last ones sent. Resolves with the report of the
   * publish that carried them, or null when nothing was sent.
   */
  update(input: BirthdayPublishInput): Promise<BirthdayPublishReport | null> {
    if (this.disposed || !this.access.available()) return Promise.resolve(null);
    const sanitized = sanitizeBirthdayRules(
      birthdayReminderRules(input.settings, input.birthdays),
      {
        today: input.today,
        ...(this.maxBytes === undefined ? {} : { maxBytes: this.maxBytes }),
      },
    );
    const prepared = { ...sanitized, key: JSON.stringify(sanitized.rules) };
    this.latest = prepared;
    if (prepared.key === this.requestedKey) return Promise.resolve(null);
    return this.enqueue(prepared);
  }

  /** Sends the latest rules again. */
  retry(): Promise<BirthdayPublishReport | null> {
    if (this.disposed || !this.access.available() || this.latest === null)
      return Promise.resolve(null);
    return this.enqueue(this.latest);
  }

  dispose(): void {
    this.disposed = true;
    this.waiting = null;
    for (const resolve of this.waiters.splice(0)) resolve(null);
  }

  private enqueue(prepared: PreparedRules): Promise<BirthdayPublishReport | null> {
    this.requestedKey = prepared.key;
    this.waiting = prepared;
    const result = new Promise<BirthdayPublishReport | null>((resolve) => {
      this.waiters.push(resolve);
    });
    void this.drain();
    return result;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Runs once per change that arrived during the previous publish, never on its own.
      while (!this.disposed && this.waiting !== null) {
        const prepared = this.waiting;
        const waiters = this.waiters.splice(0);
        this.waiting = null;
        const report = await this.send(prepared);
        if (this.disposed) {
          for (const resolve of waiters) resolve(null);
          return;
        }
        this.lastReport = report;
        this.onReport(report);
        for (const resolve of waiters) resolve(report);
      }
    } finally {
      this.running = false;
    }
  }

  private async send(prepared: PreparedRules): Promise<BirthdayPublishReport> {
    try {
      const outcome = await publishBirthdayRules(this.nextSequence(), prepared.rules, this.access);
      if (outcome.status === 'not-in-app')
        return { rules: prepared.rules, stored: false, dropped: prepared.dropped, error: null };
      const { stored, dropped } = outcome.value;
      return {
        rules: prepared.rules,
        stored,
        dropped: [...new Set([...prepared.dropped, ...dropped])],
        error: stored ? null : PUBLISH_FAILED,
      };
    } catch {
      return {
        rules: prepared.rules,
        stored: false,
        dropped: prepared.dropped,
        error: PUBLISH_FAILED,
      };
    }
  }
}
