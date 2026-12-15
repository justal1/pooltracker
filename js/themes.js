// Visual themes. Each one sets the page colours as CSS variables (css/style.css reads them) and the table colours the twin view paints with.
export const THEMES = {
  classic:  { name: 'Classic',       v: { bg: '#0d1411', panel: '#141f1a', panel2: '#192821', line: '#26382f', ink: '#e4efe8', dim: '#8fa89b', felt: '#2f9e6a', accent: '#4ed699', onfelt: '#04140c', feltA: '#2b8a5f', feltB: '#1b6443', rail: '#4b2f1d', gold: '#ffd24a' } },
  midnight: { name: 'Midnight',      v: { bg: '#0a0e1a', panel: '#111a2e', panel2: '#16223b', line: '#243556', ink: '#e6edfb', dim: '#8d9bbd', felt: '#2f6fd0', accent: '#6aa8ff', onfelt: '#06122a', feltA: '#2a5fb4', feltB: '#183a78', rail: '#1d2740', gold: '#ffd24a' } },
  pub:      { name: 'Pub',           v: { bg: '#1a120c', panel: '#26190f', panel2: '#322113', line: '#4a3320', ink: '#f4e8d6', dim: '#b79f82', felt: '#b8862f', accent: '#f2b84b', onfelt: '#2a1a05', feltA: '#8e1f2c', feltB: '#5e1019', rail: '#3b2312', gold: '#f2b84b' } },
  neon:     { name: 'Neon arcade',   v: { bg: '#08040f', panel: '#120a1f', panel2: '#1a0f2e', line: '#3a1f63', ink: '#f3e9ff', dim: '#a58fd0', felt: '#e23fb4', accent: '#3ff0e6', onfelt: '#12041a', feltA: '#3a1c78', feltB: '#1b0b45', rail: '#0f0420', gold: '#ffe94a' } },
  daylight: { name: 'Daylight',      v: { bg: '#eef2ee', panel: '#ffffff', panel2: '#f2f6f2', line: '#d3ddd5', ink: '#16241c', dim: '#5d7366', felt: '#1f8a5b', accent: '#14804f', onfelt: '#ffffff', feltA: '#2b9467', feltB: '#1b7050', rail: '#8a5a36', gold: '#c78a00' } },
  contrast: { name: 'High contrast', v: { bg: '#000000', panel: '#0b0b0b', panel2: '#151515', line: '#6b6b6b', ink: '#ffffff', dim: '#cfcfcf', felt: '#00c46a', accent: '#ffe600', onfelt: '#000000', feltA: '#0a6b44', feltB: '#064a2e', rail: '#3a3a3a', gold: '#ffe600' } },
};
const KEY = 'pb.theme';
export const current = () => { try { const t = localStorage.getItem(KEY); return THEMES[t] ? t : 'classic'; } catch (e) { return 'classic'; } };

/** Apply a theme: set the CSS variables on <html> and return the table colours for the canvas. */
export function apply(id, save = true) {
  if (!THEMES[id]) id = 'classic'; const t = THEMES[id], r = document.documentElement;
  for (const [k, val] of Object.entries(t.v)) r.style.setProperty('--' + k, val);
  r.dataset.theme = id; r.style.colorScheme = id === 'daylight' ? 'light' : 'dark';
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = t.v.bg;
  if (save) { try { localStorage.setItem(KEY, id); } catch (e) { /* ignore */ } }
  return t.v;
}
/** Swatch buttons for the picker: a mini preview of page, panel, felt and accent. */
export function picker(el, onPick) {
  const cur = current();
  el.innerHTML = Object.entries(THEMES).map(([id, t]) => `<button class="theme-sw${id === cur ? ' on' : ''}" data-theme="${id}" aria-label="${t.name}"><span class="sw" style="background:${t.v.bg};border-color:${t.v.line}"><i style="background:${t.v.panel}"></i><i style="background:linear-gradient(135deg,${t.v.feltA},${t.v.feltB})"></i><i style="background:${t.v.accent}"></i></span><span>${t.name}</span></button>`).join('');
  el.querySelectorAll('.theme-sw').forEach((b) => { b.onclick = () => { el.querySelectorAll('.theme-sw').forEach((x) => x.classList.toggle('on', x === b)); onPick(b.dataset.theme); }; });
}
