import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BirthdayRecord } from '../models/birthday';
import { DEFAULT_ALLOWANCE } from '../shared/allowance';
import { installDraftMemoryPort } from '../testing/draft-port';
import { companionMessage } from './Companion';
import { HomeView } from './HomeView';
import { birthdayRepository } from './services';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Saturday 14 November 2026, 10:00 local time. */
const NOW = new Date(2026, 10, 14, 10, 0);

function record(id: string, name: string, month: number, day: number): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    name,
    month,
    day,
    birthYear: null,
    wish: '',
    note: null,
    wishReminder: false,
  };
}

const SOON: BirthdayRecord[] = [
  record('birthday-five', '远方', 12, 24),
  record('birthday-three', 'Alex', 11, 24),
  record('birthday-two', '小林', 11, 15),
  record('birthday-four', '同事', 12, 4),
];

describe('Home birthdays', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installDraftMemoryPort();
    vi.stubGlobal('chrome', {
      storage: {
        local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(props: Partial<Parameters<typeof HomeView>[0]> = {}) {
    const onOpenBirthdays = vi.fn();
    await act(async () =>
      root.render(
        <HomeView
          revision={0}
          onStartReview={() => undefined}
          onAddQuestion={() => undefined}
          clock={() => new Date(NOW)}
          items={[]}
          taskSummary={{
            localDate: '2026-11-14',
            total: 0,
            completed: 0,
            remaining: 0,
            occurrences: [],
          }}
          allowance={DEFAULT_ALLOWANCE}
          onOpenBirthdays={onOpenBirthdays}
          {...props}
        />,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return onOpenBirthdays;
  }

  const card = () => container.querySelector('.home-birthdays-card');
  const companionWords = () =>
    container.querySelector('.home-companion-stage .companion-copy p:not(.eyebrow)')?.textContent;

  it('reads and shows nothing about birthdays while the switch is off', async () => {
    const loadBirthdays = vi.fn(async () => SOON);
    await render({ loadBirthdays });
    expect(loadBirthdays).not.toHaveBeenCalled();
    expect(card()).toBeNull();
    expect(companionWords()).toBe(companionMessage('idle', 0, 0));
  });

  it('leaves the store alone when Home is given its items but no birthday loader', async () => {
    const list = vi.spyOn(birthdayRepository, 'list');
    await render({ birthdaysEnabled: true });
    expect(list).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it('shows at most three birthdays within 30 days, nearest first, and opens the page', async () => {
    const onOpenBirthdays = await render({
      birthdaysEnabled: true,
      loadBirthdays: async () => SOON,
    });
    expect(card()?.querySelector('h3')?.textContent).toBe('近期生日');
    expect(
      [...card()!.querySelectorAll('li')].map((row) =>
        [...row.querySelectorAll('span')].map((part) => part.textContent),
      ),
    ).toEqual([
      ['小林', '明天'],
      ['Alex', '还有 10 天'],
      ['同事', '还有 20 天'],
    ]);
    expect(card()!.parentElement?.classList.contains('home-support-grid')).toBe(true);
    const all = [...card()!.querySelectorAll('button')].find(
      (button) => button.textContent === '全部生日',
    )!;
    act(() => all.click());
    expect(onOpenBirthdays).toHaveBeenCalledOnce();
  });

  it.each([
    ['nothing is within 30 days', async () => [record('birthday-five', '远方', 12, 24)]],
    ['there are no birthdays', async () => []],
    ['the read failed', () => Promise.reject(new Error('db'))],
  ])('hides the card when %s', async (_case, loadBirthdays) => {
    await render({ birthdaysEnabled: true, loadBirthdays });
    expect(card()).toBeNull();
    expect(companionWords()).toBe(companionMessage('idle', 0, 0));
  });

  it('puts the day line before the usual words on a birthday', async () => {
    await render({
      birthdaysEnabled: true,
      loadBirthdays: async () => [...SOON, record('birthday-one', '妈妈', 11, 14)],
    });
    expect(companionWords()).toBe(`今天是妈妈的生日。${companionMessage('idle', 0, 0)}`);
    expect(card()?.querySelector('li')?.textContent).toBe('妈妈今天');
    expect(card()?.querySelector('.home-birthday-today')?.textContent).toBe('今天');
  });

  it('reads the birthdays again when the data changes', async () => {
    const loadBirthdays = vi
      .fn<() => Promise<readonly BirthdayRecord[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([record('birthday-one', '妈妈', 11, 14)]);
    await render({ birthdaysEnabled: true, loadBirthdays });
    expect(card()).toBeNull();
    await render({ birthdaysEnabled: true, loadBirthdays, revision: 1 });
    expect(loadBirthdays).toHaveBeenCalledTimes(2);
    expect(card()?.textContent).toContain('妈妈');
  });
});
