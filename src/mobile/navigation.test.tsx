import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  birthdayRowId,
  isFormPage,
  isSubpage,
  MOBILE_ADD_BIRTHDAY_ID,
  MOBILE_OPEN_BIRTHDAYS_ID,
  pageTab,
  useMobileNavigation,
} from './navigation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Navigation = ReturnType<typeof useMobileNavigation>;

/** Each page renders what returns focus to it, like the app does. */
function Harness({ onRender }: { onRender: (navigation: Navigation) => void }) {
  const navigation = useMobileNavigation();
  onRender(navigation);
  const { page } = navigation;
  return (
    <main>
      <h1 id="mobile-page-heading" tabIndex={-1}>
        {page}
      </h1>
      <div hidden={page !== 'tasks'}>
        <button id={MOBILE_OPEN_BIRTHDAYS_ID}>全部生日</button>
      </div>
      <div hidden={page !== 'birthdays'}>
        <button id={MOBILE_ADD_BIRTHDAY_ID}>添加生日</button>
        <details id={birthdayRowId('birthday-one')} tabIndex={-1}>
          <summary>妈妈</summary>
        </details>
      </div>
    </main>
  );
}

describe('mobile navigation with the birthday pages', () => {
  let container: HTMLDivElement;
  let root: Root;
  let navigation: Navigation;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root.render(
        <Harness
          onRender={(value) => {
            navigation = value;
          }}
        />,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function step(action: () => void) {
    await act(async () => action());
    await act(async () => vi.advanceTimersByTimeAsync(10));
    await act(async () => vi.advanceTimersByTimeAsync(10));
  }
  const row = () => document.getElementById(birthdayRowId('birthday-one')) as HTMLDetailsElement;

  it('classifies the two birthday pages as task subpages, the form as a form page', () => {
    expect(pageTab('birthdays')).toBe('tasks');
    expect(pageTab('birthday-edit')).toBe('tasks');
    expect(isSubpage('birthdays')).toBe(true);
    expect(isSubpage('birthday-edit')).toBe(true);
    expect(isFormPage('birthday-edit')).toBe(true);
    expect(isFormPage('birthdays')).toBe(false);
  });

  it('returns two levels with the focus and scroll position of each page', async () => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 300 });
    await step(() => navigation.go('birthdays'));
    expect(window.location.hash).toBe('#birthdays');
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 900 });
    await step(() =>
      navigation.go('birthday-edit', undefined, 'user', birthdayRowId('birthday-one')),
    );
    expect(window.location.hash).toBe('#birthday-edit');
    vi.mocked(window.scrollTo).mockClear();
    await step(() => navigation.back());
    expect(navigation.page).toBe('birthdays');
    expect(document.activeElement).toBe(row());
    expect(row().open).toBe(true);
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 900, behavior: 'instant' });
    await step(() => navigation.back());
    expect(navigation.page).toBe('tasks');
    expect(window.location.hash).toBe('#tasks');
    expect(document.activeElement?.id).toBe(MOBILE_OPEN_BIRTHDAYS_ID);
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: 'instant' });
  });

  it('returns to the add button when the form was opened without a row', async () => {
    await step(() => navigation.go('birthdays'));
    await step(() => navigation.go('birthday-edit'));
    await step(() => navigation.back());
    expect(document.activeElement?.id).toBe(MOBILE_ADD_BIRTHDAY_ID);
  });

  it('steps back from the form to the list instead of stacking another list', async () => {
    await step(() => navigation.go('birthdays'));
    await step(() => navigation.go('birthday-edit'));
    await step(() => navigation.go('birthdays', birthdayRowId('birthday-one'), 'system'));
    expect(navigation.page).toBe('birthdays');
    expect(document.activeElement).toBe(row());
    await step(() => navigation.back());
    expect(navigation.page).toBe('tasks');
  });

  it('leaves both levels for a tab, so Back from that tab reaches tasks', async () => {
    await step(() => navigation.go('birthdays'));
    await step(() => navigation.go('birthday-edit'));
    const entries = window.history.length;
    await step(() => navigation.go('settings', undefined, 'system'));
    expect(navigation.page).toBe('settings');
    expect(window.location.hash).toBe('#settings');
    // Settings sits right above tasks, with no list or form left after it.
    expect(window.history.length).toBe(entries - 1);
    await step(() => navigation.back());
    expect(navigation.page).toBe('tasks');
    expect(window.location.hash).toBe('#tasks');
  });

  it('forgets the form return target after system Back', async () => {
    await step(() => navigation.go('birthdays'));
    await step(() =>
      navigation.go('birthday-edit', undefined, 'user', birthdayRowId('birthday-one')),
    );
    await step(() => window.history.back());
    expect(navigation.page).toBe('birthdays');
    expect(document.activeElement?.id).toBe('mobile-page-heading');
    await step(() => navigation.go('birthday-edit'));
    await step(() => navigation.back());
    expect(document.activeElement?.id).toBe(MOBILE_ADD_BIRTHDAY_ID);
  });
});
