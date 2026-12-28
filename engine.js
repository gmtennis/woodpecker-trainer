/* Stockfish (WebAssembly, runs in a worker on this device; nothing is sent anywhere). */
export const ENGINE_VERSION = '19.0.2';
const FILE = 'vendor/stockfish-19-lite-single.js';
const LIMIT = 'go depth 24 movetime 12000';

let worker = null;
let running = 0;      // searches without a bestmove yet; only output of the newest one counts
let listener = null;

// onInfo({ depth, cp | mate, pv }) – values as seen by the side to move
export function engineStart(onInfo, onError) {
  engineStop();
  running = 0;
  listener = onInfo;
  worker = new Worker(FILE);
  worker.onerror = onError;
  worker.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;
    if (data.startsWith('bestmove')) { running--; return; }
    const m = data.match(/^info .*?\bdepth (\d+) .*?\bscore (cp|mate) (-?\d+)\b(?! (?:lower|upper)bound).*? pv (.+)$/);
    if (m && running === 1) listener({ depth: +m[1], [m[2]]: +m[3], pv: m[4].trim().split(' ') });
  };
  worker.postMessage('uci');
}
export function engineStop() {
  worker?.terminate();
  worker = null;
}
export function engineIdle() { worker?.postMessage('stop'); }
export function engineGo(fen) {
  if (running) worker.postMessage('stop');
  running++;
  worker.postMessage(`position fen ${fen}`);
  worker.postMessage(LIMIT);
}

/* ---------- newer version? (asks GitHub only when the user clicks) ---------- */
const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
export async function engineCheck() {
  const get = async (path) => {
    const r = await fetch(`https://api.github.com/repos/${path}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`GitHub antwortet nicht (${r.status})`);
    return r.json();
  };
  const [web, official] = await Promise.all([
    get('nmrugg/stockfish.js/releases/latest'),
    get('official-stockfish/Stockfish/releases?per_page=20'),
  ]);
  const browser = web.tag_name.replace(/^v/, '');
  const stable = official.find((r) => !r.prerelease)?.tag_name.replace(/^sf_/, '') || null;
  const dev = official.find((r) => r.prerelease);
  return {
    browser, url: web.html_url, update: newer(browser, ENGINE_VERSION),
    stable, stableAhead: !!stable && newer(stable, browser),
    dev: dev ? { name: dev.name || dev.tag_name, at: dev.published_at } : null,
  };
}
