import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Use the exact PNG frames from the approved multi-resolution Windows artwork.
const ico = await readFile(new URL('../native/desktop/ValRecall.ico', import.meta.url));
const icons = new URL('../public/icons/', import.meta.url);
if (ico.readUInt32LE(0) !== 65536) throw new Error('Expected a Windows icon.');
const frames = new Map();
for (let i = 0; i < ico.readUInt16LE(4); i++) {
  const entry = 6 + i * 16;
  const size = ico[entry] || 256;
  const offset = ico.readUInt32LE(entry + 12);
  const frame = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
  if (
    frame.readUInt32BE(0) !== 0x89504e47 ||
    frame.readUInt32BE(16) !== size ||
    frame.readUInt32BE(20) !== size
  ) {
    throw new Error(`Invalid PNG frame at ${size} px.`);
  }
  frames.set(size, frame);
}
await mkdir(icons, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const frame = frames.get(size);
  if (!frame) throw new Error(`Missing ${size} px artwork.`);
  await writeFile(new URL(`icon${size}.png`, icons), frame);
}
