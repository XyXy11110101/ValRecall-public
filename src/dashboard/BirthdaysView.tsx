import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import type { BirthdayList, BirthdayRepository } from '../database/birthdays';
import { DatabaseError } from '../database/errors';
import {
  BIRTHDAY_YEAR_MAX,
  BIRTHDAY_YEAR_MIN,
  MAX_LIVE_BIRTHDAYS,
  birthdayInputIssues,
  upcomingBirthdays,
  type BirthdayInput,
  type BirthdayRecord,
} from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS } from '../models/birthday-replica';
import { localDateKey } from '../models/daily-task';
import {
  birthdayAgeLabel,
  birthdayCountdownLabel,
  birthdayDateLabel,
  birthdayWishTimeLabel,
} from '../shared/birthday-copy';
import { LiveStatus, Notice } from '../shared/components';
import { DISCARD_AND_LEAVE_QUESTION, useEditProtection } from '../shared/edit-protection';
import { useOperation } from '../shared/use-operation';
import { birthdayTaskDraft } from './birthday-task-draft';
import { birthdayRepository } from './services';
import type { TaskFormDraft } from './TaskForm';
import { useMinuteClock } from './useMinuteClock';
import './birthdays.css';

export type BirthdaysRepository = Pick<
  BirthdayRepository,
  'list' | 'create' | 'update' | 'remove' | 'discardUnreadable'
>;

/** Open the list at this birthday, once. */
export interface BirthdayFocusRequest {
  key: number;
  birthdayId: string;
}

interface BirthdayFormValues {
  name: string;
  month: string;
  day: string;
  birthYear: string;
  wish: string;
  note: string;
  wishReminder: boolean;
}

type Editor = { mode: 'create' } | { mode: 'edit'; record: BirthdayRecord };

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
const LIMIT_MESSAGE = `生日已有 ${MAX_LIVE_BIRTHDAYS} 个，不能再添加。`;
const GONE_MESSAGE = '这个生日已变化。';
const systemClock = () => new Date();
const writeClipboard = (text: string) => navigator.clipboard.writeText(text);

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

/** Whatever does not read as a number stays NaN, so the shared rules name the field. */
function inputFrom(values: BirthdayFormValues): BirthdayInput {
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

/** The store's own reason when it gave one; a failed write says only to try again. */
function saveError(error: unknown): string {
  return error instanceof DatabaseError &&
    error.code !== 'TRANSACTION_FAILED' &&
    error.code !== 'OPEN_FAILED'
    ? error.message
    : '生日没保存，请重试。';
}

export function BirthdaysView({
  revision,
  onChanged,
  onCreateTask,
  focusRequest = null,
  onFocusRequestConsumed = () => undefined,
  wishLeadMinutes = DEFAULT_BIRTHDAY_SETTINGS.reminders.wishLeadMinutes,
  onDirtyChange = () => undefined,
  repository = birthdayRepository,
  clock = systemClock,
  copyText = writeClipboard,
}: {
  revision: number;
  onChanged: () => void;
  /** 加待办: opens the todo form filled with this draft. */
  onCreateTask: (draft: TaskFormDraft) => void;
  focusRequest?: BirthdayFocusRequest | null;
  onFocusRequestConsumed?: () => void;
  wishLeadMinutes?: number;
  /** Whether the form holds unsaved changes; false again once this page is gone. */
  onDirtyChange?: (dirty: boolean) => void;
  repository?: BirthdaysRepository;
  clock?: () => Date;
  copyText?: (text: string) => Promise<void>;
}) {
  const now = useMinuteClock(clock);
  const today = localDateKey(now);
  const [list, setList] = useState<BirthdayList | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  // Each open gets a new form, so focus moves to 名字 even when a form was already open.
  const [formKey, setFormKey] = useState(0);
  const [values, setValues] = useState<BirthdayFormValues>(EMPTY_FORM);
  const [baseline, setBaseline] = useState<BirthdayFormValues>(EMPTY_FORM);
  const [issues, setIssues] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    text: string;
    tone: 'error' | 'warning';
    seq: number;
  } | null>(null);
  const [status, setStatus] = useState<{ text: string; seq: number } | null>(null);
  // Where focus goes once the form has closed or a row was deleted: null means the heading.
  const [focusTarget, setFocusTarget] = useState<{
    element: HTMLElement | null;
    seq: number;
  } | null>(null);
  const sequence = useRef(0);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const consumedFocusKey = useRef<number | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  // Set by 重试, whose notice goes away when the list loads.
  const retrying = useRef(false);
  const operation = useOperation();
  const dirty = editor !== null && JSON.stringify(values) !== JSON.stringify(baseline);
  useEditProtection({ dirty, busy: () => operation.pending.current });
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => reportDirty.current(dirty), [dirty]);
  useEffect(() => () => reportDirty.current(false), []);

  useEffect(() => {
    if (!focusTarget) return;
    const element = focusTarget.element?.isConnected ? focusTarget.element : headingRef.current;
    element?.focus();
  }, [focusTarget]);

  useEffect(() => {
    let active = true;
    let loaded = false;
    setLoading(true);
    void repository
      .list()
      .then((next) => {
        if (!active) return;
        setList(next);
        setLoadError(null);
        loaded = true;
      })
      .catch(() => {
        if (active) setLoadError('生日没加载出来。');
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        if (!retrying.current) return;
        retrying.current = false;
        moveFocus(loaded ? null : retryRef.current);
      });
    return () => {
      active = false;
    };
  }, [attempt, repository, revision]);

  // A wish reminder opens the page at its birthday, once, when the list is there.
  useEffect(() => {
    if (!focusRequest || !list || consumedFocusKey.current === focusRequest.key) return;
    consumedFocusKey.current = focusRequest.key;
    const row = [
      ...(listRef.current?.querySelectorAll<HTMLElement>('[data-birthday-id]') ?? []),
    ].find((element) => element.dataset.birthdayId === focusRequest.birthdayId);
    if (row) {
      row.scrollIntoView?.({ block: 'center' });
      row.focus();
    } else showNotice(GONE_MESSAGE, 'warning');
    onFocusRequestConsumed();
  }, [focusRequest, list]);

  const upcoming = useMemo(
    () => (list ? upcomingBirthdays(list.birthdays, today) : []),
    [list, today],
  );

  function announce(text: string) {
    setStatus({ text, seq: ++sequence.current });
  }

  function showNotice(text: string, tone: 'error' | 'warning' = 'error') {
    setNotice({ text, tone, seq: ++sequence.current });
  }

  function reload() {
    setAttempt((value) => value + 1);
  }

  /** Focus moves after the next render, once the form is gone. */
  function moveFocus(element: HTMLElement | null) {
    setFocusTarget({ element, seq: ++sequence.current });
  }

  function closeEditor(focus: HTMLElement | null = returnFocus.current) {
    setEditor(null);
    setValues(EMPTY_FORM);
    setBaseline(EMPTY_FORM);
    setIssues([]);
    setFormError(null);
    returnFocus.current = null;
    moveFocus(focus);
  }

  /** Only this form's own changes are asked about. */
  const keepsChanges = () => dirty && !window.confirm(DISCARD_AND_LEAVE_QUESTION);

  function openEditor(next: Editor, invoker: HTMLElement) {
    if (operation.pending.current || keepsChanges()) return;
    if (next.mode === 'create' && list && list.birthdays.length >= MAX_LIVE_BIRTHDAYS) {
      showNotice(LIMIT_MESSAGE);
      return;
    }
    const form = next.mode === 'edit' ? formFrom(next.record) : EMPTY_FORM;
    returnFocus.current = invoker;
    setNotice(null);
    setIssues([]);
    setFormError(null);
    setValues(form);
    setBaseline(form);
    setEditor(next);
    setFormKey((current) => current + 1);
  }

  function cancel() {
    if (operation.pending.current || keepsChanges()) return;
    closeEditor();
  }

  async function save() {
    if (!editor || operation.pending.current) return;
    const input = inputFrom(values);
    const found = birthdayInputIssues(input, today);
    setIssues(found);
    if (found.length > 0) return;
    if (!operation.begin()) return;
    setFormError(null);
    try {
      if (editor.mode === 'create') await repository.create(input);
      else await repository.update(editor.record.id, input);
      closeEditor();
      announce('已保存。');
      reload();
      onChanged();
    } catch (error) {
      setFormError(saveError(error));
    } finally {
      operation.finish();
    }
  }

  async function remove(record: BirthdayRecord) {
    if (operation.pending.current) return;
    if (!window.confirm(`删除「${record.name}」的生日？`)) return;
    if (!operation.begin()) return;
    try {
      await repository.remove(record.id);
      if (editor?.mode === 'edit' && editor.record.id === record.id) closeEditor(null);
      else moveFocus(null);
      announce('已删除。');
      reload();
      onChanged();
    } catch {
      showNotice('生日没删除，请重试。');
    } finally {
      operation.finish();
    }
  }

  async function discardUnreadable(count: number) {
    if (operation.pending.current) return;
    if (!window.confirm(`清除这 ${count} 条读取失败的生日？`)) return;
    if (!operation.begin()) return;
    try {
      await repository.discardUnreadable();
      // The 清除 button goes away with its notice.
      moveFocus(null);
      announce('已清除。');
      reload();
      onChanged();
    } catch {
      showNotice('读取失败的生日没清除，请重试。');
    } finally {
      operation.finish();
    }
  }

  async function copyWish(record: BirthdayRecord) {
    try {
      await copyText(record.wish);
      announce('已复制。');
    } catch {
      showNotice('祝福语没复制，请重试。');
    }
  }

  const busy = operation.busy;
  return (
    <section
      className="stack birthdays-view"
      aria-labelledby="birthdays-heading"
      aria-busy={loading || busy}
    >
      <div className="split birthdays-header">
        <h2
          className="dashboard-page-heading"
          id="birthdays-heading"
          tabIndex={-1}
          ref={headingRef}
        >
          生日
        </h2>
        <button
          className="button motion-press"
          disabled={busy || list === null}
          onClick={(event) => openEditor({ mode: 'create' }, event.currentTarget)}
        >
          添加生日
        </button>
      </div>
      <LiveStatus text={status?.text ?? null} seq={status?.seq ?? 0} />
      {notice && (
        <div className="motion-state-change" key={notice.seq}>
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
      {loadError && (
        <Notice tone="error">
          {loadError}{' '}
          <button
            ref={retryRef}
            className="button secondary small-button"
            disabled={loading}
            onClick={() => {
              retrying.current = true;
              reload();
            }}
          >
            重试
          </button>
        </Notice>
      )}
      {list && list.invalidCount > 0 && (
        <Notice tone="warning">
          有 {list.invalidCount} 条生日读取失败。{' '}
          <button
            className="button secondary small-button"
            disabled={busy}
            onClick={() => void discardUnreadable(list.invalidCount)}
          >
            清除
          </button>
        </Notice>
      )}
      {editor && (
        <BirthdayForm
          key={formKey}
          mode={editor.mode}
          values={values}
          issues={issues}
          error={formError}
          busy={busy}
          wishLeadMinutes={wishLeadMinutes}
          onChange={(change) => setValues((current) => ({ ...current, ...change }))}
          onSave={() => void save()}
          onCancel={cancel}
        />
      )}
      {list === null ? (
        loading && (
          <div className="card dashboard-loading-state" role="status">
            <span className="motion-loading-indicator" aria-hidden="true" />
            <span>正在加载生日…</span>
          </div>
        )
      ) : upcoming.length === 0 ? (
        <div className="empty-state motion-state-change">还没有生日。</div>
      ) : (
        <ul className="birthday-list" ref={listRef}>
          {upcoming.map(({ record, daysUntil, turningAge }) => {
            const nameId = `birthday-name-${record.id}`;
            const age = birthdayAgeLabel(turningAge);
            return (
              <li
                className="birthday-row"
                key={record.id}
                data-birthday-id={record.id}
                tabIndex={-1}
                aria-labelledby={nameId}
              >
                <div>
                  <h3 id={nameId}>{record.name}</h3>
                  <p className="birthday-row-facts">
                    <span>{birthdayDateLabel(record.month, record.day)}</span>
                    <span className="birthday-row-countdown">
                      {birthdayCountdownLabel(daysUntil)}
                    </span>
                    {age && <span>{age}</span>}
                    {record.wishReminder && (
                      <span className="muted small">
                        卡点提醒 {birthdayWishTimeLabel(wishLeadMinutes)}
                      </span>
                    )}
                  </p>
                  {record.note && <p className="muted small birthday-note">{record.note}</p>}
                  {record.wish && <p className="birthday-wish">{record.wish}</p>}
                </div>
                <div className="birthday-row-actions">
                  <button
                    className="button secondary small-button motion-press"
                    aria-describedby={nameId}
                    disabled={!record.wish}
                    onClick={() => void copyWish(record)}
                  >
                    复制祝福语
                  </button>
                  <button
                    className="button secondary small-button motion-press"
                    aria-describedby={nameId}
                    disabled={busy}
                    onClick={(event) => openEditor({ mode: 'edit', record }, event.currentTarget)}
                  >
                    编辑
                  </button>
                  <button
                    className="button secondary small-button motion-press"
                    aria-describedby={nameId}
                    disabled={busy}
                    onClick={() => onCreateTask(birthdayTaskDraft(record, today))}
                  >
                    加待办
                  </button>
                  <button
                    className="button danger small-button motion-press"
                    aria-describedby={nameId}
                    disabled={busy}
                    onClick={() => void remove(record)}
                  >
                    删除
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function BirthdayForm({
  mode,
  values,
  issues,
  error,
  busy,
  wishLeadMinutes,
  onChange,
  onSave,
  onCancel,
}: {
  mode: Editor['mode'];
  values: BirthdayFormValues;
  issues: readonly string[];
  error: string | null;
  busy: boolean;
  wishLeadMinutes: number;
  onChange: (change: Partial<BirthdayFormValues>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const nameRef = useRef<HTMLInputElement | null>(null);
  // The fields are disabled while saving, which drops focus; a failed save gives it back.
  const focusBeforeSave = useRef<HTMLElement | null>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);
  useEffect(() => {
    if (busy) return;
    const element = focusBeforeSave.current;
    focusBeforeSave.current = null;
    if (element?.isConnected && document.activeElement === document.body) element.focus();
  }, [busy]);

  const save = () => {
    focusBeforeSave.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onSave();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Enter ends a Chinese composition first; it must not also save.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (
      event.key === 'Enter' &&
      (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)
    ) {
      event.preventDefault();
      save();
    }
  };

  return (
    <section
      className="birthday-form stack"
      aria-labelledby="birthday-form-heading"
      onKeyDown={onKeyDown}
    >
      <h3 id="birthday-form-heading">{mode === 'create' ? '添加生日' : '编辑生日'}</h3>
      {issues.length > 0 && (
        <Notice tone="error">
          <ul className="birthday-form-issues">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <fieldset className="reading-fields stack" disabled={busy}>
        <label className="field">
          <span>名字</span>
          <input
            ref={nameRef}
            value={values.name}
            autoComplete="off"
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </label>
        <div className="birthday-form-date">
          <label className="field">
            <span>月</span>
            <select
              value={values.month}
              onChange={(event) => onChange({ month: event.target.value })}
            >
              <option value="">—</option>
              {MONTHS.map((month) => (
                <option key={month} value={String(month)}>
                  {month}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>日</span>
            <select value={values.day} onChange={(event) => onChange({ day: event.target.value })}>
              <option value="">—</option>
              {DAYS.map((day) => (
                <option key={day} value={String(day)}>
                  {day}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>出生年份（可选）</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              placeholder={`${BIRTHDAY_YEAR_MIN}–${BIRTHDAY_YEAR_MAX}`}
              value={values.birthYear}
              onChange={(event) => onChange({ birthYear: event.target.value })}
            />
          </label>
        </div>
        <label className="field">
          <span>祝福语（可选）</span>
          <textarea
            rows={3}
            value={values.wish}
            onChange={(event) => onChange({ wish: event.target.value })}
          />
        </label>
        <label className="field">
          <span>备注（可选）</span>
          <textarea
            rows={2}
            value={values.note}
            onChange={(event) => onChange({ note: event.target.value })}
          />
        </label>
        <label className="cluster">
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={values.wishReminder}
            onChange={(event) => onChange({ wishReminder: event.target.checked })}
          />
          <span>卡点提醒</span>
          <span className="birthday-wish-time">{birthdayWishTimeLabel(wishLeadMinutes)}</span>
        </label>
        <div className="cluster">
          <button type="button" className="button motion-press" onClick={save}>
            保存
          </button>
          <button type="button" className="button secondary motion-press" onClick={onCancel}>
            取消
          </button>
        </div>
      </fieldset>
    </section>
  );
}
