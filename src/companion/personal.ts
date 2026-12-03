export const PERSONAL_COMPANION_KEY = 'companion.personal.v1';
export const companionStates = ['idle', 'focus', 'done'] as const;
export type PersonalPose = (typeof companionStates)[number];
export interface PersonalCompanion {
  version: 1;
  enabled: boolean;
  name: string;
  images: Record<PersonalPose, string>;
  lines: Record<PersonalPose, string>;
}
export function newCompanion(): PersonalCompanion {
  return {
    version: 1,
    enabled: true,
    name: '栗子',
    images: { idle: '', focus: '', done: '' },
    lines: { idle: '', focus: '', done: '' },
  };
}
function object(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function validPortrait(image: string) {
  if (image === '') return true;
  if (
    image.length > 100000 ||
    !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(image)
  )
    return false;
  try {
    const data = atob(image.slice(22));
    if (data.length < 45 || data.slice(12, 16) !== 'IHDR') return false;
    const view = new DataView(Uint8Array.from(data.slice(16, 24), (c) => c.charCodeAt(0)).buffer);
    return [view.getUint32(0), view.getUint32(4)].every((n) => n > 0 && n <= 128);
  } catch {
    return false;
  }
}
export function readCompanion(v: unknown): PersonalCompanion | null {
  if (
    !object(v) ||
    v.version !== 1 ||
    typeof v.enabled !== 'boolean' ||
    typeof v.name !== 'string' ||
    !v.name.trim() ||
    v.name.length > 40 ||
    !object(v.images) ||
    !object(v.lines)
  )
    return null;
  const result = newCompanion();
  result.enabled = v.enabled;
  result.name = v.name.trim();
  for (const state of companionStates) {
    const image = v.images[state],
      line = v.lines[state];
    if (
      typeof line !== 'string' ||
      line.length > 120 ||
      typeof image !== 'string' ||
      !validPortrait(image)
    )
      return null;
    result.images[state] = image;
    result.lines[state] = line;
  }
  return result;
}
let stock = '';
export function companionImage(profile: PersonalCompanion, pose: PersonalPose): string {
  const custom = profile.images[pose] || profile.images.idle;
  if (custom) return custom;
  if (stock) return stock;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (!g) return '';
  const oval = (x: number, y: number, rx: number, ry: number, color: string) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
  };
  oval(64, 69, 48, 45, '#b37654');
  for (const x of [35, 93]) {
    oval(x, 36, 14, 15, '#b37654');
    oval(x, 35, 8, 8, '#e5b99b');
  }
  oval(65, 83, 23, 15, '#f6dfba');
  for (const x of [46, 82]) oval(x, 68, 3.5, 4.5, '#422e28');
  oval(64, 78, 5, 3.5, '#422e28');
  stock = c.toDataURL('image/png');
  return stock;
}
export async function decodePortrait(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024)
    throw Error('请选择 8 MB 以内的 PNG、JPEG 或 WebP 图片。');
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (!(
    (header[0] === 137 && header[1] === 80) ||
    (header[0] === 255 && header[1] === 216) ||
    String.fromCharCode(...header.slice(8)) === 'WEBP'
  ))
    throw Error('图片格式无效。');
  const bitmap = await createImageBitmap(file);
  if (bitmap.width * bitmap.height > 32000000) {
    bitmap.close();
    throw Error('图片尺寸过大。');
  }
  return bitmap;
}
export function cropPortrait(bitmap: ImageBitmap, zoom: number, x: number, y: number) {
  const size = Math.min(bitmap.width, bitmap.height) / zoom;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('无法处理图片。');
  ctx.drawImage(
    bitmap,
    (bitmap.width - size) * x,
    (bitmap.height - size) * y,
    size,
    size,
    0,
    0,
    128,
    128,
  );
  return canvas.toDataURL('image/png');
}
