/* Reads the book's solution text: which moves it contains and which variation each one belongs to.
   Used by the app (clickable variations) and by tools/ask_lines.mjs. */
const RE = /\{\{T(\d+)\}\}|([()])|(?:(\d+)(\.\.\.|\.)\s*)?((?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=?[QRBN])?|[a-h][1-8](?:=?[QRBN])?|O-O-O|O-O))(?![a-z0-9])/g;
const PROSE = /(?:\b(?:on|to|from|the|and|or|of|at|via|for|against|both|square|pawn)\s|-)$/i;
// "threatens 25.Bxe6", "followed by 26.Rc3": moves the opponent has not allowed yet, not a variation
const THREAT = /\b(?:threaten(?:s|ing|ed)?(?! move)|threats?(?: (?:is|was|are|were|of)|: )|defen[cs]es? against|defend(?:s|ing|ed)? against|followed by|prevent(?:s|ing)?|stop(?:s|ping)?|protects? against|intending|planning)(?<=[\w ])(?:(?! after | but )[^.,;:()\d]){0,40}$/i;
export const cleanSan = (s) => String(s).replace(/[+#!?]+$/, '');
// moves from the diagram to a node, the key of p.flags and p.res
export const lineKey = (n) => { const l = []; for (; n.parent; n = n.parent) l.unshift(cleanSan(n.san)); return l.join(' '); };

// Moves in the text: ply counted from the diagram, bracket nesting (path), position in the text.
// p.bold has one digit per move: 1 = printed in bold in the book, i.e. a move of the main line,
// 2 = only mentioned (a threat or a plan), not a variation, 3 = continues the main line despite side lines before it.
export function tokens(p) {
  const off = p.side === 'b' ? 1 : 0, out = [];
  let prev = null, path = [0], id = 0, k = 0, main = -1;
  for (const m of p.text.matchAll(RE)) {
    const at = m.index, end = at + m[0].length;
    if (m[1] != null) { out.push({ tick: +m[1], at, end }); continue; }
    if (m[2] === '(') { path = [...path, ++id]; continue; }
    if (m[2]) { if (path.length > 1) path = path.slice(0, -1); continue; }
    if (!m[3] && (prev == null || PROSE.test(p.text.slice(0, at)))) continue;
    const mark = p.bold?.[k++], bold = mark === '1';
    const ply = m[3] ? (+m[3] - p.start) * 2 + (m[4] === '...' ? 1 : 0) - off : bold ? main + 1 : prev + 1;
    if (bold) main = ply;
    const last = out.findLast((t) => t.san), gap = last ? p.text.slice(last.end, at) : '';
    const threat = !bold && (mark === '2' || THREAT.test(p.text.slice(Math.max(0, at - 70), at)) || (!!last?.threat && (
      (ply === last.ply + 1 && /^[+#!?]*(?: mate)?\s*$/.test(gap)) || (ply === last.ply && /^[+#!?]*(?: mate)?,?\s*(?:and|or|as well as)?\s*$/.test(gap)))));
    out.push({ ply, san: m[5], numbered: !!m[3], bold, threat, onMain: bold || mark === '3', path, at, end });
    prev = ply;
  }
  return out;
}

// Variation tree. nodes[0] is the diagram; marks tie places in the text to nodes; leaves are the
// ends of the variations: the asked line first, then the others in the order of the book.
export function buildTree(p, Chess) {
  const asked = p.ask || p.main;
  const root = { id: 0, ply: -1, parent: null, kids: [], fen: new Chess(p.fen).fen(), san: '', last: null };
  const nodes = [root];
  const add = (parent, san) => {
    const known = parent.kids.find((k) => cleanSan(k.san) === cleanSan(san));
    if (known) return known;
    const ch = new Chess(parent.fen);
    let mv;
    try { mv = ch.move(san); } catch { return null; }
    const n = { id: nodes.length, ply: parent.ply + 1, parent, kids: [], fen: ch.fen(), san: mv.san, last: [mv.from, mv.to] };
    nodes.push(n);
    parent.kids.push(n);
    return n;
  };
  let end = root;
  for (const san of asked) end = add(end, san);

  // the game line, only as far as the text refers to it
  const mainAt = (ply) => {
    let n = root;
    for (let i = 0; i < ply && n; i++) n = p.main[i] ? add(n, p.main[i]) : null;
    return n;
  };
  const all = tokens(p).filter((t) => t.at < (p.textEnd ?? Infinity));
  // the moves right before the asked ✓ are the asked line itself
  const fixed = new Map();
  if (p.ask) {
    let k = all.findIndex((t) => t.tick === p.askTick) - 1;
    for (let n = end; n !== root && k >= 0; k--) {
      if (all[k].tick != null) continue;
      if (all[k].ply !== n.ply || cleanSan(all[k].san) !== cleanSan(n.san)) break;
      fixed.set(all[k], n);
      n = n.parent;
    }
  }
  const marks = [], seen = [];
  let mainPly = -1;   // how far the main line is printed so far
  for (const t of all) {
    if (t.tick != null || t.ply < 0) continue;
    if (t.bold) mainPly = t.ply;
    const last = seen.at(-1), prev = t.ply - 1;
    const black = (p.side === 'b') === (t.ply % 2 === 0);
    const gap = last ? p.text.slice(last.t.end, t.at) : '';
    const inside = (s) => s.t.path.every((x, i) => t.path[i] === x);
    const isMain = p.main[t.ply] && cleanSan(p.main[t.ply]) === cleanSan(t.san);
    const follows = last?.t.ply === prev && inside(last);
    const before = seen.filter((s) => s.t.ply === prev && inside(s)).map((s) => s.n).reverse();
    const parents = t.onMain ? [mainAt(t.ply)] : [
      // a side line goes on, even if the same move is also played in the main line
      ...(follows && !last.t.bold ? [last.n] : []),
      // "31.Qa4 Rb8 32.Qd1": written without words in between, continues the move before
      ...(follows && (!t.numbered || (!black && !/[a-z]/i.test(gap))) ? [last.n] : []),
      ...(t.ply === 0 ? [root] : []),
      ...(last?.t.ply === t.ply && inside(last) && !last.t.bold && t.path.length > 1 ? [last.n.parent] : []),   // "39.Qe7! (39.Qd8?"
      ...(p.bold && t.numbered && t.ply <= mainPly && !follows ? [mainAt(t.ply)] : []),   // alternative to a main move
      ...(isMain ? [mainAt(t.ply)] : []),
      ...(last?.t.ply === t.ply && inside(last) ? [last.n.parent] : []),   // "21...Kh8 21...Kg7": alternative to the move before
      ...before,
      mainAt(t.ply),
      ...seen.filter((s) => s.t.ply === prev).map((s) => s.n).reverse(),
    ].filter(Boolean);
    // the book writes every check: prefer the position in which the move is one (or is not)
    const after = p.text.slice(t.end, t.end + 6);
    const check = /^[!?]*(\+(?!–(?!\+))| mate)/.test(after);   // "+–" White wins, "+–+" check and Black wins
    const fits = (par) => {
      try { return /[+#]$/.test(new Chess(par.fen).move(t.san).san) === check ? 2 : 1; } catch { return 0; }
    };
    let n = fixed.get(t);
    if (!n) {
      if (t.threat) continue;
      const par = parents.find((x) => fits(x) === 2) || parents.find((x) => fits(x) === 1);
      if (!par) continue;   // stays plain text
      n = add(par, t.san);
    }
    // the link includes check and comment signs ("+!"), but not an evaluation ("+–")
    marks.push({ at: t.at, end: t.end + after.match(/^(?:\+(?!–(?!\+)))?[!?]*/)[0].length, n });
    seen.push({ t, n });
  }
  // keep only what is asked or written in the shown text, not the rest of the game
  const keep = new Set([root]);
  for (const n of [end, ...marks.map((m) => m.n)]) for (let x = n; x; x = x.parent) keep.add(x);
  for (const n of keep) n.kids = n.kids.filter((k) => keep.has(k));
  const kept = nodes.filter((n) => keep.has(n));
  // flag: 'x' mistake, 'w' weaker move; res: value for the solving side (win, plus, eq, minus, loss)
  kept.forEach((n, i) => { const k = lineKey(n); Object.assign(n, { id: i, flag: p.flags?.[k], res: p.res?.[k] }); });

  const leaves = [end];
  for (const { n } of marks) {
    let l = n;
    while (l.kids.length) l = l.kids[0];
    if (!leaves.includes(l)) leaves.push(l);
  }
  return { root, nodes: kept, marks, leaves };
}
