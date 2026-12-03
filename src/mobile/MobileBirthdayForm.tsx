import { useState, type FormEvent } from 'react';

import {
  BIRTHDAY_NOTE_MAX,
  BIRTHDAY_WISH_MAX,
  BIRTHDAY_YEAR_MAX,
  BIRTHDAY_YEAR_MIN,
  type BirthdayInput,
  type BirthdayRecord,
} from '../models/birthday';
import { birthdayWishTimeLabel } from '../shared/birthday-copy';

/** The form element; the header's 保存 submits it. */
export const MOBILE_BIRTHDAY_FORM_ID = 'mobile-edit-birthday-form';

export interface BirthdayFormValues {
  name: string;
  month: string;
  day: string;
  birthYear: string;
  wish: string;
  note: string;
  wishReminder: boolean;
}

export type BirthdayEditorTarget = { mode: 'create' } | { mode: 'edit'; id: string };

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);
const EMPTY_FORM: BirthdayFormValues = {
  name: '',
  month: '',
  day: '',
  birthYear: '',
  wish: '',
  note: '',
  wishReminder: false,
};

function formFrom(record: BirthdayRecord): BirthdayFormValues {
  return {
    name: record.name,
    month: String(record.month),
    day: String(record.day),
    birthYear: record.birthYear === null ? '' : String(record.birthYear),
    wish: record.wish,
    note: record.note ?? '',
    wishReminder: record.wishReminder,
  };
}

/** Whatever does not read as a whole number stays NaN, so the shared rules name the field. */
export function birthdayInputFrom(values: BirthdayFormValues): BirthdayInput {
  const whole = (text: string) => (/^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : NaN);
  return {
    name: values.name,
    month: whole(values.month),
    day: whole(values.day),
    birthYear: values.birthYear.trim() === '' ? null : whole(values.birthYear),
    wish: values.wish,
    note: values.note,
    wishReminder: values.wishReminder,
  };
}

function sameTarget(left: BirthdayEditorTarget, right: BirthdayEditorTarget): boolean {
  return left.mode === 'create'
    ? right.mode === 'create'
    : right.mode === 'edit' && left.id === right.id;
}

/**
 * The one birthday form. It stays filled while its page is hidden, like the task form, so 返回
 * keeps what was typed; opening it for another birthday replaces it.
 */
export function useBirthdayEditor() {
  const [target, setTarget] = useState<BirthdayEditorTarget>({ mode: 'create' });
  const [values, setValues] = useState<BirthdayFormValues>(EMPTY_FORM);
  const [baseline, setBaseline] = useState<BirthdayFormValues>(EMPTY_FORM);
  const [issues, setIssues] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);

  function open(next: BirthdayEditorTarget, record: BirthdayRecord | null) {
    const form = record ? formFrom(record) : EMPTY_FORM;
    setTarget(next);
    setValues(form);
    setBaseline(form);
    setIssues([]);
    setError(null);
  }

  return {
    target,
    values,
    dirty,
    issues,
    error,
    open,
    reset: () => open({ mode: 'create' }, null),
    matches: (next: BirthdayEditorTarget) => sameTarget(target, next),
    change: (patch: Partial<BirthdayFormValues>) =>
      setValues((current) => ({ ...current, ...patch })),
    setIssues,
    setError,
  };
}

export type BirthdayEditor = ReturnType<typeof useBirthdayEditor>;

export function MobileBirthdayForm({
  editor,
  wishLeadMinutes,
  disabled,
  onSubmit,
  onDiscard,
}: {
  editor: BirthdayEditor;
  wishLeadMinutes: number;
  /** While saving, or before the phone accepted a computer. */
  disabled: boolean;
  onSubmit: () => void;
  onDiscard: () => void;
}) {
  const { values, change } = editor;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <>
      <form
        id={MOBILE_BIRTHDAY_FORM_ID}
        className="mobile-form mobile-module mobile-birthday-form"
        aria-label={editor.target.mode === 'edit' ? '编辑生日' : '添加生日'}
        noValidate
        onSubmit={submit}
      >
        {editor.issues.length > 0 && (
          <div className="mobile-error" role="alert">
            <ul className="mobile-birthday-issues">
              {editor.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
        {editor.error && (
          <div className="mobile-error" role="alert">
            <p>{editor.error}</p>
          </div>
        )}
        <fieldset disabled={disabled}>
          <label>
            名字
            <input
              name="birthday-name"
              autoComplete="off"
              value={values.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </label>
          <div className="mobile-birthday-date">
            <label>
              月
              <select
                name="birthday-month"
                value={values.month}
                onChange={(event) => change({ month: event.target.value })}
              >
                <option value="">—</option>
                {MONTHS.map((month) => (
                  <option key={month} value={String(month)}>
                    {month}
                  </option>
                ))}
              </select>
            </label>
            <label>
              日
              <select
                name="birthday-day"
                value={values.day}
                onChange={(event) => change({ day: event.target.value })}
              >
                <option value="">—</option>
                {DAYS.map((day) => (
                  <option key={day} value={String(day)}>
                    {day}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            出生年份（可选）
            <input
              name="birthday-year"
              inputMode="numeric"
              autoComplete="off"
              placeholder={`${BIRTHDAY_YEAR_MIN}–${BIRTHDAY_YEAR_MAX}`}
              value={values.birthYear}
              onChange={(event) => change({ birthYear: event.target.value })}
            />
          </label>
          <label>
            祝福语（可选）
            <textarea
              name="birthday-wish"
              maxLength={BIRTHDAY_WISH_MAX}
              value={values.wish}
              onChange={(event) => change({ wish: event.target.value })}
            />
          </label>
          <label>
            备注（可选）
            <textarea
              name="birthday-note"
              className="mobile-birthday-note-input"
              maxLength={BIRTHDAY_NOTE_MAX}
              value={values.note}
              onChange={(event) => change({ note: event.target.value })}
            />
          </label>
          <label className="mobile-birthday-check">
            <input
              type="checkbox"
              name="birthday-wish-reminder"
              checked={values.wishReminder}
              onChange={(event) => change({ wishReminder: event.target.checked })}
            />
            <span>卡点提醒</span>
            <span className="mobile-muted">{birthdayWishTimeLabel(wishLeadMinutes)}</span>
          </label>
        </fieldset>
      </form>
      <button
        type="button"
        className="mobile-text-button mobile-discard"
        disabled={disabled}
        onClick={onDiscard}
      >
        放弃
      </button>
    </>
  );
}
