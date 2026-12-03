import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MobileBirthdayError, type MobileBirthdayState } from '../database/mobile-birthdays';
import type { MobileOutboxEntry, MobileState } from '../database/mobile-repository';
import {
  createBirthdayRecord,
  updateBirthdayRecord,
  type BirthdayInput,
  type BirthdayRecord,
} from '../models/birthday';
import {
  DEFAULT_BIRTHDAY_SETTINGS,
  setBirthdayFeature,
  setBirthdayReminders,
  type BirthdayReminderChanges,
  type BirthdaySettings,
} from '../models/birthday-replica';
import type { DailyTask } from '../models/daily-task';
import { DEFAULT_ALLOWANCE } from '../shared/allowance';
import { installDraftMemoryPort } from '../testing/draft-port';
import type { NativeAccess, NotificationStatus } from './birthday-bridge';
import type { NativeRequestType } from './bridge';
import { MobileApp, type MobileAppServices } from './MobileApp';
import { MobileSyncError } from './sync-client';
import type { MobileBirthdayRows } from './use-mobile-birthdays';
import type { WidgetTarget } from './widget-bridge';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 04:00 on 15 November on the computer (Asia/Shanghai); the phone's own date is 14 November.
const now = new Date('2026-11-14T20:00:00Z');
const clock = () => now;
const PHONE_DAY = '2026-11-14';
const COMPUTER_DAY = '2026-11-15';
const written = new Date('2026-11-01T00:00:00Z');

function task(): DailyTask {
  return {
    id: 'read-book',
    schemaVersion: 1,
    title: '读十页书',
    notes: null,
    kind: 'routine',
    recurrence: 'daily',
    scheduledDate: null,
    scheduledTime: null,
    selectedWeekdays: [],
    linkedLearningItemId: null,
    priority: 'normal',
    archived: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

function taskState(): MobileState {
  return {
    epoch: 'epoch-1',
    snapshot: {
      version: 2,
      sequence: 1,
      epoch: 'epoch-1',
      generatedAt: now.toISOString(),
      timeZone: 'Asia/Shanghai',
      tasks: [{ task: task(), revision: 'revision-1' }],
      completions: [],
      occurrences: [],
      taskSkips: [],
      wallet: { ...structuredClone(DEFAULT_ALLOWANCE), balance: 20 },
    },
    outbox: [],
    archives: [],
  };
}

function birthday(
  id: string,
  name: string,
  month: number,
  day: number,
  extra: Partial<BirthdayInput> = {},
): BirthdayRecord {
  return createBirthdayRecord(
    id,
    { name, month, day, birthYear: null, wish: '', note: null, wishReminder: false, ...extra },
    written,
  );
}

function switchSettings(enabled: boolean): BirthdaySettings {
  return setBirthdayFeature(structuredClone(DEFAULT_BIRTHDAY_SETTINGS), enabled, written);
}

/** The phone's birthday store in memory, with the same rules as the real one. */
class MemoryBirthdays implements MobileBirthdayRows {
  epoch: string | null = 'epoch-1';
  rows = new Map<string, BirthdayRecord>();
  settings = switchSettings(true);
  invalidCount = 0;
  pendingCount = 0;
  refusedCount = 0;
  private sequence = 0;

  constructor(
    private readonly log: string[],
    records: BirthdayRecord[],
  ) {
    for (const record of records) this.rows.set(record.id, record);
  }

  load = vi.fn(async (): Promise<MobileBirthdayState> =>
    structuredClone({
      epoch: this.epoch,
      birthdays: [...this.rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      settings: this.settings,
      invalidCount: this.invalidCount,
      pendingCount: this.pendingCount,
      refusedCount: this.refusedCount,
    }),
  );
  create = vi.fn(async (input: BirthdayInput) => {
    const record = createBirthdayRecord(`birthday-new-${++this.sequence}`, input, now);
    this.rows.set(record.id, record);
    return record;
  });
  update = vi.fn(async (id: string, input: BirthdayInput) => {
    const record = updateBirthdayRecord(this.rows.get(id)!, input, now);
    this.rows.set(id, record);
    return record;
  });
  remove = vi.fn(async (id: string) => {
    this.rows.delete(id);
  });
  setFeature = vi.fn(async (enabled: boolean) => {
    this.log.push(`write:${enabled ? 'on' : 'off'}`);
    this.settings = setBirthdayFeature(this.settings, enabled, now);
    return this.settings;
  });
  setReminders = vi.fn(async (changes: BirthdayReminderChanges) => {
    this.settings = setBirthdayReminders(this.settings, changes, now);
    return this.settings;
  });
  discardUnreadable = vi.fn(async () => {
    const count = this.invalidCount;
    this.invalidCount = 0;
    return count;
  });
}

interface PublishedRules {
  rules: { enabled: boolean; birthdays: { id: string }[] };
}

/** The Android app's side of the bridge. */
function fakeApp(log: string[]) {
  const app = {
    inApp: true,
    publish: 'stored' as 'stored' | 'stale' | 'fail',
    /** While set, a publish waits for it before it answers. */
    hold: null as Promise<void> | null,
    drop: [] as string[],
    status: {
      permission: 'granted',
      exact: true,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    } as NotificationStatus,
    afterRequest: null as NotificationStatus | null,
    clipboardFails: false,
    settingsFails: false,
    request: vi.fn(async (type: NativeRequestType, payload?: unknown): Promise<unknown> => {
      if (type === 'birthdays.publish') {
        const { rules } = payload as PublishedRules;
        log.push(`publish:${rules.enabled ? 'on' : 'off'}`);
        if (app.hold) await app.hold;
        if (app.publish === 'fail') throw new Error('连接超时，请重试。');
        const ids = new Set(rules.birthdays.map((row) => row.id));
        return { stored: app.publish === 'stored', dropped: app.drop.filter((id) => ids.has(id)) };
      }
      if (type === 'notifications.status') return structuredClone(app.status);
      if (type === 'notifications.request') {
        if (app.afterRequest) app.status = app.afterRequest;
        return structuredClone(app.status);
      }
      if (type === 'notifications.test') return {};
      if (type === 'notifications.settings') {
        if (app.settingsFails) throw new Error('打不开系统设置。');
        return {};
      }
      if (type === 'clipboard.write') {
        if (app.clipboardFails) throw new Error('剪贴板不可用');
        return {};
      }
      throw new Error(`Unexpected ${type}`);
    }),
  };
  const access: NativeAccess = { available: () => app.inApp, request: app.request };
  return { app, access };
}

describe('phone birthday pages', () => {
  let container: HTMLDivElement;
  let root: Root;
  let tasks: MobileState;
  let log: string[];
  let store: MemoryBirthdays;
  let app: ReturnType<typeof fakeApp>['app'];
  let services: MobileAppServices;
  let confirmAction: ReturnType<typeof vi.fn<(message: string) => boolean>>;
  let targets: WidgetTarget[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    installDraftMemoryPort();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    tasks = taskState();
    log = [];
    targets = [];
    store = new MemoryBirthdays(log, [
      birthday('birthday-one', '妈妈', 11, 16, {
        birthYear: 1970,
        wish: '生日快乐，妈妈！',
        note: '喜欢百合',
        wishReminder: true,
      }),
      birthday('birthday-two', '小林', 12, 20),
    ]);
    const fake = fakeApp(log);
    app = fake.app;
    confirmAction = vi.fn(() => true);
    services = {
      repository: {
        load: vi.fn(async () => structuredClone(tasks)),
        createTask: vi.fn(async (draft) => {
          const id = 'create-' + (tasks.outbox.length + 1);
          const entry: MobileOutboxEntry = {
            id,
            epoch: 'epoch-1',
            attempted: false,
            status: 'pending',
            receipt: null,
            sequence: tasks.outbox.length + 1,
            operation: {
              id,
              kind: 'create-task',
              at: now.toISOString(),
              task: {
                ...task(),
                id: 'task-' + id,
                title: draft.title,
                kind: 'one_off',
                recurrence: draft.recurrence,
                scheduledDate: draft.scheduledDate ?? null,
              },
            },
          };
          tasks.outbox.push(entry);
          return entry;
        }),
        enqueueCompletion: vi.fn(async () => {
          throw new Error('Unexpected completion');
        }),
        enqueueTaskAction: vi.fn(async () => {
          throw new Error('Unexpected task action');
        }),
        enqueueSpend: vi.fn(async () => {
          throw new Error('Unexpected spending');
        }),
        cancelNeverSent: vi.fn(async () => false),
        acceptNewEpoch: vi.fn(async (epoch: string) => {
          tasks.epoch = epoch;
          tasks.snapshot = null;
          store.epoch = epoch;
        }),
      },
      client: {
        sync: vi.fn(async () => ({
          state: structuredClone(tasks),
          pushed: 0,
          remaining: 0,
          conflicts: 0,
          snapshotUpdated: true,
        })),
      },
      native: vi.fn(async (type: NativeRequestType) => {
        if (type === 'navigation.consume') return targets.shift() ?? null;
        if (type === 'widget.publish' || type === 'navigation.inputReady') return {};
        return { paired: true, deviceId: 'phone-1', epoch: 'epoch-1' };
      }),
      birthdays: { repository: store, access: fake.access },
    };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function settle() {
    await act(async () => vi.advanceTimersByTimeAsync(20));
  }
  async function render() {
    await act(async () =>
      root.render(
        <MobileApp
          services={services}
          clock={clock}
          confirmAction={confirmAction}
          localDate={() => PHONE_DAY}
        />,
      ),
    );
    await settle();
  }
  function button(name: string) {
    const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) =>
        !element.closest('[hidden]') &&
        (element.textContent === name || element.getAttribute('aria-label') === name),
    );
    if (!found) throw new Error('Missing visible button: ' + name);
    return found;
  }
  function hasButton(name: string) {
    try {
      button(name);
      return true;
    } catch {
      return false;
    }
  }
  async function click(name: string) {
    await act(async () => button(name).click());
    await settle();
  }
  /** As a keyboard or TalkBack user does: the button has the focus when it is pressed. */
  async function press(name: string) {
    await act(async () => button(name).focus());
    expect(document.activeElement).toBe(button(name));
    await click(name);
  }
  function field<T extends HTMLElement>(name: string) {
    const element = container.querySelector<T>(`[name="${name}"]`);
    if (!element) throw new Error('Missing field ' + name);
    return element;
  }
  async function fill(name: string, value: string) {
    const input = field<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(name);
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : input instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(
        new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
      );
    });
  }
  async function tick(name: string) {
    await act(async () => field<HTMLInputElement>(name).click());
    await settle();
  }
  const heading = () => container.querySelector('#mobile-page-heading')?.textContent;
  const row = (id: string) => container.querySelector<HTMLDetailsElement>(`#mobile-birthday-${id}`);
  const module = () => container.querySelector('.mobile-birthday-module');
  const settingsModule = () => container.querySelector('.mobile-birthday-settings');
  const floating = () => {
    const line = container.querySelector('.mobile-celebration-status')!;
    return line.hasAttribute('hidden') ? null : line.textContent;
  };
  const alerts = () =>
    [...container.querySelectorAll('[role="alert"]')]
      .filter((element) => !element.closest('[hidden]'))
      .map((element) => element.textContent);
  async function wake(target: WidgetTarget) {
    targets.push(target);
    await act(async () => window.dispatchEvent(new Event('valrecall-navigation-ready')));
    for (let step = 0; step < 4; step += 1) await settle();
  }

  it('shows nothing about birthdays before the phone accepted a computer', async () => {
    store.epoch = null;
    tasks.epoch = null;
    tasks.snapshot = null;
    await render();
    expect(container.textContent).toContain('先连接电脑。');
    expect(module()).toBeNull();
    await click('设置');
    expect(settingsModule()).toBeNull();
    expect(container.querySelector('#mobile-settings-birthdays-heading')).toBeNull();
  });

  it('keeps only the switch in Settings while the feature is off', async () => {
    store.settings = switchSettings(false);
    await render();
    expect(module()).toBeNull();
    await click('设置');
    expect(settingsModule()).not.toBeNull();
    const toggle = field<HTMLInputElement>('birthday-feature');
    expect(toggle.checked).toBe(false);
    expect(settingsModule()!.querySelector('[name="birthday-daily-time"]')).toBeNull();
    expect(settingsModule()!.textContent).not.toContain('发送测试通知');
  });

  it('lists up to three birthdays of the next 30 days on the tasks page by the phone date', async () => {
    store.rows.set('birthday-three', birthday('birthday-three', 'Alex', 11, 15));
    store.rows.set('birthday-four', birthday('birthday-four', 'Alex 2', 11, 14));
    store.rows.set('birthday-five', birthday('birthday-five', '小林 2', 12, 1));
    await render();
    const items = [...module()!.querySelectorAll('li')].map((item) => item.textContent);
    // 小林 on 20 December is 36 days away; 小林 2 is the fourth within 30 days.
    expect(items).toEqual(['Alex 211月14日今天', 'Alex11月15日明天', '妈妈11月16日还有 2 天']);
    const progress = container.querySelector('.mobile-progress')!;
    const groups = container.querySelector('.mobile-task-groups')!;
    expect(progress.compareDocumentPosition(module()!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    expect(module()!.compareDocumentPosition(groups) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    expect(hasButton('全部生日')).toBe(true);
  });

  it('opens the list and the form two levels deep and returns focus and scroll', async () => {
    await render();
    await click('全部生日');
    expect(window.location.hash).toBe('#birthdays');
    expect(heading()).toBe('生日');
    expect(container.querySelector('.mobile-bottom-nav')?.hasAttribute('hidden')).toBe(true);
    const mother = row('birthday-one')!;
    expect(mother.textContent).toContain('11月16日 · 满 56 岁');
    expect(mother.textContent).toContain('还有 2 天');
    expect(mother.textContent).toContain('卡点提醒 前一晚 23:55');
    expect(mother.textContent).toContain('喜欢百合');
    await act(async () => {
      mother.open = true;
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 640 });
    await click('妈妈：编辑');
    expect(window.location.hash).toBe('#birthday-edit');
    expect(heading()).toBe('编辑生日');
    expect(field<HTMLInputElement>('birthday-name').value).toBe('妈妈');
    expect(field<HTMLSelectElement>('birthday-month').value).toBe('11');
    expect(field<HTMLInputElement>('birthday-year').value).toBe('1970');
    expect(button('保存').closest('.mobile-subpage-bar')).not.toBeNull();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    vi.mocked(window.scrollTo).mockClear();
    await click('返回');
    expect(window.location.hash).toBe('#birthdays');
    expect(document.activeElement).toBe(row('birthday-one'));
    expect(row('birthday-one')!.open).toBe(true);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    await click('添加生日');
    expect(heading()).toBe('添加生日');
    await click('返回');
    expect(document.activeElement?.id).toBe('mobile-add-birthday');
    await click('返回');
    expect(window.location.hash).toBe('#tasks');
    expect(document.activeElement?.id).toBe('mobile-open-birthdays');
    expect(new Set([...container.querySelectorAll('[id]')].map((node) => node.id)).size).toBe(
      container.querySelectorAll('[id]').length,
    );
  });

  it('keeps a changed form while hidden and asks before replacing it', async () => {
    await render();
    await click('全部生日');
    await click('妈妈：编辑');
    await fill('birthday-wish', '妈妈，生日快乐');
    await click('返回');
    await click('妈妈：编辑');
    expect(confirmAction).not.toHaveBeenCalled();
    expect(field<HTMLTextAreaElement>('birthday-wish').value).toBe('妈妈，生日快乐');
    await click('返回');
    confirmAction.mockReturnValueOnce(false);
    await click('小林：编辑');
    expect(confirmAction).toHaveBeenLastCalledWith('放弃对这个生日的修改？');
    // Declined: the form shows the earlier changes.
    expect(field<HTMLInputElement>('birthday-name').value).toBe('妈妈');
    expect(field<HTMLTextAreaElement>('birthday-wish').value).toBe('妈妈，生日快乐');
    await click('返回');
    expect(document.activeElement).toBe(row('birthday-one'));
    await click('小林：编辑');
    expect(field<HTMLInputElement>('birthday-name').value).toBe('小林');
    await fill('birthday-note', '同事');
    confirmAction.mockReturnValueOnce(false);
    await click('放弃');
    expect(window.location.hash).toBe('#birthday-edit');
    await click('放弃');
    expect(confirmAction).toHaveBeenLastCalledWith('放弃对这个生日的修改？');
    expect(window.location.hash).toBe('#birthdays');
    expect(document.activeElement).toBe(row('birthday-two'));
    expect(store.update).not.toHaveBeenCalled();
  });

  it('adds, edits and deletes after confirmation', async () => {
    await render();
    await click('全部生日');
    await click('添加生日');
    await fill('birthday-name', ' Alex ');
    await fill('birthday-month', '11');
    await fill('birthday-day', '15');
    await fill('birthday-wish', 'Happy birthday!');
    await tick('birthday-wish-reminder');
    expect(container.querySelector('.mobile-birthday-form')?.textContent).toContain(
      '卡点提醒前一晚 23:55',
    );
    await click('保存');
    expect(store.create).toHaveBeenCalledWith({
      name: ' Alex ',
      month: 11,
      day: 15,
      birthYear: null,
      wish: 'Happy birthday!',
      note: '',
      wishReminder: true,
    });
    expect(window.location.hash).toBe('#birthdays');
    expect(document.activeElement).toBe(row('birthday-new-1'));
    expect(row('birthday-new-1')!.textContent).toContain('明天');
    expect(floating()).toBe('已保存。');
    // The sync picks the change up.
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(services.client.sync).toHaveBeenCalledTimes(2);

    await click('妈妈：编辑');
    await fill('birthday-year', '');
    await click('保存');
    expect(store.update).toHaveBeenCalledWith('birthday-one', {
      name: '妈妈',
      month: 11,
      day: 16,
      birthYear: null,
      wish: '生日快乐，妈妈！',
      note: '喜欢百合',
      wishReminder: true,
    });
    expect(row('birthday-one')!.textContent).not.toContain('满 56 岁');

    confirmAction.mockReturnValueOnce(false);
    await click('小林：删除');
    expect(confirmAction).toHaveBeenLastCalledWith('删除「小林」的生日？');
    expect(store.remove).not.toHaveBeenCalled();
    await click('小林：删除');
    expect(store.remove).toHaveBeenCalledWith('birthday-two');
    expect(row('birthday-two')).toBeNull();
    expect(document.activeElement?.id).toBe('mobile-page-heading');
    expect(floating()).toBe('已删除。');
  });

  it('shows the shared validation messages against the phone date and typed save errors', async () => {
    await render();
    await click('全部生日');
    await click('添加生日');
    await fill('birthday-month', '2');
    await fill('birthday-day', '30');
    await click('保存');
    expect(alerts()).toEqual(['请填写名字。2月没有30日。']);
    expect(store.create).not.toHaveBeenCalled();
    // 15 November 2026 is today on the computer, but tomorrow on the phone.
    await fill('birthday-name', 'Alex');
    await fill('birthday-month', '11');
    await fill('birthday-day', '15');
    await fill('birthday-year', '2026');
    await click('保存');
    expect(alerts()).toEqual(['出生日期不能晚于今天。']);
    expect(store.create).not.toHaveBeenCalled();
    await fill('birthday-year', '2020');
    store.create.mockRejectedValueOnce(
      new MobileBirthdayError('LIMIT', '生日已有 500 个，不能再添加。'),
    );
    await click('保存');
    expect(alerts()).toEqual(['生日已有 500 个，不能再添加。']);
    store.create.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await click('保存');
    expect(alerts()).toEqual(['生日没有保存，请重试。']);
    expect(window.location.hash).toBe('#birthday-edit');
  });

  it('copies a wish through the app and reports a failed copy', async () => {
    await render();
    await click('全部生日');
    expect(button('小林：复制祝福语').disabled).toBe(true);
    await click('妈妈：复制祝福语');
    expect(app.request).toHaveBeenCalledWith('clipboard.write', { text: '生日快乐，妈妈！' });
    expect(floating()).toBe('已复制。');
    app.clipboardFails = true;
    await click('妈妈：复制祝福语');
    expect(alerts()).toContain('祝福语没复制，请重试。');
  });

  it('fills the task form with the todo dated by the computer and keeps a filled draft', async () => {
    await render();
    await click('全部生日');
    await click('妈妈：加待办');
    await settle();
    expect(window.location.hash).toBe('#add-task');
    expect(field<HTMLInputElement>('title').value).toBe('给妈妈准备生日');
    expect(field<HTMLSelectElement>('recurrence').value).toBe('specific_date');
    // Three days before 16 November is past on the computer, so its today: not the phone's 14th.
    expect(field<HTMLInputElement>('date').value).toBe(COMPUTER_DAY);
    await click('保存任务');
    expect(services.repository.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '给妈妈准备生日',
        recurrence: 'specific_date',
        scheduledDate: COMPUTER_DAY,
      }),
      now,
      expect.anything(),
    );
    expect(window.location.hash).toBe('#tasks');

    await click('添加任务');
    await fill('title', '买菜');
    await click('返回');
    await click('全部生日');
    await click('小林：加待办');
    await settle();
    expect(window.location.hash).toBe('#add-task');
    expect(field<HTMLInputElement>('title').value).toBe('买菜');
    expect(alerts()).toEqual(['先保存或放弃当前的任务草稿。']);
  });

  it('disables 加待办 until the phone has the computer tasks', async () => {
    tasks.snapshot = null;
    await render();
    expect(container.textContent).toContain('先连接电脑。');
    await click('全部生日');
    expect(button('妈妈：加待办').disabled).toBe(true);
    expect(button('妈妈：编辑').disabled).toBe(false);
  });

  it('shows the sync marks, unreadable rows and rows the app did not take', async () => {
    store.pendingCount = 2;
    store.refusedCount = 1;
    store.invalidCount = 2;
    app.drop = ['birthday-two'];
    await render();
    expect(container.querySelector('.mobile-sync-link')?.textContent).toBe('生日待同步');
    await click('全部生日');
    const page = container.querySelector('#mobile-birthdays-page')!;
    expect(page.textContent).toContain('1 个生日没同步到电脑。');
    expect(row('birthday-two')!.textContent).toContain('提醒没设上');
    expect(row('birthday-one')!.textContent).not.toContain('提醒没设上');
    expect(alerts()).toContain('有 2 条生日读取失败。清除');
    confirmAction.mockReturnValueOnce(false);
    await click('清除');
    expect(confirmAction).toHaveBeenLastCalledWith('清除这 2 条读取失败的生日？');
    expect(store.discardUnreadable).not.toHaveBeenCalled();
    await click('清除');
    expect(store.discardUnreadable).toHaveBeenCalledTimes(1);
    expect(alerts()).not.toContain('有 2 条生日读取失败。清除');
  });

  it('counts computer birthdays over the limit and refuses a 501st birthday', async () => {
    for (let index = 0; index < 498; index += 1)
      store.rows.set(`birthday-x${index}`, birthday(`birthday-x${index}`, `Alex ${index}`, 1, 1));
    vi.mocked(services.client.sync).mockResolvedValueOnce({
      state: structuredClone(tasks),
      pushed: 0,
      remaining: 0,
      conflicts: 0,
      snapshotUpdated: true,
      birthdayMerge: { merged: 0, rejectedIds: ['birthday-a', 'birthday-b'], droppedCount: 0 },
    });
    await render();
    await click('全部生日');
    expect(container.querySelector('#mobile-birthdays-page')?.textContent).toContain(
      '2 个生日超出上限，没同步到手机。',
    );
    await click('添加生日');
    expect(window.location.hash).toBe('#birthdays');
    expect(alerts()).toContain('生日已有 500 个，不能再添加。');
    expect(store.create).not.toHaveBeenCalled();
  });

  it('clears unreadable rows from Settings while the switch reads off', async () => {
    store.settings = switchSettings(false);
    store.invalidCount = 1;
    store.discardUnreadable.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).toContain('有 1 条生日读取失败。');
    await click('清除');
    expect(confirmAction).toHaveBeenLastCalledWith('清除这 1 条读取失败的生日？');
    expect(settingsModule()!.textContent).toContain('读取失败的生日没清除，请重试。');
    await click('清除');
    expect(settingsModule()!.textContent).not.toContain('读取失败');
    expect(floating()).toBe('已清除。');
  });

  it('shows 还没有生日。 for an empty list', async () => {
    store.rows.clear();
    await render();
    expect(module()?.textContent).toContain('还没有生日。');
    await click('全部生日');
    expect(container.querySelector('#mobile-birthdays-page')?.textContent).toContain(
      '还没有生日。',
    );
  });

  it('publishes the rules after loading, retries on return and offers 重试 after a failure', async () => {
    app.publish = 'fail';
    await render();
    expect(log).toEqual(['publish:on']);
    await click('全部生日');
    expect(alerts()).toContain('提醒没更新，请重试。重试');
    app.publish = 'stored';
    await click('重试');
    expect(log).toEqual(['publish:on', 'publish:on']);
    expect(alerts()).not.toContain('提醒没更新，请重试。重试');
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(log).toEqual(['publish:on', 'publish:on', 'publish:on']);
    // A change to the rows changes the rules, so they go out again; the same rules do not.
    await click('小林：删除');
    expect(log).toHaveLength(4);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(log).toHaveLength(4);
  });

  it('shows the notification lines and asks for the permission when turned on', async () => {
    store.settings = switchSettings(false);
    app.status = {
      permission: 'default',
      exact: false,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    };
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).not.toContain('通知没开');
    await tick('birthday-feature');
    expect(store.setFeature).toHaveBeenCalledWith(true);
    expect(app.request).toHaveBeenCalledWith('notifications.request', {});
    expect(floating()).toBe('生日功能已开启。');
    expect(settingsModule()!.textContent).toContain('通知没开，收不到生日提醒。');
    expect(settingsModule()!.textContent).toContain('卡点提醒会晚到。');
    app.afterRequest = {
      permission: 'denied',
      exact: true,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    };
    await click('开启通知');
    expect(settingsModule()!.textContent).toContain('通知没开，收不到生日提醒。');
    expect(settingsModule()!.textContent).toContain('请在系统设置里允许 ValRecall 发通知。');
    // After a refusal the system shows no dialog, so there is no button to ask again, only
    // one that opens App info.
    expect(settingsModule()!.textContent).not.toContain('开启通知');
    expect(hasButton('去系统设置开启')).toBe(true);
    expect(settingsModule()!.textContent).not.toContain('卡点提醒会晚到。');
    app.status = {
      permission: 'granted',
      exact: true,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    };
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(settingsModule()!.textContent).not.toContain('系统设置');
    await click('发送测试通知');
    expect(app.request).toHaveBeenCalledWith('notifications.test', {});
    expect(floating()).toBe('测试通知已发送。');
  });

  it('warns that the system pauses a long-unopened app and opens App info', async () => {
    const warning = '长期不打开 App，系统会暂停生日提醒。';
    const settingsRequests = () =>
      app.request.mock.calls.filter(([type]) => type === 'notifications.settings').length;
    app.status = { ...app.status, hibernation: true };
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).toContain(warning);
    app.settingsFails = true;
    await click('去系统设置关闭');
    expect(settingsRequests()).toBe(1);
    expect(alerts()).toEqual(['打不开系统设置，请重试。']);
    app.settingsFails = false;
    await press('去系统设置关闭');
    expect(app.request).toHaveBeenLastCalledWith('notifications.settings', {});
    expect(alerts()).toEqual([]);
    // Back without a change: the warning and its button stay, and so does the focus.
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(settingsModule()!.textContent).toContain(warning);
    expect(document.activeElement).toBe(button('去系统设置关闭'));
    await press('去系统设置关闭');
    app.status = { ...app.status, hibernation: false };
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(settingsModule()!.textContent).not.toContain(warning);
    expect(document.activeElement?.id).toBe('mobile-settings-birthdays-heading');
    expect(settingsRequests()).toBe(3);
  });

  it('opens App info from a final refusal and focuses the heading once it is allowed', async () => {
    const denied = '请在系统设置里允许 ValRecall 发通知。';
    const settingsRequests = () =>
      app.request.mock.calls.filter(([type]) => type === 'notifications.settings').length;
    app.status = { ...app.status, permission: 'denied' };
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).toContain(denied);
    app.settingsFails = true;
    await click('去系统设置开启');
    expect(alerts()).toEqual(['打不开系统设置，请重试。']);
    app.settingsFails = false;
    await press('去系统设置开启');
    expect(settingsRequests()).toBe(2);
    expect(alerts()).toEqual([]);
    // Back without allowing: the notice and its button stay, and so does the focus.
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(document.activeElement).toBe(button('去系统设置开启'));
    await press('去系统设置开启');
    app.status = { ...app.status, permission: 'granted' };
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(settingsModule()!.textContent).not.toContain(denied);
    expect(hasButton('去系统设置开启')).toBe(false);
    expect(document.activeElement?.id).toBe('mobile-settings-birthdays-heading');
  });

  it('shows the pause warning only while the switch is on', async () => {
    app.status = { ...app.status, hibernation: true };
    store.settings = switchSettings(false);
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).not.toContain('长期不打开');
    await tick('birthday-feature');
    expect(settingsModule()!.textContent).toContain('长期不打开 App，系统会暂停生日提醒。');
  });

  it('shows no pause warning outside the app', async () => {
    app.status = { ...app.status, hibernation: true };
    app.inApp = false;
    await render();
    await click('设置');
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(true);
    expect(settingsModule()!.textContent).not.toContain('长期不打开');
    expect(hasButton('去系统设置关闭')).toBe(false);
    expect(app.request).not.toHaveBeenCalled();
  });

  it('saves the reminder rules from Settings', async () => {
    await render();
    await click('设置');
    await fill('birthday-daily-time', '08:30');
    await tick('birthday-week-before');
    await fill('birthday-wish-lead', '61');
    await click('保存');
    expect(alerts()).toEqual(['卡点提前要在 1 到 60 分钟之间。']);
    await fill('birthday-wish-lead', '10');
    await click('保存');
    expect(store.setReminders).toHaveBeenCalledWith({
      dailyTime: '08:30',
      dayBefore: true,
      weekBefore: false,
      wishLeadMinutes: 10,
    });
    expect(floating()).toBe('已保存。');
    expect(field<HTMLInputElement>('birthday-wish-lead').value).toBe('10');
    await click('待办');
    await click('全部生日');
    expect(row('birthday-one')!.textContent).toContain('卡点提醒 前一晚 23:50');
  });

  it('switches off only after the app stored the off rules, and retries once on return', async () => {
    app.publish = 'stale';
    await render();
    await click('设置');
    log.length = 0;
    await tick('birthday-feature');
    expect(log).toEqual(['publish:off', 'publish:on']);
    expect(store.setFeature).not.toHaveBeenCalled();
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(true);
    expect(alerts()).toContain('提醒没关掉，请重试。');
    expect(alerts()).toContain('提醒没更新，请重试。重试');

    app.publish = 'stored';
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(log).toEqual(['publish:off', 'publish:on', 'publish:off', 'write:off']);
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(false);
    expect(alerts()).toEqual([]);
    await click('待办');
    expect(module()).toBeNull();
  });

  it('tries a failed switch-off only once more on return', async () => {
    app.publish = 'fail';
    await render();
    await click('设置');
    log.length = 0;
    await tick('birthday-feature');
    expect(log).toEqual(['publish:off', 'publish:on']);
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(log).toEqual(['publish:off', 'publish:on', 'publish:off', 'publish:on']);
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    // The next return only sends the stored (on) rules again.
    expect(log).toEqual(['publish:off', 'publish:on', 'publish:off', 'publish:on', 'publish:on']);
    expect(store.setFeature).not.toHaveBeenCalled();
    expect(alerts()).toContain('提醒没关掉，请重试。');
  });

  it('offers 重试 in Settings when the off rules from a sync do not reach the app', async () => {
    await render();
    await click('设置');
    log.length = 0;
    app.publish = 'fail';
    store.settings = switchSettings(false);
    await click('同步');
    expect(log).toEqual(['publish:off']);
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(false);
    expect(settingsModule()!.textContent).toContain('提醒没更新，请重试。');
    app.publish = 'stored';
    await click('重试');
    expect(log).toEqual(['publish:off', 'publish:off']);
    expect(alerts()).toEqual([]);
  });

  it('drops a switch error once a sync brings the switch the person asked for', async () => {
    app.publish = 'fail';
    await render();
    await click('设置');
    await tick('birthday-feature');
    expect(alerts()).toContain('提醒没关掉，请重试。');
    app.publish = 'stored';
    store.settings = switchSettings(false);
    await click('同步');
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(false);
    expect(alerts()).toEqual([]);
    // The next return only sends the stored (off) rules again; no switch-off is left to retry.
    log.length = 0;
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(log).toEqual(['publish:off']);
    expect(store.setFeature).not.toHaveBeenCalled();
    expect(alerts()).toEqual([]);

    store.setFeature.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await tick('birthday-feature');
    expect(alerts()).toEqual(['开关没保存，请重试。']);
    // A sync that leaves the switch off keeps the error; one that turns it on drops it.
    await click('同步');
    expect(alerts()).toEqual(['开关没保存，请重试。']);
    store.settings = switchSettings(true);
    await click('同步');
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it('offers 重试 for the rules when a sync stores off while a switch-off waits for the app', async () => {
    await render();
    await click('设置');
    log.length = 0;
    let answer!: () => void;
    app.hold = new Promise<void>((resolve) => (answer = resolve));
    app.publish = 'fail';
    await tick('birthday-feature');
    expect(log).toEqual(['publish:off']);
    // The computer turned the switch off; this sync lands before the app answers.
    store.settings = switchSettings(false);
    await click('同步');
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(false);
    app.hold = null;
    await act(async () => answer());
    await settle();
    expect(alerts()).toEqual(['提醒没更新，请重试。重试']);
    app.publish = 'stored';
    await click('重试');
    expect(log).toEqual(['publish:off', 'publish:off']);
    expect(alerts()).toEqual([]);
    // No switch-off is left to try again on the next return.
    log.length = 0;
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(log).toEqual(['publish:off']);
    expect(store.setFeature).not.toHaveBeenCalled();
  });

  it('follows a synced wish lead after saving one typed with a leading zero', async () => {
    await render();
    await click('设置');
    await fill('birthday-wish-lead', '07');
    await click('保存');
    expect(store.setReminders).toHaveBeenLastCalledWith(
      expect.objectContaining({ wishLeadMinutes: 7 }),
    );
    store.settings = setBirthdayReminders(store.settings, { wishLeadMinutes: 10 }, now);
    await click('同步');
    expect(field<HTMLInputElement>('birthday-wish-lead').value).toBe('10');
    await fill('birthday-daily-time', '08:30');
    await click('保存');
    // The computer's 10 is not written back as 7.
    expect(store.setReminders).toHaveBeenLastCalledWith({
      dailyTime: '08:30',
      dayBefore: true,
      weekBefore: true,
      wishLeadMinutes: 10,
    });
  });

  it('gives the list heading the focus when a pressed button goes with its notice', async () => {
    store.invalidCount = 1;
    app.publish = 'fail';
    await render();
    await click('全部生日');
    app.publish = 'stored';
    await press('重试');
    expect(alerts()).not.toContain('提醒没更新，请重试。重试');
    expect(document.activeElement?.id).toBe('mobile-page-heading');
    await press('清除');
    expect(alerts()).toEqual([]);
    expect(document.activeElement?.id).toBe('mobile-page-heading');
    // A delete whose reload fails shows the read error with 重试.
    store.load.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await click('小林：删除');
    expect(alerts()).toEqual(['生日读取失败，请重试。重试']);
    await press('重试');
    expect(alerts()).toEqual([]);
    expect(document.activeElement?.id).toBe('mobile-page-heading');
  });

  it('gives the Settings 生日 heading the focus when a pressed button goes with its notice', async () => {
    app.status = {
      permission: 'default',
      exact: true,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    };
    await render();
    await click('设置');
    const birthdayHeading = 'mobile-settings-birthdays-heading';
    app.afterRequest = {
      permission: 'granted',
      exact: true,
      channels: { birthdays: true, wish: true },
      hibernation: false,
    };
    await press('开启通知');
    expect(settingsModule()!.textContent).not.toContain('通知没开');
    expect(document.activeElement?.id).toBe(birthdayHeading);

    store.invalidCount = 1;
    await click('同步');
    await press('清除');
    expect(settingsModule()!.textContent).not.toContain('读取失败');
    expect(document.activeElement?.id).toBe(birthdayHeading);

    app.publish = 'fail';
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    expect(settingsModule()!.textContent).toContain('提醒没更新，请重试。');
    app.publish = 'stored';
    await press('重试');
    expect(settingsModule()!.textContent).not.toContain('提醒没更新');
    expect(document.activeElement?.id).toBe(birthdayHeading);

    store.load.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await click('同步');
    expect(settingsModule()!.textContent).toContain('生日读取失败，请重试。');
    await press('重试');
    expect(settingsModule()!.textContent).not.toContain('读取失败');
    expect(document.activeElement?.id).toBe(birthdayHeading);
  });

  it('says 生日待同步 for a switch-off that has not reached the computer', async () => {
    store.settings = switchSettings(false);
    store.pendingCount = 1;
    await render();
    expect(module()).toBeNull();
    expect(container.querySelector('.mobile-sync-link')?.textContent).toBe('生日待同步');
  });

  it('keeps the Settings module hidden after a failed read on a phone that never paired', async () => {
    store.epoch = null;
    tasks.epoch = null;
    tasks.snapshot = null;
    store.load.mockRejectedValue(
      new MobileBirthdayError('STORAGE_FAILED', '生日读取失败，请重试。'),
    );
    await render();
    await click('设置');
    expect(settingsModule()).toBeNull();
    await click('待办');
    await wake({ version: 2, id: 'tap-1', kind: 'birthday', birthdayId: 'birthday-one' });
    expect(window.location.hash).toBe('#settings');
    expect(document.activeElement?.id).toBe('mobile-connection-heading');
  });

  it('shows a failed read with 重试 in Settings once the phone paired', async () => {
    const load = store.load.getMockImplementation()!;
    store.load.mockRejectedValue(
      new MobileBirthdayError('STORAGE_FAILED', '生日读取失败，请重试。'),
    );
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).toContain('生日读取失败，请重试。');
    store.load.mockImplementation(load);
    await click('重试');
    expect(settingsModule()!.textContent).not.toContain('读取失败');
    expect(field<HTMLInputElement>('birthday-feature').checked).toBe(true);
  });

  it('writes the switch at once outside the app', async () => {
    app.inApp = false;
    await render();
    await click('设置');
    expect(settingsModule()!.textContent).toContain('提醒时间');
    expect(settingsModule()!.textContent).not.toContain('发送测试通知');
    await tick('birthday-feature');
    expect(log).toEqual(['write:off']);
    expect(app.request).not.toHaveBeenCalled();
    await click('待办');
    expect(module()).toBeNull();
  });

  it('leaves the list when the switch goes off in a sync', async () => {
    await render();
    await click('全部生日');
    store.settings = switchSettings(false);
    // A foreground return syncs, and the sync reads the birthdays again.
    await act(async () => vi.advanceTimersByTimeAsync(1_100));
    await act(async () => window.dispatchEvent(new Event('valrecall-app-resume')));
    await settle();
    await settle();
    expect(window.location.hash).toBe('#tasks');
    expect(module()).toBeNull();
  });

  it('opens a tapped birthday, says when it is gone, and goes to Settings while off', async () => {
    await render();
    await click('设置');
    await wake({ version: 2, id: 'tap-1', kind: 'birthday', birthdayId: 'birthday-two' });
    expect(window.location.hash).toBe('#birthdays');
    expect(document.activeElement).toBe(row('birthday-two'));
    expect(row('birthday-two')!.open).toBe(true);

    await click('妈妈：编辑');
    await wake({ version: 2, id: 'tap-2', kind: 'birthday', birthdayId: 'birthday-gone' });
    expect(window.location.hash).toBe('#birthdays');
    expect(floating()).toBe('这个生日已变化。');

    await wake({ version: 2, id: 'tap-3', kind: 'birthday', birthdayId: null });
    expect(window.location.hash).toBe('#birthdays');

    store.settings = switchSettings(false);
    await click('返回');
    await click('同步');
    await wake({ version: 2, id: 'tap-4', kind: 'birthday', birthdayId: 'birthday-one' });
    expect(window.location.hash).toBe('#settings');
    expect(document.activeElement?.id).toBe('mobile-settings-birthdays-heading');
  });

  it('waits for the birthday rows before routing a tapped birthday', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const load = store.load.getMockImplementation()!;
    store.load.mockImplementation(async () => {
      await gate;
      return load();
    });
    targets.push({ version: 2, id: 'tap-1', kind: 'birthday', birthdayId: 'birthday-one' });
    await render();
    expect(services.native).toHaveBeenCalledWith('navigation.consume', {});
    expect(window.location.hash).toBe('#tasks');
    await act(async () => open());
    await settle();
    await settle();
    expect(window.location.hash).toBe('#birthdays');
    expect(document.activeElement).toBe(row('birthday-one'));
  });

  it('names the birthdays in the accept-new-computer question when the phone has some', async () => {
    vi.mocked(services.client.sync).mockRejectedValueOnce(
      new MobileSyncError('EPOCH_CHANGED', '电脑数据已更换', 'epoch-2'),
    );
    await render();
    confirmAction.mockReturnValueOnce(false);
    await click('接收新数据');
    expect(confirmAction).toHaveBeenLastCalledWith(
      '接收电脑恢复后的数据？旧记录会另存，手机上的生日会同步到这台电脑。',
    );
    expect(services.repository.acceptNewEpoch).not.toHaveBeenCalled();
    await click('接收新数据');
    expect(services.repository.acceptNewEpoch).toHaveBeenCalledWith('epoch-2');
    // Before the new computer's first snapshot the tasks wait, the birthdays do not.
    expect(container.textContent).toContain('先连接电脑。');
    expect(module()).not.toBeNull();
  });

  it('asks the shorter question when the phone has no birthdays', async () => {
    store.rows.clear();
    vi.mocked(services.client.sync).mockRejectedValueOnce(
      new MobileSyncError('EPOCH_CHANGED', '电脑数据已更换', 'epoch-2'),
    );
    await render();
    await click('接收新数据');
    expect(confirmAction).toHaveBeenLastCalledWith('接收电脑恢复后的数据？旧记录会另存。');
    expect(services.repository.acceptNewEpoch).toHaveBeenCalledWith('epoch-2');
  });
});
