import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BIRTHDAY_SETTINGS,
  setBirthdayFeature,
  setBirthdayReminders,
  type BirthdayReminderChanges,
  type BirthdaySettings,
} from '../models/birthday-replica';
import type { TestReminderResponse } from '../models/messages';
import { requestEditorLeave } from '../shared/edit-protection';
import { BirthdaySettingsCard, type BirthdaySettingsRepository } from './BirthdaySettingsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 10, 14, 10, 0);

function fakeRepository(initial: BirthdaySettings = DEFAULT_BIRTHDAY_SETTINGS) {
  let settings = initial;
  const repository = {
    getSettings: vi.fn(async () => settings),
    setFeature: vi.fn(async (enabled: boolean) => {
      settings = setBirthdayFeature(settings, enabled, NOW);
      return settings;
    }),
    setReminders: vi.fn(async (changes: BirthdayReminderChanges) => {
      settings = setBirthdayReminders(settings, changes, NOW);
      return settings;
    }),
  } satisfies BirthdaySettingsRepository;
  return { repository, current: () => settings };
}

describe('BirthdaySettingsCard', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(
    repository: BirthdaySettingsRepository,
    options: {
      paired?: boolean | (() => Promise<boolean>);
      refresh?: () => Promise<TestReminderResponse>;
      sendTest?: () => Promise<TestReminderResponse>;
    } = {},
  ) {
    const { paired } = options;
    const handlers = {
      onSettingsChanged: vi.fn<(settings: BirthdaySettings) => void>(),
      refreshReminders: vi.fn(options.refresh ?? (async () => ({ ok: true }) as const)),
      sendTest: vi.fn(options.sendTest ?? (async () => ({ ok: true }) as const)),
      isPhonePaired: vi.fn(typeof paired === 'function' ? paired : async () => paired ?? false),
    };
    const draw = (revision: number) =>
      root.render(
        <BirthdaySettingsCard repository={repository} revision={revision} {...handlers} />,
      );
    await act(async () => draw(0));
    await act(async () => undefined);
    return {
      ...handlers,
      redraw: async (revision: number) => {
        await act(async () => draw(revision));
        await act(async () => undefined);
      },
    };
  }

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((node) => node.textContent === label);
  const control = (label: string) =>
    [...container.querySelectorAll('label')]
      .find((node) => node.querySelector('span')?.textContent === label)
      ?.querySelector('input') ?? null;
  const status = () => container.querySelector('[aria-live="polite"]')?.textContent;

  function setValue(input: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('starts off with only the switch, under the heading 生日', async () => {
    const { repository } = fakeRepository();
    await render(repository);
    const heading = container.querySelector('h3');
    expect(heading?.textContent).toBe('生日');
    expect(heading?.hasAttribute('tabindex')).toBe(false);
    expect(control('使用生日功能')?.checked).toBe(false);
    expect(control('使用生日功能')?.disabled).toBe(false);
    expect(control('提醒时间')).toBeNull();
    expect(button('发送测试通知')).toBeUndefined();
    expect(container.textContent).not.toContain('手机下次同步后生效。');
  });

  it('turns the feature on, tells the page and the reminders, and shows the rules', async () => {
    const fake = fakeRepository();
    const handlers = await render(fake.repository);
    await act(async () => control('使用生日功能')!.click());

    expect(fake.repository.setFeature).toHaveBeenCalledExactlyOnceWith(true);
    expect(handlers.onSettingsChanged).toHaveBeenCalledExactlyOnceWith(fake.current());
    expect(handlers.refreshReminders).toHaveBeenCalledOnce();
    expect(control('使用生日功能')?.checked).toBe(true);
    expect(control('提醒时间')?.value).toBe('09:00');
    expect(control('提前 1 天')?.checked).toBe(true);
    expect(control('提前 7 天')?.checked).toBe(true);
    expect(control('卡点提前（分钟）')?.value).toBe('5');
    expect(button('保存生日提醒')).toBeDefined();
    expect(button('发送测试通知')).toBeDefined();
    expect(status()).toBe('生日功能已开启。');
    expect(container.textContent).not.toContain('手机下次同步后生效。');

    await act(async () => control('使用生日功能')!.click());
    expect(fake.repository.setFeature).toHaveBeenLastCalledWith(false);
    expect(handlers.refreshReminders).toHaveBeenCalledTimes(2);
    expect(control('提醒时间')).toBeNull();
  });

  it('says a paired phone follows at its next sync, only after a change', async () => {
    const fake = fakeRepository();
    const handlers = await render(fake.repository, { paired: true });
    expect(handlers.isPhonePaired).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('手机下次同步后生效。');
    await act(async () => control('使用生日功能')!.click());
    expect(container.textContent).toContain('手机下次同步后生效。');
  });

  it('saves the reminder rules as one change', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    const handlers = await render(fake.repository, { paired: true });
    setValue(control('提醒时间')!, '08:30');
    act(() => control('提前 7 天')!.click());
    setValue(control('卡点提前（分钟）')!, '10');
    await act(async () => button('保存生日提醒')!.click());

    expect(fake.repository.setReminders).toHaveBeenCalledExactlyOnceWith({
      dailyTime: '08:30',
      dayBefore: true,
      weekBefore: false,
      wishLeadMinutes: 10,
    });
    expect(fake.current().reminders).toMatchObject({
      dailyTime: '08:30',
      weekBefore: false,
      wishLeadMinutes: 10,
    });
    expect(handlers.onSettingsChanged).toHaveBeenCalledExactlyOnceWith(fake.current());
    expect(handlers.refreshReminders).toHaveBeenCalledOnce();
    expect(status()).toBe('已保存。');
    expect(container.textContent).toContain('手机下次同步后生效。');
  });

  it('refuses a lead outside 1 to 60 minutes and an empty time, without writing', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    await render(fake.repository);
    for (const lead of ['0', '61', '2.5', '']) {
      setValue(control('卡点提前（分钟）')!, lead);
      await act(async () => button('保存生日提醒')!.click());
      expect(container.querySelector('.notice.error')?.textContent).toBe(
        '卡点提前要在 1 到 60 分钟之间。',
      );
    }
    setValue(control('卡点提前（分钟）')!, '5');
    setValue(control('提醒时间')!, '');
    await act(async () => button('保存生日提醒')!.click());
    expect(container.querySelector('.notice.error')?.textContent).toBe('请选择有效的提醒时间。');
    expect(fake.repository.setReminders).not.toHaveBeenCalled();
  });

  it('lets go of the controls once saved, while the phone check is still waiting', async () => {
    const fake = fakeRepository();
    let answer!: (paired: boolean) => void;
    await render(fake.repository, {
      paired: () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    });
    await act(async () => control('使用生日功能')!.click());
    expect(control('使用生日功能')?.checked).toBe(true);
    expect(control('使用生日功能')?.disabled).toBe(false);
    expect(button('保存生日提醒')?.disabled).toBe(false);
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    expect(requestEditorLeave()).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('手机下次同步后生效。');
    await act(async () => answer(true));
    expect(container.textContent).toContain('手机下次同步后生效。');
  });

  it('follows settings changed elsewhere and keeps the fields the person changed', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    const view = await render(fake.repository);
    setValue(control('卡点提前（分钟）')!, '10');
    // The phone moves the daily time and turns the 7-day notice off, and the page hears of it.
    await fake.repository.setReminders({ dailyTime: '20:00', weekBefore: false });
    await view.redraw(1);
    expect(control('提醒时间')?.value).toBe('20:00');
    expect(control('提前 7 天')?.checked).toBe(false);
    expect(control('卡点提前（分钟）')?.value).toBe('10');
    await act(async () => button('保存生日提醒')!.click());
    expect(fake.repository.setReminders).toHaveBeenLastCalledWith({
      dailyTime: '20:00',
      dayBefore: true,
      weekBefore: false,
      wishLeadMinutes: 10,
    });

    await fake.repository.setFeature(false);
    await view.redraw(2);
    expect(control('使用生日功能')?.checked).toBe(false);
    expect(control('提醒时间')).toBeNull();
  });

  it('keeps unsaved reminder fields when the switch goes off and on again', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    await render(fake.repository);
    setValue(control('提醒时间')!, '08:30');
    await act(async () => control('使用生日功能')!.click());
    await act(async () => control('使用生日功能')!.click());
    expect(control('提醒时间')?.value).toBe('08:30');
  });

  it('names its test button after the card, apart from the review test', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    await render(fake.repository);
    const test = button('发送测试通知')!;
    const name = test
      .getAttribute('aria-labelledby')
      ?.split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(name).toBe('发送测试通知 生日');
  });

  it('protects reminder fields that were changed but not saved', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    await render(fake.repository);
    setValue(control('卡点提前（分钟）')!, '15');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('keeps the old value and says so when a write fails', async () => {
    const fake = fakeRepository();
    fake.repository.setFeature.mockRejectedValueOnce(new Error('db'));
    const handlers = await render(fake.repository);
    await act(async () => control('使用生日功能')!.click());
    expect(control('使用生日功能')?.checked).toBe(false);
    expect(container.querySelector('.notice.error')?.textContent).toBe('开关没保存，请重试。');
    expect(handlers.refreshReminders).not.toHaveBeenCalled();
    expect(handlers.onSettingsChanged).not.toHaveBeenCalled();

    const on = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    on.repository.setReminders.mockRejectedValueOnce(new Error('db'));
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(on.repository);
    await act(async () => button('保存生日提醒')!.click());
    expect(container.querySelector('.notice.error')?.textContent).toBe('提醒没保存，请重试。');
  });

  it('warns when the reminders could not follow a saved change', async () => {
    const fake = fakeRepository();
    await render(fake.repository, { refresh: async () => ({ ok: false, error: '扩展没响应。' }) });
    await act(async () => control('使用生日功能')!.click());
    expect(control('使用生日功能')?.checked).toBe(true);
    expect(container.querySelector('.notice.warning')?.textContent).toBe(
      '已保存，提醒没刷新：扩展没响应。',
    );
  });

  it('sends the test notification and reports the result', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    const sendTest = vi
      .fn<() => Promise<TestReminderResponse>>()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: '测试通知只能在 Edge 扩展里发送。' });
    await render(fake.repository, { sendTest });
    await act(async () => button('发送测试通知')!.click());
    expect(sendTest).toHaveBeenCalledOnce();
    expect(status()).toBe('测试通知已发送。');
    expect(container.querySelector('.notice')).toBeNull();
    await act(async () => button('发送测试通知')!.click());
    expect(container.querySelector('.notice.error')?.textContent).toBe(
      '测试通知只能在 Edge 扩展里发送。',
    );
  });

  it('says when the settings did not load, and tries again', async () => {
    const fake = fakeRepository(setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, NOW));
    fake.repository.getSettings.mockRejectedValueOnce(new Error('db'));
    await render(fake.repository);
    expect(container.textContent).toContain('生日设置没加载出来。');
    expect(control('使用生日功能')?.disabled).toBe(true);
    await act(async () => button('重试')!.click());
    await act(async () => undefined);
    expect(container.textContent).not.toContain('生日设置没加载出来。');
    expect(control('使用生日功能')?.checked).toBe(true);
  });
});
