import { isRecord, isSyncId } from '../sync/protocol';
import { addLocalCalendarDays, calendarDaysBetween, isLocalDateKey } from './daily-task';

export const BIRTHDAY_SCHEMA_VERSION = 1 as const;
export const BIRTHDAY_NAME_MAX = 40;
export const BIRTHDAY_WISH_MAX = 500;
export const BIRTHDAY_NOTE_MAX = 200;
export const BIRTHDAY_YEAR_MIN = 1900;
export const BIRTHDAY_YEAR_MAX = 2100;
/** New records are refused once this many live birthdays exist. */
export const MAX_LIVE_BIRTHDAYS = 500;
/** Readers and merges accept up to this many live birthdays; the rest are refused by id. */
export const MAX_ACCEPTED_LIVE_BIRTHDAYS = 1000;
export const MAX_BIRTHDAY_TOMBSTONES = 500;

export interface BirthdayRecord {
  id: string;
  schemaVersion: typeof BIRTHDAY_SCHEMA_VERSION;
  deleted: false;
  createdAt: string;
  updatedAt: string;
  name: string;
  month: number;
  day: number;
  birthYear: number | null;
  wish: string;
  note: string | null;
  wishReminder: boolean;
}

/** A deletion marker. It keeps no name or text. */
export interface BirthdayTombstone {
  id: string;
  schemaVersion: typeof BIRTHDAY_SCHEMA_VERSION;
  deleted: true;
  updatedAt: string;
}

export type BirthdayEntry = BirthdayRecord | BirthdayTombstone;

export interface BirthdayInput {
  name: string;
  month: number;
  day: number;
  birthYear: number | null;
  wish: string;
  note: string | null;
  wishReminder: boolean;
}

export interface BirthdayOccurrence {
  date: string;
  daysUntil: number;
  turningAge: number | null;
}

export interface UpcomingBirthday extends BirthdayOccurrence {
  record: BirthdayRecord;
}

/** Days per month with February 29 always allowed, since a birth year may be unknown. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** The largest stamp the date-time rule accepts. It has no successor. */
export const BIRTHDAY_MAX_STAMP = '9999-12-31T23:59:59.999Z';
const MAX_STAMP_TIME = Date.parse(BIRTHDAY_MAX_STAMP);

/**
 * An own property of a stored object, read once. Inherited fields and a property whose access
 * throws both read as undefined, so a reader never sees a value change between check and use.
 */
export function ownField(value: Record<string, unknown>, key: string): unknown {
  try {
    return Object.hasOwn(value, key) ? value[key] : undefined;
  } catch {
    return undefined;
  }
}

/** The same rule as the sync boundary's date-time check, kept here so models stay independent. */
export function isBirthdayTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value))
    return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z')
  );
}

/**
 * The stamp for a local write: the later of `now` and one millisecond after the previous stamp.
 * A previous stamp from the future is followed, not refused, so an edit made after seeing another
 * device's version always wins against it. After BIRTHDAY_MAX_STAMP the write keeps that same
 * stamp instead of failing: a deletion still wins the tie, while an edit or a settings change is
 * then decided by the canonical JSON. Only an invalid clock or previous stamp throws.
 */
export function nextBirthdayStamp(previous: string | null, now: Date): string {
  const nowTime = now.getTime();
  if (!Number.isFinite(nowTime)) throw new Error('时间无效。');
  if (previous !== null && !isBirthdayTimestamp(previous)) throw new Error('时间无效。');
  const floor =
    previous === null
      ? Number.NEGATIVE_INFINITY
      : Math.min(Date.parse(previous) + 1, MAX_STAMP_TIME);
  const time = Math.max(nowTime, floor);
  const stamp =
    Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? new Date(time).toISOString() : '';
  if (!isBirthdayTimestamp(stamp)) throw new Error('时间无效。');
  return stamp;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Month 1..12 and a day that month can hold, with February 29 always allowed. */
export function isBirthdayMonthDay(month: unknown, day: unknown): boolean {
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    return false;
  }
  const limit = MONTH_DAYS[month - 1] ?? 0;
  return typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= limit;
}

/** C0 controls, DEL and C1 controls. A line feed passes only when `allowLineFeed` is set. */
export function hasControlCharacter(text: string, allowLineFeed: boolean): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a && allowLineFeed) continue;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function normalizeLines(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** Trims the text fields, turns CRLF into LF and stores an empty note as null. Nothing else. */
export function normalizeBirthdayInput(input: BirthdayInput): BirthdayInput {
  const note = input.note === null ? '' : normalizeLines(input.note).trim();
  return {
    name: input.name.trim(),
    month: input.month,
    day: input.day,
    birthYear: input.birthYear,
    wish: normalizeLines(input.wish).trim(),
    note: note ? note : null,
    wishReminder: input.wishReminder,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** One short Chinese message per problem in the normalised input. */
export function birthdayInputIssues(input: BirthdayInput, todayKey?: string): string[] {
  if (todayKey !== undefined && !isLocalDateKey(todayKey)) {
    throw new Error(`Invalid local calendar date: ${todayKey}`);
  }
  const value = normalizeBirthdayInput(input);
  const issues: string[] = [];
  if (!value.name) issues.push('请填写名字。');
  else if (value.name.length > BIRTHDAY_NAME_MAX) {
    issues.push(`名字最多 ${BIRTHDAY_NAME_MAX} 个字。`);
  }
  if (hasControlCharacter(value.name, false)) issues.push('名字含有无效字符。');
  if (value.wish.length > BIRTHDAY_WISH_MAX) issues.push(`祝福语最多 ${BIRTHDAY_WISH_MAX} 个字。`);
  if (hasControlCharacter(value.wish, true)) issues.push('祝福语含有无效字符。');
  if (value.note !== null) {
    if (value.note.length > BIRTHDAY_NOTE_MAX) issues.push(`备注最多 ${BIRTHDAY_NOTE_MAX} 个字。`);
    if (hasControlCharacter(value.note, true)) issues.push('备注含有无效字符。');
  }
  const { month, day, birthYear } = value;
  const monthValid = Number.isInteger(month) && month >= 1 && month <= 12;
  const dateValid = isBirthdayMonthDay(month, day);
  if (!monthValid) issues.push('月份无效。');
  else if (!dateValid) {
    issues.push(
      Number.isInteger(day) && day >= 1 && day <= 31 ? `${month}月没有${day}日。` : '日期无效。',
    );
  }
  if (birthYear !== null) {
    if (
      !Number.isInteger(birthYear) ||
      birthYear < BIRTHDAY_YEAR_MIN ||
      birthYear > BIRTHDAY_YEAR_MAX
    ) {
      issues.push(`出生年份要在 ${BIRTHDAY_YEAR_MIN} 到 ${BIRTHDAY_YEAR_MAX} 之间。`);
    } else if (month === 2 && day === 29 && !isLeapYear(birthYear)) {
      issues.push(`${birthYear}年没有2月29日。`);
    } else if (
      dateValid &&
      todayKey !== undefined &&
      `${birthYear}-${pad(month)}-${pad(day)}` > todayKey
    ) {
      issues.push('出生日期不能晚于今天。');
    }
  }
  return issues;
}

function readEntryFields(value: unknown): BirthdayEntry | null {
  if (!isRecord(value)) return null;
  const id = ownField(value, 'id');
  const schemaVersion = ownField(value, 'schemaVersion');
  const deleted = ownField(value, 'deleted');
  const updatedAt = ownField(value, 'updatedAt');
  if (
    schemaVersion !== BIRTHDAY_SCHEMA_VERSION ||
    !isSyncId(id) ||
    !isBirthdayTimestamp(updatedAt)
  ) {
    return null;
  }
  if (deleted === true) {
    return { id, schemaVersion: BIRTHDAY_SCHEMA_VERSION, deleted: true, updatedAt };
  }
  if (deleted !== false) return null;
  const createdAt = ownField(value, 'createdAt');
  const name = ownField(value, 'name');
  const month = ownField(value, 'month');
  const day = ownField(value, 'day');
  const birthYear = ownField(value, 'birthYear');
  const wish = ownField(value, 'wish');
  const note = ownField(value, 'note');
  const wishReminder = ownField(value, 'wishReminder');
  if (
    !isBirthdayTimestamp(createdAt) ||
    typeof name !== 'string' ||
    typeof month !== 'number' ||
    typeof day !== 'number' ||
    (birthYear !== null && typeof birthYear !== 'number') ||
    typeof wish !== 'string' ||
    (note !== null && typeof note !== 'string') ||
    typeof wishReminder !== 'boolean'
  ) {
    return null;
  }
  const input = normalizeBirthdayInput({ name, month, day, birthYear, wish, note, wishReminder });
  if (birthdayInputIssues(input).length > 0) return null;
  return {
    id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: false,
    createdAt,
    updatedAt,
    ...input,
  };
}

/**
 * Rebuilds a stored entry from its own known fields, each read once. Anything invalid or
 * unreadable gives null.
 */
export function readBirthdayEntry(value: unknown): BirthdayEntry | null {
  try {
    return readEntryFields(value);
  } catch {
    return null;
  }
}

export function parseBirthdayEntry(value: unknown): BirthdayEntry {
  const entry = readBirthdayEntry(value);
  if (entry === null) throw new Error('生日记录无效。');
  return entry;
}

function validInput(id: string, input: BirthdayInput): BirthdayInput {
  if (!isSyncId(id)) throw new Error('生日记录无效。');
  const value = normalizeBirthdayInput(input);
  const [issue] = birthdayInputIssues(value);
  if (issue !== undefined) throw new Error(issue);
  return value;
}

/** A new live record, or a live record replacing a tombstone whose stamp is `previousUpdatedAt`. */
export function createBirthdayRecord(
  id: string,
  input: BirthdayInput,
  now: Date,
  previousUpdatedAt: string | null = null,
): BirthdayRecord {
  const value = validInput(id, input);
  const stamp = nextBirthdayStamp(previousUpdatedAt, now);
  return {
    id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: false,
    createdAt: stamp,
    updatedAt: stamp,
    ...value,
  };
}

/** An edit of a live record. It keeps the original createdAt. */
export function updateBirthdayRecord(
  previous: BirthdayRecord,
  input: BirthdayInput,
  now: Date,
): BirthdayRecord {
  const value = validInput(previous.id, input);
  return {
    id: previous.id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: false,
    createdAt: previous.createdAt,
    updatedAt: nextBirthdayStamp(previous.updatedAt, now),
    ...value,
  };
}

export function tombstoneFor(entry: BirthdayEntry, now: Date): BirthdayTombstone {
  return {
    id: entry.id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: true,
    updatedAt: nextBirthdayStamp(entry.updatedAt, now),
  };
}

/** The date key of the birthday in `year`. February 29 falls on February 28 in other years. */
export function occurrenceInYear(month: number, day: number, year: number): string {
  if (!isBirthdayMonthDay(month, day)) throw new Error('Invalid birthday month or day.');
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error('Invalid birthday year.');
  const actualDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(actualDay)}`;
}

/** This year's occurrence when it is today or later, otherwise next year's. */
export function nextBirthdayOccurrence(
  record: Pick<BirthdayRecord, 'month' | 'day' | 'birthYear'>,
  todayKey: string,
): BirthdayOccurrence {
  if (!isLocalDateKey(todayKey)) throw new Error(`Invalid local calendar date: ${todayKey}`);
  const year = Number(todayKey.slice(0, 4));
  let occurrenceYear = year;
  let date = occurrenceInYear(record.month, record.day, year);
  if (date < todayKey) {
    occurrenceYear = year + 1;
    date = occurrenceInYear(record.month, record.day, occurrenceYear);
  }
  const age = record.birthYear === null ? null : occurrenceYear - record.birthYear;
  return {
    date,
    daysUntil: calendarDaysBetween(todayKey, date),
    turningAge: age !== null && age >= 1 ? age : null,
  };
}

/** A todo made from a birthday falls this many days before the next occurrence. */
export const BIRTHDAY_TASK_LEAD_DAYS = 3;

export interface BirthdayTaskPlan {
  title: string;
  /** Local date key of the one-off todo. */
  date: string;
}

/**
 * 加待办 from a birthday on either device: a one-off todo a few days before the next occurrence,
 * never before `today`. Each caller only fills its own todo form with it.
 */
export function birthdayTaskPlan(
  record: Pick<BirthdayRecord, 'name' | 'month' | 'day' | 'birthYear'>,
  today: string,
): BirthdayTaskPlan {
  const { date } = nextBirthdayOccurrence(record, today);
  const prepare = addLocalCalendarDays(date, -BIRTHDAY_TASK_LEAD_DAYS);
  return { title: `给${record.name}准备生日`, date: prepare < today ? today : prepare };
}

/** Compares by UTF-16 code units, the same on every device and in every locale. */
export function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function upcomingBirthdays(
  entries: readonly BirthdayEntry[],
  todayKey: string,
  windowDays?: number,
): UpcomingBirthday[] {
  const upcoming: UpcomingBirthday[] = [];
  for (const entry of entries) {
    if (entry.deleted) continue;
    const occurrence = nextBirthdayOccurrence(entry, todayKey);
    if (windowDays !== undefined && occurrence.daysUntil > windowDays) continue;
    upcoming.push({ record: entry, ...occurrence });
  }
  return upcoming.sort(
    (left, right) =>
      left.daysUntil - right.daysUntil ||
      compareCodeUnits(left.record.name, right.record.name) ||
      compareCodeUnits(left.record.id, right.record.id),
  );
}
