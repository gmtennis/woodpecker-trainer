/* =====================================================================
   Browser-only mode (iPhone via GitHub Pages): no local server.
   Puzzles and progress live in the private GitHub repo; this device reads
   all device files and writes only its own (devices/<name>.json), exactly
   like the computers do through server.py. The token stays on this device.
   ===================================================================== */
const params = new URLSearchParams(location.search);
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
export const GH_MODE = location.hostname.endsWith('.github.io') || (LOCAL && params.has('github'));
// ?api= is only for local tests against a fake API; elsewhere the token must only ever go to GitHub
const API = (LOCAL && params.get('api')) || 'https://api.github.com';
const DEFAULT_REPO = 'gmtennis/woodpecker-progress';

const LS = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

export const ghConfig = () => ({ repo: LS.get('wp-repo') || DEFAULT_REPO, token: LS.get('wp-token'), device: LS.get('wp-device') });

export function ghSetup({ repo, token, name }) {
  LS.set('wp-repo', repo.trim() || DEFAULT_REPO);
  LS.set('wp-token', token.trim());
  if (!LS.get('wp-device')) {
    const base = (name || 'iPhone').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'iPhone';
    LS.set('wp-device', `${base}-${Math.random().toString(16).slice(2, 6)}`);
  }
}
export function ghForget() { LS.del('wp-token'); }

export class GhError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}
function ghError(r) {
  if (r.status === 401) return new GhError('Der Token ist ungültig oder abgelaufen.', 401);
  if (r.status === 403) return new GhError('Der Token darf dieses Repo nicht lesen oder schreiben (Contents: Read and write).', 403);
  if (r.status === 404) return new GhError('Repo nicht gefunden – Name richtig, und hat der Token Zugriff darauf?', 404);
  return new GhError(`GitHub antwortet mit Fehler ${r.status}.`, r.status);
}

function gh(path, { method = 'GET', body, raw = false } = {}) {
  const { repo, token } = ghConfig();
  return fetch(`${API}/repos/${repo}/contents/${path}`, {
    method, cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
}

function b64(str) {   // UTF-8 safe, without blowing the stack on big files
  const bytes = new TextEncoder().encode(str);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ---------- puzzles: from the private repo, cached on this device ---------- */
export async function ghPuzzles() {
  const cached = LS.get('wp-puzzles'), cachedSha = LS.get('wp-puzzles-sha');
  let list;
  try {
    const r = await gh('data');
    if (!r.ok) throw ghError(r);
    list = await r.json();
  } catch (e) {
    if (cached && !(e instanceof GhError)) return JSON.parse(cached);   // offline: last copy
    throw e;
  }
  const item = list.find((x) => x.name === 'puzzles.json');
  if (!item) throw new GhError('Im Repo fehlt data/puzzles.json.', 404);
  if (cached && cachedSha === item.sha) return JSON.parse(cached);
  const r = await gh('data/puzzles.json', { raw: true });
  if (!r.ok) throw ghError(r);
  const text = await r.text();
  if (LS.set('wp-puzzles', text)) LS.set('wp-puzzles-sha', item.sha);
  return JSON.parse(text);
}

/* ---------- progress ---------- */
const files = new Map();   // file name -> { sha, data }, so unchanged files are not downloaded again
let ownSha = null;
export let ghStatus = { repo: null, ok: null, at: null, error: null };
const status = (ok, error = null) => { ghStatus = { repo: ghConfig().repo, ok, at: new Date().toISOString(), error }; };

// Same answer shape as GET api/progress of server.py: { device, rev, docs }
export async function ghPull() {
  const { device } = ghConfig();
  const own = `${device}.json`;
  const docs = [];
  const backup = LS.get('wp-own');   // this device's last state, also when it never reached GitHub
  if (backup) docs.push({ device, data: JSON.parse(backup) });
  let list = [];
  try {
    const r = await gh('devices');
    if (r.status !== 404) {   // 404: no device has saved yet
      if (!r.ok) throw ghError(r);
      list = await r.json();
    }
    for (const it of list) {
      if (!it.name.endsWith('.json')) continue;
      let f = files.get(it.name);
      if (!f || f.sha !== it.sha) {
        const fr = await gh(`devices/${encodeURIComponent(it.name)}`, { raw: true });
        if (!fr.ok) continue;
        f = { sha: it.sha, data: await fr.json() };
        files.set(it.name, f);
      }
      docs.push({ device: f.data.device || it.name.slice(0, -5), data: f.data });
    }
    ownSha = list.find((x) => x.name === own)?.sha ?? null;
    status(true);
  } catch (e) {
    if (e instanceof GhError && (e.status === 401 || e.status === 403)) throw e;
    status(false, e instanceof GhError ? e.message : 'Keine Verbindung – es wird auf diesem Gerät weitergespeichert.');
    for (const [name, f] of files) if (name !== own) docs.push({ device: f.data.device, data: f.data });
  }
  return { device, rev: ownSha, docs };
}

// Keeps this device's state on the device (cheap, used every few seconds while solving).
export function ghBackup(state) {
  LS.set('wp-own', JSON.stringify({ ...state, device: ghConfig().device }));
}

// Uploads this device's file. Returns { conflict: true } when the file changed meanwhile.
export async function ghSave(state) {
  const { device } = ghConfig();
  const json = JSON.stringify({ ...state, device });
  LS.set('wp-own', json);   // nothing is lost when the upload fails
  const body = { message: `${device}: Fortschritt`, content: b64(json) };
  if (ownSha) body.sha = ownSha;
  let r;
  try {
    r = await gh(`devices/${encodeURIComponent(device)}.json`, { method: 'PUT', body });
  } catch {
    status(false, 'Keine Verbindung – gespeichert auf diesem Gerät, wird später hochgeladen.');
    throw new GhError(ghStatus.error, 0);
  }
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) { const e = ghError(r); status(false, e.message); throw e; }
  ownSha = (await r.json()).content.sha;
  files.set(`${device}.json`, { sha: ownSha, data: JSON.parse(json) });
  status(true);
  return { rev: ownSha };
}
