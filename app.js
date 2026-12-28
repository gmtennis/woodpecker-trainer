import { Chess } from './vendor/chess.js';
import { Chessground } from './vendor/chessground.min.js';
import { GH_MODE, GhError, ghConfig, ghSetup, ghForget, ghPuzzles, ghPull, ghSave, ghBackup, ghStatus } from './github.js';
import { buildTree, cleanSan, lineKey } from './lines.js';
import { ENGINE_VERSION, engineStart, engineStop, engineIdle, engineGo, engineCheck } from './engine.js';

/* =====================================================================
   Constants & helpers
   ===================================================================== */
const LEVEL = { easy: 'Leicht', intermediate: 'Mittel', advanced: 'Schwer' };
const PRESETS = [
  { from: 1, to: 222, name: 'Leicht', desc: 'Aufgaben 1–222 · für die meisten der richtige Einstieg' },
  { from: 1, to: 984, name: 'Leicht + Mittel', desc: 'Aufgaben 1–984 · sehr ambitioniert' },
  { from: 223, to: 984, name: 'Mittel', desc: 'Aufgaben 223–984 · nach einem Leicht-Durchgang' },
  { from: 985, to: 1128, name: 'Schwer', desc: 'Aufgaben 985–1128 · eher Rechentraining' },
  { from: 1, to: 1128, name: 'Komplett', desc: 'Alle 1128 Aufgaben · das Mega-Set' },
];
const DEFAULT_SETTINGS = { autoSideTicks: true, opponentDelay: 450, showGame: true, board: 'brown' };
// the 2D boards of Lichess, in its order: file, colour of the coordinates on dark and on light squares
const BOARDS = {
  brown: ['brown.png', '#f0d9b5', '#946f51'], wood: ['wood.jpg', '#d8a45b', '#9b4d0f'], wood2: ['wood2.jpg', '#a38b5d', '#6c5017'],
  wood3: ['wood3.jpg', '#d0ceca', '#755839'], wood4: ['wood4.jpg', '#caaf7d', '#7b5330'], maple: ['maple.jpg', '#e8ceab', '#bc7944'],
  maple2: ['maple2.jpg', '#e2c89f', '#996633'], horsey: ['horsey.jpg', '#f0d9b5', '#946f51'], leather: ['leather.jpg', '#d1d1c9', '#c28e16'],
  blue: ['blue.png', '#dee3e6', '#788a94'], blue2: ['blue2.jpg', '#97b2c7', '#546f82'], blue3: ['blue3.jpg', '#d9e0e6', '#315991'],
  canvas: ['canvas2.jpg', '#d7daeb', '#547388'], 'blue-marble': ['blue-marble.jpg', '#eae6dd', '#7c7f87'], ic: ['ic.png', '#ececec', '#c1c18e'],
  green: ['green.png', '#ffffdd', '#6d8753'], marble: ['marble.jpg', '#93ab91', '#4f644e'], 'green-plastic': ['green-plastic.png', '#f2f9bb', '#59935d'],
  olive: ['olive.jpg', '#b8b19f', '#6d6655'], grey: ['grey.jpg', '#b8b8b8', '#7d7d7d'], metal: ['metal.jpg', '#c9c9c9', '#727272'],
  newspaper: ['newspaper.svg', '#ffffff', '#8d8d8d'], chessboart: ['chessboart.svg', '#dfe5e8', '#7d94a3'], purple: ['purple.png', '#9f90b0', '#7d4a8d'],
  'purple-diag': ['purple-diag.png', '#e5daf0', '#957ab0'], pink: ['pink-pyramid.png', '#e8e9b7', '#ed7272'],
};
const boardUrl = (file) => `url("${new URL(`vendor/board/${file}`, location.href)}")`;
function applyBoard() {
  const [file, onDark, onLight] = BOARDS[state.settings.board] || BOARDS.brown;
  const st = document.documentElement.style;
  st.setProperty('--board', boardUrl(file));
  st.setProperty('--coord-on-dark', onDark);
  st.setProperty('--coord-on-light', onLight);
}
const MAX_CYCLES = 7;
const MIN_RATE_COUNT = 10;   // points per hour only for sessions with more puzzles than this

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const now = () => performance.now();

function fmtClock(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
function fmtDur(ms) {
  const min = Math.round(ms / 60000);
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
function fmtSec(ms) { return ms ? `${Math.round(ms / 1000)} s` : '–'; }
function fmtDate(iso, withTime = false) {
  const d = new Date(iso);
  const opts = { day: '2-digit', month: '2-digit', year: 'numeric' };
  if (withTime) Object.assign(opts, { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleString('de-AT', opts);
}
function dayStart(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function daysInclusive(a, b) { return Math.round((dayStart(b) - dayStart(a)) / 86400000) + 1; }
function addDays(d, n) { const x = dayStart(d); x.setDate(x.getDate() + n); return x; }

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

/* =====================================================================
   Data: puzzles & progress
   ===================================================================== */
let PUZ = [];          // index = id - 1
let state = null;      // progress merged from all devices (this one saves to userdata/devices/<name>.json)

const puzzle = (id) => PUZ[id - 1];

let DEVICE = null;     // name of this computer, from the server

async function loadAll() {
  PUZ = GH_MODE ? await ghPuzzles() : await fetch('data/puzzles.json').then((r) => r.json());
  state = { version: 1, cycles: [], sessions: [], settings: { ...DEFAULT_SETTINGS } };
  await pull();
  // a session left open after its cycle ended (tab closed after the last puzzle)
  for (const s of state.sessions.filter((x) => !x.endedAt && mine(x))) {
    const c = state.cycles.find((x) => x.id === s.cycleId);
    if (!c || c.finishedAt) closeSession(s);
  }
}

/* ---------- sync between devices ----------
   Every computer writes only its own file (userdata/devices/<name>.json), so OneDrive
   never has two writers. Loading and every save merge all files into one progress. */
const byStart = (a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0);
const mine = (s) => !s.device || s.device === DEVICE;
function prefsChanged() { state.settingsAt = new Date().toISOString(); }

// Merges one device's copy into state *in place*, so T.session / T.cycle stay valid.
// from = that copy's device name (null: old shared progress.json or an imported file).
function mergeInto(dst, src, from) {
  if (!src || !src.version) return;
  for (const rc of src.cycles || []) {
    const c = dst.cycles.find((x) => x.id === rc.id);
    if (c && rc.aborted && (rc.resumed || 0) < (c.resumed || 0)) continue;   // ended there before it was resumed here
    if (c && (rc.resumed || 0) > (c.resumed || 0)) {   // resumed on another device
      if (c.aborted) Object.assign(c, { finishedAt: null, cursor: rc.cursor, aborted: false });
      c.resumed = rc.resumed;
    }
    if (!c) dst.cycles.push(structuredClone(rc));
    else if (rc.finishedAt && !c.finishedAt) Object.assign(c, { finishedAt: rc.finishedAt, cursor: null });
    else if (!c.finishedAt && rc.cursor > c.cursor) c.cursor = rc.cursor;
    if (c && rc.aborted) c.aborted = true;   // ended early on another device
  }
  for (const rs of src.sessions || []) {
    const s = dst.sessions.find((x) => x.id === rs.id);
    if (!s) { dst.sessions.push(structuredClone(rs)); continue; }
    // the device that played a session has the latest version of its attempts (✓ clicked afterwards)
    const owner = from && rs.device === from && from !== DEVICE;
    const have = new Map(s.attempts.map((a) => [`${a.pid}|${a.at}`, a]));
    for (const ra of rs.attempts) {
      const a = have.get(`${ra.pid}|${ra.at}`);
      if (!a) s.attempts.push(structuredClone(ra));
      // fix: score corrected afterwards in the file; beats every copy without the correction
      else if ((ra.fix || 0) > (a.fix || 0) || (owner && (ra.fix || 0) === (a.fix || 0))) Object.assign(a, structuredClone(ra));
    }
    s.attempts.sort((x, y) => (x.at < y.at ? -1 : 1));
    s.activeMs = Math.max(s.activeMs || 0, rs.activeMs || 0);
    if (rs.endedAt && !s.endedAt) s.endedAt = rs.endedAt;
  }
  if ((src.settingsAt || '') > (dst.settingsAt || '')) {   // newest settings win
    dst.settings = { ...DEFAULT_SETTINGS, ...(src.settings || {}) };
    dst.dismissedComplete = !!src.dismissedComplete;
    dst.settingsAt = src.settingsAt;
  }
  dst.deletedCycles = [...new Set([...(dst.deletedCycles || []), ...(src.deletedCycles || [])])];
  dropDeleted(dst);
  dst.cycles.sort(byStart);
  dst.sessions.sort(byStart);
}

// Deleted cycles stay listed in deletedCycles, so older copies on other devices can't bring them back.
function dropDeleted(st) {
  const del = new Set(st.deletedCycles || []);
  if (!del.size) return;
  st.cycles = st.cycles.filter((c) => !del.has(c.id));
  st.sessions = st.sessions.filter((s) => !del.has(s.cycleId));
}

let lastPull = 0;
async function pull() {
  lastPull = Date.now();
  let res;
  if (GH_MODE) res = { ...(await ghPull()), sync: ghStatus };   // iPhone: straight from GitHub
  else {
    const r = await fetch('api/progress');
    if (!r.ok) throw new Error(`Server antwortet nicht (${r.status})`);
    res = await r.json();
  }
  const { device, rev, docs, sync } = res;
  DEVICE = device;
  for (const d of docs) mergeInto(state, d.data, d.device);
  state.rev = rev;
  applyBoard();
  SYNC = sync || null;
  renderSync();
}

// GitHub sync status from the server (null / no repo: sync is off)
let SYNC = null;
function syncText() {
  if (!SYNC?.repo) return '';
  if (SYNC.ok) return `GitHub-Sync mit ${SYNC.repo}, zuletzt um ${new Date(SYNC.at).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`;
  return `GitHub-Sync mit ${SYNC.repo}: ${SYNC.error || 'startet …'}`;
}
function renderSync() {
  const el = $('#sync-status');
  el.classList.toggle('hidden', !SYNC?.repo);
  el.classList.toggle('bad', !!SYNC?.repo && !SYNC.ok);
  el.textContent = SYNC?.ok ? 'GitHub ✓' : 'GitHub ⚠';
  el.title = syncText();
}

let saveTimer = null, saving = Promise.resolve();
function save(immediate = false) {
  clearTimeout(saveTimer);
  const run = () => {
    saving = saving.then(async () => {
      for (let i = 0; i < 5; i++) {
        if (GH_MODE) {   // iPhone: upload this device's file; on a conflict merge first and retry
          if (i) await pull();
          const res = await ghSave(state);
          SYNC = ghStatus;
          renderSync();
          if (res.conflict) continue;
          state.rev = res.rev;
          return;
        }
        await pull();   // take in what other devices or tabs saved meanwhile
        const r = await fetch('api/progress', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
        });
        if (r.status === 409) continue;   // another tab on this computer saved in between
        if (!r.ok) throw new Error(r.status);
        state.rev = (await r.json()).rev;
        return;
      }
      throw new Error('conflict');
    }).catch((e) => {
      if (!GH_MODE) return toast('Speichern fehlgeschlagen – läuft der Server noch?', 5000);
      SYNC = ghStatus;
      renderSync();
      toast(e instanceof GhError && e.status ? e.message : 'Keine Verbindung – auf diesem Gerät gesichert, wird später hochgeladen.', 5000);
    });
    return saving;
  };
  if (immediate) return run();
  saveTimer = setTimeout(run, 400);
  return saving;
}

// back in this tab: show what other devices did meanwhile
document.addEventListener('visibilitychange', () => {
  if (!state) return;
  if (document.hidden) {   // iOS may close a hidden web app without warning: keep the state
    if (GH_MODE && T.active && T.mode === 'session' && T.session) { T.session.activeMs = Math.round(sessMs()); ghBackup(state); save(true); }
    return;
  }
  saving = saving.then(pull).then(() => {
    if ($('#view-home').classList.contains('active')) renderHome();
    else if ($('#view-history').classList.contains('active')) renderHistory();
  }).catch(() => {});
});

/* ---------- cycles ---------- */
const lastCycle = () => state.cycles[state.cycles.length - 1] || null;
const activeCycle = () => { const c = lastCycle(); return c && !c.finishedAt ? c : null; };
const openSession = () => state.sessions.find((s) => !s.endedAt && mine(s)) || null;

function setIds(c) {
  const ids = [];
  for (let i = c.setFrom; i <= c.setTo; i++) if (!puzzle(i).broken) ids.push(i);
  return ids;
}
function nextPuzzleId(c, from) {
  for (let i = Math.max(from, c.setFrom); i <= c.setTo; i++) if (!puzzle(i).broken) return i;
  return null;
}
function cycleSessions(c) { return state.sessions.filter((s) => s.cycleId === c.id); }
function cycleAttempts(c) { return cycleSessions(c).flatMap((s) => s.attempts); }
function cycleStats(c) {
  const sessions = cycleSessions(c);
  // one attempt per puzzle (the latest), in case two devices played the same one at once
  const att = [...new Map(sessions.flatMap((s) => s.attempts).map((a) => [a.pid, a])).values()];
  const points = att.reduce((a, x) => a + x.points, 0);
  const max = att.reduce((a, x) => a + x.max, 0);
  const ms = sessions.reduce((a, s) => a + (s.activeMs || 0), 0);
  const end = c.finishedAt || new Date().toISOString();
  return {
    count: att.length, total: setIds(c).length, points, max, ms,
    sessions: sessions.filter((s) => s.attempts.length).length,
    days: daysInclusive(c.startedAt, end),
    solved: att.filter((x) => x.points === x.max).length,
  };
}
function sessionStats(s) {
  const points = s.attempts.reduce((a, x) => a + x.points, 0);
  const max = s.attempts.reduce((a, x) => a + x.max, 0);
  const ms = s.activeMs || 0;
  return {
    count: s.attempts.length, points, max, ms,
    perHour: ms > 60000 ? (s.attempts.length / ms) * 3600000 : null,
    // points per hour of active solving time; only meaningful with more than 10 puzzles
    ptsPerHour: s.attempts.length > MIN_RATE_COUNT && ms > 60000 ? (points / ms) * 3600000 : null,
    avg: s.attempts.length ? ms / s.attempts.length : 0,
    from: s.attempts.length ? Math.min(...s.attempts.map((a) => a.pid)) : null,
    to: s.attempts.length ? Math.max(...s.attempts.map((a) => a.pid)) : null,
  };
}
function suggestedTarget(prev) {
  if (!prev) return 28;
  return Math.max(1, Math.ceil(cycleStats(prev).days / 2));
}
function methodComplete() {
  const done = state.cycles.filter((c) => c.finishedAt && !c.aborted);   // ended early: doesn't count
  if (!done.length) return false;
  const last = done[done.length - 1];
  return cycleStats(last).days <= 1 || done.length >= MAX_CYCLES;
}

/* =====================================================================
   Navigation
   ===================================================================== */
function show(view) {
  if (view !== 'train') engineOff();
  document.body.classList.toggle('training', view === 'train');
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'home') renderHome();
  if (view === 'history') renderHistory();
  if (view === 'train') requestAnimationFrame(() => document.body.dispatchEvent(new Event('chessground.resize')));
}
$$('.nav-btn').forEach((b) => b.addEventListener('click', () => {
  if (T.active && T.mode === 'session' && !T.paused) togglePause(true);
  show(b.dataset.view);
}));

/* =====================================================================
   Dialog
   ===================================================================== */
function dialog(html, bind) {
  const d = $('#dialog');
  $('#dialog-body').innerHTML = html;
  bind?.(d);
  $$('[data-close]', d).forEach((b) => b.addEventListener('click', () => d.close()));
  d.showModal();
  return d;
}

/* =====================================================================
   HOME
   ===================================================================== */
function renderHome() {
  const el = $('#view-home');
  const c = lastCycle();
  const open = openSession();
  let html = '';

  if (c?.aborted) {
    html += cycleAbortedCard(c);
  } else if (!c || (c.finishedAt && methodComplete() && !state.dismissedComplete)) {
    html += c ? completeCard() : welcomeCard();
  } else if (c.finishedAt) {
    html += cycleDoneCard(c);
  } else {
    html += cycleCard(c, open);
  }

  const sessions = state.sessions.filter((s) => s.endedAt && s.attempts.length);
  html += `<div class="grid two" style="margin-top:16px">`;
  html += sessions.length ? lastSessionCard(sessions) : `<div class="card"><h3>Letzte Session</h3><div class="empty">Noch keine Session. Los geht's!</div></div>`;
  html += settingsCard();
  html += `</div>`;
  if (state.cycles.some((x) => cycleAttempts(x).length)) html += `<div class="card" style="margin-top:16px"><h3>Zyklen im Vergleich</h3>${cycleTable()}</div>`;
  el.innerHTML = html;
  bindHome(el);
}

function presetPicker(selFrom = 1, selTo = 222, days = 28) {
  return `<div class="presets">${PRESETS.map((p) => `
    <button class="preset ${p.from === selFrom && p.to === selTo ? 'sel' : ''}" data-from="${p.from}" data-to="${p.to}">
      <b>${p.name}</b><span>${p.desc}</span></button>`).join('')}
  </div>
  <div class="row">
    <label class="field">Von Aufgabe<input type="number" id="set-from" min="1" max="1128" value="${selFrom}"></label>
    <label class="field">Bis Aufgabe<input type="number" id="set-to" min="1" max="1128" value="${selTo}"></label>
    <label class="field">Zieldauer (Tage)<input type="number" id="set-days" min="1" max="120" value="${days}"></label>
  </div>`;
}

function welcomeCard() {
  return `<div class="card">
    <h2>Willkommen beim Woodpecker-Training</h2>
    <p class="muted" style="margin:4px 0 0">Lege dein <b>Set</b> fest: die Aufgaben, die du in jedem Zyklus löst.
    Zyklus 1 dauert etwa vier Wochen, jeder weitere soll in der Hälfte der Tage gelingen.
    Fertig bist du, wenn du das Set an einem einzigen Tag schaffst, oder nach 7 Zyklen.</p>
    ${presetPicker()}
    <div class="row" style="margin-top:16px"><button class="btn primary big" id="start-cycle">Zyklus 1 starten</button></div>
  </div>`;
}

function completeCard() {
  const done = state.cycles.filter((c) => c.finishedAt).length;
  return `<div class="card">
    <h2>🎉 Woodpecker-Methode abgeschlossen</h2>
    <p class="muted">Du hast ${done} Zyklen absolviert. Zeit für Turniere! Wenn du weitermachen willst,
    starte ein neues Set, zum Beispiel mit den nächsten Aufgaben aus dem Buch.</p>
    ${presetPicker(223, 984)}
    <div class="row" style="margin-top:16px"><button class="btn primary big" id="start-cycle" data-newset="1">Neues Set starten</button>
    <button class="btn" id="dismiss-complete">Später</button></div>
  </div>`;
}

function cycleCard(c, open) {
  const st = cycleStats(c);
  const n = state.cycles.indexOf(c) + 1;
  const deadline = addDays(c.startedAt, c.targetDays - 1);
  const day = daysInclusive(c.startedAt, new Date());
  const over = day > c.targetDays;
  const next = c.cursor ? puzzle(c.cursor) : null;
  const os = open ? sessionStats(open) : null;
  return `<div class="card">
    <div class="row spread">
      <div>
        <h2>Zyklus ${n}</h2>
        <div class="muted">Set: Aufgaben ${c.setFrom}–${c.setTo} · ${st.total} Aufgaben</div>
      </div>
      <div class="row">
        ${open ? `<button class="btn" id="close-session">Session abschließen</button>
                  <button class="btn primary big" id="start-session">Session fortsetzen</button>`
               : `<button class="btn primary big" id="start-session">Session starten</button>`}
      </div>
    </div>
    <div class="progress"><div style="width:${pct(st.count, st.total)}%"></div></div>
    <div class="row spread muted" style="font-size:13px">
      <span>${st.count} von ${st.total} gelöst${next ? ` · weiter mit #${next.id}` : ''}</span>
      <span class="${over ? 'down' : ''}">Tag ${day} von ${c.targetDays} · Ziel: ${fmtDate(deadline)}</span>
    </div>
    ${open ? `<div class="status warn" style="margin-top:12px">Offene Session: ${os.count} Aufgaben, ${fmtClock(os.ms)} Zeit.</div>` : ''}
    <div class="kpis">
      <div class="kpi"><div class="v">${fmtDur(st.ms)}</div><div class="l">Zeit in diesem Zyklus</div></div>
      <div class="kpi"><div class="v">${st.max ? pct(st.points, st.max) + ' %' : '–'}</div><div class="l">Punkte ${st.points} / ${st.max}</div></div>
      <div class="kpi"><div class="v">${st.count ? fmtSec(st.ms / st.count) : '–'}</div><div class="l">Ø pro Aufgabe</div></div>
      <div class="kpi"><div class="v">${st.sessions}</div><div class="l">Sessions</div></div>
    </div>
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn danger" id="end-cycle">Zyklus beenden</button></div>
  </div>`;
}

function cycleAbortedCard(c) {
  const st = cycleStats(c);
  const n = state.cycles.indexOf(c) + 1;
  return `<div class="card">
    <div class="row spread">
      <div>
        <h2>Zyklus ${n} beendet</h2>
        <div class="muted">Vorzeitig beendet am ${fmtDate(c.finishedAt)} · ${st.count} von ${st.total} Aufgaben · ${st.max ? pct(st.points, st.max) : 0} % der Punkte</div>
      </div>
      <div class="row">
        <button class="btn danger" id="delete-cycle">Zyklus löschen</button>
        ${st.count < st.total ? '<button class="btn primary big" id="resume-cycle">Zyklus wieder aufnehmen</button>' : ''}
      </div>
    </div>
    <p class="muted" style="margin:12px 0 0">Versehentlich beendet? Nimm ihn wieder auf und mach bei der nächsten offenen Aufgabe weiter. Ein beendeter Zyklus zählt nicht für die Halbierungs-Regel. Lösche ihn, wenn er gar nicht mehr in der Statistik auftauchen soll, oder starte einfach einen neuen.</p>
    ${presetPicker(c.setFrom, c.setTo, c.targetDays)}
    <div class="row" style="margin-top:16px"><button class="btn primary big" id="start-cycle">Neuen Zyklus starten</button></div>
  </div>`;
}

function endCycle(c) {
  const st = cycleStats(c);
  dialog(`<h2>Zyklus ${state.cycles.indexOf(c) + 1} beenden?</h2>
    <p>Du hast ${st.count} von ${st.total} Aufgaben gelöst. Der Zyklus wird als <b>abgebrochen</b> markiert und zählt nicht für die Halbierungs-Regel.
    Danach kannst du ihn wieder aufnehmen, löschen oder einen neuen starten.</p>
    <div class="dialog-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary" id="do-end-cycle">Beenden</button></div>`,
  (d) => $('#do-end-cycle', d).addEventListener('click', () => {
    const s = openSession();
    if (s && s.cycleId === c.id) closeSession(s);
    Object.assign(c, { finishedAt: new Date().toISOString(), cursor: null, aborted: true });
    save(true);
    d.close();
    renderHome();
  }));
}

// resumed counts up, so copies that still say "ended" (other devices, own file) can't end the cycle again
function resumeCycle(c) {
  const solved = new Set(cycleAttempts(c).map((a) => a.pid));
  Object.assign(c, { finishedAt: null, aborted: false, cursor: setIds(c).find((id) => !solved.has(id)), resumed: (c.resumed || 0) + 1 });
  save(true);
  renderHome();
  toast(`Zyklus ${state.cycles.indexOf(c) + 1} wieder aufgenommen: weiter mit #${c.cursor}.`);
}

function deleteCycle(c) {
  const sessions = cycleSessions(c).filter((s) => s.attempts.length);
  const count = sessions.reduce((a, s) => a + s.attempts.length, 0);
  dialog(`<h2>Zyklus ${state.cycles.indexOf(c) + 1} löschen?</h2>
    <p>Gelöscht werden der Zyklus, ${sessions.length} ${sessions.length === 1 ? 'Session' : 'Sessions'} und ${count} gelöste Aufgaben, auf allen Geräten.
    Das lässt sich in der App nicht rückgängig machen. Die täglichen Sicherungen in <code>userdata/backups</code> bleiben erhalten.</p>
    <div class="dialog-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary" id="do-delete-cycle">Endgültig löschen</button></div>`,
  (d) => $('#do-delete-cycle', d).addEventListener('click', () => {
    state.deletedCycles = [...(state.deletedCycles || []), c.id];
    dropDeleted(state);
    save(true);
    d.close();
    renderHome();
    toast('Zyklus gelöscht.');
  }));
}

function cycleDoneCard(c) {
  const st = cycleStats(c);
  const n = state.cycles.indexOf(c) + 1;
  const target = suggestedTarget(c);
  const restUntil = addDays(c.finishedAt, 1);
  const resting = dayStart(new Date()) <= dayStart(c.finishedAt);
  return `<div class="card">
    <h2>Zyklus ${n} abgeschlossen ✓</h2>
    <div class="muted">${st.count} Aufgaben in ${st.days} ${st.days === 1 ? 'Tag' : 'Tagen'} · ${fmtDur(st.ms)} reine Lösezeit · ${pct(st.points, st.max)} % der Punkte</div>
    <div class="status ${resting ? 'warn' : 'good'}" style="margin-top:12px">
      ${resting ? `Jetzt ist Pause angesagt: mindestens einen vollen Tag ohne Schach. Ab ${fmtDate(restUntil)} kann Zyklus ${n + 1} starten.`
                : `Erholt? Zyklus ${n + 1} hat das Ziel <b>${target} ${target === 1 ? 'Tag' : 'Tage'}</b> (halbe Dauer, aufgerundet).`}
    </div>
    <div class="row" style="margin-top:16px">
      <label class="field">Zieldauer (Tage)<input type="number" id="next-days" min="1" max="120" value="${target}"></label>
      <button class="btn primary big" id="next-cycle" style="align-self:end">Zyklus ${n + 1} starten</button>
    </div>
  </div>`;
}

function lastSessionCard(sessions) {
  const s = sessions[sessions.length - 1];
  const prev = sessions[sessions.length - 2];
  const a = sessionStats(s), b = prev ? sessionStats(prev) : null;
  const delta = (x, y, unit = '', invert = false) => {
    if (y == null || x == null) return '';
    const d = Math.round(x - y);
    if (!d) return `<span class="muted">± 0${unit}</span>`;
    const good = invert ? d < 0 : d > 0;
    return `<span class="${good ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${Math.abs(d)}${unit}</span>`;
  };
  return `<div class="card">
    <h3>Letzte Session · ${fmtDate(s.startedAt, true)}</h3>
    <div class="muted" style="font-size:13px">Aufgaben #${a.from}–#${a.to}${b ? ' · Vergleich mit der Session davor' : ''}</div>
    <div class="kpis">
      <div class="kpi"><div class="v">${a.count}</div><div class="l">Aufgaben</div><div class="d">${delta(a.count, b?.count)}</div></div>
      <div class="kpi"><div class="v">${fmtDur(a.ms)}</div><div class="l">Zeit</div></div>
      <div class="kpi"><div class="v">${a.perHour ? Math.round(a.perHour) : '–'}</div><div class="l">Aufgaben pro Stunde</div><div class="d">${delta(a.perHour, b?.perHour)}</div></div>
      <div class="kpi"><div class="v">${pct(a.points, a.max)} %</div><div class="l">Punkte ${a.points}/${a.max}</div><div class="d">${delta(pct(a.points, a.max), b ? pct(b.points, b.max) : null, ' %')}</div></div>
    </div>
  </div>`;
}

function settingsCard() {
  const s = state.settings;
  return `<div class="card">
    <h3>Einstellungen</h3>
    <label class="override" style="color:var(--text)"><input type="checkbox" id="opt-side" ${s.autoSideTicks ? 'checked' : ''}>
      <span>Wenn die Hauptvariante gelöst ist, ✓ in Nebenvarianten automatisch geben (du kannst sie danach noch abwählen)</span></label>
    <label class="override" style="color:var(--text);margin-top:8px"><input type="checkbox" id="opt-game" ${s.showGame ? 'checked' : ''}>
      <span>Partie (Spieler, Ort, Jahr) während des Lösens anzeigen</span></label>
    <div class="row" style="margin-top:12px">
      <label class="field">Antwortzug des Gegners
        <select id="opt-delay">
          ${[[0, 'sofort'], [250, 'schnell'], [450, 'normal'], [800, 'langsam']].map(([v, l]) => `<option value="${v}" ${+s.opponentDelay === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
    </div>
    <div class="muted" style="font-size:13px;margin-top:12px">Brett: <span id="board-name">${BOARDS[s.board] ? s.board : 'brown'}</span></div>
    <div class="boards" role="group" aria-label="Brettdesign">${Object.entries(BOARDS).map(([name, [file]]) => {
      const svg = file.endsWith('.svg'), sel = name === (BOARDS[s.board] ? s.board : 'brown');
      return `<button data-board="${name}" class="${svg ? 'svg' : ''} ${sel ? 'sel' : ''}" title="${name}" aria-label="${name}" aria-pressed="${sel}"
        style='background-image:${boardUrl(svg ? file : `thumb/${file.replace(/\.\w+$/, '.jpg')}`)}'></button>`;
    }).join('')}</div>
    <div class="row" style="margin-top:12px">
      <span class="muted" style="font-size:13px">Engine: Stockfish ${ENGINE_VERSION} (Lite)</span>
      <button class="btn" id="engine-check">Auf neue Engine prüfen</button>
    </div>
    <div class="status hidden" id="engine-news" style="margin-top:8px;font-size:13px"></div>
  </div>`;
}

async function checkEngine(el) {
  const box = $('#engine-news', el), btn = $('#engine-check', el);
  const say = (html, kind = '') => { box.innerHTML = html; box.className = `status ${kind}`; };
  btn.disabled = true;
  say('Prüfe …');
  try {
    const r = await engineCheck();
    let html = r.update
      ? `Neue Browser-Version: <b>Stockfish ${esc(r.browser)}</b> (eingebaut: ${ENGINE_VERSION}). <a href="${esc(r.url)}" target="_blank" rel="noopener">Ansehen</a>`
      : `Du hast die neueste Browser-Version (${ENGINE_VERSION}).`;
    if (r.stableAhead) html += `<br>Offiziell gibt es schon <b>Stockfish ${esc(r.stable)}</b>, aber noch nicht für den Browser.`;
    if (r.dev) html += `<br>Neuester Entwickler-Build: ${esc(r.dev.name)} (${fmtDate(r.dev.at)}), nicht für den Browser.`;
    say(html, r.update || r.stableAhead ? 'warn' : 'good');
  } catch (e) {
    say(`Prüfung fehlgeschlagen: ${esc(e.message)}`, 'bad');
  }
  btn.disabled = false;
}

function cycleTable() {
  const rows = state.cycles.map((c, i) => {
    const st = cycleStats(c);
    if (!st.count) return '';
    return `<tr>
      <td>Zyklus ${i + 1}</td>
      <td>${c.setFrom}–${c.setTo}</td>
      <td>${fmtDate(c.startedAt)}</td>
      <td class="r">${st.days} / ${c.targetDays}</td>
      <td class="r">${st.count} / ${st.total}</td>
      <td class="r">${fmtDur(st.ms)}</td>
      <td class="r">${fmtSec(st.ms / st.count)}</td>
      <td class="r">${st.points} / ${st.max}</td>
      <td class="r"><b>${pct(st.points, st.max)} %</b></td>
      <td>${c.aborted ? 'abgebrochen' : c.finishedAt ? 'fertig' : 'läuft'}</td>
    </tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="data">
    <thead><tr><th>Zyklus</th><th>Set</th><th>Start</th><th class="r">Tage / Ziel</th><th class="r">Aufgaben</th><th class="r">Lösezeit</th><th class="r">Ø Aufgabe</th><th class="r">Punkte</th><th class="r">Quote</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function bindPresetPicker(el) {
  $$('.preset', el).forEach((b) => b.addEventListener('click', () => {
    $$('.preset', el).forEach((x) => x.classList.remove('sel'));
    b.classList.add('sel');
    $('#set-from', el).value = b.dataset.from;
    $('#set-to', el).value = b.dataset.to;
  }));
}

function bindHome(el) {
  bindPresetPicker(el);
  $('#start-cycle', el)?.addEventListener('click', () => {
    const from = +$('#set-from', el).value, to = +$('#set-to', el).value, days = +$('#set-days', el).value || 28;
    if (!(from >= 1 && to <= 1128 && from <= to)) return toast('Bitte einen gültigen Bereich zwischen 1 und 1128 angeben.');
    startCycle(from, to, days);
  });
  $('#dismiss-complete', el)?.addEventListener('click', () => { state.dismissedComplete = true; prefsChanged(); save(); renderHome(); });
  $('#next-cycle', el)?.addEventListener('click', () => {
    const prev = lastCycle();
    startCycle(prev.setFrom, prev.setTo, +$('#next-days', el).value || suggestedTarget(prev));
  });
  $('#start-session', el)?.addEventListener('click', startOrResumeSession);
  $('#close-session', el)?.addEventListener('click', () => { closeSession(openSession()); renderHome(); });
  $('#end-cycle', el)?.addEventListener('click', () => endCycle(lastCycle()));
  $('#resume-cycle', el)?.addEventListener('click', () => resumeCycle(lastCycle()));
  $('#delete-cycle', el)?.addEventListener('click', () => deleteCycle(lastCycle()));
  $('#engine-check', el)?.addEventListener('click', () => checkEngine(el));
  $('#opt-side', el)?.addEventListener('change', (e) => { state.settings.autoSideTicks = e.target.checked; prefsChanged(); save(); });
  $('#opt-game', el)?.addEventListener('change', (e) => { state.settings.showGame = e.target.checked; prefsChanged(); save(); });
  $$('.boards button', el).forEach((b) => b.addEventListener('click', () => {
    state.settings.board = b.dataset.board;
    $$('.boards button', el).forEach((x) => { x.classList.toggle('sel', x === b); x.setAttribute('aria-pressed', x === b); });
    $('#board-name', el).textContent = b.dataset.board;
    applyBoard();
    prefsChanged();
    save();
  }));
  $('#opt-delay', el)?.addEventListener('change', (e) => { state.settings.opponentDelay = +e.target.value; prefsChanged(); save(); });
}

function startCycle(from, to, days) {
  const c = { id: Date.now(), setFrom: from, setTo: to, targetDays: days, startedAt: new Date().toISOString(), finishedAt: null, cursor: null };
  c.cursor = nextPuzzleId(c, from);
  state.cycles.push(c);
  state.dismissedComplete = false;
  prefsChanged();
  save(true);
  renderHome();
  toast(`Zyklus ${state.cycles.length} gestartet: Aufgaben ${from}–${to}, Ziel ${days} Tage.`);
}

/* =====================================================================
   TRAINING
   ===================================================================== */
let cg = null;
const T = {
  active: false, mode: 'session', session: null, cycle: null, p: null,
  chess: null, ply: 0, reached: 0, firstOk: null, userMoves: [], phase: 'idle',
  paused: false, attempt: null, auto: [], checked: [], override: false,
  sessBase: 0, sessRun: null, puzBase: 0, puzRun: null,
  review: null, oppTimer: null,
};

function initBoard() {
  if (cg) return;
  cg = Chessground($('#board'), {
    coordinates: true,
    animation: { enabled: true, duration: 180 },
    highlight: { lastMove: true, check: true },
    premovable: { enabled: false },
    draggable: { showGhost: true },
    movable: { free: false, showDests: true, events: { after: onUserMove } },
    drawable: { enabled: true, visible: true },
  });
  window.addEventListener('resize', () => document.body.dispatchEvent(new Event('chessground.resize')));
}

const colorOf = (t) => (t === 'w' ? 'white' : 'black');
function dests(chess) {
  const m = new Map();
  for (const mv of chess.moves({ verbose: true })) {
    if (!m.has(mv.from)) m.set(mv.from, []);
    m.get(mv.from).push(mv.to);
  }
  return m;
}
function syncBoard(lastMove, interactive) {
  const ch = T.chess;
  cg.set({
    fen: ch.fen(),
    turnColor: colorOf(ch.turn()),
    check: ch.inCheck(),
    lastMove: lastMove || undefined,
    movable: interactive
      ? { color: colorOf(T.p.side), dests: dests(ch) }
      : { color: undefined, dests: new Map() },
  });
}

/* ---------- clocks ---------- */
const sessMs = () => T.sessBase + (T.sessRun != null ? now() - T.sessRun : 0);
const puzMs = () => T.puzBase + (T.puzRun != null ? now() - T.puzRun : 0);
let lastPersist = 0;
setInterval(() => {
  if (!T.active) return;
  $('#session-clock').textContent = fmtClock(sessMs());
  $('#puzzle-clock').textContent = fmtClock(puzMs());
  $('#m-clock').textContent = fmtClock(T.phase === 'solve' ? puzMs() : T.puzBase);
  if (T.mode === 'session' && T.session && now() - lastPersist > 30000) {
    lastPersist = now();
    T.session.activeMs = Math.round(sessMs());
    if (GH_MODE) ghBackup(state);   // iPhone: on the device only, not a GitHub commit every 30 s
    else save();
  }
}, 250);

function togglePause(force) {
  if (!T.active) return;
  const p = force ?? !T.paused;
  if (p === T.paused) return;
  T.paused = p;
  if (p) {
    if (T.sessRun != null) { T.sessBase += now() - T.sessRun; T.sessRun = null; }
    if (T.puzRun != null) { T.puzBase += now() - T.puzRun; T.puzRun = null; }
    if (T.session) { T.session.activeMs = Math.round(T.sessBase); save(); }
  } else {
    T.sessRun = now();
    if (T.phase === 'solve') T.puzRun = now();
  }
  $('#pause-cover').classList.toggle('hidden', !p);
  $('#btn-pause').textContent = p ? 'Weiter' : 'Pause';
  renderBar();
}

/* ---------- session lifecycle ---------- */
function startOrResumeSession() {
  const c = activeCycle();
  if (!c) return;
  let s = openSession();
  if (!s) {
    s = { id: Date.now(), device: DEVICE, cycleId: c.id, startedAt: new Date().toISOString(), endedAt: null, activeMs: 0, attempts: [] };
    state.sessions.push(s);
    save(true);
  }
  Object.assign(T, { active: true, mode: 'session', session: s, cycle: c, paused: false, sessBase: s.activeMs || 0, sessRun: now() });
  $('#session-bar').classList.remove('hidden');
  $('#practice-bar').classList.add('hidden');
  $('#pause-cover').classList.add('hidden');
  $('#btn-pause').textContent = 'Pause';
  show('train');
  initBoard();
  loadPuzzle(c.cursor);
}

function closeSession(s) {
  if (!s) return;
  s.endedAt = new Date().toISOString();   // empty sessions stay as closed markers, else another device's copy would reopen them
  save(true);
}

function endSession(reason) {
  const s = T.session;
  if (T.sessRun != null) { T.sessBase += now() - T.sessRun; T.sessRun = null; }
  s.activeMs = Math.round(T.sessBase);
  clearTimeout(T.oppTimer);
  T.active = false;
  const st = sessionStats(s);
  closeSession(s);
  const sessions = state.sessions.filter((x) => x.endedAt && x.attempts.length);
  const prev = sessions.length > 1 ? sessionStats(sessions[sessions.length - 2]) : null;
  show('home');
  if (!st.count) return;
  const paceNote = prev && prev.perHour && st.perHour
    ? (st.perHour >= prev.perHour ? `Tempo gehalten oder gesteigert: ${Math.round(st.perHour)} statt ${Math.round(prev.perHour)} Aufgaben pro Stunde.`
                                  : `Etwas langsamer als letztes Mal: ${Math.round(st.perHour)} statt ${Math.round(prev.perHour)} Aufgaben pro Stunde.`)
    : '';
  dialog(`<h2>${reason === 'cycle' ? 'Zyklus abgeschlossen! 🎉' : 'Session beendet'}</h2>
    <div class="kpis">
      <div class="kpi"><div class="v">${st.count}</div><div class="l">Aufgaben (#${st.from}–#${st.to})</div></div>
      <div class="kpi"><div class="v">${fmtClock(st.ms)}</div><div class="l">Zeit</div></div>
      <div class="kpi"><div class="v">${pct(st.points, st.max)} %</div><div class="l">Punkte ${st.points}/${st.max}</div></div>
      <div class="kpi"><div class="v">${fmtSec(st.avg)}</div><div class="l">Ø pro Aufgabe</div></div>
    </div>
    ${paceNote ? `<p class="muted">${paceNote}</p>` : ''}
    ${reason === 'cycle' ? `<p>Gönn dir jetzt mindestens einen Tag Pause, bevor der nächste Zyklus beginnt.</p>` : ''}
    <div class="dialog-actions"><button class="btn primary" data-close>OK</button></div>`);
}

/* ---------- practice ---------- */
function startPractice(id) {
  if (!puzzle(id)) return toast('Diese Aufgabe gibt es nicht.');
  Object.assign(T, { active: true, mode: 'practice', session: null, cycle: null, paused: false, sessBase: 0, sessRun: now() });
  $('#session-bar').classList.add('hidden');
  $('#practice-bar').classList.remove('hidden');
  $('#pause-cover').classList.add('hidden');
  show('train');
  initBoard();
  loadPuzzle(id);
}
$('#btn-practice-close').addEventListener('click', () => { T.active = false; clearTimeout(T.oppTimer); show('history'); });

/* ---------- puzzle flow ---------- */
// Moves asked on the board: the variation up to its last ✓ (tools/ask_lines.mjs); without a ✓ the whole main line.
const lineOf = (p) => p.ask || p.main;

function loadPuzzle(id) {
  const p = puzzle(id);
  clearTimeout(T.oppTimer);
  engineOff();   // off again for every puzzle
  Object.assign(T, {
    p, chess: new Chess(p.fen), ply: 0, reached: 0, firstOk: null, userMoves: [], phase: 'solve',
    attempt: null, auto: [], checked: [], override: false, review: null, explore: null, tree: null,
    puzBase: 0, puzRun: T.paused ? null : now(),
  });
  cg.set({ orientation: colorOf(p.side), highlight: { custom: new Map() } });
  cg.setAutoShapes([]);
  cg.setShapes([]);
  syncBoard(null, true);

  $('#p-num').textContent = `#${p.id}`;
  const lv = $('#p-level');
  lv.textContent = LEVEL[p.level];
  lv.className = `tag ${p.level}`;
  $('#p-game').textContent = state.settings.showGame || T.mode === 'practice'
    ? `${p.white} – ${p.black}, ${p.site} ${p.year}` : '';
  const turn = $('#p-turn');
  turn.className = `turn ${p.side}`;
  turn.lastElementChild.textContent = p.side === 'w' ? 'Weiß am Zug' : 'Schwarz am Zug';
  setStatus('Finde den besten Zug.');
  $('#result').classList.add('hidden');
  $('#solution-nav').classList.add('hidden');
  $('#engine').classList.add('hidden');
  $('#explore').classList.add('hidden');
  $('#btn-giveup').classList.remove('hidden');
  $('#btn-next').classList.add('hidden');
  renderSessionStats();
  $('#m-title').innerHTML = `Aufgabe ${p.id} <span class="tag ${p.level}">${LEVEL[p.level]}</span>`;
  $('.panel').scrollTop = 0;
  renderBar();
  document.body.dispatchEvent(new Event('chessground.resize'));
}

function setStatus(msg, kind = '') {
  const s = $('#status');
  s.innerHTML = msg;
  s.className = `status ${kind}`;
  renderTile();
}

function onUserMove(orig, dest) {
  if (T.phase === 'result' && T.review) return exploreMove(orig, dest);
  if (T.phase !== 'solve') return;
  const expected = lineOf(T.p)[T.ply];
  const piece = T.chess.get(orig);
  let promotion;
  if (piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
    promotion = 'q';
    try {
      const em = new Chess(T.chess.fen()).move(expected);
      if (em.from === orig && em.to === dest && em.promotion) promotion = em.promotion;
    } catch { /* ignore */ }
  }
  let mv;
  try { mv = T.chess.move({ from: orig, to: dest, promotion }); }
  catch { syncBoard(null, true); return; }
  haptic();
  T.userMoves.push(mv.san);
  const mate = T.chess.isCheckmate();
  if (T.ply === 0 && T.p.also?.includes(cleanSan(mv.san))) {   // the book gives full points for every sound move here
    T.firstOk = true;
    T.reached = lineOf(T.p).length;
    T.override = true;
    syncBoard([orig, dest], false);
    return finish('solved');
  }
  const correct = expected && cleanSan(mv.san) === cleanSan(expected);

  if (correct || mate) {
    if (T.ply === 0) T.firstOk = true;
    T.ply++;
    T.reached = mate ? lineOf(T.p).length : T.ply;
    if (mate || T.ply >= lineOf(T.p).length) {
      syncBoard([orig, dest], false);
      return finish('solved');
    }
    syncBoard([orig, dest], false);
    setStatus('Richtig! Weiter …', 'good');
    T.oppTimer = setTimeout(opponentMove, +state.settings.opponentDelay);
  } else {
    if (T.ply === 0) T.firstOk = false;
    syncBoard([orig, dest], false);
    cg.set({ highlight: { custom: new Map([[orig, 'wrong'], [dest, 'wrong']]) } });
    finish(T.firstOk ? 'partial' : 'failed', mv.san);
  }
}

function opponentMove() {
  if (T.phase !== 'solve') return;
  const mv = T.chess.move(lineOf(T.p)[T.ply]);
  T.ply++;
  T.reached = T.ply;
  if (T.ply >= lineOf(T.p).length) {
    syncBoard([mv.from, mv.to], false);
    return finish('solved');
  }
  syncBoard([mv.from, mv.to], true);
  setStatus(`Gegner spielt <b>${mv.san}</b>. Dein Zug.`);
}

function giveUp() {
  if (T.phase !== 'solve') return;
  clearTimeout(T.oppTimer);
  finish(T.firstOk ? 'partial' : 'gaveup');
}

function points() {
  const max = 1 + T.p.ticks.length;
  if (T.override) return { pts: max, max };
  if (!T.firstOk) return { pts: 0, max };
  return { pts: 1 + T.checked.filter(Boolean).length, max };
}

// the played move differs from the asked one, but the book gives it as a sound variation
function goodAlternative(san) {
  let n = T.tree.root;
  for (const s of lineOf(T.p).slice(0, T.ply)) n = n.kids.find((k) => cleanSan(k.san) === cleanSan(s));
  const k = n.kids.find((x) => cleanSan(x.san) === cleanSan(san));
  return !!k && !k.flag;
}

function finish(result, wrongSan) {
  T.phase = 'result';
  if (T.puzRun != null) { T.puzBase += now() - T.puzRun; T.puzRun = null; }
  const p = T.p;
  T.auto = p.ticks.map((t, i) => (i === p.askTick ? result === 'solved' : t.ply != null && t.ply < T.reached));
  T.checked = p.ticks.map((t, i) => T.auto[i] || (result === 'solved' && state.settings.autoSideTicks && t.ply == null));

  T.tree = buildTree(p, Chess);
  const expected = lineOf(p)[T.ply];
  const titles = { solved: 'Gelöst', partial: 'Teilweise gelöst', failed: 'Falscher Zug', gaveup: 'Aufgegeben' };
  if (result === 'solved') setStatus('Gelöst! ✓', 'good');
  else if (wrongSan && goodAlternative(wrongSan)) {
    titles[result] = 'Andere gute Variante';
    setStatus(`<b>${esc(wrongSan)}</b> ist laut Buch auch gut. Hauptlösung: <b>${esc(expected)}</b>. Volle Punkte? Dann setz unten das Häkchen.`, 'warn');
  } else if (wrongSan) setStatus(`Du hast <b>${esc(wrongSan)}</b> gespielt. Laut Buch richtig: <b>${esc(expected)}</b>.`, 'bad');
  else setStatus(expected ? `Laut Buch richtig: <b>${esc(expected)}</b>.` : 'Lösung siehe unten.', 'warn');

  if (T.mode === 'session') {
    const { pts, max } = points();
    T.attempt = {
      pid: p.id, at: new Date().toISOString(), ms: Math.round(T.puzBase), result,
      points: pts, max, moves: T.userMoves.slice(), ticks: T.checked.slice(), override: T.override,
    };
    T.session.attempts.push(T.attempt);
    T.session.activeMs = Math.round(sessMs());
    T.cycle.cursor = nextPuzzleId(T.cycle, p.id + 1);
    if (T.cycle.cursor == null) T.cycle.finishedAt = new Date().toISOString();
    save(true);
  }

  $('#result-title').textContent = titles[result];
  $('#result-title').style.color = result === 'solved' ? 'var(--good)' : result === 'partial' ? 'var(--warn)' : 'var(--bad)';
  $('#override').checked = T.override;
  $('#override').closest('label').classList.toggle('hidden', result === 'solved' && T.checked.every(Boolean));
  const note = $('#puzzle-note');
  note.classList.toggle('hidden', !p.note);
  note.textContent = p.note || '';
  renderSolution();
  $('#result').classList.remove('hidden');
  $('#btn-giveup').classList.add('hidden');
  $('#btn-next').classList.remove('hidden');
  $('#btn-next').focus();

  // review: start at the point where the user stopped, with the right move as arrow
  setTimeout(() => {
    if (T.phase !== 'result' || T.p !== p) return;
    buildReview(result === 'solved' ? lineOf(p).length : T.ply);
  }, wrongSan ? 900 : 0);
  renderSessionStats();
}

function renderSolution() {
  const p = T.p;
  const { pts, max } = points();
  $('#result-points').textContent = pts;
  $('#result-max').textContent = max;
  // the Enter button glows like the matrix cell: full / partial / 0 points
  $('#btn-next').dataset.grade = pts === max ? 'full' : pts > 0 ? 'part' : 'fail';
  const canToggle = T.firstOk || T.override;
  $('#ticks-help').textContent = p.ticks.length
    ? `1 Punkt für den ersten Zug + 1 je ✓. Grün = gewertet.${canToggle ? ' Klicke ein ✓ an, wenn du diese Variante gesehen hast.' : ''}`
    : '1 Punkt für den ersten Zug.';
  // moves become links to their position
  let text = '', from = 0;
  for (const m of T.tree.marks) {
    text += `${esc(p.text.slice(from, m.at))}<span class="tm ${moveClass(m.n)}" data-n="${m.n.id}">${esc(p.text.slice(m.at, m.end))}</span>`;
    from = m.end;
  }
  text += esc(p.text.slice(from, p.textEnd));
  let html = text.replace(/\{\{T(\d+)\}\}/g, (_, k) => {
    k = +k;
    const on = T.override || T.checked[k];
    const cls = ['tick', on ? 'on' : '', T.auto[k] && !T.override ? 'auto' : '', !canToggle ? 'disabled' : ''].join(' ');
    const tip = T.auto[k] ? 'Automatisch gewertet (auf dem Brett gespielt)' : 'Klicken zum Umschalten';
    return `<span class="${cls}" data-k="${k}" title="${tip}">✓</span>`;
  });
  if (!p.text) html = esc(p.main.join(' '));
  $('#solution-text').innerHTML = html;
  for (const k of ['bad', 'weak', 'slip']) $(`#move-legend .${k}`).classList.toggle('hidden', !$(`#solution-text .tm.${k}`));
  $$('#solution-text .tm').forEach((el) => el.addEventListener('click', () => {
    if (T.review) { haptic(); reviewGo(T.review.nodes[+el.dataset.n]); }
  }));
  markText();
  renderTile();
  renderBar();
  $$('#solution-text .tick').forEach((el) => el.addEventListener('click', () => {
    const k = +el.dataset.k;
    if (T.auto[k] || !(T.firstOk || T.override) || T.override) return;
    haptic();
    T.checked[k] = !T.checked[k];
    updateAttempt();
    renderSolution();
  }));
}

function updateAttempt() {
  if (!T.attempt) return;
  const { pts } = points();
  T.attempt.points = pts;
  T.attempt.ticks = T.checked.slice();
  T.attempt.override = T.override;
  save();
  renderSessionStats();
}

$('#override').addEventListener('change', (e) => {
  T.override = e.target.checked;
  e.target.blur();
  updateAttempt();
  renderSolution();
});

/* ---------- solution review ---------- */
function moveLabel(p, i) {
  const white = (p.side === 'w') === (i % 2 === 0);
  const num = p.start + Math.floor((i + (p.side === 'b' ? 1 : 0)) / 2);
  return white ? `${num}.` : (i === 0 ? `${num}…` : '');
}
// Is a line sound or a mistake? The solving side makes the moves with an even ply.
const own = (n) => n.ply % 2 === 0;
const mistake = (n) => pathTo(n).find((x) => x.flag && own(x));   // first bad move of the solving side
const RES = { win: 'gewinnt', plus: 'steht besser', eq: 'hält den Ausgleich', minus: 'steht schlechter', loss: 'verliert' };
const LOST = { win: 'gewinnt immer noch, ist aber deutlich schwächer', plus: 'verschenkt den großen Vorteil', eq: 'führt nur zum Ausgleich', minus: 'führt zu einer schlechteren Stellung', loss: 'verliert' };
const moveClass = (n) => {
  const m = mistake(n);
  if (m) return `${m.flag === 'x' ? 'bad' : 'weak'}${m === n ? ' err' : ''}`;
  return n.flag === 'x' ? 'slip' : '';
};
const moveNo = (p, n) => moveLabel(p, n.ply) || `${p.start + Math.floor((n.ply + (p.side === 'b' ? 1 : 0)) / 2)}…`;
function renderVerdict() {
  const R = T.review, p = T.p, el = $('#var-verdict');
  const m = mistake(R.leaf), game = m && lineKey(m) === p.main.slice(0, m.ply + 1).map(cleanSan).join(' ');
  let cls, html;
  if (m) {
    cls = m.flag === 'x' ? 'bad' : 'warn';
    html = `<b>${m.flag === 'x' ? (game ? '✗ Fehler in der Partie' : '✗ Falsche Variante') : 'Schwächere Variante'}:</b>
      ${moveNo(p, m)}${esc(m.san)} ${LOST[m.res] || 'ist nicht gut'}.`;
  } else {
    const slip = pathTo(R.leaf).find((n) => n.flag === 'x');
    cls = 'good';
    html = `<b>✓ ${R.leaf === R.leaves[0] ? 'Lösung' : 'Richtige Variante'}</b>${R.leaf.res ? `: ${p.side === 'w' ? 'Weiß' : 'Schwarz'} ${RES[R.leaf.res]}` : ''}${slip ? ` (nach dem Gegnerfehler ${moveNo(p, slip)}${esc(slip.san)})` : ''}.`;
  }
  el.className = `verdict ${cls}`;
  el.innerHTML = html;
}
const pathTo = (n) => { const l = []; for (; n; n = n.parent) l.unshift(n); return l; };
function buildReview(idx) {
  const { root, nodes, leaves } = T.tree;
  T.review = { root, nodes, leaves, leaf: leaves[0], cur: root };
  $('#solution-nav').classList.toggle('hidden', nodes.length < 2);
  $('#engine').classList.remove('hidden');
  reviewGo(pathTo(leaves[0])[idx]);
}
// Shows a node of the variation tree; leaf = the variation it is walked in (default: stay in the current one)
function reviewGo(n, leaf) {
  const R = T.review;
  if (!R || !n) return;
  T.explore = null;
  $('#explore').classList.add('hidden');
  R.leaf = leaf || (pathTo(R.leaf).includes(n) ? R.leaf : R.leaves.find((l) => pathTo(l).includes(n)));
  R.cur = n;
  const ch = new Chess(n.fen), line = pathTo(R.leaf), nxt = line[line.indexOf(n) + 1];
  cg.set({
    fen: n.fen, turnColor: colorOf(ch.turn()), check: ch.inCheck(), lastMove: n.last || undefined,
    // free play from here: legal moves for the side to move
    movable: { color: colorOf(ch.turn()), dests: dests(ch) }, highlight: { custom: new Map() },
  });
  bookArrow = nxt ? [{ orig: nxt.last[0], dest: nxt.last[1], brush: { x: 'red', w: 'yellow' }[mistake(nxt)?.flag] || 'green' }] : [];
  cg.setAutoShapes(bookArrow);
  analyse(n.fen);
  renderLine();
}
// Next move; at the end of a variation on to the next one in the book
function reviewNext() {
  const R = T.review;
  if (!R || T.explore) return;
  const line = pathTo(R.leaf), i = line.indexOf(R.cur);
  if (i < line.length - 1) reviewGo(line[i + 1]);
  else if (R.leaf !== R.leaves.at(-1)) variationGo(1);
}
function reviewPrev() {
  if (T.explore) exploreBack();
  else if (T.review) reviewGo(T.review.cur.parent);
}
// Jumps to the move with which the next / previous variation branches off
function variationGo(step) {
  const R = T.review, len = R.leaves.length;
  const leaf = R.leaves[(R.leaves.indexOf(R.leaf) + step + len) % len];
  const old = pathTo(R.leaf);
  reviewGo(pathTo(leaf).find((n) => !old.includes(n)) || leaf, leaf);
}
function renderLine() {
  const R = T.review, line = pathTo(R.leaf);
  $('#nav-moves').innerHTML = line.slice(1).map((n) =>
    `<button class="mv ${moveClass(n)} ${n === R.cur ? 'cur' : ''}" data-n="${n.id}"><span class="n">${moveLabel(T.p, n.ply)}</span>${esc(n.san)}</button>`).join('');
  $$('#nav-moves .mv').forEach((b) => b.addEventListener('click', () => { haptic(); reviewGo(R.nodes[+b.dataset.n]); }));
  reveal($('#nav-moves .cur'));
  $('#var-nav').classList.toggle('hidden', R.leaves.length < 2);
  $('#var-count').textContent = `Variante ${R.leaves.indexOf(R.leaf) + 1}/${R.leaves.length}`;
  renderVerdict();
  markText();
  renderBar();
}
// the same position in the solution text
function markText() {
  const R = T.review;
  if (!R) return;
  const line = new Set(pathTo(R.leaf).map((n) => n.id));
  $$('#solution-text .tm').forEach((el) => {
    const id = +el.dataset.n;
    el.classList.toggle('line', line.has(id));
    el.classList.toggle('cur', id === R.cur.id && !T.explore);
  });
  reveal($('#solution-text .tm.cur'));
}
// scrolls only the box around el, never the page
function reveal(el) {
  let box = el?.parentElement;
  while (box && !(/auto|scroll/.test(getComputedStyle(box).overflow) && (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth))) box = box.parentElement;
  if (!box || box === document.body || box === document.documentElement) return;
  const e = el.getBoundingClientRect(), b = box.getBoundingClientRect(), pad = 28;
  if (e.top < b.top + pad) box.scrollTop -= b.top + pad - e.top; else if (e.bottom > b.bottom - pad) box.scrollTop += e.bottom - b.bottom + pad;
  if (e.left < b.left + pad) box.scrollLeft -= b.left + pad - e.left; else if (e.right > b.right - pad) box.scrollLeft += e.right - b.right + pad;
}
// number moves like the book (the puzzle FEN starts at move 1, the book at p.start)
const bookNumber = (ch) => ch.moveNumber() - new Chess(T.p.fen).moveNumber() + T.p.start;

/* ---------- free play after the puzzle (own moves from any solution position) ---------- */
function exploreMove(orig, dest) {
  const R = T.review;
  const known = !T.explore && R.cur.kids.find((k) => k.last[0] === orig && k.last[1] === dest);
  haptic();
  if (known) return reviewGo(known);   // a book move: stay in the book
  if (!T.explore) T.explore = { from: R.cur, chess: new Chess(R.cur.fen), moves: [] };
  const ch = T.explore.chess;
  const num = bookNumber(ch), white = ch.turn() === 'w';
  let mv;
  try { mv = ch.move({ from: orig, to: dest, promotion: 'q' }); }
  catch { return showExplore(); }
  T.explore.moves.push({ san: mv.san, last: [mv.from, mv.to], label: white ? `${num}.` : (T.explore.moves.length ? '' : `${num}…`) });
  showExplore();
}
function exploreBack() {
  const E = T.explore;
  E.chess.undo();
  E.moves.pop();
  if (!E.moves.length) return reviewGo(E.from);
  showExplore();
}
function showExplore() {
  const E = T.explore, ch = E.chess;
  cg.set({
    fen: ch.fen(), turnColor: colorOf(ch.turn()), check: ch.inCheck(), lastMove: E.moves.at(-1)?.last,
    movable: { color: colorOf(ch.turn()), dests: dests(ch) },
  });
  bookArrow = [];
  cg.setAutoShapes(bookArrow);
  analyse(ch.fen());
  $$('#nav-moves .mv').forEach((b) => b.classList.toggle('cur', +b.dataset.n === E.from.id));
  markText();
  renderBar();
  $('#explore-moves').innerHTML = E.moves.map((m, i) =>
    `<span class="mv ${i === E.moves.length - 1 ? 'cur' : ''}"><span class="n">${m.label}</span>${esc(m.san)}</span>`).join('');
  $('#explore-moves').lastElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('#explore').classList.remove('hidden');
}
/* ---------- engine: judges the position on the board, only after the puzzle is resolved ---------- */
let engineOn = false, engineFen = null, bookArrow = [];
function engineOff() {
  if (engineOn) cg.setAutoShapes(bookArrow);
  engineOn = false;
  engineStop();
  $('#engine-on').checked = false;
  $('#engine-out').innerHTML = '';
}
function analyse(fen) {
  if (!engineOn) return;
  engineFen = fen;
  const ch = new Chess(fen);
  if (ch.isGameOver()) {
    engineIdle();
    $('#engine-out').innerHTML = `<b class="eval">${ch.isCheckmate() ? 'Matt' : 'Remis'}</b>`;
    return;
  }
  $('#engine-out').innerHTML = '<span class="muted">rechnet …</span>';
  engineGo(fen);
}
function showEngine({ depth, cp, mate, pv }) {
  const ch = new Chess(engineFen);
  if (ch.isGameOver()) return;   // late output of the position before
  const sign = ch.turn() === 'w' ? 1 : -1;   // always from White's point of view
  const val = mate != null
    ? `${mate * sign > 0 ? 'Weiß' : 'Schwarz'}: Matt in ${Math.abs(mate)}`
    : `${cp * sign > 0 ? '+' : cp ? '−' : ''}${(Math.abs(cp) / 100).toFixed(1).replace('.', ',')}`;
  const line = [];
  for (const u of pv.slice(0, 8)) {
    const white = ch.turn() === 'w', num = bookNumber(ch);
    const mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    line.push(`${white ? `${num}.` : line.length ? '' : `${num}…`}${mv.san}`);
  }
  $('#engine-out').innerHTML = `<b class="eval">${val}</b> <span class="line">${esc(line.join(' '))}</span> <span class="muted">Tiefe ${depth}</span>`;
  cg.setAutoShapes([...bookArrow, { orig: pv[0].slice(0, 2), dest: pv[0].slice(2, 4), brush: 'blue' }]);
}
$('#engine-on').addEventListener('change', (e) => {
  e.target.blur();
  setTimeout(renderBar);
  if (!e.target.checked) return engineOff();
  engineOn = true;
  engineStart(showEngine, () => { engineOff(); toast('Die Engine konnte nicht geladen werden.', 5000); });
  analyse(T.explore ? T.explore.chess.fen() : T.review.cur.fen);
});
$('#explore-back').addEventListener('click', () => reviewGo(T.explore ? T.explore.from : T.review.cur));

$('#nav-start').addEventListener('click', () => reviewGo(T.review.root));
$('#nav-prev').addEventListener('click', reviewPrev);
$('#nav-next').addEventListener('click', reviewNext);
$('#nav-end').addEventListener('click', () => reviewGo(T.review.leaf));
$('#var-prev').addEventListener('click', () => { haptic(); variationGo(-1); });
$('#var-next').addEventListener('click', () => { haptic(); variationGo(1); });

/* ---------- next / controls ---------- */
function next() {
  if (T.phase !== 'result') return;
  if (T.mode === 'practice') {
    const n = T.p.id + 1;
    return n <= PUZ.length ? loadPuzzle(puzzle(n).broken ? n + 1 : n) : null;
  }
  // first take in what another device solved meanwhile, so no puzzle comes twice
  T.phase = 'loading';
  const fresh = GH_MODE && Date.now() - lastPull < 15000;
  saving = saving.then(() => (fresh ? null : pull())).catch(() => {}).then(() => {
    const c = T.cycle;
    if (!state.cycles.includes(c)) {   // deleted on another device
      T.active = false;
      show('home');
      return toast('Dieser Zyklus wurde auf einem anderen Gerät gelöscht.', 5000);
    }
    if (c.aborted) return endSession('user');   // ended early on another device
    if (c.finishedAt || c.cursor == null) return endSession('cycle');
    loadPuzzle(c.cursor);
  });
}

function renderSessionStats() {
  const el = $('#session-stats');
  if (T.mode !== 'session' || !T.session) { el.innerHTML = ''; return; }
  const st = sessionStats(T.session);
  const cs = cycleStats(T.cycle);
  el.innerHTML = `
    <div><div class="v">${st.count}</div><div class="l">Aufgaben heute</div></div>
    <div><div class="v">${st.points}/${st.max}</div><div class="l">Punkte (${pct(st.points, st.max)} %)</div></div>
    <div><div class="v">${cs.count}/${cs.total}</div><div class="l">Zyklus-Fortschritt</div></div>
    <div class="chips">${T.session.attempts.slice(-24).map((a) => `<i class="${a.points === a.max ? 'full' : a.points ? 'part' : 'fail'}"></i>`).join('')}</div>`;
}

/* ---------- phone layout (built like the Lichess app): tile above the board, fixed bar below ---------- */
// iOS lets web pages vibrate only through a switch control: real taps on one always work (the bar buttons
// are switches), a click from code only up to iOS 26.4. Android has navigator.vibrate.
const hapticLabel = document.createElement('label');
hapticLabel.hidden = true;
hapticLabel.innerHTML = '<input type="checkbox" switch tabindex="-1">';
document.body.append(hapticLabel);
const touch = matchMedia('(pointer: coarse)');
function haptic() {
  if (!touch.matches) return;
  if (navigator.vibrate) navigator.vibrate(12);
  else hapticLabel.click();
}

function renderTile() {
  const done = T.phase === 'result', st = $('#status');
  const { pts, max } = points();
  const good = st.classList.contains('good');
  const icon = done ? (pts === max ? '✓' : pts ? '◐' : '✕') : good ? '✓' : '';
  const cls = done ? (pts === max ? 'full' : pts ? 'part' : 'fail') : good ? 'full' : '';
  const title = done ? $('#result-title').textContent : good ? 'Richtig!' : T.p.side === 'w' ? 'Weiß am Zug' : 'Schwarz am Zug';
  const sub = done && good ? `${T.tree.leaves.length > 1 ? `${T.tree.leaves.length} Varianten zum Durchklicken` : 'Lösung zum Durchklicken'}`
    : !done && good ? 'Weiter …' : st.innerHTML;
  $('#m-tile').className = `m-tile ${cls}`;
  $('#m-tile').innerHTML = `${icon ? `<span class="ic">${icon}</span>` : `<span class="ic king cg-wrap"><piece class="king ${colorOf(T.p.side)}"></piece></span>`}
    <div class="tx"><b>${title}</b><span>${sub}</span></div>${done ? `<span class="pts">${pts}/${max}</span>` : ''}`;
}

const ICON = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
  flag: '<path d="M6 21V4h11l-2 4 2 4H6"/>',
  engine: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  prev: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
};
const BAR = {
  menu: ['Menü', () => menuSheet()],
  pause: ['Pause', () => togglePause()],
  flag: ['Lösung', () => giveUp()],
  engine: ['Engine', () => $('#engine-on').click()],
  play: ['Weiter', () => next()],
  prev: ['Zurück', () => reviewPrev(), true],
  next: ['Vor', () => reviewNext(), true],
};
for (const [k, [label, run, repeat]] of Object.entries(BAR)) {
  const b = document.createElement('label');
  b.className = `mb mb-${k}`;
  b.innerHTML = `<input type="checkbox" switch aria-label="${label}"><svg viewBox="0 0 24 24">${ICON[k]}</svg><span>${label}</span>`;
  const inp = b.firstChild;
  let timer = null, held = false;
  inp.addEventListener('click', () => {
    inp.blur();
    if (held) { held = false; return; }
    navigator.vibrate?.(12);
    run();
  });
  if (repeat) {   // hold to run through the moves, faster and faster
    const tick = (delay) => { timer = setTimeout(() => { held = true; run(); tick(Math.max(90, delay * 0.6)); }, delay); };
    b.addEventListener('pointerdown', () => { held = false; clearTimeout(timer); tick(450); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => clearTimeout(timer));
  }
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  $('#m-bar').append(b);
}
function renderBar() {
  const done = T.phase === 'result', R = T.review;
  const on = done ? ['menu', 'engine', 'play', 'prev', 'next'] : T.mode === 'session' ? ['menu', 'pause', 'flag'] : ['menu', 'flag'];
  for (const k of Object.keys(BAR)) $(`.mb-${k}`).classList.toggle('hidden', !on.includes(k));
  const dis = (k, v) => { $(`.mb-${k} input`).disabled = !!v; };
  dis('prev', !R || (!T.explore && !R.cur.parent));
  dis('next', !R || T.explore || (R.cur === R.leaf && R.leaf === R.leaves.at(-1)));
  dis('engine', !R);
  dis('flag', T.paused);
  $('.mb-engine').classList.toggle('on', $('#engine-on').checked);
  $('.mb-pause').classList.toggle('on', T.paused);
  $('.mb-play').dataset.grade = $('#btn-next').dataset.grade || '';
}
function menuSheet() {
  const small = document.body.classList.contains('small-board');
  const items = [
    ['Brett drehen', () => cg.toggleOrientation()],
    [small ? 'Großes Brett' : 'Kleines Brett (mehr Platz für die Lösung)', () => setSmallBoard(!small)],
    ...(T.mode === 'session' ? [['Session beenden', () => $('#btn-end').click()]] : [['Übung schließen', () => $('#btn-practice-close').click()]]),
  ];
  dialog(`<div class="sheet">${items.map(([t], i) => `<button data-i="${i}">${t}</button>`).join('')}<button data-close class="muted">Abbrechen</button></div>`,
    (d) => $$('.sheet [data-i]', d).forEach((b) => b.addEventListener('click', () => { d.close(); haptic(); items[+b.dataset.i][1](); })));
}
function setSmallBoard(v) {
  document.body.classList.toggle('small-board', v);
  try { localStorage.setItem('wp-small-board', v ? '1' : ''); } catch { /* ignore */ }
  document.body.dispatchEvent(new Event('chessground.resize'));
}
try { document.body.classList.toggle('small-board', !!localStorage.getItem('wp-small-board')); } catch { /* ignore */ }
$('#m-back').addEventListener('click', () => (T.mode === 'practice' ? $('#btn-practice-close') : $('.nav-btn[data-view="home"]')).click());

// swipe across the solution: next / previous variation
let swipe = null;
$('.panel').addEventListener('touchstart', (e) => { swipe = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
$('.panel').addEventListener('touchend', (e) => {
  if (!swipe || !T.review || T.phase !== 'result' || T.review.leaves.length < 2) return;
  const dx = e.changedTouches[0].clientX - swipe[0], dy = e.changedTouches[0].clientY - swipe[1];
  if (Math.abs(dx) > 60 && Math.abs(dy) < 40) { haptic(); variationGo(dx < 0 ? 1 : -1); }
});

$('#btn-giveup').addEventListener('click', giveUp);
$('#btn-next').addEventListener('click', next);
$('#btn-pause').addEventListener('click', () => togglePause());
$('#btn-resume').addEventListener('click', () => togglePause(false));
$('#btn-end').addEventListener('click', () => {
  const wasPaused = T.paused;
  togglePause(true);
  const st = sessionStats(T.session);
  dialog(`<h2>Session beenden?</h2>
    <p class="muted">${st.count} Aufgaben in ${fmtClock(sessMs())}.${T.phase === 'solve' ? ' Die aktuelle Aufgabe wird nicht gewertet und kommt beim nächsten Mal wieder.' : ''}</p>
    <div class="dialog-actions"><button class="btn" data-close id="cancel-end">Weiter lösen</button><button class="btn primary" id="confirm-end">Beenden</button></div>`,
  (d) => {
    $('#confirm-end', d).addEventListener('click', () => { d.close(); endSession('user'); });
    $('#cancel-end', d).addEventListener('click', () => { if (!wasPaused) togglePause(false); });
  });
});

document.addEventListener('keydown', (e) => {
  if ($('#dialog').open || !T.active || !$('#view-train').classList.contains('active')) return;
  if (e.target.matches('input:not([type=checkbox]), select, textarea')) return;
  if (e.key === 'Enter' || (e.key === ' ' && T.phase === 'result')) { e.preventDefault(); next(); }
  else if ((e.key === 'p' || e.key === 'P') && T.mode === 'session') togglePause();
  else if (T.review && T.phase === 'result') {
    if (e.key === 'ArrowLeft') reviewPrev();
    else if (e.key === 'ArrowRight') reviewNext();
    else if (e.key === 'Home') reviewGo(T.review.root);
    else if (e.key === 'End') reviewGo(T.review.leaf);
  }
});
window.addEventListener('beforeunload', () => {
  if (T.active && T.mode === 'session' && T.session) {
    T.session.activeMs = Math.round(sessMs());
    if (GH_MODE) ghBackup(state);
    else navigator.sendBeacon?.('api/progress', new Blob([JSON.stringify(state)], { type: 'application/json' }));
  }
});

/* =====================================================================
   HISTORY
   ===================================================================== */
function barChart(items, { color = 'var(--accent)', fmt = (v) => v, height = 160 } = {}) {
  if (!items.length) return '<div class="empty">Noch keine Daten.</div>';
  const W = 520, H = height, pad = { l: 8, r: 8, t: 22, b: 26 };
  const max = Math.max(...items.map((d) => d.v), 1e-9);
  const bw = Math.min(64, (W - pad.l - pad.r) / items.length - 12);
  const step = (W - pad.l - pad.r) / items.length;
  const bars = items.map((d, i) => {
    const h = ((H - pad.t - pad.b) * d.v) / max;
    const x = pad.l + i * step + (step - bw) / 2, y = H - pad.b - h;
    return `<rect class="bar" x="${x}" y="${y}" width="${bw}" height="${Math.max(h, 1)}" rx="4" fill="${d.color || color}" data-tip="${esc(`${d.tip || d.label}\n${fmt(d.v)}`)}"></rect>
      <text x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" class="val">${esc(fmt(d.v))}</text>
      <text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(d.label)}</text>`;
  }).join('');
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}"><line class="axis" x1="0" x2="${W}" y1="${H - pad.b}" y2="${H - pad.b}"/>${bars}</svg></div>`;
}

// points: { v, label (x axis), tip (hover text), cycle }; unit is appended to the value in the hover text
function lineChart(points, { fmt = (v) => v, unit = '', width = 520, height = 170, color = 'var(--accent)', yMax, empty = 'Ab zwei Sessions erscheint hier ein Verlauf.' } = {}) {
  if (points.length < 2) return `<div class="empty">${empty}</div>`;
  const W = width, H = height, pad = { l: 34, r: 10, t: 12, b: 24 };
  const max = yMax ?? Math.max(...points.map((p) => p.v)) * 1.1;
  const x = (i) => pad.l + (i * (W - pad.l - pad.r)) / (points.length - 1);
  const y = (v) => H - pad.b - ((H - pad.t - pad.b) * v) / (max || 1);
  const grid = [0, 0.5, 1].map((f) => `<line class="axis" x1="${pad.l}" x2="${W - pad.r}" y1="${y(max * f)}" y2="${y(max * f)}"/>
    <text x="${pad.l - 6}" y="${y(max * f) + 4}" text-anchor="end">${esc(fmt(max * f))}</text>`).join('');
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  // cycle separators
  let seps = '';
  points.forEach((p, i) => {
    if (i && p.cycle !== points[i - 1].cycle) {
      const xx = (x(i) + x(i - 1)) / 2;
      seps += `<line x1="${xx}" x2="${xx}" y1="${pad.t}" y2="${H - pad.b}" stroke="var(--muted)" stroke-dasharray="3 3" opacity=".5"/>
        <text x="${xx + 4}" y="${pad.t + 10}">Z${p.cycle}</text>`;
    }
  });
  // each point gets a full-height hover band, so it is easy to hit
  const band = (W - pad.l - pad.r) / (points.length - 1);
  const dots = points.map((p, i) => `<g class="pt">
      <line class="guide" x1="${x(i)}" x2="${x(i)}" y1="${pad.t}" y2="${H - pad.b}"/>
      <circle cx="${x(i)}" cy="${y(p.v)}" r="3.5" fill="${color}"/>
      <rect class="hit" x="${x(i) - band / 2}" y="0" width="${band}" height="${H}" data-tip="${esc(`${p.tip || p.label}\n${fmt(p.v)}${unit}`)}"/>
    </g>`).join('');
  const labels = [0, points.length - 1].map((i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="${i ? 'end' : 'start'}">${esc(points[i].label)}</text>`).join('');
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}">${grid}${seps}<path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round"/>${dots}${labels}</svg></div>`;
}

// one tooltip for every element with data-tip (chart points, bars, matrix cells); shows instantly
const chartTip = document.createElement('div');
chartTip.className = 'chart-tip hidden';
document.body.append(chartTip);
document.addEventListener('pointerover', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (!t) return chartTip.classList.add('hidden');
  chartTip.textContent = t.dataset.tip;
  chartTip.classList.remove('hidden');
});
document.addEventListener('pointermove', (e) => {
  if (chartTip.classList.contains('hidden')) return;
  const r = chartTip.getBoundingClientRect();
  const left = Math.min(e.clientX + 14, innerWidth - r.width - 8);
  const top = e.clientY - r.height - 12 < 8 ? e.clientY + 18 : e.clientY - r.height - 12;
  chartTip.style.transform = `translate(${Math.max(8, left)}px, ${top}px)`;
});
document.addEventListener('pointerleave', () => chartTip.classList.add('hidden'));
addEventListener('scroll', () => chartTip.classList.add('hidden'), { passive: true });

// sessions grouped by the local calendar day they started on
function dayGroups(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const key = dayStart(s.startedAt).getTime();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  }
  return [...map.values()].map((list) => ({
    startedAt: list[0].startedAt,
    sessions: list,
    open: list.some((s) => !s.endedAt),
    // a day behaves like one big session for the stats
    st: sessionStats({ attempts: list.flatMap((s) => s.attempts), activeMs: list.reduce((a, s) => a + (s.activeMs || 0), 0) }),
  }));
}

let historyMode = 'sessions';   // 'sessions' | 'days'

function renderHistory() {
  const el = $('#view-history');
  const cycles = state.cycles.map((c, i) => ({ c, n: i + 1, st: cycleStats(c) })).filter((x) => x.st.count);
  const sessions = state.sessions.filter((s) => s.attempts.length);
  const cycleNo = (s) => state.cycles.findIndex((c) => c.id === s.cycleId) + 1;
  const byDay = historyMode === 'days';
  // rows for the per-session / per-day charts and table
  const units = byDay
    ? dayGroups(sessions).map((d) => {
        const cs = [...new Set(d.sessions.map(cycleNo))];
        return { ...d, cycle: cs[cs.length - 1], cycleLbl: cs.map((n) => `Z${n}`).join(', ') };
      })
    : sessions.map((s) => ({ startedAt: s.startedAt, open: !s.endedAt, st: sessionStats(s), cycle: cycleNo(s), cycleLbl: `Z${cycleNo(s)}` }));
  const unitWord = byDay ? 'Tag' : 'Session';
  const empty = byDay ? 'Ab zwei Trainingstagen erscheint hier ein Verlauf.' : undefined;
  // hover text of a point: when, which cycle, how many puzzles
  const tipOf = (u) => `${fmtDate(u.startedAt, !byDay)} · ${u.cycleLbl}\n${u.st.count} Aufgaben in ${fmtClock(u.st.ms)} · ${u.st.points}/${u.st.max} Punkte`;
  const pt = (u, v) => ({ v, label: fmtDate(u.startedAt), tip: tipOf(u), cycle: u.cycle });
  const rated = units.filter((u) => u.st.ptsPerHour);

  let html = `<div class="row spread" style="margin-bottom:16px">
    <div class="row"><h2 style="margin:0">Verlauf</h2>
      <div class="seg" role="group" aria-label="Ansicht">
        <button class="${byDay ? '' : 'active'}" data-mode="sessions">Sessions</button>
        <button class="${byDay ? 'active' : ''}" data-mode="days">Tage</button>
      </div></div>
    <div class="row">
      <label class="field" style="flex-direction:row;align-items:center;gap:8px">Aufgabe üben
        <input type="number" id="practice-id" min="1" max="1128" placeholder="#" style="width:90px"></label>
      <button class="btn" id="practice-go">Öffnen</button>
    </div>
  </div>`;

  if (!sessions.length) {
    html += `<div class="card"><div class="empty">Sobald du die erste Session gespielt hast, siehst du hier deine Entwicklung.</div></div>`;
  } else {
    html += `<div class="grid two even">
      <div class="card"><h3>Lösezeit pro Zyklus</h3>${barChart(cycles.map((x) => ({ label: `Zyklus ${x.n}`, v: x.st.ms / 3600000 })), { fmt: (v) => `${v.toFixed(1).replace('.', ',')} h` })}
        <div class="muted" style="font-size:12px">Ziel der Methode: jeder Zyklus etwa halb so lang wie der vorige.</div></div>
      <div class="card"><h3>Punktequote pro Zyklus</h3>${barChart(cycles.map((x) => ({ label: `Zyklus ${x.n}`, v: pct(x.st.points, x.st.max) })), { fmt: (v) => `${Math.round(v)} %`, color: 'var(--good)' })}</div>
    </div>
    <div class="grid two even" style="margin-top:16px">
      <div class="card"><h3>Tempo je ${unitWord} <span class="muted" style="font-weight:400">(Aufgaben pro Stunde)</span></h3>
        ${lineChart(units.filter((u) => u.st.perHour).map((u) => pt(u, u.st.perHour)), { fmt: (v) => Math.round(v), unit: ' Aufgaben pro Stunde', empty })}</div>
      <div class="card"><h3>Punktequote je ${unitWord}</h3>
        ${lineChart(units.map((u) => pt(u, pct(u.st.points, u.st.max))), { fmt: (v) => `${Math.round(v)} %`, unit: ' der Punkte', yMax: 100, color: 'var(--good)', empty })}</div>
    </div>
    <div class="card" style="margin-top:16px"><h3>Punkte pro Stunde je ${unitWord} <span class="muted" style="font-weight:400">(nur mit mehr als ${MIN_RATE_COUNT} Aufgaben)</span></h3>
      ${lineChart(rated.map((u) => pt(u, u.st.ptsPerHour)), { fmt: (v) => Math.round(v), unit: ' Punkte pro Stunde', width: 1080, height: 230, color: 'var(--warn)',
        empty: `Ab zwei ${byDay ? 'Trainingstagen' : 'Sessions'} mit mehr als ${MIN_RATE_COUNT} Aufgaben erscheint hier ein Verlauf.` })}
      <div class="muted" style="font-size:12px">Erreichte Punkte geteilt durch die reine Lösezeit. Steigt, wenn du schneller wirst, ohne Punkte zu verlieren.</div></div>`;

    // matrix
    html += `<div class="card" style="margin-top:16px"><div class="row spread"><h3 style="margin:0">Jede Aufgabe, jeder Zyklus</h3>
      <div class="legend"><span><i style="background:var(--good)"></i>volle Punkte</span><span><i style="background:var(--warn)"></i>teilweise</span><span><i style="background:var(--bad)"></i>0 Punkte</span><span><i style="background:var(--idle)"></i>noch offen</span></div></div>
      <p class="muted" style="font-size:13px;margin:6px 0 12px">Klick auf ein Feld öffnet die Aufgabe im Übungsmodus.</p>`;
    for (const { c, n } of cycles) {
      const last = new Map();
      for (const a of cycleAttempts(c)) last.set(a.pid, a);
      let cells = '';
      for (let i = c.setFrom; i <= c.setTo; i++) {
        const a = last.get(i);
        const cls = puzzle(i).broken ? 'skip' : !a ? '' : a.points === a.max ? 'full' : a.points > 0 ? 'part' : 'fail';
        const tip = `#${i}` + (a ? `: ${a.points}/${a.max} Punkte, ${fmtSec(a.ms)}` : '');
        cells += `<span class="c ${cls}" data-id="${i}" data-tip="${tip}"></span>`;
      }
      html += `<div class="matrix-row"><div class="lbl">Zyklus ${n}</div><div class="matrix">${cells}</div></div>`;
    }
    html += `</div>`;

    // sessions / days table
    const rows = units.slice().reverse().map((u) => {
      const a = u.st;
      return `<tr><td>${fmtDate(u.startedAt, !byDay)}</td><td>${u.cycleLbl}</td>${byDay ? `<td class="r">${u.sessions.length}</td>` : ''}<td>#${a.from}–#${a.to}</td>
        <td class="r">${a.count}</td><td class="r">${fmtClock(a.ms)}</td><td class="r">${fmtSec(a.avg)}</td>
        <td class="r">${a.perHour ? Math.round(a.perHour) : '–'}</td><td class="r">${a.ptsPerHour ? Math.round(a.ptsPerHour) : '–'}</td><td class="r">${a.points} / ${a.max}</td><td class="r"><b>${pct(a.points, a.max)} %</b></td>
        <td>${u.open ? '<span class="tag">offen</span>' : ''}</td></tr>`;
    }).join('');
    html += `<div class="card" style="margin-top:16px"><h3>${byDay ? 'Alle Trainingstage' : 'Alle Sessions'}</h3><div class="table-scroll"><table class="data">
      <thead><tr><th>Datum</th><th>Zyklus</th>${byDay ? '<th class="r">Sessions</th>' : ''}<th>Aufgaben</th><th class="r">Anzahl</th><th class="r">Zeit</th><th class="r">Ø Aufgabe</th><th class="r">Aufgaben/h</th><th class="r">Punkte/h</th><th class="r">Punkte</th><th class="r">Quote</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>`;
    html += `<div class="card" style="margin-top:16px"><h3>Zyklen</h3>${cycleTable()}</div>`;
  }

  html += GH_MODE ? `<div class="card" style="margin-top:16px"><h3>Daten</h3>
    <p class="muted" style="font-size:13px;margin-top:0">Dieses Gerät (<code>${esc(DEVICE)}</code>) speichert direkt im privaten GitHub-Repo
      <code>${esc(SYNC?.repo || '')}</code> und führt die Stände aller Geräte zusammen. Ohne Verbindung bleibt alles auf dem Gerät und wird beim nächsten Speichern hochgeladen.</p>
    <p class="status ${SYNC?.ok ? 'good' : 'bad'}" style="font-size:13px">${esc(syncText())}</p>
    <div class="row"><button class="btn" id="export">Als JSON exportieren</button>
    <label class="btn">JSON importieren<input type="file" id="import" accept="application/json" hidden></label>
    <button class="btn danger" id="gh-forget">Token entfernen</button></div></div>` : `<div class="card" style="margin-top:16px"><h3>Daten</h3>
    <p class="muted" style="font-size:13px;margin-top:0">Jedes Gerät speichert in <code>userdata/devices/</code> eine eigene Datei (dieses: <code>${esc(DEVICE)}.json</code>, tägliche Sicherung in <code>userdata/backups</code>). ${SYNC?.repo
      ? `Die Dateien laufen über das private GitHub-Repo <code>${esc(SYNC.repo)}</code>; jedes Gerät führt alle zu einem Stand zusammen.</p>
    <p class="status ${SYNC.ok ? 'good' : 'bad'}" style="font-size:13px">${esc(syncText())}</p>`
      : 'GitHub-Sync ist aus (keine <code>github-sync.json</code> im App-Ordner); jedes Gerät führt die Dateien zusammen, die es im Ordner findet.</p>'}
    <div class="row"><button class="btn" id="export">Als JSON exportieren</button>
    <label class="btn">JSON importieren<input type="file" id="import" accept="application/json" hidden></label></div></div>`;

  el.innerHTML = html;
  $$('.seg button', el).forEach((b) => b.addEventListener('click', () => { historyMode = b.dataset.mode; renderHistory(); }));
  $('#gh-forget', el)?.addEventListener('click', () => { ghForget(); location.reload(); });
  $('#practice-go', el).addEventListener('click', () => startPractice(+$('#practice-id', el).value));
  $('#practice-id', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') startPractice(+e.target.value); });
  $$('.matrix .c', el).forEach((c) => c.addEventListener('click', () => startPractice(+c.dataset.id)));
  $('#export', el).addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' }));
    a.download = `woodpecker-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  });
  $('#import', el).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (!obj.version || !Array.isArray(obj.cycles) || !Array.isArray(obj.sessions)) throw new Error();
      dialog(`<h2>Fortschritt importieren?</h2><p>Die Datei (${obj.sessions.length} Sessions) wird mit deinem Stand (${state.sessions.length} Sessions) zusammengeführt. Es geht nichts verloren, doppelte Sessions werden erkannt.</p>
        <div class="dialog-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary" id="do-import">Importieren</button></div>`,
      (d) => $('#do-import', d).addEventListener('click', async () => {
        mergeInto(state, obj, null);
        await save(true);
        d.close();
        renderHistory();
        toast('Import abgeschlossen.');
      }));
    } catch { toast('Die Datei ist keine gültige Woodpecker-Sicherung.'); }
  });
}

/* =====================================================================
   Boot
   ===================================================================== */
// iPhone: connect this device to the private repo once (the token stays on the device)
function renderSetup(error = '') {
  const { repo } = ghConfig();
  $('#view-home').innerHTML = `<div class="card setup">
    <h2>iPhone verbinden</h2>
    <p class="muted">Aufgaben und Fortschritt liegen in deinem privaten GitHub-Repo. Diese App liest und schreibt sie mit einem
      <b>Fine-grained Token</b>, der nur auf diesem Gerät gespeichert wird.</p>
    <ol class="muted">
      <li>Auf <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com → Fine-grained token</a>
        einen Token anlegen: <i>Only select repositories</i> → <code>${esc(repo.split('/')[1] || repo)}</code>,
        Permissions → <i>Contents: Read and write</i>.</li>
      <li>Den Token hier einfügen. Tipp: zuerst die App auf den Home-Bildschirm legen und dort verbinden,
        denn Safari und die Home-Bildschirm-App speichern getrennt.</li>
    </ol>
    ${error ? `<div class="status bad">${esc(error)}</div>` : ''}
    <label class="field">Repo<input id="gh-repo" value="${esc(repo)}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    <label class="field">Token<input id="gh-token" type="password" autocomplete="off" placeholder="github_pat_…"></label>
    <label class="field">Name dieses Geräts<input id="gh-name" value="iPhone" autocapitalize="off"></label>
    <div class="row" style="margin-top:12px"><button class="btn primary big" id="gh-connect">Verbinden</button></div>
  </div>`;
  $('#gh-connect').addEventListener('click', () => {
    const token = $('#gh-token').value.trim();
    if (!token) return toast('Bitte den Token einfügen.');
    ghSetup({ repo: $('#gh-repo').value, token, name: $('#gh-name').value });
    location.reload();
  });
}

if (GH_MODE && !ghConfig().token) renderSetup();
else loadAll().then(() => show('home')).catch((e) => {
  if (GH_MODE) return renderSetup(e.message);
  $('#view-home').innerHTML = `<div class="card"><h2>Fehler beim Laden</h2><p class="muted">${esc(e.message)}</p>
    <p>Starte die App über <b>Woodpecker starten.cmd</b>, nicht durch Doppelklick auf index.html.</p></div>`;
});
