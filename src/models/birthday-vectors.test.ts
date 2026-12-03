import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { nextBirthdayOccurrence } from './birthday';
import {
  BIRTHDAY_RULES_VERSION,
  birthdayMilestoneMessage,
  birthdayWidgetLine,
  birthdayWishMessage,
  evaluateBirthdayReminders,
  nextBirthdayWakes,
  sanitizeBirthdayRules,
  truncateCodePoints,
  type BirthdayMilestoneItem,
  type BirthdayNotifyFlags,
  type BirthdayReminderEvaluation,
  type BirthdayReminderRules,
  type BirthdayReminderState,
  type BirthdayRulesSanitizeOptions,
  type BirthdayWakes,
  type SanitizedBirthdayRules,
} from './birthday-reminders';

interface EvaluateCase {
  case: string;
  rules: BirthdayReminderRules;
  state: BirthdayReminderState;
  steps: {
    today: string;
    minuteOfDay: number;
    canNotify: BirthdayNotifyFlags;
    housekeeping?: boolean;
    rules?: BirthdayReminderRules;
    expected: BirthdayReminderEvaluation;
  }[];
}

interface RepeatedRow {
  count: number;
  idPrefix: string;
  idDigits: number;
  row: Record<string, unknown>;
}

interface SanitizeCase {
  case: string;
  rules: unknown;
  repeatRow?: RepeatedRow;
  options?: BirthdayRulesSanitizeOptions;
  expected: SanitizedBirthdayRules & { keptRepeatedRows?: number };
}

function repeatedRows(repeat: RepeatedRow): Record<string, unknown>[] {
  return Array.from({ length: repeat.count }, (_, index) => ({
    id: `${repeat.idPrefix}${String(index).padStart(repeat.idDigits, '0')}`,
    ...repeat.row,
  }));
}

/** Expands a repeatRow case into the literal rules and expected result it stands for. */
function expandSanitizeCase(vector: SanitizeCase): {
  rules: unknown;
  expected: SanitizedBirthdayRules;
} {
  if (!vector.repeatRow) return { rules: vector.rules, expected: vector.expected };
  const rows = repeatedRows(vector.repeatRow);
  const rules = vector.rules as { birthdays: unknown[] };
  const { keptRepeatedRows, ...expected } = vector.expected;
  const kept = rows.slice(0, keptRepeatedRows ?? rows.length);
  return {
    rules: { ...rules, birthdays: [...rules.birthdays, ...rows] },
    expected: {
      ...expected,
      rules: { ...expected.rules, birthdays: [...expected.rules.birthdays, ...kept] },
    } as SanitizedBirthdayRules,
  };
}

type TextCase =
  | { case: string; kind: 'milestone'; items: BirthdayMilestoneItem[]; expected: string }
  | {
      case: string;
      kind: 'wish';
      name: string;
      daysUntil: number;
      minuteOfDay: number;
      expected: string;
    }
  | { case: string; kind: 'truncate'; text: string; max: number; expected: string };

interface BirthdayVectors {
  version: number;
  occurrence: {
    case: string;
    month: number;
    day: number;
    today: string;
    expected: { date: string; daysUntil: number };
  }[];
  evaluate: EvaluateCase[];
  wish: EvaluateCase[];
  wakes: {
    case: string;
    rules: BirthdayReminderRules;
    state: BirthdayReminderState;
    today: string;
    minuteOfDay: number;
    canNotify?: BirthdayNotifyFlags;
    expected: BirthdayWakes;
  }[];
  text: TextCase[];
  widgetLine: {
    case: string;
    rules: BirthdayReminderRules;
    today: string;
    expected: string | null;
  }[];
  sanitize: SanitizeCase[];
  sanitizeBudget: SanitizeCase[];
}

const vectorPath = join(dirname(fileURLToPath(import.meta.url)), 'birthday-vectors.json');
const vectors = JSON.parse(readFileSync(vectorPath, 'utf8')) as BirthdayVectors;

function replay(cases: readonly EvaluateCase[]) {
  for (const vector of cases) {
    let rules = vector.rules;
    let state = vector.state;
    vector.steps.forEach((step, index) => {
      rules = step.rules ?? rules;
      const result = evaluateBirthdayReminders({
        rules,
        state,
        today: step.today,
        minuteOfDay: step.minuteOfDay,
        canNotify: step.canNotify,
        housekeeping: step.housekeeping,
      });
      expect(result, `${vector.case}, step ${index + 1}`).toEqual(step.expected);
      state = result.state;
    });
  }
}

describe('shared birthday vectors', () => {
  it('carry the rules version and unique, non-empty case lists', () => {
    expect(vectors.version).toBe(BIRTHDAY_RULES_VERSION);
    const lists = [
      vectors.occurrence,
      vectors.evaluate,
      vectors.wish,
      vectors.wakes,
      vectors.text,
      vectors.widgetLine,
      vectors.sanitize,
      vectors.sanitizeBudget,
    ];
    for (const list of lists) {
      expect(list.length).toBeGreaterThan(0);
      const names = list.map((vector) => vector.case);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('replay occurrences', () => {
    for (const vector of vectors.occurrence) {
      const { date, daysUntil } = nextBirthdayOccurrence(
        { month: vector.month, day: vector.day, birthYear: null },
        vector.today,
      );
      expect({ date, daysUntil }, vector.case).toEqual(vector.expected);
    }
  });

  it('replay milestone evaluations step by step', () => {
    replay(vectors.evaluate);
  });

  it('replay wish evaluations step by step', () => {
    replay(vectors.wish);
  });

  it('replay wake times', () => {
    for (const vector of vectors.wakes) {
      const { rules, state, today, minuteOfDay, canNotify } = vector;
      expect(
        nextBirthdayWakes({ rules, state, today, minuteOfDay, canNotify }),
        vector.case,
      ).toEqual(vector.expected);
    }
  });

  it('replay notification text', () => {
    for (const vector of vectors.text) {
      let actual: string;
      if (vector.kind === 'milestone') actual = birthdayMilestoneMessage(vector.items);
      else if (vector.kind === 'wish') {
        actual = birthdayWishMessage(vector.name, vector.daysUntil, vector.minuteOfDay);
      } else actual = truncateCodePoints(vector.text, vector.max);
      expect(actual, vector.case).toBe(vector.expected);
    }
  });

  it('replay widget lines', () => {
    for (const vector of vectors.widgetLine) {
      expect(birthdayWidgetLine(vector.rules, vector.today), vector.case).toBe(vector.expected);
    }
  });

  it('replay publish sanitising', () => {
    for (const vector of [...vectors.sanitize, ...vectors.sanitizeBudget]) {
      const { rules, expected } = expandSanitizeCase(vector);
      const result = sanitizeBirthdayRules(rules as BirthdayReminderRules, vector.options);
      expect(result, vector.case).toEqual(expected);
    }
  });

  it('cover the 1000-row limit with a generated case', () => {
    const limit = vectors.sanitize.find((vector) => vector.repeatRow !== undefined);
    expect(limit?.repeatRow?.count).toBe(1001);
    expect(limit?.expected.keptRepeatedRows).toBe(1000);
  });

  it('keep the byte budget out of the lists the native mirror replays', () => {
    expect(vectors.sanitize.every((vector) => vector.options?.maxBytes === undefined)).toBe(true);
    expect(vectors.sanitizeBudget.every((vector) => vector.options?.maxBytes !== undefined)).toBe(
      true,
    );
  });
});
