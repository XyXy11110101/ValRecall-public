import { ValRecallRepository, type ValRecallExport } from '../database';
import { downloadJson } from '../shared/extension';
import { migrationIdentity, restoreMigrationIdentity } from '../database/desktop-migration';
const keys = [
  'valrecall.preferences',
  'valrecall.typography',
  'valrecall.workingCard',
  'valrecall.rewards',
  ...(__VALRECALL_PRIVATE_COMPANION_ASSETS__ ? ['valrecall.companionWardrobe'] : []),
];
export const ACTIVE_LIBRARY = 'valrecall.desktop.library';

export async function exportMigration(repo: ValRecallRepository) {
  const before = await migrationIdentity(repo);
  const [data, settings] = await Promise.all([repo.exportData(), chrome.storage.local.get(keys)]);
  const identity = await migrationIdentity(repo);
  if (identity.epoch !== before.epoch || identity.revision !== before.revision)
    throw Error('资料正在同步，请稍后重新导出。');
  downloadJson(
    { format: 'ValRecall desktop migration', version: 1, data, settings, identity },
    'ValRecall-migration-' + new Date().toISOString().slice(0, 10) + '.json',
  );
}
function object(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export async function prepareMigration(input: unknown) {
  if (!object(input)) throw Error('无效的迁移文件。');
  const wrapped = input.format === 'ValRecall desktop migration';
  if (wrapped && input.version !== 1) throw Error('不支持的迁移包版本。');
  const raw = wrapped ? input.data : input;
  if (!object(raw) || raw.application !== 'ValRecall')
    throw Error('请选择 ValRecall 迁移包或完整备份。');
  const settings = wrapped && object(input.settings) ? input.settings : {};
  const name = 'valrecall-migration-' + crypto.randomUUID();
  const candidate = new ValRecallRepository({ databaseName: name });
  const discard = () => {
    candidate.close();
    if (typeof localStorage === 'undefined' || localStorage.getItem(ACTIVE_LIBRARY) !== name)
      indexedDB.deleteDatabase(name);
  };
  try {
    await candidate.importData(raw, 'replace', raw.wallet ? { restoreWallet: true } : {});
    if (wrapped && input.identity !== undefined) {
      if (!raw.sync || !raw.wallet) throw Error('缺少手机同步回执。');
      await restoreMigrationIdentity(candidate, input.identity);
    }
    const restored = await candidate.exportData();
    const lists = [
      'items',
      'screenshots',
      'tasks',
      'reviews',
      'taskCompletions',
      'birthdays',
      'notes',
      'intakeReceipts',
      'reviewSessions',
      'drafts',
      'learningReceipts',
      'taskSkips',
      'categories',
    ] as const;
    for (const key of lists) {
      const original = raw[key] ?? [],
        after = restored[key] ?? [];
      if (!Array.isArray(original) || original.length !== after.length)
        throw Error('迁移数量不符：' + key);
      const identity = (r: unknown) =>
        object(r) ? (typeof r.id === 'string' ? r.id : JSON.stringify([r.taskId, r.date])) : '';
      const ids = new Set(after.map(identity));
      if (original.some((row) => !ids.has(identity(row)))) throw Error('迁移校验失败：' + key);
    }
    const source = raw as unknown as ValRecallExport;
    if (
      source.wallet &&
      (source.wallet.balance !== restored.wallet?.balance ||
        source.wallet.ledger.length !== restored.wallet.ledger.length ||
        source.wallet.totalEarned !== restored.wallet.totalEarned ||
        source.wallet.totalSpent !== restored.wallet.totalSpent)
    )
      throw Error('余额或明细不符。');
    const shots = new Map(restored.screenshots.map((s) => [s.id, s]));
    if (
      source.screenshots.some(
        (s) =>
          shots.get(s.id)?.dataBase64 !== s.dataBase64 || shots.get(s.id)?.mimeType !== s.mimeType,
      )
    )
      throw Error('截图内容不符。');
    const cards = new Map(restored.items.map((i) => [i.id, i.fsrsCard.due]));
    if (source.items.some((i) => cards.get(i.id) !== i.fsrsCard.due)) throw Error('复习时间不符。');
    candidate.close();
    return {
      summary: `资料 ${restored.items.length} · 截图 ${restored.screenshots.length} · 待办 ${restored.tasks.length} · 生日 ${restored.birthdays.filter((b) => !b.deleted).length} · 余额 ${restored.wallet?.balance ?? 0}`,
      version: raw.schemaVersion,
      discard,
      activate() {
        for (const k of keys)
          if (Object.hasOwn(settings, k))
            localStorage.setItem(name + ':' + k, JSON.stringify(settings[k]));
        localStorage.setItem(ACTIVE_LIBRARY, name);
        location.reload();
      },
    };
  } catch (e) {
    discard();
    throw e;
  }
}
