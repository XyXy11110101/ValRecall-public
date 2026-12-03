import { isRecord, isSyncId } from '../sync/protocol';
import {
  BIRTHDAY_NAME_MAX,
  MAX_ACCEPTED_LIVE_BIRTHDAYS,
  compareCodeUnits,
  hasControlCharacter,
  isBirthdayMonthDay,
  nextBirthdayOccurrence,
  occurrenceInYear,
  type BirthdayEntry,
} from './birthday';
import {
  DEFAULT_BIRTHDAY_SETTINGS,
  isBirthdayWishLead,
  type BirthdaySettings,
} from './birthday-replica';
import { addLocalCalendarDays, isLocalDateKey, isTaskTime } from './daily-task';

/**
 * Reminder rules shared with the phone's native code, which mirrors this module and replays the
 * same vectors. Time always arrives as a local date key plus a minute of the day (0..1439); each
 * caller converts from its own time zone.
 */
export const BIRTHDAY_RULES_VERSION = 1 as const;
export const BIRTHDAY_REMINDER_STATE_VERSION = 1 as const;
export const BIRTHDAY_REMINDER_TITLE = 'ValRecall 生日';
export const BIRTHDAY_RULES_MAX_BYTES = 400_000;
export const BIRTHDAY_RULES_MAX_ROWS = MAX_ACCEPTED_LIVE_BIRTHDAYS;
export const MAX_REMINDER_MILESTONES = 2000;
export const MAX_REMINDER_WISHES = 2000;
/** Markers are kept until this many days after the occurrence date. */
export const REMINDER_MARKER_DAYS = 2;
export const MILESTONE_NAMES_SHOWN = 3;
export const MILESTONE_NAME_CODE_POINTS = 12;
export const WIDGET_NAME_CODE_POINTS = 8;
export const WIDGET_WINDOW_DAYS = 7;
const MINUTES_PER_DAY = 1440;
/** On the birthday itself a missed wish reminder may still go out until 01:00. */
const WISH_WINDOW_END_MINUTE = 60;
const MILESTONE_LEADS = [0, 1, 7] as const;

export interface BirthdayRuleRow {
  id: string;
  name: string;
  month: number;
  day: number;
  wishReminder: boolean;
}

/** What the native side receives. It never gets the wish text, the note or the birth year. */
export interface BirthdayReminderRules {
  version: typeof BIRTHDAY_RULES_VERSION;
  enabled: boolean;
  dailyTime: string;
  dayBefore: boolean;
  weekBefore: boolean;
  wishLeadMinutes: number;
  birthdays: BirthdayRuleRow[];
}

/** Per-device memory of what was already notified. Keys are "<id>|<occurrence date>". */
export interface BirthdayReminderState {
  version: typeof BIRTHDAY_REMINDER_STATE_VERSION;
  /** The date of the latest daily slot already covered. */
  lastEvaluationDate: string | null;
  /** The smallest lead (0, 1 or 7 days) already notified for an occurrence. */
  milestones: Record<string, number>;
  /**
   * Wish keys already sent, sorted by occurrence date, then by key, comparing UTF-16 code units.
   * Every state this module builds keeps that order.
   */
  wishes: string[];
}

export interface BirthdayNotifyFlags {
  daily: boolean;
  wish: boolean;
}

export interface BirthdayEvaluationInput {
  rules: BirthdayReminderRules;
  state: BirthdayReminderState;
  today: string;
  minuteOfDay: number;
  canNotify: BirthdayNotifyFlags;
  /**
   * True when the run was started by the daily wake from nextBirthdayWakes (at the daily time or
   * at 00:01). Such a run sends a missed-slot catch-up only once today's daily time is reached, so
   * the 00:01 wake never notifies in the night. Any other start, such as a restart, an app start,
   * a publish, a permission grant or the wish wake, leaves it false and catches up at once.
   */
  housekeeping?: boolean | undefined;
}

export interface BirthdayMilestoneNotice {
  title: string;
  message: string;
  birthdayIds: string[];
}

export interface BirthdayWishNotice {
  birthdayId: string;
  date: string;
  title: string;
  message: string;
}

export interface BirthdayReminderEvaluation {
  state: BirthdayReminderState;
  milestone: BirthdayMilestoneNotice | null;
  wishes: BirthdayWishNotice[];
}

export interface BirthdayMoment {
  date: string;
  minuteOfDay: number;
}

export interface BirthdayWakes {
  daily: BirthdayMoment;
  wish: BirthdayMoment | null;
}

export interface BirthdayMilestoneItem {
  id: string;
  name: string;
  daysUntil: number;
}

export interface BirthdayRulesSanitizeOptions {
  maxBytes?: number;
  /** When given, the farthest next occurrence is dropped first to fit the byte budget. */
  today?: string;
}

export interface SanitizedBirthdayRules {
  rules: BirthdayReminderRules;
  dropped: string[];
}

/** Live records only. A switched-off feature publishes no birthdays at all. */
export function birthdayReminderRules(
  settings: BirthdaySettings,
  entries: readonly BirthdayEntry[],
): BirthdayReminderRules {
  const enabled = settings.feature.enabled;
  const birthdays: BirthdayRuleRow[] = [];
  if (enabled) {
    for (const entry of entries) {
      if (entry.deleted) continue;
      birthdays.push({
        id: entry.id,
        name: entry.name,
        month: entry.month,
        day: entry.day,
        wishReminder: entry.wishReminder,
      });
    }
    birthdays.sort((left, right) => compareCodeUnits(left.id, right.id));
  }
  return {
    version: BIRTHDAY_RULES_VERSION,
    enabled,
    dailyTime: settings.reminders.dailyTime,
    dayBefore: settings.reminders.dayBefore,
    weekBefore: settings.reminders.weekBefore,
    wishLeadMinutes: settings.reminders.wishLeadMinutes,
    birthdays,
  };
}

/** Cuts `text` to `max` Unicode code points and adds "…" only when something was cut. */
export function truncateCodePoints(text: string, max: number): string {
  if (!Number.isInteger(max) || max < 0) throw new Error('Code point limit must be an integer.');
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max).join('')}…`;
}

export function reminderKey(id: string, date: string): string {
  return `${id}|${date}`;
}

/** The occurrence date of a well-formed key, otherwise null. */
function keyDate(key: string): string | null {
  const parts = key.split('|');
  if (parts.length !== 2) return null;
  const [id, date] = parts;
  return isSyncId(id) && isLocalDateKey(date) ? date : null;
}

function isMilestoneLead(value: unknown): value is number {
  return typeof value === 'number' && (MILESTONE_LEADS as readonly number[]).includes(value);
}

/** Sorted by occurrence date, then key; only the newest `limit` keys are kept. */
function newestKeys(keys: readonly string[], limit: number): string[] {
  const sorted = [...new Set(keys)]
    .map((key) => ({ key, date: keyDate(key) ?? '' }))
    .sort(
      (left, right) =>
        compareCodeUnits(left.date, right.date) || compareCodeUnits(left.key, right.key),
    )
    .map((item) => item.key);
  return sorted.length > limit ? sorted.slice(sorted.length - limit) : sorted;
}

function boundedMilestones(milestones: Readonly<Record<string, number>>): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const key of newestKeys(Object.keys(milestones), MAX_REMINDER_MILESTONES)) {
    const lead = milestones[key];
    if (lead !== undefined) kept[key] = lead;
  }
  return kept;
}

/** Drops malformed entries one by one, never a whole map, and applies the size limits. */
export function normalizeBirthdayReminderState(value: unknown): BirthdayReminderState {
  const source = isRecord(value) ? value : {};
  const milestones: Record<string, number> = {};
  if (isRecord(source.milestones)) {
    for (const [key, lead] of Object.entries(source.milestones)) {
      if (keyDate(key) !== null && isMilestoneLead(lead)) milestones[key] = lead;
    }
  }
  const wishes = Array.isArray(source.wishes)
    ? (source.wishes as unknown[]).filter(
        (key): key is string => typeof key === 'string' && keyDate(key) !== null,
      )
    : [];
  return {
    version: BIRTHDAY_REMINDER_STATE_VERSION,
    lastEvaluationDate: isLocalDateKey(source.lastEvaluationDate)
      ? source.lastEvaluationDate
      : null,
    milestones: boundedMilestones(milestones),
    wishes: newestKeys(wishes, MAX_REMINDER_WISHES),
  };
}

function clockMinutes(time: string): number {
  if (!isTaskTime(time)) throw new Error(`Invalid reminder time: ${time}`);
  const [hours, minutes] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

function assertMoment(today: string, minuteOfDay: number): void {
  if (!isLocalDateKey(today)) throw new Error(`Invalid local calendar date: ${today}`);
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= MINUTES_PER_DAY) {
    throw new Error('Minute of day must be an integer from 0 through 1439.');
  }
}

function occurrenceOf(row: BirthdayRuleRow, today: string): { date: string; daysUntil: number } {
  const { date, daysUntil } = nextBirthdayOccurrence({ ...row, birthYear: null }, today);
  return { date, daysUntil };
}

function enabledLeads(rules: BirthdayReminderRules): number[] {
  return [0, ...(rules.dayBefore ? [1] : []), ...(rules.weekBefore ? [7] : [])];
}

function dayLabel(daysUntil: number): string {
  if (daysUntil === 0) return '今天';
  if (daysUntil === 1) return '明天';
  return `${daysUntil} 天后`;
}

function byDaysThenName(left: BirthdayMilestoneItem, right: BirthdayMilestoneItem): number {
  return (
    left.daysUntil - right.daysUntil ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

/** One combined line: at most three names, grouped by day, then the count of the rest. */
export function birthdayMilestoneMessage(items: readonly BirthdayMilestoneItem[]): string {
  if (items.length === 0) return '';
  const ordered = [...items].sort(byDaysThenName);
  const shown = ordered.slice(0, MILESTONE_NAMES_SHOWN);
  const groups: { daysUntil: number; names: string[] }[] = [];
  for (const item of shown) {
    const name = truncateCodePoints(item.name, MILESTONE_NAME_CODE_POINTS);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.daysUntil === item.daysUntil) last.names.push(name);
    else groups.push({ daysUntil: item.daysUntil, names: [name] });
  }
  const text = groups
    .map((group) => `${dayLabel(group.daysUntil)}是${group.names.join('、')}的生日`)
    .join('，');
  const rest = ordered.length - shown.length;
  return rest > 0 ? `${text}，另有 ${rest} 人。` : `${text}。`;
}

/** Before midnight the minutes left are counted from the current clock; after it, "today". */
export function birthdayWishMessage(name: string, daysUntil: number, minuteOfDay: number): string {
  const shown = truncateCodePoints(name, MILESTONE_NAME_CODE_POINTS);
  if (daysUntil === 0) return `今天是${shown}的生日。`;
  return `还有 ${MINUTES_PER_DAY - minuteOfDay} 分钟就是${shown}的生日。`;
}

function pruneMilestones(
  milestones: Record<string, number>,
  cutoff: string,
): Record<string, number> {
  const kept: Record<string, number> = {};
  for (const [key, lead] of Object.entries(milestones)) {
    const date = keyDate(key);
    if (date !== null && date >= cutoff) kept[key] = lead;
  }
  return kept;
}

/**
 * One evaluation. The daily part runs for today's slot once the daily time is reached, and runs
 * at once as a catch-up when yesterday's slot was missed; it catches up by milestone (7, 1, 0 days
 * before). A catch-up before the daily time covers only yesterday's slot, so today's slot still
 * runs at the daily time, and markers keep it from repeating a notice. The wish part runs on
 * every call. When a birthday's wish goes out on the day itself, the same evaluation leaves that
 * birthday out of the milestone notice, whose line would say the same. A part whose notification
 * channel is unavailable does not run and does not touch its markers, so it can catch up later.
 * The returned state is normalised like normalizeBirthdayReminderState, except that switched-off
 * rules return the given state object unchanged.
 */
export function evaluateBirthdayReminders(
  input: BirthdayEvaluationInput,
): BirthdayReminderEvaluation {
  const { rules, today, minuteOfDay, canNotify } = input;
  assertMoment(today, minuteOfDay);
  if (!rules.enabled) return { state: input.state, milestone: null, wishes: [] };
  const state = normalizeBirthdayReminderState(input.state);
  const cutoff = addLocalCalendarDays(today, -REMINDER_MARKER_DAYS);
  let lastEvaluationDate = state.lastEvaluationDate;
  let milestones = { ...state.milestones };
  let wishKeys = [...state.wishes];
  const notified: BirthdayMilestoneItem[] = [];
  const wishes: BirthdayWishNotice[] = [];

  if (canNotify.daily) {
    const yesterday = addLocalCalendarDays(today, -1);
    const reached = minuteOfDay >= clockMinutes(rules.dailyTime);
    const missedSlot = lastEvaluationDate !== null && lastEvaluationDate < yesterday;
    const slotDue = reached && lastEvaluationDate !== today;
    const catchUp = !reached && missedSlot && input.housekeeping !== true;
    if (slotDue || catchUp) {
      const leads = enabledLeads(rules);
      for (const row of rules.birthdays) {
        const { date, daysUntil } = occurrenceOf(row, today);
        const due = leads.find((lead) => lead >= daysUntil);
        if (due === undefined) continue;
        const key = reminderKey(row.id, date);
        const marker = milestones[key];
        if (marker !== undefined && due >= marker) continue;
        milestones[key] = due;
        notified.push({ id: row.id, name: row.name, daysUntil });
      }
      milestones = pruneMilestones(milestones, cutoff);
      lastEvaluationDate = reached ? today : yesterday;
    } else if (lastEvaluationDate === null) {
      // One day of grace before the missed-slot rule can fire on a fresh state.
      lastEvaluationDate = yesterday;
    }
  }

  const wishedToday = new Set<string>();
  if (canNotify.wish) {
    const sent = new Set(wishKeys);
    const due: (BirthdayMilestoneItem & { date: string })[] = [];
    for (const row of rules.birthdays) {
      if (!row.wishReminder) continue;
      const { date, daysUntil } = occurrenceOf(row, today);
      const open =
        (daysUntil === 1 && minuteOfDay >= MINUTES_PER_DAY - rules.wishLeadMinutes) ||
        (daysUntil === 0 && minuteOfDay < WISH_WINDOW_END_MINUTE);
      const key = reminderKey(row.id, date);
      if (!open || sent.has(key)) continue;
      sent.add(key);
      wishKeys.push(key);
      due.push({ id: row.id, name: row.name, daysUntil, date });
    }
    for (const item of due.sort(byDaysThenName)) {
      if (item.daysUntil === 0) wishedToday.add(item.id);
      wishes.push({
        birthdayId: item.id,
        date: item.date,
        title: BIRTHDAY_REMINDER_TITLE,
        message: birthdayWishMessage(item.name, item.daysUntil, minuteOfDay),
      });
    }
    wishKeys = wishKeys.filter((key) => (keyDate(key) ?? '') >= cutoff);
  }

  // The marker is still written; only the duplicate line is left out.
  const announced = notified
    .filter((item) => item.daysUntil !== 0 || !wishedToday.has(item.id))
    .sort(byDaysThenName);
  const milestone: BirthdayMilestoneNotice | null =
    announced.length === 0
      ? null
      : {
          title: BIRTHDAY_REMINDER_TITLE,
          message: birthdayMilestoneMessage(announced),
          birthdayIds: announced.map((item) => item.id),
        };

  return {
    state: {
      version: BIRTHDAY_REMINDER_STATE_VERSION,
      lastEvaluationDate,
      milestones: boundedMilestones(milestones),
      wishes: newestKeys(wishKeys, MAX_REMINDER_WISHES),
    },
    milestone,
    wishes,
  };
}

function compareMoments(left: BirthdayMoment, right: BirthdayMoment): number {
  return compareCodeUnits(left.date, right.date) || left.minuteOfDay - right.minuteOfDay;
}

function nextWishWake(
  rules: BirthdayReminderRules,
  state: BirthdayReminderState,
  now: BirthdayMoment,
  wishAvailable: boolean,
): BirthdayMoment | null {
  const sent = new Set(state.wishes);
  const momentFor = (date: string): BirthdayMoment => ({
    date: addLocalCalendarDays(date, -1),
    minuteOfDay: MINUTES_PER_DAY - rules.wishLeadMinutes,
  });
  let earliest: BirthdayMoment | null = null;
  for (const row of rules.birthdays) {
    if (!row.wishReminder) continue;
    const occurrence = occurrenceOf(row, now.date);
    let moment = momentFor(occurrence.date);
    const passed = compareMoments(moment, now) <= 0;
    const windowClosed = occurrence.daysUntil === 0 && now.minuteOfDay >= WISH_WINDOW_END_MINUTE;
    if (
      windowClosed ||
      sent.has(reminderKey(row.id, occurrence.date)) ||
      (passed && !wishAvailable)
    ) {
      const year = Number(occurrence.date.slice(0, 4)) + 1;
      moment = momentFor(occurrenceInYear(row.month, row.day, year));
    } else if (passed) {
      moment = { ...now };
    }
    if (earliest === null || compareMoments(moment, earliest) < 0) earliest = moment;
  }
  return earliest;
}

/**
 * When to wake next. The daily wake is today's daily time while today's slot is pending,
 * otherwise the earlier of tomorrow's daily time and tomorrow at 00:01. The wish wake is the
 * earliest unsent wish moment, or now while a passed moment's window is still open. While the
 * wish channel is unavailable (`canNotify.wish` false) a passed moment is skipped for the
 * following year's, so a blocked channel never asks to wake at once again; the caller evaluates
 * again when the channel comes back. Without `canNotify` both channels count as available.
 */
export function nextBirthdayWakes(input: {
  rules: BirthdayReminderRules;
  state: BirthdayReminderState;
  today: string;
  minuteOfDay: number;
  canNotify?: BirthdayNotifyFlags | undefined;
}): BirthdayWakes {
  const { rules, today, minuteOfDay } = input;
  assertMoment(today, minuteOfDay);
  const state = normalizeBirthdayReminderState(input.state);
  const dailyMinute = clockMinutes(rules.dailyTime);
  const pending = minuteOfDay < dailyMinute && state.lastEvaluationDate !== today;
  const daily = pending
    ? { date: today, minuteOfDay: dailyMinute }
    : { date: addLocalCalendarDays(today, 1), minuteOfDay: Math.min(dailyMinute, 1) };
  const wishAvailable = input.canNotify?.wish ?? true;
  const wish = rules.enabled
    ? nextWishWake(rules, state, { date: today, minuteOfDay }, wishAvailable)
    : null;
  return { daily, wish };
}

/** The nearest birthday within seven days, for the home-screen widget. */
export function birthdayWidgetLine(rules: BirthdayReminderRules, today: string): string | null {
  if (!isLocalDateKey(today)) throw new Error(`Invalid local calendar date: ${today}`);
  if (!rules.enabled) return null;
  const near: BirthdayMilestoneItem[] = [];
  for (const row of rules.birthdays) {
    const { daysUntil } = occurrenceOf(row, today);
    if (daysUntil <= WIDGET_WINDOW_DAYS) near.push({ id: row.id, name: row.name, daysUntil });
  }
  const [first] = near.sort(byDaysThenName);
  if (first === undefined) return null;
  const count = near.filter((item) => item.daysUntil === first.daysUntil).length;
  const name = truncateCodePoints(first.name, WIDGET_NAME_CODE_POINTS);
  return `${dayLabel(first.daysUntil)}${name}${count > 1 ? `等 ${count} 人` : ''}生日`;
}

/** UTF-8 size of a string; a lone surrogate counts as the three bytes of its replacement. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function readRuleRow(value: unknown): BirthdayRuleRow | null {
  if (!isRecord(value)) return null;
  const { id, name, month, day, wishReminder } = value;
  if (
    !isSyncId(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > BIRTHDAY_NAME_MAX ||
    hasControlCharacter(name, false) ||
    typeof month !== 'number' ||
    typeof day !== 'number' ||
    !isBirthdayMonthDay(month, day) ||
    typeof wishReminder !== 'boolean'
  ) {
    return null;
  }
  return { id, name, month, day, wishReminder };
}

/**
 * Checks every row against the limits the native side enforces and keeps the request within a
 * UTF-8 byte budget. Rows keep their input order. `dropped` lists the string id of each row that
 * failed (in input order), then each row left out for the budget (in drop order); an id appears
 * once, and never when a row with that id is published.
 */
export function sanitizeBirthdayRules(
  rules: BirthdayReminderRules,
  options: BirthdayRulesSanitizeOptions = {},
): SanitizedBirthdayRules {
  const maxBytes = options.maxBytes ?? BIRTHDAY_RULES_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('Byte budget must be a positive integer.');
  }
  const today = options.today;
  if (today !== undefined && !isLocalDateKey(today)) {
    throw new Error(`Invalid local calendar date: ${today}`);
  }
  const source: unknown = rules;
  const record = isRecord(source) ? source : {};
  const defaults = DEFAULT_BIRTHDAY_SETTINGS.reminders;
  const base = {
    version: BIRTHDAY_RULES_VERSION,
    enabled:
      typeof record.enabled === 'boolean'
        ? record.enabled
        : DEFAULT_BIRTHDAY_SETTINGS.feature.enabled,
    dailyTime: isTaskTime(record.dailyTime) ? record.dailyTime : defaults.dailyTime,
    dayBefore: typeof record.dayBefore === 'boolean' ? record.dayBefore : defaults.dayBefore,
    weekBefore: typeof record.weekBefore === 'boolean' ? record.weekBefore : defaults.weekBefore,
    wishLeadMinutes: isBirthdayWishLead(record.wishLeadMinutes)
      ? record.wishLeadMinutes
      : defaults.wishLeadMinutes,
  };

  const rejected: string[] = [];
  const seen = new Set<string>();
  let rows: BirthdayRuleRow[] = [];
  const rawRows = Array.isArray(record.birthdays) ? (record.birthdays as unknown[]) : [];
  for (const raw of rawRows) {
    const row = readRuleRow(raw);
    if (row === null || seen.has(row.id) || rows.length >= BIRTHDAY_RULES_MAX_ROWS) {
      const id = isRecord(raw) ? raw.id : undefined;
      if (typeof id === 'string') rejected.push(id);
      continue;
    }
    seen.add(row.id);
    rows.push(row);
  }

  const budgetDropped: string[] = [];
  const sizes = new Map(rows.map((row) => [row, utf8ByteLength(JSON.stringify(row))]));
  let total = utf8ByteLength(JSON.stringify({ ...base, birthdays: [] }));
  for (const size of sizes.values()) total += size;
  total += Math.max(0, rows.length - 1);
  if (total > maxBytes) {
    const distance = (row: BirthdayRuleRow) =>
      today === undefined ? 0 : occurrenceOf(row, today).daysUntil;
    const order = [...rows].sort(
      (left, right) => distance(right) - distance(left) || compareCodeUnits(right.id, left.id),
    );
    const removed = new Set<BirthdayRuleRow>();
    let count = rows.length;
    for (const row of order) {
      if (total <= maxBytes) break;
      total -= (sizes.get(row) ?? 0) + (count > 1 ? 1 : 0);
      count -= 1;
      removed.add(row);
      budgetDropped.push(row.id);
    }
    rows = rows.filter((row) => !removed.has(row));
  }
  const published = new Set(rows.map((row) => row.id));
  const dropped = [...new Set([...rejected, ...budgetDropped])].filter((id) => !published.has(id));
  return { rules: { ...base, birthdays: rows }, dropped };
}
