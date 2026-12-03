import { useEffect, useState } from 'react';
import { repository } from './services';
import {
  companionImage,
  companionStates,
  cropPortrait,
  decodePortrait,
  newCompanion,
  PERSONAL_COMPANION_KEY,
  readCompanion,
  type PersonalCompanion,
  type PersonalPose,
} from '../companion/personal';
export function PersonalCompanionSettings() {
  const [open, setOpen] = useState(false);
  return (
    <details className="card stack" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>我的伙伴</summary>
      {open && <Editor />}
    </details>
  );
}
function Editor() {
  const [profile, setProfile] = useState<PersonalCompanion>(newCompanion),
    [loaded, setLoaded] = useState(false),
    [message, report] = useState(''),
    [pose, setPose] = useState<PersonalPose>('idle');
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null),
    [zoom, setZoom] = useState(1),
    [x, setX] = useState(0.5),
    [y, setY] = useState(0.5),
    [preview, setPreview] = useState('');
  useEffect(() => {
    let alive = true;
    void repository
      .getMeta(PERSONAL_COMPANION_KEY)
      .then((raw) => {
        if (alive) {
          setProfile(readCompanion(raw) ?? newCompanion());
          setLoaded(true);
        }
      })
      .catch(() => report('伙伴读取失败。'));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => () => bitmap?.close(), [bitmap]);
  useEffect(() => {
    setPreview(bitmap ? cropPortrait(bitmap, zoom, x, y) : companionImage(profile, pose));
  }, [bitmap, zoom, x, y, profile, pose]);
  async function save(value: PersonalCompanion | null) {
    try {
      const p = readCompanion(value);
      if (value && !p) throw Error('请检查名字和图片。');
      await repository.setMeta(PERSONAL_COMPANION_KEY, p);
      setProfile(p ?? newCompanion());
      setBitmap(null);
      window.dispatchEvent(new Event('valrecall-personal-companion'));
      report('伙伴已保存。');
    } catch (e) {
      report(e instanceof Error ? e.message : '保存失败。');
    }
  }
  const labels = { idle: '默认', focus: '专注', done: '完成' };
  return (
    <>
      <fieldset disabled={!loaded} className="stack">
        <label>
          <input
            type="checkbox"
            checked={profile.enabled}
            onChange={(e) => setProfile({ ...profile, enabled: e.target.checked })}
          />
          显示伙伴
        </label>
        <label className="field">
          名字
          <input
            maxLength={40}
            value={profile.name}
            onChange={(e) => setProfile({ ...profile, name: e.target.value })}
          />
        </label>
        <label className="field">
          编辑状态
          <select
            value={pose}
            disabled={!!bitmap}
            onChange={(e) => setPose(e.target.value as PersonalPose)}
          >
            {companionStates.map((s) => (
              <option key={s} value={s}>
                {labels[s]}
              </option>
            ))}
          </select>
        </label>
        <div>
          {preview && (
            <>
              <img src={preview} width="96" height="96" alt="专注小窗预览" />
              <img src={preview} width="38" height="38" alt="手机头像预览" />
            </>
          )}
        </div>
        <label className="field">
          从本机选择图片
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const b = await decodePortrait(file);
                setBitmap(b);
                setZoom(1);
                setX(0.5);
                setY(0.5);
              } catch {
                report('图片无法读取，请选择 8 MB 以内的 PNG、JPEG 或 WebP。');
              }
            }}
          />
        </label>
        {bitmap && (
          <>
            <label>
              缩放
              <input
                type="range"
                min="1"
                max="4"
                step=".05"
                value={zoom}
                onChange={(e) => setZoom(+e.target.value)}
              />
            </label>
            <label>
              左右
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                value={x}
                onChange={(e) => setX(+e.target.value)}
              />
            </label>
            <label>
              上下
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                value={y}
                onChange={(e) => setY(+e.target.value)}
              />
            </label>
            <button onClick={() => setBitmap(null)}>取消裁剪</button>
          </>
        )}
        <label className="field">
          台词
          <input
            maxLength={120}
            value={profile.lines[pose]}
            onChange={(e) =>
              setProfile({ ...profile, lines: { ...profile.lines, [pose]: e.target.value } })
            }
          />
        </label>
        <div>
          <button
            className="button"
            onClick={() =>
              void save(
                bitmap
                  ? {
                      ...profile,
                      images: { ...profile.images, [pose]: cropPortrait(bitmap, zoom, x, y) },
                    }
                  : profile,
              )
            }
          >
            保存伙伴
          </button>
          <button
            className="button secondary"
            onClick={() => {
              if (window.confirm('清除自定义图片和台词，恢复内置伙伴？')) void save(null);
            }}
          >
            恢复内置伙伴
          </button>
        </div>
      </fieldset>
      <p role="status">{message}</p>
    </>
  );
}
