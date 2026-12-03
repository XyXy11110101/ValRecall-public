import { describe, expect, it } from 'vitest';

import { validDateTime } from '../sync/contracts';
import {
  BIRTHDAY_NAME_MAX,
  BIRTHDAY_NOTE_MAX,
  BIRTHDAY_TASK_LEAD_DAYS,
  BIRTHDAY_WISH_MAX,
  createBirthdayRecord,
  birthdayInputIssues,
  birthdayTaskPlan,
  hasControlCharacter,
  isBirthdayMonthDay,
  isBirthdayTimestamp,
  nextBirthdayOccurrence,
  nextBirthdayStamp,
  normalizeBirthdayInput,
  occurrenceInYear,
  parseBirthdayEntry,
  readBirthdayEntry,
  tombstoneFor,
  upcomingBirthdays,
  updateBirthdayRecord,
  type BirthdayEntry,
  type BirthdayInput,
  type BirthdayRecord,
} from './birthday';

const stamp = '2026-11-14T09:00:00.000Z';

function input(overrides: Partial<BirthdayInput> = {}): BirthdayInput {
  return {
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: null,
    wish: '',
    note: null,
    wishReminder: false,
    ...overrides,
  };
}

function record(overrides: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id: 'birthday-one',
    schemaVersion: 1,
    deleted: false,
    createdAt: stamp,
    updatedAt: stamp,
    ...input(),
    ...overrides,
  };
}

describe('birthday timestamps', () => {
  it('agrees with the sync boundary date-time rule on every sample', () => {
    const samples: unknown[] = [
      '2026-11-14T09:00:00.000Z',
      '2026-11-14T09:00:00Z',
      '2026-11-14T09:00:00.120Z',
      '2028-02-29T23:59:59.999Z',
      '2026-02-29T00:00:00.000Z',
      '2026-11-14T24:00:00.000Z',
      '2026-11-14T09:00:00.00Z',
      '2026-11-14T09:00:00.000+08:00',
      '2026-11-14 09:00:00Z',
      '2026-11-14',
      '1970-01-01T00:00:00.000Z',
      '9999-12-31T23:59:59.999Z',
      '+010000-01-01T00:00:00.000Z',
      ' 2026-11-14T09:00:00Z',
      '',
      null,
      1_700_000_000_000,
    ];
    for (const sample of samples) {
      expect(isBirthdayTimestamp(sample), String(sample)).toBe(validDateTime(sample));
    }
  });
});

describe('birthday input', () => {
  it('trims text, turns CRLF into LF and stores an empty note as null', () => {
    expect(
      normalizeBirthdayInput(
        input({ name: '  小林 ', wish: '\r\n生日快乐\r\n明年见 ', note: '  \r\n ' }),
      ),
    ).toEqual(input({ name: '小林', wish: '生日快乐\n明年见', note: null }));
    expect(normalizeBirthdayInput(input({ note: ' 爱吃\r\n蛋糕 ' })).note).toBe('爱吃\n蛋糕');
    expect(normalizeBirthdayInput(input({ note: '' })).note).toBeNull();
  });

  it('checks the name on both sides of every limit', () => {
    expect(birthdayInputIssues(input({ name: '' }))).toEqual(['请填写名字。']);
    expect(birthdayInputIssues(input({ name: ' 　 ' }))).toEqual(['请填写名字。']);
    expect(birthdayInputIssues(input({ name: 'A' }))).toEqual([]);
    expect(birthdayInputIssues(input({ name: '林'.repeat(BIRTHDAY_NAME_MAX) }))).toEqual([]);
    expect(birthdayInputIssues(input({ name: '林'.repeat(BIRTHDAY_NAME_MAX + 1) }))).toEqual([
      '名字最多 40 个字。',
    ]);
    // An emoji outside the BMP is two UTF-16 units.
    expect(birthdayInputIssues(input({ name: '🎂'.repeat(20) }))).toEqual([]);
    expect(birthdayInputIssues(input({ name: `${'🎂'.repeat(20)}A` }))).toEqual([
      '名字最多 40 个字。',
    ]);
    expect(birthdayInputIssues(input({ name: 'Àlex 妈妈 🎂 小林' }))).toEqual([]);
    expect(birthdayInputIssues(input({ name: ` ${'林'.repeat(40)} ` }))).toEqual([]);
  });

  it('refuses control characters in the name, including line breaks, DEL and C1', () => {
    for (const name of ['妈\n妈', '妈\t妈', 'A\u0000', 'A\u007f', 'A\u0085', 'A\u009f']) {
      expect(birthdayInputIssues(input({ name })), JSON.stringify(name)).toEqual([
        '名字含有无效字符。',
      ]);
    }
    expect(birthdayInputIssues(input({ name: 'A B' }))).toEqual([]);
  });

  it('checks the wish length after normalisation and allows only line feeds', () => {
    expect(birthdayInputIssues(input({ wish: '' }))).toEqual([]);
    expect(birthdayInputIssues(input({ wish: 'w'.repeat(BIRTHDAY_WISH_MAX) }))).toEqual([]);
    expect(birthdayInputIssues(input({ wish: 'w'.repeat(BIRTHDAY_WISH_MAX + 1) }))).toEqual([
      '祝福语最多 500 个字。',
    ]);
    // 250 + CRLF + 249 is 501 units as typed and 500 once CRLF becomes LF.
    expect(
      birthdayInputIssues(input({ wish: `${'w'.repeat(250)}\r\n${'w'.repeat(249)}` })),
    ).toEqual([]);
    expect(birthdayInputIssues(input({ wish: '生日\n快乐' }))).toEqual([]);
    expect(birthdayInputIssues(input({ wish: '生日\r快乐' }))).toEqual(['祝福语含有无效字符。']);
    expect(birthdayInputIssues(input({ wish: '生日\t快乐' }))).toEqual(['祝福语含有无效字符。']);
  });

  it('checks the note on both sides of its limit', () => {
    expect(birthdayInputIssues(input({ note: null }))).toEqual([]);
    expect(birthdayInputIssues(input({ note: 'n' }))).toEqual([]);
    expect(birthdayInputIssues(input({ note: 'n'.repeat(BIRTHDAY_NOTE_MAX) }))).toEqual([]);
    expect(birthdayInputIssues(input({ note: 'n'.repeat(BIRTHDAY_NOTE_MAX + 1) }))).toEqual([
      '备注最多 200 个字。',
    ]);
    expect(birthdayInputIssues(input({ note: '爱吃\n蛋糕' }))).toEqual([]);
    expect(birthdayInputIssues(input({ note: '爱吃\u0007' }))).toEqual(['备注含有无效字符。']);
  });

  it('checks month and day with February 29 always allowed without a year', () => {
    expect(birthdayInputIssues(input({ month: 1, day: 1 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 12, day: 31 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 0 }))).toEqual(['月份无效。']);
    expect(birthdayInputIssues(input({ month: 13 }))).toEqual(['月份无效。']);
    expect(birthdayInputIssues(input({ month: 1.5 }))).toEqual(['月份无效。']);
    expect(birthdayInputIssues(input({ month: 4, day: 30 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 4, day: 31 }))).toEqual(['4月没有31日。']);
    expect(birthdayInputIssues(input({ month: 2, day: 30 }))).toEqual(['2月没有30日。']);
    expect(birthdayInputIssues(input({ month: 2, day: 29 }))).toEqual([]);
    expect(birthdayInputIssues(input({ day: 0 }))).toEqual(['日期无效。']);
    expect(birthdayInputIssues(input({ day: 32 }))).toEqual(['日期无效。']);
    expect(birthdayInputIssues(input({ day: 2.5 }))).toEqual(['日期无效。']);
    expect(isBirthdayMonthDay(2, 29)).toBe(true);
    expect(isBirthdayMonthDay(6, 31)).toBe(false);
    expect(isBirthdayMonthDay('2', 1)).toBe(false);
  });

  it('checks the birth year range and February 29 in a known year', () => {
    expect(birthdayInputIssues(input({ birthYear: 1900 }))).toEqual([]);
    expect(birthdayInputIssues(input({ birthYear: 2100 }))).toEqual([]);
    for (const birthYear of [1899, 2101, 1999.5, Number.NaN]) {
      expect(birthdayInputIssues(input({ birthYear }))).toEqual([
        '出生年份要在 1900 到 2100 之间。',
      ]);
    }
    expect(birthdayInputIssues(input({ month: 2, day: 29, birthYear: 2024 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 2, day: 29, birthYear: 2000 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 2, day: 29, birthYear: 2023 }))).toEqual([
      '2023年没有2月29日。',
    ]);
    expect(birthdayInputIssues(input({ month: 2, day: 29, birthYear: 1900 }))).toEqual([
      '1900年没有2月29日。',
    ]);
  });

  it('refuses a birth date after today only when today and the year are known', () => {
    const today = '2026-11-14';
    expect(birthdayInputIssues(input({ month: 11, day: 14, birthYear: 2026 }), today)).toEqual([]);
    expect(birthdayInputIssues(input({ month: 11, day: 15, birthYear: 2026 }), today)).toEqual([
      '出生日期不能晚于今天。',
    ]);
    expect(birthdayInputIssues(input({ month: 1, day: 1, birthYear: 2027 }), today)).toEqual([
      '出生日期不能晚于今天。',
    ]);
    expect(birthdayInputIssues(input({ month: 11, day: 15, birthYear: 2026 }))).toEqual([]);
    expect(birthdayInputIssues(input({ month: 11, day: 15, birthYear: null }), today)).toEqual([]);
    expect(() => birthdayInputIssues(input(), '2026-11-31')).toThrow('Invalid local calendar date');
  });

  it('reports every problem at once', () => {
    expect(
      birthdayInputIssues(
        input({ name: '', wish: 'w'.repeat(501), month: 4, day: 31, birthYear: 1800 }),
      ),
    ).toEqual([
      '请填写名字。',
      '祝福语最多 500 个字。',
      '4月没有31日。',
      '出生年份要在 1900 到 2100 之间。',
    ]);
  });

  it('finds C0, DEL and C1 controls and lets a line feed through only when asked', () => {
    expect(hasControlCharacter('A\nB', true)).toBe(false);
    expect(hasControlCharacter('A\nB', false)).toBe(true);
    expect(hasControlCharacter('A\u001fB', true)).toBe(true);
    expect(hasControlCharacter('A B', false)).toBe(false);
    expect(hasControlCharacter('🎂', false)).toBe(false);
  });
});

describe('birthday entry readers', () => {
  it('rebuilds a valid record and drops unknown keys', () => {
    const stored = { ...record({ birthYear: 1970, note: '爱吃蛋糕', wish: '生日快乐' }), extra: 1 };
    const entry = readBirthdayEntry(stored);
    expect(entry).toEqual(record({ birthYear: 1970, note: '爱吃蛋糕', wish: '生日快乐' }));
    expect(entry).not.toHaveProperty('extra');
  });

  it('rebuilds a tombstone without any name or text', () => {
    const tombstone = { id: 'birthday-one', schemaVersion: 1, deleted: true, updatedAt: stamp };
    expect(readBirthdayEntry({ ...tombstone, name: '妈妈', wish: '生日快乐' })).toEqual(tombstone);
  });

  it('applies only the documented normalisation', () => {
    expect(readBirthdayEntry(record({ name: ' 妈妈 ', wish: 'a\r\nb', note: ' ' }))).toEqual(
      record({ name: '妈妈', wish: 'a\nb', note: null }),
    );
  });

  it('rejects invalid stored data instead of repairing it', () => {
    const invalid: unknown[] = [
      null,
      'birthday',
      [],
      { ...record(), schemaVersion: 2 },
      { ...record(), id: '' },
      { ...record(), id: 'z'.repeat(101) },
      { ...record(), id: 'birthday one' },
      { ...record(), id: 'birthday|one' },
      { ...record(), updatedAt: '2026-11-14' },
      { ...record(), createdAt: 'yesterday' },
      { ...record(), deleted: undefined },
      { ...record(), deleted: 'false' },
      { ...record(), name: '' },
      { ...record(), name: '林'.repeat(41) },
      { ...record(), name: 7 },
      { ...record(), month: '3' },
      { ...record(), month: 2, day: 30 },
      { ...record(), month: 2, day: 29, birthYear: 2023 },
      { ...record(), birthYear: 1899 },
      { ...record(), birthYear: '1970' },
      { ...record(), wish: null },
      { ...record(), wish: 'w'.repeat(501) },
      { ...record(), note: 'n'.repeat(201) },
      { ...record(), note: 5 },
      { ...record(), wishReminder: 'yes' },
      { id: 'birthday-one', schemaVersion: 1, deleted: true, updatedAt: 'later' },
      { id: 'birthday-one', schemaVersion: 1, updatedAt: stamp },
    ];
    for (const value of invalid) {
      expect(readBirthdayEntry(value), JSON.stringify(value)).toBeNull();
      expect(() => parseBirthdayEntry(value)).toThrow('生日记录无效。');
    }
    expect(readBirthdayEntry({ ...record(), id: 'z'.repeat(100) })).not.toBeNull();
    expect(parseBirthdayEntry(record())).toEqual(record());
  });

  it('reads each field once and ignores inherited fields', () => {
    let idReads = 0;
    const shifty = Object.defineProperty({ ...record() }, 'id', {
      enumerable: true,
      get() {
        idReads += 1;
        return idReads === 1 ? 'birthday-one' : { length: 1 };
      },
    });
    expect(readBirthdayEntry(shifty)).toEqual(record());
    let stampReads = 0;
    const tombstone = Object.defineProperty(
      { id: 'birthday-one', schemaVersion: 1, deleted: true },
      'updatedAt',
      {
        enumerable: true,
        get() {
          stampReads += 1;
          return stampReads === 1 ? stamp : 'not a date';
        },
      },
    );
    expect(readBirthdayEntry(tombstone)).toEqual({
      id: 'birthday-one',
      schemaVersion: 1,
      deleted: true,
      updatedAt: stamp,
    });
    expect(readBirthdayEntry(Object.create(record()))).toBeNull();
  });

  it('gives null, or the strict error, when a field cannot be read', () => {
    const exploding = Object.defineProperty({ ...record() }, 'name', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(readBirthdayEntry(exploding)).toBeNull();
    expect(() => parseBirthdayEntry(exploding)).toThrow('生日记录无效。');
  });
});

describe('birthday writes', () => {
  const now = new Date('2026-11-14T09:30:00.000Z');

  it('creates a normalised record stamped with the clock', () => {
    expect(createBirthdayRecord('birthday-one', input({ name: ' 妈妈 ' }), now)).toEqual(
      record({ createdAt: now.toISOString(), updatedAt: now.toISOString() }),
    );
  });

  it('stamps after a previous tombstone even when its stamp is in the future', () => {
    const created = createBirthdayRecord('birthday-one', input(), now, '2026-11-14T10:00:00.000Z');
    expect(created.updatedAt).toBe('2026-11-14T10:00:00.001Z');
    expect(created.createdAt).toBe(created.updatedAt);
  });

  it('refuses invalid input and ids with the first message', () => {
    expect(() => createBirthdayRecord('birthday-one', input({ name: '' }), now)).toThrow(
      '请填写名字。',
    );
    expect(() => createBirthdayRecord('birthday one', input(), now)).toThrow('生日记录无效。');
  });

  it('keeps createdAt on an edit and follows the previous stamp', () => {
    const previous = record({ updatedAt: '2026-11-14T09:45:00.000Z' });
    const edited = updateBirthdayRecord(previous, input({ name: '小林' }), now);
    expect(edited.createdAt).toBe(stamp);
    expect(edited.updatedAt).toBe('2026-11-14T09:45:00.001Z');
    expect(edited.name).toBe('小林');
  });

  it('turns a record or a tombstone into a newer tombstone', () => {
    expect(tombstoneFor(record(), now)).toEqual({
      id: 'birthday-one',
      schemaVersion: 1,
      deleted: true,
      updatedAt: now.toISOString(),
    });
    const later: BirthdayEntry = {
      id: 'birthday-one',
      schemaVersion: 1,
      deleted: true,
      updatedAt: '2026-11-15T00:00:00Z',
    };
    expect(tombstoneFor(later, now).updatedAt).toBe('2026-11-15T00:00:00.001Z');
    expect(nextBirthdayStamp(null, now)).toBe('2026-11-14T09:30:00.000Z');
  });

  it('can still delete or edit a record stamped with the largest time', () => {
    const max = '9999-12-31T23:59:59.999Z';
    const stored = parseBirthdayEntry(record({ updatedAt: max }));
    expect(tombstoneFor(stored, now).updatedAt).toBe(max);
    expect(updateBirthdayRecord(record({ updatedAt: max }), input({ name: '小林' }), now)).toEqual(
      record({ updatedAt: max, name: '小林' }),
    );
  });
});

describe('birthday occurrences', () => {
  it('places February 29 on February 28 outside leap years', () => {
    expect(occurrenceInYear(2, 29, 2027)).toBe('2027-02-28');
    expect(occurrenceInYear(2, 29, 2028)).toBe('2028-02-29');
    expect(occurrenceInYear(2, 29, 2100)).toBe('2100-02-28');
    expect(occurrenceInYear(2, 29, 2000)).toBe('2000-02-29');
    expect(occurrenceInYear(12, 31, 2026)).toBe('2026-12-31');
    expect(() => occurrenceInYear(4, 31, 2026)).toThrow('Invalid birthday month or day.');
    expect(() => occurrenceInYear(4, 1, 0)).toThrow('Invalid birthday year.');
  });

  it('uses this year when the date is today or later and next year otherwise', () => {
    const birthday = { month: 11, day: 14, birthYear: null };
    expect(nextBirthdayOccurrence(birthday, '2026-11-14')).toEqual({
      date: '2026-11-14',
      daysUntil: 0,
      turningAge: null,
    });
    expect(nextBirthdayOccurrence(birthday, '2026-11-15')).toEqual({
      date: '2027-11-14',
      daysUntil: 364,
      turningAge: null,
    });
    expect(nextBirthdayOccurrence({ month: 1, day: 1, birthYear: null }, '2026-12-31')).toEqual({
      date: '2027-01-01',
      daysUntil: 1,
      turningAge: null,
    });
  });

  it('follows February 29 across leap and common years', () => {
    const leapling = { month: 2, day: 29, birthYear: 2000 };
    expect(nextBirthdayOccurrence(leapling, '2027-02-01')).toEqual({
      date: '2027-02-28',
      daysUntil: 27,
      turningAge: 27,
    });
    expect(nextBirthdayOccurrence(leapling, '2027-02-28').daysUntil).toBe(0);
    expect(nextBirthdayOccurrence(leapling, '2027-03-01')).toEqual({
      date: '2028-02-29',
      daysUntil: 365,
      turningAge: 28,
    });
  });

  it('gives the age being turned only from one year on', () => {
    expect(nextBirthdayOccurrence({ month: 3, day: 5, birthYear: 1970 }, '2026-11-14')).toEqual({
      date: '2027-03-05',
      daysUntil: 111,
      turningAge: 57,
    });
    expect(
      nextBirthdayOccurrence({ month: 1, day: 1, birthYear: 2026 }, '2026-01-01').turningAge,
    ).toBeNull();
    expect(
      nextBirthdayOccurrence({ month: 1, day: 1, birthYear: 2026 }, '2026-01-02').turningAge,
    ).toBe(1);
    expect(() => nextBirthdayOccurrence({ month: 1, day: 1, birthYear: null }, '2026-1-2')).toThrow(
      'Invalid local calendar date',
    );
  });

  it('lists live birthdays by days, then name by code unit, then id', () => {
    const entries: BirthdayEntry[] = [
      record({ id: 'birthday-four', name: '小林', month: 11, day: 20 }),
      record({ id: 'birthday-three', name: '妈妈', month: 11, day: 20 }),
      record({ id: 'birthday-two', name: 'Alex', month: 11, day: 20 }),
      record({ id: 'birthday-one', name: 'Alex', month: 11, day: 20 }),
      record({ id: 'birthday-five', name: '妈妈', month: 11, day: 14 }),
      record({ id: 'birthday-six', name: 'Alex', month: 1, day: 1 }),
      { id: 'birthday-seven', schemaVersion: 1, deleted: true, updatedAt: stamp },
    ];
    const listed = upcomingBirthdays(entries, '2026-11-14');
    expect(listed.map((item) => [item.record.id, item.daysUntil])).toEqual([
      ['birthday-five', 0],
      ['birthday-one', 6],
      ['birthday-two', 6],
      ['birthday-three', 6],
      ['birthday-four', 6],
      ['birthday-six', 48],
    ]);
    expect(upcomingBirthdays(entries, '2026-11-14', 6)).toHaveLength(5);
    expect(upcomingBirthdays(entries, '2026-11-14', 0).map((item) => item.date)).toEqual([
      '2026-11-14',
    ]);
    expect(upcomingBirthdays(entries, '2026-11-14', -1)).toEqual([]);
  });
});

describe('birthday todo plan', () => {
  const mother = { name: '妈妈', month: 11, day: 21, birthYear: 1970 };

  it('names the todo and dates it three days before the next birthday', () => {
    expect(BIRTHDAY_TASK_LEAD_DAYS).toBe(3);
    expect(birthdayTaskPlan(mother, '2026-11-14')).toEqual({
      title: '给妈妈准备生日',
      date: '2026-11-18',
    });
  });

  it('never dates the todo before today and moves to next year once the day has passed', () => {
    expect(birthdayTaskPlan(mother, '2026-11-20').date).toBe('2026-11-20');
    expect(birthdayTaskPlan(mother, '2026-11-21').date).toBe('2026-11-21');
    expect(birthdayTaskPlan(mother, '2026-11-22').date).toBe('2027-11-18');
    expect(
      birthdayTaskPlan({ name: 'Alex', month: 2, day: 29, birthYear: null }, '2027-02-01'),
    ).toEqual({ title: '给Alex准备生日', date: '2027-02-25' });
  });
});
