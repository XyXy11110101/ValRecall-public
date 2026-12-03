import { useLayoutEffect, useRef, useState } from 'react';

export type MobileTab = 'tasks' | 'wallet' | 'settings';
export type MobilePage =
  MobileTab | 'add-task' | 'spend' | 'task-history' | 'birthdays' | 'birthday-edit';

/** The 全部生日 button in the tasks page's birthday module. */
export const MOBILE_OPEN_BIRTHDAYS_ID = 'mobile-open-birthdays';
/** The add button on the birthday list. */
export const MOBILE_ADD_BIRTHDAY_ID = 'mobile-add-birthday';
/** The birthday module in Settings. */
export const MOBILE_BIRTHDAY_SETTINGS_ID = 'mobile-settings-birthdays-heading';
/** A row of the birthday list. No other element id starts with this prefix. */
export const birthdayRowId = (id: string) => 'mobile-birthday-' + id;

export const pageTab = (page: MobilePage): MobileTab =>
  page === 'spend' ? 'wallet' : page === 'wallet' || page === 'settings' ? page : 'tasks';
export const isFormPage = (page: MobilePage) =>
  page === 'add-task' || page === 'spend' || page === 'birthday-edit';
export const isSubpage = (page: MobilePage) =>
  isFormPage(page) || page === 'task-history' || page === 'birthdays';
const pages: MobilePage[] = [
  'tasks',
  'wallet',
  'settings',
  'add-task',
  'spend',
  'task-history',
  'birthdays',
  'birthday-edit',
];
const parent = (page: MobilePage): MobilePage =>
  page === 'spend' ? 'wallet' : page === 'birthday-edit' ? 'birthdays' : 'tasks';
/** Where focus returns when a subpage is left with 返回 and nothing more specific was given. */
const returnFocus = (page: MobilePage): string =>
  page === 'spend'
    ? 'mobile-open-spend'
    : page === 'task-history'
      ? 'mobile-open-history'
      : page === 'birthdays'
        ? MOBILE_OPEN_BIRTHDAYS_ID
        : page === 'birthday-edit'
          ? MOBILE_ADD_BIRTHDAY_ID
          : 'mobile-open-add';
/** Pages whose return keeps the parent where it was instead of centring the focused control. */
const keepsPosition = (page: MobilePage) =>
  page === 'task-history' || page === 'birthdays' || page === 'birthday-edit';

/**
 * One root, at most one alternate tab, and subpages above tasks or wallet: one level, or two for
 * the birthday list and its form. Native WebView Back uses this history.
 */
export function useMobileNavigation() {
  const [page, setPage] = useState<MobilePage>('tasks');
  const current = useRef<MobilePage>('tasks');
  const owner = useRef('');
  const waiting = useRef(false);
  const positions = useRef<Partial<Record<MobilePage, number>>>({});
  const targets = useRef<Partial<Record<MobilePage, string>>>({});
  /** Pages shown again by 返回 whose scroll position is restored with the focus. */
  const restoring = useRef<Partial<Record<MobilePage, boolean>>>({});
  /** Focus targets for leaving a subpage, given when it was opened. */
  const returns = useRef<Partial<Record<MobilePage, string>>>({});
  const transition = useRef(false);
  const pendingTab = useRef<MobilePage | null>(null);

  function leave() {
    positions.current[current.current] = window.scrollY;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.querySelectorAll<HTMLDetailsElement>('.mobile-task-more[open]').forEach((menu) => {
      menu.open = false;
    });
  }
  function show(next: MobilePage) {
    current.current = next;
    transition.current = true;
    setPage(next);
  }
  function openAncestors(element: HTMLElement) {
    let ancestor = element.parentElement;
    while (ancestor) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
      ancestor = ancestor.parentElement;
    }
  }
  function focus(id: string) {
    const element = document.getElementById(id);
    if (!element) return;
    if (element instanceof HTMLDetailsElement) element.open = true;
    openAncestors(element);
    element.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    element.focus({ preventScroll: true });
  }
  /** Back where the page was: the saved scroll position, then the control, or the heading. */
  function restore(target: HTMLElement | null, position: number) {
    window.scrollTo({ top: position, behavior: 'instant' });
    const element = target ?? document.getElementById('mobile-page-heading');
    if (!element) return;
    if (element instanceof HTMLDetailsElement) element.open = true;
    openAncestors(element);
    element.focus({ preventScroll: true });
  }
  /**
   * `returnTo` is where focus goes when this subpage is left with 返回, in place of the default
   * for that page.
   */
  function go(
    next: MobilePage,
    target?: string,
    origin: 'user' | 'system' = 'user',
    returnTo?: string,
  ) {
    if (origin === 'user') window.dispatchEvent(new Event('valrecall-user-navigation'));
    if (waiting.current) return;
    if (target) targets.current[next] = target;
    if (next === current.current) {
      if (target) {
        focus(target);
        delete targets.current[next];
      }
      return;
    }
    if (returnTo) returns.current[next] = returnTo;
    leave();
    // Up from the birthday form to its list is a step back, not a new page.
    if (isSubpage(current.current) && isSubpage(next) && parent(current.current) === next) {
      delete returns.current[current.current];
      waiting.current = true;
      window.history.back();
      return;
    }
    if (isSubpage(current.current) && !isSubpage(next)) {
      pendingTab.current = next;
      waiting.current = true;
      window.history.back();
      return;
    }
    if (next === 'tasks' && !isSubpage(current.current)) {
      waiting.current = true;
      window.history.back();
      return;
    }
    const state = { valrecallMobile: owner.current, page: next };
    if (current.current === 'tasks' || isSubpage(next)) {
      window.history.pushState(state, '', '#' + next);
    } else {
      window.history.replaceState(state, '', '#' + next);
    }
    show(next);
  }
  function back(target?: string, origin: 'user' | 'system' = 'user') {
    if (origin === 'user') window.dispatchEvent(new Event('valrecall-user-navigation'));
    if (waiting.current || current.current === 'tasks') return;
    const leaving = current.current;
    const destination = parent(leaving);
    if (target) targets.current[destination] = target;
    else if (isSubpage(leaving)) {
      targets.current[destination] = returns.current[leaving] ?? returnFocus(leaving);
      if (keepsPosition(leaving)) restoring.current[destination] = true;
    }
    delete returns.current[leaving];
    leave();
    waiting.current = true;
    window.history.back();
  }
  function complete(form: MobilePage, target?: string) {
    if (current.current === form) back(target, 'system');
    else if (target) targets.current[parent(form)] = target;
  }

  useLayoutEffect(() => {
    owner.current = crypto.randomUUID();
    window.history.replaceState({ valrecallMobile: owner.current, page: 'tasks' }, '', '#tasks');
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    const onPop = (event: PopStateEvent) => {
      if (!waiting.current) window.dispatchEvent(new Event('valrecall-user-navigation'));
      leave();
      waiting.current = false;
      const value: unknown = event.state;
      const next =
        value &&
        typeof value === 'object' &&
        'valrecallMobile' in value &&
        value.valrecallMobile === owner.current &&
        'page' in value &&
        pages.includes(value.page as MobilePage)
          ? (value.page as MobilePage)
          : 'tasks';
      // A subpage left by system Back forgets where 返回 would have gone.
      if (current.current !== next) delete returns.current[current.current];
      const requested = pendingTab.current;
      pendingTab.current = null;
      if (requested && requested !== next) {
        if (requested === 'tasks' || isSubpage(next)) {
          // Still above the requested tab, as from the birthday form: one more step down.
          if (requested !== 'tasks') pendingTab.current = requested;
          waiting.current = true;
          window.history.back();
          current.current = next;
          return;
        }
        const state = { valrecallMobile: owner.current, page: requested };
        if (next === 'tasks') window.history.pushState(state, '', '#' + requested);
        else window.history.replaceState(state, '', '#' + requested);
        show(requested);
      } else show(next);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.history.scrollRestoration = previousRestoration;
    };
  }, []);

  useLayoutEffect(() => {
    if (!transition.current) return;
    transition.current = false;
    const target = targets.current[page];
    const restores = restoring.current[page] === true;
    delete targets.current[page];
    delete restoring.current[page];
    const position = positions.current[page] ?? 0;
    if (target === 'mobile-open-history') {
      window.scrollTo({ top: position, behavior: 'instant' });
      document.getElementById(target)?.focus({ preventScroll: true });
    } else if (target && restores) restore(document.getElementById(target), position);
    else if (target) focus(target);
    else {
      window.scrollTo({ top: position, behavior: 'instant' });
      document.getElementById('mobile-page-heading')?.focus({ preventScroll: true });
    }
  }, [page]);

  return { page, go, back, complete };
}
