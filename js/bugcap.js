// Problem reports: a rolling buffer of the exact frames the vision sees (not the drawn overlay), each with a compact snapshot of what the
// tracker believed at that moment. "Flag a problem" bundles the last ~25 s into a .zip (meta.json + frames/f0000.jpg ...) that can be
// replayed offline through the same pipeline, so any "it went wrong around here" becomes a reproducible test case.
// Nothing is uploaded: the file is saved (or handed to the phone's share sheet) only when the user asks.

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** Minimal uncompressed ZIP writer. files: [{name, data: Uint8Array}] -> Blob. */
export function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, dosT, true); h.setUint16(12, dosD, true); h.setUint32(14, crc, true); h.setUint32(18, n, true); h.setUint32(22, n, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(h.buffer, name, f.data);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosT, true); c.setUint16(14, dosD, true); c.setUint32(16, crc, true); c.setUint32(20, n, true); c.setUint32(24, n, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c.buffer, name); off += 30 + name.length + n;
  }
  let csize = 0; for (const p of central) csize += p.byteLength;
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}

export class BugCapture {
  constructor() { this.enabled = true; this.maxMs = 25000; this.everyMs = 80; this.frames = []; this.bytes = 0; this.busy = 0; this.lastT = 0; this.lastImg = null; this.cv = document.createElement('canvas'); }
  clear() { this.frames = []; this.bytes = 0; this.lastImg = null; }
  /** Call every drawn frame. img: the ImageData the pipeline just processed; snap(): compact tracker state. */
  tick(now, img, snap) {
    if (!this.enabled || !img || img === this.lastImg || now - this.lastT < this.everyMs || this.busy > 2) return;
    this.lastImg = img; this.lastT = now;
    const cv = this.cv; if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
    cv.getContext('2d').putImageData(img, 0, 0);
    const s = snap();
    this.busy++;
    cv.toBlob((b) => {
      this.busy--; if (!b) return;
      this.frames.push({ t: now, b, s }); this.bytes += b.size;
      const cut = now - this.maxMs; while (this.frames.length && this.frames[0].t < cut) this.bytes -= this.frames.shift().b.size;
    }, 'image/jpeg', 0.8);
  }
  get seconds() { return this.frames.length > 1 ? (this.frames[this.frames.length - 1].t - this.frames[0].t) / 1000 : 0; }

  /** Bundle the buffered frames and the given metadata into a zip Blob. */
  async bundle(meta) {
    const fs = this.frames.slice(); if (fs.length < 3) return null;
    const t0 = fs[0].t, files = [];
    meta.frames = fs.map((f, i) => ({ i, t: +((f.t - t0) / 1000).toFixed(3), s: f.s }));
    meta.flagAt = +((performance.now() - t0) / 1000).toFixed(2);
    files.push({ name: 'meta.json', data: new TextEncoder().encode(JSON.stringify(meta)) });
    for (let i = 0; i < fs.length; i++) files.push({ name: `frames/f${String(i).padStart(4, '0')}.jpg`, data: new Uint8Array(await fs[i].b.arrayBuffer()) });
    return makeZip(files);
  }
}
