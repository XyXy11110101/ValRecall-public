import { captureEdition } from '../desktop/capture-edition';
import { MigrationPanel } from '../desktop/MigrationPanel';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { startTypography } from '../ui/typography';
import { requestPersistentStorageOnce } from '../edition/data-safety';
import { reloadWhenDataDeleted } from '../edition/pending-capture-clear';
import '../styles/global.css';

const root = document.getElementById('root');
if (!root) throw new Error('ValRecall dashboard root was not found.');

if (__VALRECALL_PUBLIC_RELEASE__) void requestPersistentStorageOnce();
if (__VALRECALL_PUBLIC_RELEASE__) void import('../edition/rewards-boot');
if (__VALRECALL_PUBLIC_RELEASE__ && typeof chrome !== 'undefined' && chrome.runtime?.id) {
  reloadWhenDataDeleted(chrome);
}

async function loadDashboard() {
  if (captureEdition())
    return (
      <main className="card stack">
        <h1>ValRecall 采集扩展</h1>
        <p>在视频页按 Alt+Shift+M 打开采集侧栏。待办、资料和复习请打开 Windows App。</p>
        <MigrationPanel />
      </main>
    );
  const [{ DashboardApp }] = await Promise.all([
    import('./DashboardApp'),
    window.valRecallDesktop
      ? import('../desktop/runtime').then(({ startDesktopRuntime }) => startDesktopRuntime())
      : undefined,
  ]);
  return <DashboardApp />;
}

void loadDashboard().then((dashboard) =>
  startTypography().then(() => {
    createRoot(root).render(<StrictMode>{dashboard}</StrictMode>);
  }),
);
