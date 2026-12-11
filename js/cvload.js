// Lazy loader for the vendored OpenCV.js (WASM, ~10 MB). Resolves to {cv} (wrapped: `cv` itself has a .then, and resolving a
// promise with it would loop forever), or rejects if it can't load.
let p = null;
export function loadCV(url = new URL('../vendor/opencv.js', import.meta.url).href) {
  if (p) return p;
  p = new Promise((resolve, reject) => {
    const ready = () => { const cv = globalThis.cv; if (cv && cv.Mat) { resolve({ cv }); return true; } return false; };
    if (ready()) return;
    const s = document.createElement('script'); s.src = url; s.async = true;
    s.onerror = () => { p = null; reject(new Error('could not load OpenCV.js')); };
    s.onload = () => {
      const cv = globalThis.cv; if (!cv) { p = null; return reject(new Error('OpenCV.js did not define cv')); }
      if (cv.Mat) return resolve({ cv });
      if (typeof cv.then === 'function') { cv.then((m) => resolve({ cv: m && m.Mat ? m : globalThis.cv })); return; }
      cv.onRuntimeInitialized = () => resolve({ cv: globalThis.cv });
    };
    document.head.appendChild(s);
  });
  return p;
}
