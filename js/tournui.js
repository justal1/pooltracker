// Split out of app.js. Shared app state is handed in once by initTournUI().
import * as TN from './tournament.js';
let $, S, flash, renderGame, top;
export function initTournUI(c) { ({ $, S, flash, renderGame, top } = c); }
function tournResult(a, b, winner, extra) {
  const t = S.tourn; if (!t) return false;
  if (!TN.record(t, a, b, winner, extra)) {                     // a finished game that matches no open match: say so, and let the person assign it
    if (!TN.openFixtures(t).length) return false;
    S.tnPending = { a, b, winner, extra }; flash(`${winner} won, but that game doesn't match an open tournament match. See Players.`); renderTourn(); return false;
  }
  S.tnPending = null; TN.save(t); if (t.done) { TN.archive(t); TN.save(t); if (S.fun) S.fun.win(t.champion); flash(`${t.champion} wins ${t.name}!`); } else { flash('Result added to the tournament.'); loadNextFixture(false); }
  renderTourn(); return true;
}
/** Put the next pair's names into the game panel. */
/** A game was abandoned: if it was one of the tournament's, say it does not count. */
function tournAbandoned(names) { const t = S.tourn; if (t && TN.findOpen(t, names[0], names[1])) flash("That game was abandoned, so it doesn't count towards the tournament."); }
function loadNextFixture(announce = true) {
  const f = TN.nextFixture(S.tourn); if (!f) return;
  $('nm0').value = f.a; $('nm1').value = f.b; for (const i of [0, 1]) S.pipe.game.players[i].name = $('nm' + i).value; renderGame();
  if (announce) flash(`${f.a} vs ${f.b}: ready. Press Start / re-rack.`);
}
function renderTourn() {
  const t = S.tourn, d = S.tnDraft || (S.tnDraft = []); $('tnSetup').style.display = t ? 'none' : ''; const b = $('tnBody'), strip = $('tnStrip'), nx = t && TN.nextFixture(t);
  document.querySelector('#botnav [data-sec=people]').classList.toggle('alert', !!S.tnPending);
  strip.hidden = !nx; if (nx) { strip.innerHTML = `<span>🏆 <b>${nx.a}</b> vs <b>${nx.b}</b> <span class="dim">· ${t.name}</span></span><button class="btn sm" id="tnStripGo">Set up</button>`; $('tnStripGo').onclick = () => loadNextFixture(); }
  if (!t) {
    b.innerHTML = '';
    $('tnChips').innerHTML = d.map((n, i) => `<span class="tn-chip">${n.replace(/</g, '&lt;')}<button data-rm="${i}" aria-label="Remove ${n.replace(/"/g, '')}">×</button></span>`).join('') + (d.length ? `<button class="lnk" id="tnClear">clear</button>` : '');
    $('tnChips').querySelectorAll('[data-rm]').forEach((el) => { el.onclick = () => { d.splice(+el.dataset.rm, 1); renderTourn(); }; });
    const cl = $('tnClear'); if (cl) cl.onclick = () => { d.length = 0; renderTourn(); };
    $('tnStart').disabled = d.length < 2; $('tnStart').textContent = d.length < 2 ? 'Add at least 2 players' : `Start tournament (${d.length} players)`;
    $('tnHist').innerHTML = TN.historyView() + '<div style="margin-top:10px"><button class="btn sm" id="tnImport">Import a tournament file</button><input type="file" id="tnFile" accept=".json,application/json" hidden></div>';
    $('tnImport').onclick = () => $('tnFile').click();
    $('tnFile').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; const n = TN.restore(await f.text()); if (!n) return flash("That file isn't a tournament this app can read."); S.tourn = n; TN.save(n); renderTourn(); flash(`Imported ${n.name}.`); };
    return;
  }
  const pend = S.tnPending && TN.openFixtures(t).length ? S.tnPending : null; if (!pend) S.tnPending = null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const alert = pend ? `<div class="tn-alert"><b>A game finished, but it didn't count.</b><div>${esc(pend.winner)} won against ${esc(pend.a === pend.winner ? pend.b : pend.a)}, which doesn't match an open match. Which match was it?</div>` + TN.openFixtures(t).slice(0, 8).map((f) => `<div class="tn-as">${esc(f.a)} v ${esc(f.b)} <button class="lnk" data-as="${esc(f.a)}|${esc(f.b)}|a">${esc(f.a)} won</button><button class="lnk" data-as="${esc(f.a)}|${esc(f.b)}|b">${esc(f.b)} won</button></div>`).join('') + `<button class="btn sm" id="tnIgnore">Ignore it</button></div>` : '';
  b.innerHTML = alert + TN.view(t) + `<div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap"><button class="btn sm" id="tnUndo" ${t.results.length ? '' : 'disabled'}>Undo last result</button><button class="btn sm" id="tnCopy">Copy results</button><button class="btn sm" id="tnExport">Export</button><button class="btn sm" id="tnEnd">${t.done ? 'Close' : 'End tournament'}</button></div>`;
  const pl = $('tnPlay'); if (pl) pl.onclick = () => loadNextFixture();
  b.querySelectorAll('[data-as]').forEach((el) => { el.onclick = () => { const [a, c, w] = el.dataset.as.split('|'), p = S.tnPending; S.tnPending = null; tournResult(a, c, w === 'a' ? a : c, (p && p.extra) || {}); renderTourn(); }; });
  const ig = $('tnIgnore'); if (ig) ig.onclick = () => { S.tnPending = null; renderTourn(); };
  $('tnExport').onclick = () => { const blob = new Blob([TN.exportJSON(t)], { type: 'application/json' }), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${t.name.replace(/[^\w-]+/g, '_') || 'tournament'}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  b.querySelectorAll('[data-win]').forEach((el) => { el.onclick = () => { const [a, c, w] = el.dataset.win.split('|'); tournResult(a, c, w === 'a' ? a : c, {}); }; });
  $('tnUndo').onclick = () => { S.tourn = TN.undo(t); TN.save(S.tourn); renderTourn(); flash('Last result undone.'); };
  $('tnCopy').onclick = () => { const txt = TN.summary(t); (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => flash('Results copied.'), () => { prompt('Copy the results:', txt); }); };
  $('tnEnd').onclick = () => { if (t.done || confirm('End this tournament and clear its results?')) { if (t.done) TN.archive(t); S.tourn = null; TN.save(null); renderTourn(); } };
}
export { loadNextFixture, renderTourn, tournResult, tournAbandoned };
