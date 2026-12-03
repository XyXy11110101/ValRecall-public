import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BIRTHDAY_SETTINGS,
  setBirthdayFeature,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { createBirthdayFeatureStore } from '../shared/birthday-feature';
import { refreshBirthdayReminders } from '../shared/extension';
import { DEFAULT_PREFERENCES } from '../shared/preferences';
import { DashboardApp } from './DashboardApp';
import { birthdayRepository } from './services';

vi.mock('../shared/extension', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/extension')>()),
  refreshBirthdayReminders: vi.fn(async () => ({ ok: true })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ON = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date(2026, 10, 1, 12));

describe('DashboardApp with the birthday switch', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.history.replaceState({}, '', '/dashboard.html');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.mocked(refreshBirthdayReminders).mockClear();
  });

  afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    await birthdayRepository.setFeature(false);
  });

  async function settleUntil(check: () => void | Promise<void>) {
    await vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        await check();
      },
      { timeout: 10_000, interval: 0 },
    );
  }

  async function renderApp(load: () => Promise<BirthdaySettings> = async () => ON) {
    const store = createBirthdayFeatureStore(load);
    await act(async () => {
      root.render(
        <DashboardApp
          preferenceLoader={async () => DEFAULT_PREFERENCES}
          homeItemsLoader={async () => []}
          homeTaskSummaryLoader={async (localDate) => ({
            localDate,
            total: 0,
            completed: 0,
            remaining: 0,
            occurrences: [],
          })}
          birthdayFeatureStore={store}
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    return store;
  }

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
  const navLabels = () => [...container.querySelectorAll('.nav-tab')].map((tab) => tab.textContent);

  it('lists 生日 after 待办 and opens the page with its heading focused', async () => {
    await renderApp();
    await settleUntil(() =>
      expect(navLabels()).toEqual([
        '首页',
        '资料库',
        '复习',
        '学习统计',
        '待办',
        '生日',
        '零花钱',
        '设置',
      ]),
    );
    await act(async () => button('生日')!.click());
    expect(window.location.search).toBe('?view=birthdays');
    await settleUntil(() => expect(container.textContent).toContain('还没有生日。'));
    expect(document.activeElement).toBe(container.querySelector('h2.dashboard-page-heading'));
    expect(document.activeElement?.textContent).toBe('生日');
  });

  it('sends ?view=birthdays home once the switch reads off, and not before', async () => {
    window.history.replaceState({}, '', '/dashboard.html?view=birthdays');
    let answer!: (settings: BirthdaySettings) => void;
    await renderApp(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await settleUntil(() => expect(container.textContent).toContain('正在加载生日…'));
    expect(window.location.search).toBe('?view=birthdays');
    await act(async () => answer(DEFAULT_BIRTHDAY_SETTINGS));
    await settleUntil(() => expect(window.location.search).toBe('?view=home'));
    expect(container.textContent).toContain('今天的学习');
    expect(navLabels()).not.toContain('生日');
  });

  it('opens a notification route at its birthday and drops the id when leaving', async () => {
    const created = await birthdayRepository.create({
      name: '妈妈',
      month: 11,
      day: 21,
      birthYear: null,
      wish: '生日快乐',
      note: null,
      wishReminder: true,
    });
    try {
      window.history.replaceState({}, '', `/dashboard.html?view=birthdays&birthday=${created.id}`);
      await renderApp();
      await settleUntil(() =>
        expect(document.activeElement?.getAttribute('data-birthday-id')).toBe(created.id),
      );
      expect(window.location.search).toBe(`?view=birthdays&birthday=${created.id}`);
      await act(async () => button('首页')!.click());
      expect(window.location.search).toBe('?view=home');
    } finally {
      await birthdayRepository.remove(created.id);
    }
  });

  it('turns 加待办 into a filled todo form on the todo page', async () => {
    const created = await birthdayRepository.create({
      name: '小林',
      month: 1,
      day: 3,
      birthYear: null,
      wish: '',
      note: null,
      wishReminder: false,
    });
    try {
      window.history.replaceState({}, '', '/dashboard.html?view=birthdays');
      await renderApp();
      await settleUntil(() => expect(button('加待办')).toBeDefined());
      await act(async () => button('加待办')!.click());
      await settleUntil(() => {
        expect(window.location.search).toBe('?view=tasks');
        expect(container.querySelector<HTMLInputElement>('.task-form input')?.value).toBe(
          '给小林准备生日',
        );
      });
    } finally {
      await birthdayRepository.remove(created.id);
    }
  }, 30_000);

  it('asks the birthday reminders to follow a change made on the page', async () => {
    window.history.replaceState({}, '', '/dashboard.html?view=birthdays');
    await renderApp();
    await settleUntil(() => expect(button('添加生日')?.disabled).toBe(false));
    act(() => button('添加生日')!.click());
    const name = container.querySelector<HTMLInputElement>('.birthday-form input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Alex');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const [index, value] of ['3', '5'].entries()) {
      const select = container.querySelectorAll<HTMLSelectElement>('.birthday-form select')[index]!;
      act(() => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    await act(async () => button('保存')!.click());
    await settleUntil(() => expect(refreshBirthdayReminders).toHaveBeenCalled());
    const saved = (await birthdayRepository.list()).birthdays.find(
      (entry) => entry.name === 'Alex',
    );
    expect(saved).toMatchObject({ month: 3, day: 5 });
    await birthdayRepository.remove(saved!.id);
  });

  const field = (label: string) =>
    [...container.querySelectorAll('label')]
      .find((node) => node.querySelector('span')?.textContent === label)
      ?.querySelector<HTMLInputElement & HTMLTextAreaElement>('input, textarea') ?? null;

  function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    act(() => {
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('keeps an open birthday form with typed text when the switch goes off elsewhere', async () => {
    const created = await birthdayRepository.create({
      name: '妈妈',
      month: 11,
      day: 21,
      birthYear: null,
      wish: '',
      note: null,
      wishReminder: false,
    });
    try {
      window.history.replaceState({}, '', '/dashboard.html?view=birthdays');
      const store = await renderApp();
      await settleUntil(() => expect(button('编辑')).toBeDefined());
      act(() => button('编辑')!.click());
      type(field('祝福语（可选）')!, '妈妈，生日快乐！');
      // The phone turned the feature off and this page heard of it.
      await act(async () => store.publish(DEFAULT_BIRTHDAY_SETTINGS));
      await act(async () => undefined);
      expect(window.location.search).toBe('?view=birthdays');
      expect(field('祝福语（可选）')?.value).toBe('妈妈，生日快乐！');

      await act(async () => button('保存')!.click());
      await settleUntil(() => expect(window.location.search).toBe('?view=home'));
      expect((await birthdayRepository.list()).birthdays[0]?.wish).toBe('妈妈，生日快乐！');
    } finally {
      await birthdayRepository.remove(created.id);
    }
  });

  it('keeps unsaved birthday reminder edits when another Settings tab is opened', async () => {
    await birthdayRepository.setFeature(true);
    window.history.replaceState({}, '', '/dashboard.html?view=settings');
    await renderApp(() => birthdayRepository.getSettings());
    await settleUntil(() => expect(button('提醒')).toBeDefined());
    await act(async () => button('提醒')!.click());
    await settleUntil(() => expect(field('卡点提前（分钟）')).not.toBeNull());
    type(field('卡点提前（分钟）')!, '12');
    await act(async () => button('常规')!.click());
    await act(async () => button('提醒')!.click());
    expect(field('卡点提前（分钟）')?.value).toBe('12');
  });

  it('shows 生日 as soon as the switch in Settings is turned on', async () => {
    window.history.replaceState({}, '', '/dashboard.html?view=settings');
    await renderApp(() => birthdayRepository.getSettings());
    await settleUntil(() => expect(button('提醒')).toBeDefined());
    expect(navLabels()).not.toContain('生日');
    await act(async () => button('提醒')!.click());
    const toggle = () =>
      [...container.querySelectorAll('label')]
        .find((label) => label.textContent === '使用生日功能')
        ?.querySelector('input');
    await settleUntil(() => expect(toggle()?.disabled).toBe(false));
    await act(async () => toggle()!.click());
    await settleUntil(() => expect(navLabels()).toContain('生日'));
    expect(refreshBirthdayReminders).toHaveBeenCalled();
    await act(async () => toggle()!.click());
    await settleUntil(() => expect(navLabels()).not.toContain('生日'));
  });
});
