import { useEffect, useState } from 'react';
import { repository } from '../dashboard/services';
import { exportMigration, prepareMigration } from './migration';
export function MigrationPanel() {
  const [ready, setReady] = useState<Awaited<ReturnType<typeof prepareMigration>> | null>(null),
    [busy, setBusy] = useState(false),
    [status, report] = useState('');
  useEffect(() => () => ready?.discard(), [ready]);
  return (
    <details className="card stack">
      <summary>迁移到 Windows App</summary>
      <p>
        先让手机完成同步，再关闭旧版的局域网同步，导出迁移包。在电脑验证成功后，从 App
        开启同步。用普通备份迁移时，请先确认手机待同步数为零。
      </p>
      <button
        type="button"
        className="button secondary"
        onClick={() => void exportMigration(repository).catch(() => report('迁移包导出失败。'))}
      >
        导出迁移包
      </button>
      {window.valRecallDesktop && (
        <>
          <label className="field">
            验证迁移包或旧备份
            <input
              type="file"
              accept=".json"
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                ready?.discard();
                setReady(null);
                report('正在独立资料库中校验…');
                try {
                  const next = await prepareMigration(JSON.parse(await f.text()));
                  setReady(next);
                  report(next.summary + (Number(next.version) < 12 ? '。此旧备份不含生日。' : ''));
                } catch (err) {
                  report(err instanceof Error ? err.message : '导入失败。');
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
          {ready && (
            <button
              className="button"
              onClick={() => {
                if (window.confirm('切换到已校验的资料库？原资料库会保留。')) {
                  try {
                    ready.activate();
                  } catch {
                    report('切换失败，当前资料库仍可使用。');
                  }
                }
              }}
            >
              使用此资料库
            </button>
          )}
        </>
      )}
      <p role="status">{status}</p>
    </details>
  );
}
