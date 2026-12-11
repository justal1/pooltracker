// Video clips, all in the browser: nothing is uploaded anywhere.
//  - a rolling replay buffer (JPEG frames, ~20 s) so you can save a shot AFTER it has happened
//  - live recording of the whole session
//  - encoding with MediaRecorder to MP4 where the browser can, otherwise WebM
const MIMES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
export function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const m = MIMES.find((t) => MediaRecorder.isTypeSupported(t)); return m ? { mime: m, ext: m.startsWith('video/mp4') ? 'mp4' : 'webm' } : null;
}
export function download(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
export const clipName = (ext, tag = 'clip') => `pooltracker-${tag}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.${ext}`;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Record any canvas for `ms` while `run(done)` animates it; resolves with {blob, ext}. */
export function recordCanvas(cv, { fps = 30, bitrate = 6e6, hold = 300 } = {}) {
  const fmt = pickMime(); if (!fmt) return { error: 'This browser cannot record video (no MediaRecorder).' };
  const chunks = [], mr = new MediaRecorder(cv.captureStream(fps), { mimeType: fmt.mime, videoBitsPerSecond: bitrate });
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { mr.onstop = () => resolve({ blob: new Blob(chunks, { type: fmt.mime.split(';')[0] }), ext: fmt.ext }); });
  mr.start(250);
  return { stop: () => new Promise((r) => setTimeout(r, hold)).then(() => { mr.stop(); return done; }) };
}

export class ClipRecorder {
  constructor(raw, top) {
    this.raw = raw; this.top = top; this.layout = 'both'; this.enabled = true; this.maxMs = 20000; this.frames = []; this.busy = 0; this.lastT = 0;
    this.cv = document.createElement('canvas'); this.live = null; this.bytes = 0;
  }
  setLayout(l) { if (this.live) return false; this.layout = l; this.frames = []; this.bytes = 0; return true; }

  /** Draw the chosen view(s) into the working canvas. Output size is fixed per layout so a live recording never changes size. */
  compose() {
    const { raw, top, cv } = this, H = 480;
    let w, h;
    if (this.layout === 'camera') { h = even(Math.min(raw.height, 720)); w = even(raw.width * h / raw.height); }
    else if (this.layout === 'table') { h = even(Math.min(top.height, 720)); w = even(top.width * h / top.height); }
    else { h = H; w = even(raw.width * H / raw.height + 8 + top.width * H / top.height); }
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const c = cv.getContext('2d'); c.fillStyle = '#0d1411'; c.fillRect(0, 0, w, h);
    if (this.layout === 'camera') c.drawImage(raw, 0, 0, w, h);
    else if (this.layout === 'table') c.drawImage(top, 0, 0, w, h);
    else { const rw = raw.width * H / raw.height; c.drawImage(raw, 0, 0, rw, H); c.drawImage(top, rw + 8, 0, w - rw - 8, H); }
    return cv;
  }

  /** Call once per drawn frame. */
  tick(now) {
    if (!this.enabled && !this.live) return;
    if (now - this.lastT < 31) return; this.lastT = now;
    const cv = this.compose();
    if (this.enabled && this.busy < 4) {
      this.busy++;
      cv.toBlob((b) => {
        this.busy--; if (!b) return;
        this.frames.push({ t: now, b }); this.bytes += b.size;
        const cut = now - this.maxMs; while (this.frames.length && this.frames[0].t < cut) this.bytes -= this.frames.shift().b.size;
      }, 'image/jpeg', 0.72);
    }
  }
  get seconds() { return this.frames.length > 1 ? (this.frames[this.frames.length - 1].t - this.frames[0].t) / 1000 : 0; }

  startLive() {
    if (this.live) return true; this.compose();
    const r = recordCanvas(this.cv, { bitrate: 8e6 }); if (r.error) return r.error;
    this.live = r; this.liveT0 = performance.now(); return true;
  }
  async stopLive() { const l = this.live; this.live = null; return l ? l.stop() : null; }

  /** Encode buffered frames between two timestamps (performance.now clock) into a video. onProgress(0..1) is called as it goes. */
  async save(t0, t1, { caption = '', onProgress = () => {} } = {}) {
    const fs = this.frames.filter((f) => f.t >= t0 && f.t <= t1);
    if (fs.length < 2) return { error: 'Nothing recorded for that period yet. Keep “replay buffer” on and try after the next shot.' };
    const fmt = pickMime(); if (!fmt) return { error: 'This browser cannot record video (no MediaRecorder).' };
    const first = await createImageBitmap(fs[0].b), out = document.createElement('canvas');
    out.width = even(first.width); out.height = even(first.height) + (caption ? 0 : 0);
    const c = out.getContext('2d'), rec = recordCanvas(out, { bitrate: 8e6 }); if (rec.error) return rec;
    const start = performance.now(), span = fs[fs.length - 1].t - fs[0].t;
    for (let i = 0; i < fs.length; i++) {
      const due = fs[i].t - fs[0].t, wait = due - (performance.now() - start); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const bmp = i ? await createImageBitmap(fs[i].b) : first; c.drawImage(bmp, 0, 0, out.width, out.height); bmp.close && i && bmp.close();
      if (caption) { c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(0, out.height - 30, out.width, 30); c.fillStyle = '#e4efe8'; c.font = '600 15px system-ui'; c.textBaseline = 'middle'; c.fillText(caption, 12, out.height - 15); }
      onProgress(span ? due / span : 1);
    }
    return rec.stop();
  }
}
