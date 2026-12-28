import { readFileSync, writeFileSync } from 'node:fs'
// Packs PNG pictures into one Windows icon: node icon.mjs out.ico 16.png 32.png ...
const [out, ...files] = process.argv.slice(2), pics = files.map((f) => readFileSync(f)), head = Buffer.alloc(6 + 16 * pics.length)
head.writeUInt16LE(1, 2); head.writeUInt16LE(pics.length, 4)
let at = head.length
pics.forEach((p, i) => { const o = 6 + 16 * i, size = p.readUInt32BE(16) % 256; head[o] = size; head[o + 1] = size; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(p.length, o + 8); head.writeUInt32LE(at, o + 12); at += p.length })
writeFileSync(out, Buffer.concat([head, ...pics]))

// The side picture of the installer: the same mark in white on the app's purple, as an uncompressed BMP.
const W = 328, H = 628, S = 8, left = 36, top = 60, row = Math.ceil((W * 3) / 4) * 4, bmp = Buffer.alloc(54 + row * H)
bmp.write('BM'); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(W, 18); bmp.writeInt32LE(H, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(row * H, 34)
const mark = [[0, 0, 5, 18], [13, 0, 5, 18], [5, 6.5, 8, 4.5]].map((r) => r.map((n) => n * S))
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const white = mark.some(([a, b, w, h]) => x - left >= a && x - left < a + w && y - top >= b && y - top < b + h), o = 54 + (H - 1 - y) * row + x * 3
  const [r, g, b] = white ? [255, 255, 255] : [0x2f, 0x1a, 0x57]; bmp[o] = b; bmp[o + 1] = g; bmp[o + 2] = r
}
writeFileSync(out.replace(/icon\.ico$/, 'side.bmp'), bmp)
