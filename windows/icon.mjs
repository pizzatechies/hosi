import { readFileSync, writeFileSync } from 'node:fs'
// Packs PNG pictures into one Windows icon: node icon.mjs out.ico 16.png 32.png ...
const [out, ...files] = process.argv.slice(2), pics = files.map((f) => readFileSync(f)), head = Buffer.alloc(6 + 16 * pics.length)
head.writeUInt16LE(1, 2); head.writeUInt16LE(pics.length, 4)
let at = head.length
pics.forEach((p, i) => { const o = 6 + 16 * i, size = p.readUInt32BE(16) % 256; head[o] = size; head[o + 1] = size; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(p.length, o + 8); head.writeUInt32LE(at, o + 12); at += p.length })
writeFileSync(out, Buffer.concat([head, ...pics]))
