import { describe, expect, it } from 'vitest';

import type { BirthdayEntry, BirthdayRecord } from './birthday';
import {
  DEFAULT_BIRTHDAY_SETTINGS,
  setBirthdayFeature,
  setBirthdayReminders,
} from './birthday-replica';
import {
  MAX_REMINDER_MILESTONES,
  MAX_REMINDER_WISHES,
  birthdayMilestoneMessage,
  birthdayReminderRules,
  birthdayWidgetLine,
  evaluateBirthdayReminders,
  nextBirthdayWakes,
  normalizeBirthdayReminderState,
  sanitizeBirthdayRules,
  truncateCodePoints,
  utf8ByteLength,
  type BirthdayReminderRules,
  type BirthdayReminderState,
  type BirthdayRuleRow,
} from './birthday-reminders';
import { addLocalCalendarDays } from './daily-task';

const both = { daily: true, wish: true };
const emptyState: BirthdayReminderState = {
  version: 1,
  lastEvaluationDate: null,
  milestones: {},
  wishes: [],
};

function row(overrides: Partial<BirthdayRuleRow> = {}): BirthdayRuleRow {
  return {
    id: 'birthday-one',
    name: '妈妈',
    month: 11,
    day: 21,
    wishReminder: false,
    ...overrides,
  };
}

function rules(
  birthdays: BirthdayRuleRow[],
  overrides: Partial<Omit<BirthdayReminderRules, 'birthdays'>> = {},
): BirthdayReminderRules {
  return {
    version: 1,
    enabled: true,
    dailyTime: '09:00',
    dayBefore: true,
    weekBefore: true,
    wishLeadMinutes: 5,
    birthdays,
    ...overrides,
  };
}

function record(id: string, overrides: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: 1970,
    wish: '生日快乐',
    note: '爱吃蛋糕',
    wishReminder: true,
    ...overrides,
  };
}

describe('birthday reminder rules', () => {
  it('publishes live records without the wish, the note or the birth year', () => {
    const settings = setBirthdayReminders(
      setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date('2026-11-14T00:00:00Z')),
      { dailyTime: '08:30', weekBefore: false, wishLeadMinutes: 10 },
      new Date('2026-11-14T00:00:00Z'),
    );
    const entries: BirthdayEntry[] = [
      record('birthday-two', { name: '小林', month: 2, day: 29, wishReminder: false }),
      { id: 'birthday-three', schemaVersion: 1, deleted: true, updatedAt: '2026-11-02T00:00:00Z' },
      record('birthday-one'),
    ];
    const published = birthdayReminderRules(settings, entries);
    expect(published).toEqual({
      version: 1,
      enabled: true,
      dailyTime: '08:30',
      dayBefore: true,
      weekBefore: false,
      wishLeadMinutes: 10,
      birthdays: [
        { id: 'birthday-one', name: '妈妈', month: 3, day: 5, wishReminder: true },
        { id: 'birthday-two', name: '小林', month: 2, day: 29, wishReminder: false },
      ],
    });
    expect(JSON.stringify(published)).not.toMatch(/生日快乐|爱吃蛋糕|1970/u);
  });

  it('publishes no birthdays while the feature is off', () => {
    expect(birthdayReminderRules(DEFAULT_BIRTHDAY_SETTINGS, [record('birthday-one')])).toEqual({
      version: 1,
      enabled: false,
      dailyTime: '09:00',
      dayBefore: true,
      weekBefore: true,
      wishLeadMinutes: 5,
      birthdays: [],
    });
  });
});

describe('birthday reminder state', () => {
  it('turns anything unreadable into an empty state', () => {
    for (const value of [null, undefined, 5, 'x', [], { milestones: [], wishes: {} }]) {
      expect(normalizeBirthdayReminderState(value)).toEqual(emptyState);
    }
  });

  it('drops only the malformed entries', () => {
    expect(
      normalizeBirthdayReminderState({
        version: 1,
        lastEvaluationDate: '2026-11-31',
        milestones: {
          'birthday-one|2026-11-14': 0,
          'birthday-two|2026-11-15': 7,
          bad: 1,
          'birthday-three|2026-02-30': 1,
          'birthday-four|2026-11-14': 3,
          'birthday-five|2026-11-14': '1',
          'a|b|c': 0,
          'birthday six|2026-11-14': 1,
        },
        wishes: ['birthday-one|2026-11-14', 7, 'bad', 'birthday-one|2026-11-14', 'x|2026-1-1'],
      }),
    ).toEqual({
      version: 1,
      lastEvaluationDate: null,
      milestones: { 'birthday-one|2026-11-14': 0, 'birthday-two|2026-11-15': 7 },
      wishes: ['birthday-one|2026-11-14'],
    });
    expect(
      normalizeBirthdayReminderState({ lastEvaluationDate: '2026-11-14' }).lastEvaluationDate,
    ).toBe('2026-11-14');
  });

  it('keeps at most 2000 markers of each kind and drops the oldest dates first', () => {
    const keys = Array.from(
      { length: 2001 },
      (_, index) => `birthday-${index}|${addLocalCalendarDays('2020-01-01', 2000 - index)}`,
    );
    const state = normalizeBirthdayReminderState({
      milestones: Object.fromEntries(keys.map((key) => [key, 7])),
      wishes: keys,
    });
    expect(Object.keys(state.milestones)).toHaveLength(MAX_REMINDER_MILESTONES);
    expect(state.wishes).toHaveLength(MAX_REMINDER_WISHES);
    // The last key holds the oldest date.
    expect(state.milestones).not.toHaveProperty([keys[2000] ?? '']);
    expect(state.wishes).not.toContain(keys[2000]);
    expect(state.wishes[0]).toBe(keys[1999]);
    expect(state.wishes.at(-1)).toBe(keys[0]);
  });
});

describe('birthday reminder evaluation', () => {
  it('refuses an invalid day or minute', () => {
    const input = { rules: rules([]), state: emptyState, canNotify: both };
    expect(() =>
      evaluateBirthdayReminders({ ...input, today: '2026-11-31', minuteOfDay: 0 }),
    ).toThrow();
    expect(() =>
      evaluateBirthdayReminders({ ...input, today: '2026-11-14', minuteOfDay: 1440 }),
    ).toThrow();
    expect(() =>
      evaluateBirthdayReminders({ ...input, today: '2026-11-14', minuteOfDay: -1 }),
    ).toThrow();
    expect(() =>
      evaluateBirthdayReminders({ ...input, today: '2026-11-14', minuteOfDay: 1.5 }),
    ).toThrow();
  });

  it('returns the same state untouched when switched off', () => {
    const state: BirthdayReminderState = { ...emptyState, lastEvaluationDate: '2020-01-01' };
    const result = evaluateBirthdayReminders({
      rules: rules([row({ month: 11, day: 14, wishReminder: true })], { enabled: false }),
      state,
      today: '2026-11-14',
      minuteOfDay: 30,
      canNotify: both,
    });
    expect(result.state).toBe(state);
    expect(result.milestone).toBeNull();
    expect(result.wishes).toEqual([]);
  });

  it('sends only the day itself when both leads are off', () => {
    const only = rules(
      [row({ month: 11, day: 15 }), row({ id: 'birthday-two', name: '小林', month: 11, day: 14 })],
      {
        dayBefore: false,
        weekBefore: false,
      },
    );
    const result = evaluateBirthdayReminders({
      rules: only,
      state: { ...emptyState, lastEvaluationDate: '2026-11-13' },
      today: '2026-11-14',
      minuteOfDay: 540,
      canNotify: both,
    });
    expect(result.milestone?.message).toBe('今天是小林的生日。');
    expect(result.milestone?.birthdayIds).toEqual(['birthday-two']);
    expect(result.state.milestones).toEqual({ 'birthday-two|2026-11-14': 0 });
  });

  it('sends nothing today for a birthday added after the daily check', () => {
    const result = evaluateBirthdayReminders({
      rules: rules([row({ month: 11, day: 14 })]),
      state: { ...emptyState, lastEvaluationDate: '2026-11-14' },
      today: '2026-11-14',
      minuteOfDay: 720,
      canNotify: both,
    });
    expect(result.milestone).toBeNull();
    expect(result.state.milestones).toEqual({});
  });

  it('sends a held wish once the channel works again inside the window', () => {
    const ticked = rules([row({ month: 11, day: 15, wishReminder: true })]);
    const held = evaluateBirthdayReminders({
      rules: ticked,
      state: emptyState,
      today: '2026-11-14',
      minuteOfDay: 1436,
      canNotify: { daily: true, wish: false },
    });
    expect(held.wishes).toEqual([]);
    expect(held.state.wishes).toEqual([]);
    const sent = evaluateBirthdayReminders({
      rules: ticked,
      state: held.state,
      today: '2026-11-15',
      minuteOfDay: 20,
      canNotify: both,
    });
    expect(sent.wishes).toEqual([
      {
        birthdayId: 'birthday-one',
        date: '2026-11-15',
        title: 'ValRecall 生日',
        message: '今天是妈妈的生日。',
      },
    ]);
  });

  it('runs every day for a device that is only on before the daily time', () => {
    const daily = rules(
      Array.from({ length: 10 }, (_, index) =>
        row({ id: `birthday-${index}`, month: 11, day: 15 + index }),
      ),
    );
    let state: BirthdayReminderState = { ...emptyState, lastEvaluationDate: '2026-11-13' };
    for (let offset = 0; offset <= 10; offset += 1) {
      const today = addLocalCalendarDays('2026-11-14', offset);
      const result = evaluateBirthdayReminders({
        rules: daily,
        state,
        today,
        minuteOfDay: 480,
        canNotify: both,
      });
      if (offset > 0) {
        expect(result.state.milestones[`birthday-${offset - 1}|${today}`], today).toBe(0);
      }
      state = result.state;
    }
  });

  it('still runs the daily slot after a catch-up earlier the same morning', () => {
    const before = rules([row({ month: 11, day: 16 })]);
    const caughtUp = evaluateBirthdayReminders({
      rules: before,
      state: { ...emptyState, lastEvaluationDate: '2026-11-13' },
      today: '2026-11-15',
      minuteOfDay: 480,
      canNotify: both,
    });
    expect(caughtUp.milestone?.message).toBe('明天是妈妈的生日。');
    expect(caughtUp.state.lastEvaluationDate).toBe('2026-11-14');
    expect(
      nextBirthdayWakes({
        rules: before,
        state: caughtUp.state,
        today: '2026-11-15',
        minuteOfDay: 480,
      }).daily,
    ).toEqual({ date: '2026-11-15', minuteOfDay: 540 });

    const added = rules([
      row({ month: 11, day: 16 }),
      row({ id: 'birthday-two', name: '小林', month: 11, day: 15 }),
    ]);
    const early = evaluateBirthdayReminders({
      rules: added,
      state: caughtUp.state,
      today: '2026-11-15',
      minuteOfDay: 510,
      canNotify: both,
    });
    expect(early.milestone).toBeNull();
    const slot = evaluateBirthdayReminders({
      rules: added,
      state: early.state,
      today: '2026-11-15',
      minuteOfDay: 540,
      canNotify: both,
    });
    expect(slot.milestone).toEqual({
      title: 'ValRecall 生日',
      message: '今天是小林的生日。',
      birthdayIds: ['birthday-two'],
    });
    expect(slot.state.lastEvaluationDate).toBe('2026-11-15');
  });

  it('sends the day itself once when its wish goes out in the same evaluation', () => {
    const midnight = rules(
      [
        row({ month: 11, day: 15, wishReminder: true }),
        row({ id: 'birthday-two', name: '小林', month: 11, day: 15 }),
      ],
      { dailyTime: '00:00' },
    );
    const result = evaluateBirthdayReminders({
      rules: midnight,
      state: {
        ...emptyState,
        lastEvaluationDate: '2026-11-14',
        milestones: { 'birthday-one|2026-11-15': 1, 'birthday-two|2026-11-15': 1 },
      },
      today: '2026-11-15',
      minuteOfDay: 10,
      canNotify: both,
    });
    expect(result.milestone).toEqual({
      title: 'ValRecall 生日',
      message: '今天是小林的生日。',
      birthdayIds: ['birthday-two'],
    });
    expect(result.wishes.map((wish) => [wish.birthdayId, wish.message])).toEqual([
      ['birthday-one', '今天是妈妈的生日。'],
    ]);
    expect(result.state.milestones).toEqual({
      'birthday-one|2026-11-15': 0,
      'birthday-two|2026-11-15': 0,
    });

    // A catch-up after a restart in the first hour behaves the same way.
    const restarted = evaluateBirthdayReminders({
      rules: rules([row({ month: 11, day: 15, wishReminder: true })]),
      state: { ...emptyState, lastEvaluationDate: '2026-11-13' },
      today: '2026-11-15',
      minuteOfDay: 30,
      canNotify: both,
    });
    expect(restarted.milestone).toBeNull();
    expect(restarted.wishes).toHaveLength(1);
    expect(restarted.state.milestones).toEqual({ 'birthday-one|2026-11-15': 0 });
    expect(restarted.state.wishes).toEqual(['birthday-one|2026-11-15']);
  });

  it('leaves a missed slot to the daily time when the housekeeping wake runs', () => {
    const one = rules([row({ month: 11, day: 16 })]);
    const blocked = evaluateBirthdayReminders({
      rules: one,
      state: { ...emptyState, lastEvaluationDate: '2026-11-14' },
      today: '2026-11-15',
      minuteOfDay: 540,
      canNotify: { daily: false, wish: true },
    });
    expect(blocked.milestone).toBeNull();
    expect(
      nextBirthdayWakes({ rules: one, state: blocked.state, today: '2026-11-15', minuteOfDay: 540 })
        .daily,
    ).toEqual({ date: '2026-11-16', minuteOfDay: 1 });

    const night = evaluateBirthdayReminders({
      rules: one,
      state: blocked.state,
      today: '2026-11-16',
      minuteOfDay: 1,
      canNotify: both,
      housekeeping: true,
    });
    expect(night.milestone).toBeNull();
    expect(night.state).toEqual(blocked.state);
    expect(
      nextBirthdayWakes({ rules: one, state: night.state, today: '2026-11-16', minuteOfDay: 1 })
        .daily,
    ).toEqual({ date: '2026-11-16', minuteOfDay: 540 });
    const morning = evaluateBirthdayReminders({
      rules: one,
      state: night.state,
      today: '2026-11-16',
      minuteOfDay: 540,
      canNotify: both,
      housekeeping: true,
    });
    expect(morning.milestone?.message).toBe('今天是妈妈的生日。');

    // Any other trigger, such as a restart, still catches up at once.
    const restart = evaluateBirthdayReminders({
      rules: one,
      state: blocked.state,
      today: '2026-11-16',
      minuteOfDay: 1,
      canNotify: both,
    });
    expect(restart.milestone?.message).toBe('今天是妈妈的生日。');
  });

  it('always returns the wish keys by occurrence date, then key', () => {
    const result = evaluateBirthdayReminders({
      rules: rules([]),
      state: {
        ...emptyState,
        lastEvaluationDate: '2026-11-01',
        wishes: ['birthday-two|2026-11-20', 'birthday-one|2026-11-10', 'birthday-b|2026-11-20'],
      },
      today: '2026-11-14',
      minuteOfDay: 600,
      canNotify: { daily: false, wish: false },
    });
    expect(result.state.wishes).toEqual([
      'birthday-one|2026-11-10',
      'birthday-b|2026-11-20',
      'birthday-two|2026-11-20',
    ]);
  });

  it('keeps the state within its limits after an evaluation', () => {
    const keys = Array.from(
      { length: 2000 },
      (_, index) => `birthday-${index}|${addLocalCalendarDays('2026-11-14', index)}`,
    );
    const result = evaluateBirthdayReminders({
      rules: rules([row({ month: 11, day: 15, wishReminder: true })]),
      state: { ...emptyState, wishes: keys },
      today: '2026-11-14',
      minuteOfDay: 1435,
      canNotify: { daily: false, wish: true },
    });
    expect(result.wishes).toHaveLength(1);
    expect(result.state.wishes).toHaveLength(MAX_REMINDER_WISHES);
    expect(result.state.wishes).toContain('birthday-one|2026-11-15');
  });
});

describe('birthday reminder text', () => {
  it('cuts by code points and never splits a surrogate pair', () => {
    expect(truncateCodePoints('A🎂B', 2)).toBe('A🎂…');
    expect(truncateCodePoints('A🎂B', 3)).toBe('A🎂B');
    expect(truncateCodePoints('🎂', 1)).toBe('🎂');
    expect(() => truncateCodePoints('A', -1)).toThrow();
    expect(() => truncateCodePoints('A', 1.5)).toThrow();
  });

  it('writes nothing for no birthdays and cuts each shown name to twelve code points', () => {
    expect(birthdayMilestoneMessage([])).toBe('');
    expect(
      birthdayMilestoneMessage([
        { id: 'birthday-one', name: 'Alex Alex Alex Alex', daysUntil: 2 },
        { id: 'birthday-two', name: '小林', daysUntil: 2 },
      ]),
    ).toBe('2 天后是Alex Alex Al…、小林的生日。');
  });
});

describe('birthday wakes and widget line', () => {
  it('refuses an invalid moment', () => {
    expect(() =>
      nextBirthdayWakes({
        rules: rules([]),
        state: emptyState,
        today: '2026-11-14',
        minuteOfDay: 1440,
      }),
    ).toThrow();
    expect(() => birthdayWidgetLine(rules([]), '2026-02-29')).toThrow();
  });

  it('reads a malformed state leniently when choosing the next wake', () => {
    const wakes = nextBirthdayWakes({
      rules: rules([row({ month: 11, day: 15, wishReminder: true })]),
      state: { version: 1, lastEvaluationDate: null, milestones: {}, wishes: ['bad'] },
      today: '2026-11-14',
      minuteOfDay: 0,
    });
    expect(wakes).toEqual({
      daily: { date: '2026-11-14', minuteOfDay: 540 },
      wish: { date: '2026-11-14', minuteOfDay: 1435 },
    });
  });

  it('does not wake at once for an open wish window while the wish channel is blocked', () => {
    const ticked = rules([
      row({ id: 'birthday-two', name: '小林', month: 11, day: 15, wishReminder: true }),
      row({ month: 11, day: 21, wishReminder: true }),
    ]);
    const input = { rules: ticked, state: emptyState, today: '2026-11-14', minuteOfDay: 1436 };
    const blocked = { daily: true, wish: false };
    expect(nextBirthdayWakes(input).wish).toEqual({ date: '2026-11-14', minuteOfDay: 1436 });
    expect(nextBirthdayWakes({ ...input, canNotify: both }).wish).toEqual({
      date: '2026-11-14',
      minuteOfDay: 1436,
    });
    expect(nextBirthdayWakes({ ...input, canNotify: blocked }).wish).toEqual({
      date: '2026-11-20',
      minuteOfDay: 1435,
    });
    expect(
      nextBirthdayWakes({ ...input, today: '2026-11-15', minuteOfDay: 30, canNotify: blocked })
        .wish,
    ).toEqual({ date: '2026-11-20', minuteOfDay: 1435 });
    expect(
      nextBirthdayWakes({
        ...input,
        rules: rules([row({ id: 'birthday-two', month: 11, day: 15, wishReminder: true })]),
        canNotify: blocked,
      }).wish,
    ).toEqual({ date: '2027-11-14', minuteOfDay: 1435 });
  });
});

describe('birthday publish sanitising', () => {
  it('counts UTF-8 bytes like an encoder does', () => {
    const encoder = new TextEncoder();
    for (const text of ['', 'Alex', '妈妈', '🎂', 'é', '{"name":"妈妈🎂"}']) {
      expect(utf8ByteLength(text), text).toBe(encoder.encode(text).length);
    }
  });

  it('rebuilds rows without extra keys', () => {
    const source = rules([{ ...row(), wish: '生日快乐', birthYear: 1970 } as BirthdayRuleRow]);
    expect(sanitizeBirthdayRules(source).rules.birthdays).toEqual([row()]);
  });

  it('lists an id as dropped only when no row with that id is published', () => {
    const kept = row();
    expect(sanitizeBirthdayRules(rules([kept, row({ name: '小林' })]))).toEqual({
      rules: rules([kept]),
      dropped: [],
    });
    expect(sanitizeBirthdayRules(rules([row({ name: '' }), kept]))).toEqual({
      rules: rules([kept]),
      dropped: [],
    });
    expect(sanitizeBirthdayRules(rules([row({ name: '' }), row({ month: 13 })])).dropped).toEqual([
      'birthday-one',
    ]);
  });

  it('keeps at most 1000 rows', () => {
    const rows = Array.from({ length: 1001 }, (_, index) =>
      row({ id: `birthday-${String(index).padStart(4, '0')}` }),
    );
    const result = sanitizeBirthdayRules(rules(rows));
    expect(result.rules.birthdays).toHaveLength(1000);
    expect(result.dropped).toEqual(['birthday-1000']);
  });

  it('fits the byte budget by dropping the farthest birthdays one at a time', () => {
    const rows = Array.from({ length: 40 }, (_, index) =>
      row({
        id: `birthday-${index}`,
        name: '妈妈🎂',
        month: (index % 12) + 1,
        day: (index % 28) + 1,
      }),
    );
    const maxBytes = 2000;
    const result = sanitizeBirthdayRules(rules(rows), { maxBytes, today: '2026-11-14' });
    const size = utf8ByteLength(JSON.stringify(result.rules));
    expect(size).toBeLessThanOrEqual(maxBytes);
    expect(result.rules.birthdays.length + result.dropped.length).toBe(rows.length);
    const lastDropped = rows.find((item) => item.id === result.dropped.at(-1));
    expect(lastDropped).toBeDefined();
    const withLast = {
      ...result.rules,
      birthdays: [...result.rules.birthdays, lastDropped as BirthdayRuleRow],
    };
    expect(utf8ByteLength(JSON.stringify(withLast))).toBeGreaterThan(maxBytes);
  });

  it('refuses an invalid budget or day', () => {
    expect(() => sanitizeBirthdayRules(rules([]), { maxBytes: 0 })).toThrow();
    expect(() => sanitizeBirthdayRules(rules([]), { maxBytes: 1.5 })).toThrow();
    expect(() => sanitizeBirthdayRules(rules([]), { today: '2026-13-01' })).toThrow();
  });

  it('never stores a budget-sized request beyond the default', () => {
    const rows = Array.from({ length: 1000 }, (_, index) =>
      row({ id: `${'z'.repeat(95)}${String(index).padStart(5, '0')}`, name: '林'.repeat(40) }),
    );
    const result = sanitizeBirthdayRules(rules(rows));
    expect(result.dropped).toEqual([]);
    expect(utf8ByteLength(JSON.stringify(result.rules))).toBeLessThanOrEqual(400_000);
  });
});
