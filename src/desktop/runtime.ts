import { createRepositoryReminders } from '../reminders/repository-services';
import { receiveCaptures } from './inbox';
import { repository, birthdayRepository } from '../dashboard/services';
import { SyncRepository } from '../database/sync-repository';
import { desktopSyncPort } from '../background/sync-port';
import { desktopSyncDependencies } from '../sync/desktop-runtime';
import { registerNativeSyncRuntime } from '../sync/native-bridge';
import { SYNC_DATA_CHANGED } from '../sync/data-events';
import { registerReminderRuntime } from '../reminders/reminder-runtime';
import { isValRecallMessage, MESSAGE_TYPES } from '../models/messages';
import { buildSourceOpenUrl, detectVideoPlatform } from '../shared/video-url';
import { registerFocusActions } from './focus-actions';

export function startDesktopRuntime() {
  const reminders = createRepositoryReminders(repository, birthdayRepository);
  const notify = () => {
    void chrome.runtime.sendMessage(SYNC_DATA_CHANGED);
  };
  receiveCaptures(repository, notify);
  registerFocusActions(repository, notify);
  registerNativeSyncRuntime(
    chrome,
    desktopSyncDependencies(
      desktopSyncPort(new SyncRepository(repository), birthdayRepository),
      notify,
      () => {
        void reminders.birthdayService.reconcile();
      },
    ),
  );
  const open = async (view: string, id?: string | null) => {
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('view', view);
    if (id) url.searchParams.set('birthday', id);
    history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
    return { ok: true as const, tabId: 1 };
  };
  registerReminderRuntime(chrome, {
    ...reminders,
    openReviewDashboard: () => open('review'),
    openHomeDashboard: () => open('home'),
    openBirthdayDashboard: (id) => open('birthdays', id),
  });
  chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
    if (!isValRecallMessage(message)) return false;
    async function run() {
      if (!isValRecallMessage(message)) return;
      switch (message.type) {
        case MESSAGE_TYPES.openSource: {
          const p = message.payload;
          const platform = p.platform ?? detectVideoPlatform(p.sourceUrl);
          window.valRecallDesktop?.open(
            platform ? buildSourceOpenUrl(p.sourceUrl, platform, p.timestampSeconds) : p.sourceUrl,
          );
          return {
            ok: p.timestampSeconds === null,
            attempts: 0,
            timestampSeconds: p.timestampSeconds ?? 0,
            error:
              p.timestampSeconds === null
                ? null
                : '已在浏览器打开来源。如未自动跳转，请使用保存的时间。',
            diagnostics: [],
          };
        }
        case MESSAGE_TYPES.getReminderStatus:
          return { ok: true, status: await reminders.service.getStatus() };
        case MESSAGE_TYPES.refreshReviewReminders:
          await Promise.all([
            reminders.service.reconcile(),
            reminders.dailyPlanService.reconcile(),
          ]);
          break;
        case MESSAGE_TYPES.refreshBirthdayReminders:
          await reminders.birthdayService.reconcile();
          notify();
          break;
        case MESSAGE_TYPES.sendTestBirthdayReminder:
          await reminders.birthdayService.sendTestNotification();
          break;
        case MESSAGE_TYPES.sendTestReminder:
          await reminders.service.sendTestNotification();
          break;
        case MESSAGE_TYPES.sendTestDailyPlan:
          await reminders.dailyPlanService.sendTestNotification();
          break;
      }
      return { ok: true };
    }
    if (
      !(
        [
          MESSAGE_TYPES.openSource,
          MESSAGE_TYPES.getReminderStatus,
          MESSAGE_TYPES.refreshReviewReminders,
          MESSAGE_TYPES.refreshBirthdayReminders,
          MESSAGE_TYPES.sendTestBirthdayReminder,
          MESSAGE_TYPES.sendTestReminder,
          MESSAGE_TYPES.sendTestDailyPlan,
        ] as string[]
      ).includes(message.type)
    )
      return false;
    void run().then(respond, (e) => respond({ ok: false, error: String(e) }));
    return true;
  });
}
