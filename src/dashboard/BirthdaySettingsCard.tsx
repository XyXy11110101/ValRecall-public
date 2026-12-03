import { useEffect, useId, useRef, useState } from 'react';

import type { BirthdayRepository } from '../database/birthdays';
import {
  BIRTHDAY_WISH_LEAD_MAX,
  BIRTHDAY_WISH_LEAD_MIN,
  isBirthdayWishLead,
  type BirthdayReminderSettings,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { isTaskTime } from '../models/daily-task';
import type { TestReminderResponse } from '../models/messages';
import { LiveStatus, Notice } from '../shared/components';
import { useEditProtection } from '../shared/edit-protection';
import { refreshBirthdayReminders, sendTestBirthdayReminder } from '../shared/extension';
import { useOperation } from '../shared/use-operation';
import { sendSyncControl } from '../sync/native-bridge';
import { birthdayRepository } from './services';

export type BirthdaySettingsRepository = Pick<
  BirthdayRepository,
  'getSettings' | 'setFeature' | 'setReminders'
>;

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

function sameFields(left: ReminderFields, right: ReminderFields): boolean {
  return (
    left.dailyTime === right.dailyTime &&
    left.dayBefore === right.dayBefore &&
    left.weekBefore === right.weekBefore &&
    left.wishLeadMinutes === right.wishLeadMinutes
  );
}

/** Newer stored rules, except where the person has changed a field and not saved it yet. */
function keepEdits(
  fields: ReminderFields | null,
  shown: BirthdaySettings | null,
  next: BirthdaySettings,
): ReminderFields {
  const incoming = fieldsFrom(next.reminders);
  if (fields === null || shown === null) return incoming;
  const before = fieldsFrom(shown.reminders);
  return {
    dailyTime: fields.dailyTime === before.dailyTime ? incoming.dailyTime : fields.dailyTime,
    dayBefore: fields.dayBefore === before.dayBefore ? incoming.dayBefore : fields.dayBefore,
    weekBefore: fields.weekBefore === before.weekBefore ? incoming.weekBefore : fields.weekBefore,
    wishLeadMinutes:
      fields.wishLeadMinutes === before.wishLeadMinutes
        ? incoming.wishLeadMinutes
        : fields.wishLeadMinutes,
  };
}

/** The same source the sync settings use: the Windows helper's status says whether one is paired. */
async function phoneIsPaired(): Promise<boolean> {
  try {
    const response = await sendSyncControl('status');
    return response.ok && response.state.status?.paired === true;
  } catch {
    return false;
  }
}

/**
 * The birthday switch and its reminder rules, in Settings > 提醒. It reads and writes the birthday
 * store itself, apart from the preferences form, and asks the service worker to follow each change.
 * It reads again whenever the page's data revision changes, keeping fields changed but not saved.
 */
export function BirthdaySettingsCard({
  repository = birthdayRepository,
  revision = 0,
  onSettingsChanged = () => undefined,
  refreshReminders = refreshBirthdayReminders,
  sendTest = sendTestBirthdayReminder,
  isPhonePaired = phoneIsPaired,
}: {
  repository?: BirthdaySettingsRepository;
  /** The page's data revision: a change elsewhere, such as a phone sync, reads the store again. */
  revision?: number;
  /** Settings this card has just written, so the page shows them at once. */
  onSettingsChanged?: (settings: BirthdaySettings) => void;
  refreshReminders?: () => Promise<TestReminderResponse>;
  sendTest?: () => Promise<TestReminderResponse>;
  isPhonePaired?: () => Promise<boolean>;
}) {
  const headingId = useId();
  const testId = useId();
  const [settings, setSettings] = useState<BirthdaySettings | null>(null);
  const [fields, setFields] = useState<ReminderFields | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [phoneLine, setPhoneLine] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [status, setStatus] = useState<{ text: string; seq: number } | null>(null);
  const sequence = useRef(0);
  // A write or a newer read makes any read still on its way stale.
  const readSequence = useRef(0);
  const active = useRef(true);
  const operation = useOperation();
  const dirty =
    settings !== null && fields !== null && !sameFields(fields, fieldsFrom(settings.reminders));
  useEditProtection({ dirty, busy: () => operation.pending.current });
  const shown = useRef({ settings, fields });
  shown.current = { settings, fields };

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    const read = ++readSequence.current;
    void repository.getSettings().then(
      (loaded) => {
        if (!current || read !== readSequence.current) return;
        adopt(loaded);
        setLoadFailed(false);
      },
      () => {
        // A later read that fails keeps what is shown.
        if (current && read === readSequence.current && shown.current.settings === null)
          setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, repository, revision]);

  function announce(text: string) {
    setStatus({ text, seq: ++sequence.current });
  }

  function adopt(next: BirthdaySettings) {
    setFields(keepEdits(shown.current.fields, shown.current.settings, next));
    setSettings(next);
  }

  /** The service worker follows the change before the controls are free again. */
  async function followChange(next: BirthdaySettings, saved: 'switch' | 'reminders') {
    readSequence.current += 1;
    if (saved === 'reminders') {
      setSettings(next);
      setFields(fieldsFrom(next.reminders));
    } else adopt(next);
    onSettingsChanged(next);
    const refreshed = await refreshReminders();
    if (!active.current) return;
    setWarning(refreshed.ok ? null : `已保存，提醒没刷新：${refreshed.error}`);
  }

  /** A paired phone only sees a change at its next sync. The check holds no control. */
  function tellAboutPhone() {
    void isPhonePaired().then(
      (paired) => {
        if (paired && active.current) setPhoneLine(true);
      },
      () => undefined,
    );
  }

  async function toggle(enabled: boolean) {
    if (!operation.begin()) return;
    setError(null);
    let changed = false;
    try {
      const next = await repository.setFeature(enabled);
      if (!active.current) return;
      announce(enabled ? '生日功能已开启。' : '生日功能已关闭。');
      await followChange(next, 'switch');
      changed = true;
    } catch {
      if (active.current) setError('开关没保存，请重试。');
    } finally {
      operation.finish();
    }
    if (changed) tellAboutPhone();
  }

  async function saveReminders() {
    if (!fields || operation.pending.current) return;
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
    if (!operation.begin()) return;
    setError(null);
    let changed = false;
    try {
      const next = await repository.setReminders({
        dailyTime: fields.dailyTime,
        dayBefore: fields.dayBefore,
        weekBefore: fields.weekBefore,
        wishLeadMinutes: lead,
      });
      if (!active.current) return;
      announce('已保存。');
      await followChange(next, 'reminders');
      changed = true;
    } catch {
      if (active.current) setError('提醒没保存，请重试。');
    } finally {
      operation.finish();
    }
    if (changed) tellAboutPhone();
  }

  async function test() {
    setSendingTest(true);
    const result = await sendTest();
    if (!active.current) return;
    if (result.ok) {
      setError(null);
      announce('测试通知已发送。');
    } else setError(result.error);
    setSendingTest(false);
  }

  const enabled = settings?.feature.enabled === true;
  const busy = operation.busy;
  const change = (next: Partial<ReminderFields>) =>
    setFields((current) => (current ? { ...current, ...next } : current));
  return (
    <section className="card stack birthday-settings" aria-labelledby={headingId}>
      <h3 id={headingId}>生日</h3>
      <LiveStatus text={status?.text ?? null} seq={status?.seq ?? 0} />
      {loadFailed && (
        <Notice tone="error">
          生日设置没加载出来。{' '}
          <button
            type="button"
            className="button secondary small-button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            重试
          </button>
        </Notice>
      )}
      <label className="cluster">
        <input
          style={{ width: 'auto' }}
          type="checkbox"
          checked={enabled}
          disabled={settings === null || busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span>使用生日功能</span>
      </label>
      {enabled && fields && (
        <>
          <label className="field reminder-time-field">
            <span>提醒时间</span>
            <input
              type="time"
              required
              disabled={busy}
              value={fields.dailyTime}
              onChange={(event) => change({ dailyTime: event.target.value })}
            />
          </label>
          <label className="cluster">
            <input
              style={{ width: 'auto' }}
              type="checkbox"
              disabled={busy}
              checked={fields.dayBefore}
              onChange={(event) => change({ dayBefore: event.target.checked })}
            />
            <span>提前 1 天</span>
          </label>
          <label className="cluster">
            <input
              style={{ width: 'auto' }}
              type="checkbox"
              disabled={busy}
              checked={fields.weekBefore}
              onChange={(event) => change({ weekBefore: event.target.checked })}
            />
            <span>提前 7 天</span>
          </label>
          <label className="field reminder-time-field">
            <span>卡点提前（分钟）</span>
            <input
              type="number"
              inputMode="numeric"
              min={BIRTHDAY_WISH_LEAD_MIN}
              max={BIRTHDAY_WISH_LEAD_MAX}
              step={1}
              disabled={busy}
              value={fields.wishLeadMinutes}
              onChange={(event) => change({ wishLeadMinutes: event.target.value })}
            />
          </label>
          <div className="cluster">
            <button
              type="button"
              className="button motion-press"
              disabled={busy}
              onClick={() => void saveReminders()}
            >
              保存生日提醒
            </button>
            {/* The review test in the same panel has the same label, so the name adds 生日. */}
            <button
              id={testId}
              type="button"
              className="button secondary motion-press"
              aria-labelledby={`${testId} ${headingId}`}
              disabled={sendingTest}
              onClick={() => void test()}
            >
              {sendingTest ? '正在发送测试通知…' : '发送测试通知'}
            </button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {warning && <Notice tone="warning">{warning}</Notice>}
      {phoneLine && <p className="muted small">手机下次同步后生效。</p>}
    </section>
  );
}
