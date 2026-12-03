import { useMemo } from 'react';

import type { MobileBirthdayState } from '../database/mobile-birthdays';
import { upcomingBirthdays, type BirthdayRecord } from '../models/birthday';
import {
  birthdayAgeLabel,
  birthdayCountdownLabel,
  birthdayDateLabel,
  birthdayWishTimeLabel,
} from '../shared/birthday-copy';
import { MobileIcon } from './MobileIcon';
import { birthdayRowId, MOBILE_OPEN_BIRTHDAYS_ID } from './navigation';

/** The tasks page shows birthdays this many days ahead, at most MODULE_ROWS of them. */
export const BIRTHDAY_MODULE_DAYS = 30;
const MODULE_ROWS = 3;

/**
 * After 清除, 重试 or 开启通知 worked, the pressed button goes away with its notice: the heading
 * `id` takes the focus, so it does not fall to the page body.
 */
export function focusBirthdayHeading(id: string): void {
  document.getElementById(id)?.focus({ preventScroll: true });
}

/** 有 N 条生日读取失败。 with 清除, on the list and in Settings. */
export function BirthdayUnreadableNotice({
  count,
  busy,
  onDiscard,
}: {
  count: number;
  busy: boolean;
  onDiscard: () => void;
}) {
  if (count <= 0) return null;
  return (
    <div className="mobile-error" role="alert">
      <p>有 {count} 条生日读取失败。</p>
      <button type="button" className="secondary" disabled={busy} onClick={onDiscard}>
        清除
      </button>
    </div>
  );
}

/** 提醒没更新，请重试。 with 重试, when the app did not take the reminder rules. */
export function BirthdayPublishError({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry: () => void;
}) {
  if (!error) return null;
  return (
    <div className="mobile-error" role="alert">
      <p>{error}</p>
      <button type="button" className="secondary" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

/** Up to three birthdays in the next 30 days, between the progress and the task groups. */
export function MobileBirthdayModule({
  birthdays,
  today,
  onOpen,
}: {
  birthdays: readonly BirthdayRecord[];
  /** The phone's own date key. */
  today: string;
  onOpen: () => void;
}) {
  const soon = useMemo(
    () => upcomingBirthdays(birthdays, today, BIRTHDAY_MODULE_DAYS).slice(0, MODULE_ROWS),
    [birthdays, today],
  );
  return (
    <section
      className="mobile-module mobile-birthday-module"
      aria-labelledby="mobile-birthdays-heading"
    >
      <h2 id="mobile-birthdays-heading">生日</h2>
      {soon.length > 0 ? (
        <ul className="mobile-birthday-soon">
          {soon.map(({ record, daysUntil }) => (
            <li key={record.id}>
              <span className="mobile-birthday-name">{record.name}</span>
              <span className="mobile-muted">{birthdayDateLabel(record.month, record.day)}</span>
              <span className="mobile-birthday-countdown">{birthdayCountdownLabel(daysUntil)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mobile-empty">
          {birthdays.length > 0 ? `${BIRTHDAY_MODULE_DAYS} 天内没有生日。` : '还没有生日。'}
        </p>
      )}
      <button
        id={MOBILE_OPEN_BIRTHDAYS_ID}
        type="button"
        className="mobile-settings-row"
        onClick={onOpen}
      >
        <MobileIcon name="birthday" />
        <span>全部生日</span>
        <MobileIcon name="chevron" />
      </button>
    </section>
  );
}

export interface MobileBirthdayListProps {
  state: MobileBirthdayState;
  /** The phone's own date key. */
  today: string;
  wishLeadMinutes: number;
  /** Ids the app or the publish budget left without reminders. */
  dropped: ReadonlySet<string>;
  busy: boolean;
  /** 加待办 needs the computer's task data. */
  canAddTask: boolean;
  /** Live birthdays from the computer over the accepted limit at the last sync. */
  rejectedCount: number;
  publishError: string | null;
  error: string | null;
  onRetryPublish: () => void;
  onCopy: (record: BirthdayRecord) => void;
  onEdit: (record: BirthdayRecord) => void;
  onAddTask: (record: BirthdayRecord) => void;
  onDelete: (record: BirthdayRecord) => void;
  onDiscardUnreadable: () => void;
}

/** Every birthday, nearest first. Each row opens to its wish, note and actions. */
export function MobileBirthdayList({
  state,
  today,
  wishLeadMinutes,
  dropped,
  busy,
  canAddTask,
  rejectedCount,
  publishError,
  error,
  onRetryPublish,
  onCopy,
  onEdit,
  onAddTask,
  onDelete,
  onDiscardUnreadable,
}: MobileBirthdayListProps) {
  const upcoming = useMemo(
    () => upcomingBirthdays(state.birthdays, today),
    [state.birthdays, today],
  );
  const wishTime = birthdayWishTimeLabel(wishLeadMinutes);
  return (
    <>
      {error && (
        <div className="mobile-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <BirthdayPublishError error={publishError} onRetry={onRetryPublish} />
      <BirthdayUnreadableNotice
        count={state.invalidCount}
        busy={busy}
        onDiscard={onDiscardUnreadable}
      />
      {state.refusedCount > 0 && (
        <p className="mobile-birthday-warning">{state.refusedCount} 个生日没同步到电脑。</p>
      )}
      {rejectedCount > 0 && (
        <p className="mobile-birthday-warning">{rejectedCount} 个生日超出上限，没同步到手机。</p>
      )}
      <section className="mobile-module" aria-label="全部生日">
        {upcoming.length === 0 ? (
          <p className="mobile-empty">还没有生日。</p>
        ) : (
          <ul className="mobile-task-list mobile-birthday-list">
            {upcoming.map(({ record, daysUntil, turningAge }) => {
              const age = birthdayAgeLabel(turningAge);
              const label = (action: string) => `${record.name}：${action}`;
              return (
                <li key={record.id}>
                  <details
                    id={birthdayRowId(record.id)}
                    className="mobile-birthday-row"
                    tabIndex={-1}
                  >
                    <summary>
                      <span className="mobile-birthday-heading">
                        <span className="mobile-birthday-name">{record.name}</span>
                        <span className="mobile-muted">
                          {birthdayDateLabel(record.month, record.day)}
                          {age ? ' · ' + age : ''}
                        </span>
                        {dropped.has(record.id) && (
                          <span className="mobile-birthday-warning">提醒没设上</span>
                        )}
                      </span>
                      <span className="mobile-birthday-countdown">
                        {birthdayCountdownLabel(daysUntil)}
                      </span>
                    </summary>
                    {record.wishReminder && <p className="mobile-muted">卡点提醒 {wishTime}</p>}
                    {record.note && (
                      <p className="mobile-muted mobile-birthday-text">{record.note}</p>
                    )}
                    {record.wish && <p className="mobile-birthday-text">{record.wish}</p>}
                    <div className="mobile-toolbar mobile-birthday-actions">
                      <button
                        type="button"
                        className="secondary"
                        aria-label={label('复制祝福语')}
                        disabled={!record.wish}
                        onClick={() => onCopy(record)}
                      >
                        复制祝福语
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={label('编辑')}
                        disabled={busy}
                        onClick={() => onEdit(record)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={label('加待办')}
                        disabled={!canAddTask}
                        onClick={() => onAddTask(record)}
                      >
                        加待办
                      </button>
                      <button
                        type="button"
                        className="mobile-text-button mobile-birthday-delete"
                        aria-label={label('删除')}
                        disabled={busy}
                        onClick={() => onDelete(record)}
                      >
                        删除
                      </button>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
