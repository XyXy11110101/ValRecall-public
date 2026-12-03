import { useEffect, useState } from 'react';
import { ValRecallRepository } from '../database';
export function DesktopDeliveryStatus() {
  const [count, setCount] = useState<number | null>(null),
    [delivered, setDelivered] = useState(false);
  useEffect(() => {
    const repo = new ValRecallRepository();
    let alive = true;
    let previous = 0;
    const read = () => {
      if (document.hidden) return;
      void repo
        .countItems()
        .then((nextCount) => {
          if (alive) {
            if (previous > nextCount) setDelivered(true);
            previous = nextCount;
            setCount(nextCount);
          }
        })
        .catch(() => {
          if (alive) setCount(null);
        });
    };
    read();
    document.addEventListener('visibilitychange', read);
    void chrome.runtime.sendMessage({ type: 'valrecall.capture.flush' }).catch(() => undefined);
    const timer = window.setInterval(read, 2000);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', read);
      clearInterval(timer);
      repo.close();
    };
  }, []);
  return (
    <aside className="card" role="status">
      {count === null
        ? '正在读取采集暂存…'
        : count
          ? `暂存在本机，${count} 条待传入 Windows App。`
          : delivered
            ? '已存入 ValRecall。'
            : '采集将在 Windows App 中保存。'}{' '}
      {Boolean(count) && (
        <button
          className="button secondary"
          onClick={() => void chrome.runtime.sendMessage({ type: 'valrecall.capture.flush' })}
        >
          重新传入
        </button>
      )}
    </aside>
  );
}
