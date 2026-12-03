import { useEffect, useRef, useState } from 'react';

import {
  BIRTHDAY_WISH_LEAD_MAX,
  BIRTHDAY_WISH_LEAD_MIN,
  isBirthdayWishLead,
  type BirthdayReminderSettings,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { isTaskTime } from '../models/daily-task';
import {
  BirthdayPublishError,
  BirthdayUnreadableNotice,
  focusBirthdayHeading,
} from './MobileBirthdays';
import { MobileIcon } from './MobileIcon';
import { MOBILE_BIRTHDAY_SETTINGS_ID } from './navigation';
import type { MobileBirthdays } from './use-mobile-birthdays';

interface ReminderFields {
  dailyTime: string;
  dayBefore: boolean;
  weekBefore: boolean;
  wishLeadMinutes: string;
}

function fieldsFrom(reminders: BirthdayReminderSettings): ReminderFields {
  return {
    dailyTime: reminders.dailyTime,
    dayBefore: reminders.dayBefore,
    weekBefore: reminders.weekBefore,
    wishLeadMinutes: String(reminders.wishLeadMinutes),
  };
}

/** Newer stored rules, except in a field changed here and not saved yet. */
function keepEdits(
  fields: ReminderFields | null,
  shown: BirthdaySettings | null,
  next: BirthdaySettings,
): ReminderFields {
  const incoming = fieldsFrom(next.reminders);
  if (fields === null || shown === null) return incoming;
  const before = fieldsFrom(shown.reminders);
  const pick = <K extends keyof ReminderFields>(key: K) =>
    fields[key] === before[key] ? incoming[key] : fields[key];
  return {
    dailyTime: pick('dailyTime'),
    dayBefore: pick('dayBefore'),
    weekBefore: pick('weekBefore'),
    wishLeadMinutes: pick('wishLeadMinutes'),
  };
}

/**
 * The 生日 module in Settings, shown once the phone accepted a computer: the switch, and while it
 * is on the reminder rules, the notification state and a test notification.
 */
export function MobileBirthdaySettings({
  birthdays,
  announce,
  onDiscardUnreadable,
}: {
  birthdays: MobileBirthdays;
  announce: (text: string) => void;
  /** Asks, clears the unreadable rows, and resolves with an error to show here, or null. */
  onDiscardUnreadable: () => Promise<string | null>;
}) {
  const settings = birthdays.state?.settings ?? null;
  const [fields, setFields] = useState<ReminderFields | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [opening, setOpening] = useState(false);
  /** Which notice opened App info; the next status decides where focus goes. */
  const leftForSettings = useRef<'denied' | 'hibernation' | null>(null);
  const shown = useRef<BirthdaySettings | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!settings) return;
    setFields((current) => keepEdits(current, shown.current, settings));
    shown.current = settings;
  }, [settings]);

  const enabled = birthdays.enabled;
  const busy = birthdays.busy;
  const notifications = birthdays.notifications;
  const change = (patch: Partial<ReminderFields>) =>
    setFields((current) => (current ? { ...current, ...patch } : current));
  /** The pressed 重试 or 开启通知 went away with its notice. */
  const focusHeading = () => focusBirthdayHeading(MOBILE_BIRTHDAY_SETTINGS_ID);

  // Back from App info: when the notice went away, so did the button that had the focus.
  useEffect(() => {
    const from = leftForSettings.current;
    if (!notifications || from === null) return;
    leftForSettings.current = null;
    const gone =
      from === 'hibernation' ? !notifications.hibernation : notifications.permission !== 'denied';
    if (gone) focusBirthdayHeading(MOBILE_BIRTHDAY_SETTINGS_ID);
  }, [notifications]);

  async function toggle(next: boolean) {
    setError(null);
    const result = await birthdays.setEnabled(next);
    if (result === null && alive.current) announce(next ? '生日功能已开启。' : '生日功能已关闭。');
  }

  async function save() {
    if (!fields || busy) return;
    if (!isTaskTime(fields.dailyTime)) {
      setError('请选择有效的提醒时间。');
      return;
    }
    const lead = /^\d{1,2}$/.test(fields.wishLeadMinutes.trim())
      ? Number(fields.wishLeadMinutes.trim())
      : NaN;
    if (!isBirthdayWishLead(lead)) {
      setError(`卡点提前要在 ${BIRTHDAY_WISH_LEAD_MIN} 到 ${BIRTHDAY_WISH_LEAD_MAX} 分钟之间。`);
      return;
    }
    setError(null);
    // Shown as stored ('07' reads 7), so a later sync of this field is not taken for an edit here.
    change({ wishLeadMinutes: String(lead) });
    const result = await birthdays.setReminders({
      dailyTime: fields.dailyTime,
      dayBefore: fields.dayBefore,
      weekBefore: fields.weekBefore,
      wishLeadMinutes: lead,
    });
    if (!alive.current || result === undefined) return;
    if (result) setError(result);
    else announce('已保存。');
  }

  async function openSettings(from: 'denied' | 'hibernation') {
    setError(null);
    setOpening(true);
    const result = await birthdays.openAppSettings();
    if (!alive.current) return;
    setOpening(false);
    if (result) setError(result);
    else leftForSettings.current = from;
  }

  async function test() {
    setTesting(true);
    const result = await birthdays.sendTest();
    if (!alive.current) return;
    setTesting(false);
    if (result) setError(result);
    else {
      setError(null);
      announce('测试通知已发送。');
    }
  }

  return (
    <section
      className="mobile-module mobile-settings mobile-birthday-settings"
      aria-labelledby={MOBILE_BIRTHDAY_SETTINGS_ID}
    >
      <div className="mobile-setting-heading">
        <span className="mobile-setting-icon">
          <MobileIcon name="birthday" />
        </span>
        <h2 id={MOBILE_BIRTHDAY_SETTINGS_ID} tabIndex={-1}>
          生日
        </h2>
      </div>
      {birthdays.loadError && (
        <div className="mobile-error" role="alert">
          <p>{birthdays.loadError}</p>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              void birthdays.reload().then((next) => {
                if (next) focusHeading();
              })
            }
          >
            重试
          </button>
        </div>
      )}
      {birthdays.state && (
        <>
          <label className="mobile-birthday-check">
            <input
              type="checkbox"
              name="birthday-feature"
              checked={enabled}
              disabled={busy}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>使用生日功能</span>
          </label>
          {birthdays.switchError && (
            <div className="mobile-error" role="alert">
              <p>{birthdays.switchError}</p>
            </div>
          )}
          {/* While off too: the app keeps the earlier rules until the off rules reach it. */}
          <BirthdayPublishError
            error={birthdays.publishError}
            onRetry={() =>
              void birthdays.retryPublish().then((done) => {
                if (done) focusHeading();
              })
            }
          />
          <BirthdayUnreadableNotice
            count={birthdays.state.invalidCount}
            busy={busy}
            onDiscard={() =>
              void onDiscardUnreadable().then((failure) => {
                if (alive.current) setError(failure);
              })
            }
          />
        </>
      )}
      {enabled && fields && (
        <>
          <fieldset className="mobile-birthday-rules" disabled={busy}>
            <legend className="mobile-sr-only">生日提醒</legend>
            <label className="mobile-birthday-field">
              提醒时间
              <input
                type="time"
                name="birthday-daily-time"
                required
                value={fields.dailyTime}
                onChange={(event) => change({ dailyTime: event.target.value })}
              />
            </label>
            <label className="mobile-birthday-check">
              <input
                type="checkbox"
                name="birthday-day-before"
                checked={fields.dayBefore}
                onChange={(event) => change({ dayBefore: event.target.checked })}
              />
              <span>提前 1 天</span>
            </label>
            <label className="mobile-birthday-check">
              <input
                type="checkbox"
                name="birthday-week-before"
                checked={fields.weekBefore}
                onChange={(event) => change({ weekBefore: event.target.checked })}
              />
              <span>提前 7 天</span>
            </label>
            <label className="mobile-birthday-field">
              卡点提前（分钟）
              <input
                type="number"
                name="birthday-wish-lead"
                inputMode="numeric"
                min={BIRTHDAY_WISH_LEAD_MIN}
                max={BIRTHDAY_WISH_LEAD_MAX}
                step={1}
                value={fields.wishLeadMinutes}
                onChange={(event) => change({ wishLeadMinutes: event.target.value })}
              />
            </label>
            <button type="button" onClick={() => void save()}>
              保存
            </button>
          </fieldset>
          {birthdays.inApp && notifications && notifications.permission === 'denied' && (
            // After a refusal Android shows no dialog, so the fix is in system settings.
            <div className="mobile-birthday-notice">
              <p className="mobile-birthday-warning">通知没开，收不到生日提醒。</p>
              <p className="mobile-birthday-warning">请在系统设置里允许 ValRecall 发通知。</p>
              <button type="button" disabled={opening} onClick={() => void openSettings('denied')}>
                去系统设置开启
              </button>
            </div>
          )}
          {birthdays.inApp && notifications && notifications.permission === 'default' && (
            <div className="mobile-birthday-notice">
              <p className="mobile-birthday-warning">通知没开，收不到生日提醒。</p>
              <button
                type="button"
                onClick={() =>
                  void birthdays.askPermission().then((status) => {
                    // Still 'default' (the dialog was dismissed): the button stays.
                    if (status && status.permission !== 'default') focusHeading();
                  })
                }
              >
                开启通知
              </button>
            </div>
          )}
          {birthdays.inApp && notifications && !notifications.exact && (
            <p className="mobile-birthday-warning">卡点提醒会晚到。</p>
          )}
          {birthdays.inApp && notifications && notifications.hibernation && (
            // Android pauses an app left unopened for months; App info has the switch for it.
            <div className="mobile-birthday-notice">
              <p className="mobile-birthday-warning">长期不打开 App，系统会暂停生日提醒。</p>
              <button
                type="button"
                disabled={opening}
                onClick={() => void openSettings('hibernation')}
              >
                去系统设置关闭
              </button>
            </div>
          )}
          {birthdays.inApp && (
            <div className="mobile-toolbar">
              <button
                type="button"
                className="secondary"
                disabled={testing}
                onClick={() => void test()}
              >
                {testing ? '正在发送…' : '发送测试通知'}
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <div className="mobile-error" role="alert">
          <p>{error}</p>
        </div>
      )}
    </section>
  );
}
