import { Chess } from 'chess.js';
import { CLASSES, ORDER, classifyMove, hangingMap, lineMoveClass, toWhitePov, terminalEval, summarize, whiteWin, gameRating } from './classify.js';
import { lichess, chesscom } from './sites.js';
import { iconSvg } from './icons.js';

const site = location.hostname.endsWith('lichess.org') ? lichess : chesscom;

const DEFAULTS = { enabled: true, depth: 16, evalBar: 'auto', boardIcons: true, listBadges: true, panel: true, dock: true, autoAnalysis: true, bookMoves: true, bestArrow: true };
let settings = { ...DEFAULTS };
let dead = false; // set once this copy is orphaned by an extension reload
const orphanError = e => /Extension context invalidated|reading 'sendMessage'|reading 'local'|reading 'sync'/.test(String(e?.message || e));
addEventListener('unhandledrejection', e => { if (orphanError(e.reason)) { e.preventDefault(); dead = true; } });
addEventListener('error', e => { if (orphanError(e.error || e.message)) { e.preventDefault(); dead = true; } });

// When the extension is reloaded or updated, scripts already running in open tabs lose their
// connection to it ("Extension context invalidated"). These wrappers make that a quiet no-op,
// and tick() then shuts the old copy down; the fresh copy takes over after a page refresh.
const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
const send = msg => { if (!alive()) return Promise.resolve(null); try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); } };
const store = {
  get: k => { if (!alive()) return Promise.resolve({}); try { return chrome.storage.local.get(k).catch(() => ({})); } catch { return Promise.resolve({}); } },
  set: v => { if (!alive()) return; try { chrome.storage.local.set(v).catch(() => {}); } catch {} },
  remove: k => { if (!alive()) return; try { chrome.storage.local.remove(k).catch(() => {}); } catch {} },
};


// ---------- engine bridge ----------
const QUICK_DEPTH = 10;   // first pass: grades show up almost at once
let channel = 1;          // bumps when the game changes, so stale answers are ignored
const evalCache = new Map(); // fen|depth|multipv -> white-POV eval

function storeKey(fen, d, mpv) { return `mr:${fen}|${d}|${mpv}`; }

async function engineEval(fen, { depth, multipv = 2, priority = false, ch = channel } = {}) {
  const d = depth || settings.depth;
  const key = storeKey(fen, d, multipv);
  if (evalCache.has(key)) return evalCache.get(key);
  if (d > QUICK_DEPTH) {
    // deep results are saved, so a game you open again is graded instantly
    const saved = (await store.get(key))[key];
    if (saved) { evalCache.set(key, saved); return saved; }
  }
  const res = await send({ target: 'bg', type: 'eval', fen, depth: d, multipv, priority, channel: ch });
  if (!res || res.cancelled || res.error || !res.lines?.length) return null;
  const ev = { ...toWhitePov(fen, res), depth: d };
  evalCache.set(key, ev);
  if (d > QUICK_DEPTH) store.set({ [key]: ev });
  return ev;
}

function cancelEngine(ch) {
  send({ target: 'bg', type: 'cancel', channel: ch });
}

// ---------- game state ----------
const game = {
  key: '',       // start fen + sans joined
  startFen: null,
  sans: [],
  fens: [],
  moves: [],     // chess.js verbose moves
  evals: [],     // per position (best depth so far)
  book: [],      // per position: opening name, '' (in book, unnamed) or null (not in book)
  results: [],   // per move
  dirty: true,
};

function buildGame(startFen, sans) {
  const chess = new Chess(startFen || undefined);
  const fens = [chess.fen()];
  const moves = [];
  for (const san of sans) {
    let m;
    try { m = chess.move(san); } catch { break; }
    moves.push(m);
    fens.push(chess.fen());
  }
  return { fens, moves };
}

function sameStart(aFens, bFens) {
  let i = 0;
  while (i < aFens.length && i < bFens.length && aFens[i] === bFens[i]) i++;
  return i;
}

function syncGame() {
  const startFen = site.startFen();
  const sans = site.readSans();
  const key = (startFen || '') + '|' + sans.join(' ');
  if (key === game.key) return;
  const { fens, moves } = buildGame(startFen, sans);
  const keep = sameStart(game.fens, fens);
  if (keep < game.fens.length) {
    // moves were removed or changed: drop queued work for the old line
    cancelEngine(channel);
    channel++;
  }
  game.key = key;
  game.startFen = startFen;
  game.sans = sans;
  game.fens = fens;
  game.moves = moves;
  game.evals = game.evals.slice(0, keep);
  game.book = game.book.slice(0, keep);
  game.dirty = true;
  analyse(keep);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function lookupBook(from) {
  const fens = game.fens.slice(from);
  if (!fens.length || !settings.bookMoves) return;
  const ch = channel;
  send({ target: 'bg', type: 'book', fens }).then(res => {
    if (ch !== channel || !res?.names) return;
    res.names.forEach((n, k) => { game.book[from + k] = n; });
    game.dirty = true;
    render();
  }).catch(() => {});
}

// Every position is sent to the engine pool at once: a fast shallow pass first,
// then a deep pass that quietly replaces the quick grades.
async function analyse(from) {
  if (!settings.enabled) return;
  lookupBook(from);
  const ch = channel;
  const n = game.fens.length;
  // saved deep results from an earlier visit
  const keys = game.fens.slice(from).map(f => storeKey(f, settings.depth, 2));
  const saved = await store.get(keys);
  if (ch !== channel) return;
  keys.forEach((k, j) => { if (saved[k] && game.fens[from + j] && !game.evals[from + j]) { game.evals[from + j] = saved[k]; evalCache.set(k, saved[k]); game.dirty = true; } });
  const todo = [];
  for (let i = from; i < n; i++) {
    const term = terminalEval(new Chess(game.fens[i]));
    if (term) { game.evals[i] = { ...term, depth: 99 }; continue; }
    todo.push(i);
  }
  const pass = (depth, attempt = 0) => Promise.all(todo.map(i => {
    if ((game.evals[i]?.depth || 0) >= depth) return null;
    const fen = game.fens[i];
    return engineEval(fen, { depth, ch }).then(ev => {
      if (ch !== channel || game.fens[i] !== fen || !ev) return;
      if ((game.evals[i]?.depth || 0) < ev.depth) { game.evals[i] = ev; game.dirty = true; scheduleRender(); }
    });
  })).then(async () => {
    if (ch !== channel) return;
    const missing = todo.some(i => (game.evals[i]?.depth || 0) < depth);
    if (missing && attempt < 5) { await sleep(400); return pass(depth, attempt + 1); }
  });
  pass(QUICK_DEPTH).then(() => ch === channel && settings.depth > QUICK_DEPTH && pass(settings.depth)).then(() => scheduleRender());
}

const classifyMemo = new Map();
function classifyAll() {
  if (!game.dirty) return;
  game.dirty = false;
  const results = [];
  let inBook = true;
  for (let i = 1; i < game.fens.length; i++) {
    const before = game.evals[i - 1], after = game.evals[i];
    // book moves: still following known opening theory from the start of the game
    inBook = inBook && settings.bookMoves && game.book[i] !== null && game.book[i] !== undefined;
    if (inBook) {
      const m = game.moves[i - 1];
      results.push({ ply: i, san: m.san, color: m.color, cls: 'book', loss: 0, accuracy: 100, to: m.to, from: m.from, opening: game.book[i] });
      continue;
    }
    if (!before || !after || !before.lines?.length) { results.push(null); continue; }
    const prev = results[i - 2] || null;
    const mk = `${game.fens[i - 1]}|${game.fens[i]}|${before.depth}|${after.depth}|${prev ? prev.cls : ''}`;
    let r = classifyMemo.get(mk);
    if (!r) {
      r = classifyMove({ fenBefore: game.fens[i - 1], move: game.moves[i - 1], before, after, prev, prevMove: game.moves[i - 2] || null, ply: i });
      classifyMemo.set(mk, r);
    }
    results.push(r);
  }
  game.results = results;
}

function openingName(uptoPly) {
  for (let i = Math.min(uptoPly, game.book.length - 1); i > 0; i--) if (game.book[i]) return game.book[i];
  return null;
}

function analysisStatus() {
  const n = game.fens.length;
  const quick = game.evals.filter(e => e && e.depth >= QUICK_DEPTH).length;
  const deep = game.evals.filter(e => e && e.depth >= settings.depth).length;
  return { n, quick, deep };
}

let renderQueued = false;
function scheduleRender() {
  if (dead) return;
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}


// ---------- side lines (moves you try that aren't in the game) ----------
const fenEvals = new Map();   // full FEN -> best eval so far (side-line positions)
const knownFens = new Set();  // side-line positions seen, so deeper side-line moves can be traced
const varEntries = new Map(); // parentFen|san -> entry
const resolveCache = new Map();
let lastShownFen = null;
const placementOf = fen => fen.split(' ')[0];

function evalFor(fen) {
  const i = game.fens.indexOf(fen);
  const a = i >= 0 ? game.evals[i] : null, b = fenEvals.get(fen);
  if (!a) return b || null;
  if (!b) return a;
  return (a.depth || 0) >= (b.depth || 0) ? a : b;
}

function analysePosition(fen) {
  const chess = (() => { try { return new Chess(fen); } catch { return null; } })();
  if (!chess) return;
  const term = terminalEval(chess);
  if (term) { fenEvals.set(fen, { ...term, depth: 99 }); return; }
  const run = depth => {
    if ((evalFor(fen)?.depth || 0) >= depth) return Promise.resolve();
    return engineEval(fen, { depth, priority: true, ch: -1 }).then(ev => {
      if (ev && (fenEvals.get(fen)?.depth || 0) < ev.depth) { fenEvals.set(fen, ev); game.dirty = true; scheduleRender(); }
    });
  };
  run(QUICK_DEPTH).then(() => run(settings.depth));
}

function bookName(fen) {
  const i = game.fens.indexOf(fen);
  if (i >= 0 && game.book[i] !== undefined) return game.book[i];
  return fenBook.get(fen);
}
const fenBook = new Map();

function varEntry(parentFen, move, childFen) {
  const key = parentFen + '|' + move.san;
  let e = varEntries.get(key);
  if (!e) {
    e = { parentFen, childFen, move };
    varEntries.set(key, e);
    knownFens.add(childFen);
    analysePosition(parentFen);
    analysePosition(childFen);
    if (settings.bookMoves) {
      send({ target: 'bg', type: 'book', fens: [parentFen, childFen] }).then(res => {
        if (!res?.names) return;
        fenBook.set(parentFen, res.names[0]); fenBook.set(childFen, res.names[1]);
        game.dirty = true; scheduleRender();
      }).catch(() => {});
    }
  }
  return e;
}

// Work out which move leads to the side-line position on the board: try the move shown as
// selected from the position we were just on, then from every position we know about.
function resolveVariation() {
  const placement = site.boardPlacement?.();
  const san = site.selectedSan?.();
  if (!placement || !san) return null;
  const ck = placement + '|' + san;
  if (resolveCache.has(ck)) return resolveCache.get(ck);
  const tried = new Set();
  for (const fen of [lastShownFen, ...knownFens, ...game.fens]) {
    if (!fen || tried.has(fen)) continue;
    tried.add(fen);
    let c, m;
    try { c = new Chess(fen); m = c.move(san); } catch { continue; }
    if (placementOf(c.fen()) !== placement) continue;
    const e = varEntry(fen, m, c.fen());
    resolveCache.set(ck, e);
    return e;
  }
  return null;
}

function resultForChild(fen) {
  const i = game.fens.indexOf(fen);
  if (i > 0) return game.results[i - 1] || null;
  for (const e of varEntries.values()) if (e.childFen === fen) return e.result || null;
  return null;
}

function gradeVariation(e) {
  const before = evalFor(e.parentFen), after = evalFor(e.childFen);
  const parentInBook = e.parentFen === game.fens[0] || (bookName(e.parentFen) ?? null) !== null;
  if (settings.bookMoves && parentInBook && (bookName(e.childFen) ?? null) !== null) {
    e.result = { ply: 0, san: e.move.san, color: e.move.color, cls: 'book', loss: 0, accuracy: 100, to: e.move.to, from: e.move.from };
    return e.result;
  }
  if (!before?.lines?.length || !after) return (e.result = null);
  const prev = resultForChild(e.parentFen);
  const mk = `${e.parentFen}|${e.childFen}|${before.depth}|${after.depth}|${prev ? prev.cls : ''}`;
  let r = classifyMemo.get(mk);
  if (!r) {
    r = classifyMove({ fenBefore: e.parentFen, move: e.move, before, after, prev, prevMove: null, ply: 0 });
    classifyMemo.set(mk, r);
  }
  e.result = r;
  return r;
}

// What is on the board right now: a main-line move, a side-line move, or something we can't trace.
function currentContext(curPly) {
  if (curPly !== null) {
    return { kind: 'main', fen: game.fens[curPly], result: curPly > 0 ? game.results[curPly - 1] : null, ply: curPly };
  }
  const e = resolveVariation();
  if (!e) return { kind: 'side', fen: null, result: null };
  return { kind: 'side', fen: e.childFen, result: gradeVariation(e), entry: e };
}

// ---------- UI ----------
const host = document.createElement('div');
host.id = 'move-review-host';
const root = host.attachShadow({ mode: 'open' });
root.innerHTML = `
<style>
  :host { all: initial; }
  .panel { position: fixed; right: 16px; bottom: 16px; width: 340px; max-height: 78vh; z-index: 2147483000;
    background: #262421; color: #fff; font: 14px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.45); display: flex; flex-direction: column; overflow: hidden; }
  .panel.docked { position: static; width: auto; height: 100%; max-height: none; border-radius: 0; box-shadow: none; z-index: auto; background: transparent; }
  .head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: #1f1d1b; cursor: move; user-select: none; }
  .docked .head { cursor: default; background: transparent; padding: 6px 16px 2px; }
  .docked .head .tog { display: none; }
  .head b { flex: 1; font-size: 13px; color: #fff; }
  .head button { all: unset; cursor: pointer; padding: 0 4px; color: #bbb; font-size: 15px; }
  .body { overflow-y: auto; overflow-x: hidden; padding: 8px 12px 12px; flex: 1; min-height: 0; }
  .docked .body { padding: 6px 16px 16px; }
  .collapsed .body { display: none; }
  .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 2px 0 12px; }
  .actions[hidden] { display: none; }
  .act { all: unset; cursor: pointer; text-align: center; padding: 11px 0; border-radius: 6px; background: #3c3a38; color: #fff; font-weight: 700; font-size: 15px; box-shadow: 0 3px 0 #2a2826; }
  .act:hover { background: #474542; }
  .act.rem[hidden] { display: none; }
  .progress { height: 3px; background: #3a3733; border-radius: 2px; margin-bottom: 8px; overflow: hidden; }
  .progress i { display: block; height: 100%; background: #81b64c; width: 0; transition: width .2s; }
  .now { position: relative; padding: 11px 14px; border-radius: 8px; background: #312e2b; color: #fff; margin-bottom: 10px; min-height: 20px; }
  .now .big { font-size: 15px; font-weight: 700; }
  .now .sub { color: #b4b0ab; font-size: 12.5px; margin-top: 2px; }
  .now .muted { color: #b4b0ab; }
  .now .play { color: #81b64c; font-weight: 700; cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px; }
  .now .play:hover { color: #a3d16a; }
  .now .ic { width: 20px; height: 20px; vertical-align: -4px; }
  .now .why { margin-top: 9px; padding-top: 8px; border-top: 1px solid #45413d; }
  .now .wt { color: #d6d3cf; font-size: 12.5px; margin-bottom: 6px; }
  .now .lms { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .now .lm { font-size: 12.5px; font-weight: 600; padding: 2px 6px; border-radius: 4px; background: #45413d; color: #e8e6e3; transition: background .2s; }
  .now .lm.on { background: #d64f3e; color: #fff; }
  .now .lshow { margin-left: auto; font-size: 12px; font-weight: 700; color: #81b64c; cursor: pointer; padding: 2px 4px; }
  .now .lshow:hover { color: #a3d16a; }
  .opening { color: #a88865; font-size: 12px; margin: -2px 0 10px; }
  .opening:empty { display: none; }
  .sec { display: flex; align-items: center; gap: 6px; padding: 9px 0 7px; cursor: pointer; user-select: none; border-top: 1px solid #3c3a38;
    font-size: 11px; font-weight: 700; letter-spacing: .8px; text-transform: uppercase; color: #9b968e; }
  .sec:hover { color: #fff; }
  .sec .chev { transition: transform .15s; font-size: 9px; }
  .sec.closed .chev { transform: rotate(-90deg); }
  .sec .cnt { margin-left: auto; font-weight: 600; letter-spacing: 0; text-transform: none; }
  .sec.closed + * { display: none !important; }
  /* graph */
  .graph { position: relative; height: 80px; border-radius: 4px; overflow: hidden; background: #403d39; margin-bottom: 12px; cursor: pointer; }
  .graph svg { display: block; width: 100%; height: 100%; }
  /* review grid: label | white | icon | black (chess.com Game Review proportions) */
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) 64px 40px 64px; align-items: center; column-gap: 8px; }
  .grid .lbl { font-weight: 700; font-size: 15px; color: #fff; }
  .grid .nm { font-size: 14px; font-weight: 700; text-align: center; justify-self: center; width: 88px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 4px 0 10px; }
  .grid .av { width: 64px; height: 64px; border-radius: 4px; overflow: hidden; background: #e8e6e3; border: 3px solid transparent; box-sizing: border-box; display: grid; place-items: center; }
  .grid .av.b { background: #3a3733; }
  .grid .av img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .grid .av.me { border-color: #81b64c; }
  .grid .pill { text-align: center; font-weight: 800; font-size: 18px; height: 36px; line-height: 36px; border-radius: 4px; font-variant-numeric: tabular-nums; }
  .grid .pill.w { background: #fff; color: #312e2b; }
  .grid .pill.b { background: #3a3733; color: #fff; }
  .grid .gap { grid-column: 1 / -1; height: 18px; }
  .grid.sum { padding: 6px 0 18px; }
  .grid .hr { grid-column: 1 / -1; height: 1px; background: #3c3a38; margin: 14px 0; }
  .players[hidden], .players-gap[hidden] { display: none; }
  .counts .lbl, .counts .n, .counts .ci { height: 40px; display: flex; align-items: center; }
  .counts .n { justify-content: center; font-weight: 800; font-size: 16px; font-variant-numeric: tabular-nums; }
  .counts .ci { justify-content: center; }
  .counts .ci svg { width: 26px; height: 26px; }
  .more { grid-column: 1 / -1; text-align: center; cursor: pointer; color: #8b8987; padding: 4px 0 6px; font-size: 18px; user-select: none; }
  .more:hover { color: #fff; }
  .counts .extra { display: none !important; }
  .counts.all .extra { display: flex !important; }
  /* move list, like chess.com's */
  .moves { font-size: 14px; }
  .moves .row { display: grid; grid-template-columns: 40px 1fr 1fr; align-items: center; height: 30px; padding: 0 4px; border-radius: 3px; }
  .moves .row:nth-child(even) { background: rgba(255,255,255,.035); }
  .moves .no { color: #8b8987; font-weight: 600; }
  .moves .mv { cursor: pointer; justify-self: start; padding: 2px 5px; border-radius: 3px; white-space: nowrap; font-weight: 600; display: flex; align-items: center; gap: 5px; }
  .moves .mv:hover { background: #3c3a38; }
  .moves .mv.cur { background: #4b4847; box-shadow: 0 -2px 0 rgba(255,255,255,.15) inset; }
  .moves .mv .ic { width: 17px; height: 17px; margin: 0; }
  .ic { display: inline-block; width: 16px; height: 16px; margin-right: 5px; vertical-align: -3px; }
  .ic svg { width: 100%; height: 100%; display: block; }
  .tag { display: inline-block; margin-top: 4px; font-size: 10px; text-transform: uppercase; letter-spacing: .5px; color: #ccc; background: #45413d; border-radius: 3px; padding: 1px 5px; }
  .muted { color: #999; font-size: 12px; }
</style>
<div class="panel">
  <div class="head"><b>♞ Better Chess</b><span class="muted st"></span><button class="tog" title="Minimise">–</button></div>
  <div class="body">
    <div class="actions" hidden><button class="act new"></button><button class="act rem">Rematch</button></div>
    <div class="progress"><i></i></div>
    <div class="now"></div>
    <div class="opening"></div>
    <div class="sec" data-sec="graph"><span class="chev">▼</span>Graph</div>
    <div class="graph"></div>
    <div class="sec" data-sec="summary"><span class="chev">▼</span>Summary</div>
    <div class="grid sum">
      <span class="players"></span><span class="nm players" id="nmW"></span><span class="players"></span><span class="nm players" id="nmB"></span>
      <span class="lbl players">Players</span><span class="players" id="avW"></span><span class="players"></span><span class="players" id="avB"></span>
      <span class="gap players-gap"></span>
      <span class="lbl">Accuracy</span><span class="pill w" id="accW">–</span><span></span><span class="pill b" id="accB">–</span>
      <span class="gap"></span>
      <span class="lbl" title="Estimated rating of the moves played this game">Game Rating</span><span class="pill w" id="grW">–</span><span></span><span class="pill b" id="grB">–</span>
    </div>
    <div class="sec" data-sec="counts"><span class="chev">▼</span>Move grades</div>
    <div class="grid counts"></div>
    <div class="sec" data-sec="moves"><span class="chev">▼</span>Moves<span class="cnt"></span></div>
    <div class="moves"></div>
  </div>
</div>`;
const $ = s => root.querySelector(s);
const panel = $('.panel');

$('.tog').addEventListener('click', () => {
  panel.classList.toggle('collapsed');
  $('.tog').textContent = panel.classList.contains('collapsed') ? '+' : '–';
  store.set({ collapsed: panel.classList.contains('collapsed') });
});
// collapsible sections, remembered between visits
const sectionState = {};
root.querySelectorAll('.sec').forEach(h => h.addEventListener('click', () => {
  const k = h.dataset.sec;
  sectionState[k] = !h.classList.contains('closed');
  h.classList.toggle('closed', sectionState[k]);
  store.set({ sections: sectionState });
}));
store.get('sections').then(v => {
  Object.assign(sectionState, v.sections || {});
  root.querySelectorAll('.sec').forEach(h => h.classList.toggle('closed', !!sectionState[h.dataset.sec]));
});
store.get(['collapsed', 'pos']).then(v => {
  if (v.collapsed) { panel.classList.add('collapsed'); $('.tog').textContent = '+'; }
  if (v.pos) { panel.style.left = v.pos.x + 'px'; panel.style.top = v.pos.y + 'px'; panel.style.right = 'auto'; panel.style.bottom = 'auto'; }
});
// double-click the title bar: back to the default spot (bottom right)
$('.head').addEventListener('dblclick', e => {
  if (e.target.closest('button') || panel.classList.contains('docked')) return;
  Object.assign(panel.style, { left: '', top: '', right: '', bottom: '' });
  store.remove('pos');
});
// drag
$('.head').addEventListener('pointerdown', e => {
  if (e.target.closest('button') || panel.classList.contains('docked')) return;
  const r = panel.getBoundingClientRect();
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  const move = ev => {
    const x = Math.max(0, Math.min(innerWidth - 60, ev.clientX - dx));
    const y = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy));
    Object.assign(panel.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
  };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up);
    const r2 = panel.getBoundingClientRect();
    store.set({ pos: { x: r2.left, y: r2.top } });
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
});

function icon(cls) {
  const c = CLASSES[cls];
  return `<span class="ic" title="${c.label}">${iconSvg(cls, 20)}</span>`;
}

// Names and pictures above the scores, like chess.com's Game Review. Built with DOM calls, since
// names and picture links come from the page.
const PAWN = c => `<svg viewBox="0 0 40 40" width="44" height="44"><path d="M20 7a5.5 5.5 0 0 0-3.4 9.8C14 18.4 13 20.6 13 23h3.3c-.3 3-1.6 5.6-4.3 7.4V33h16v-2.6c-2.7-1.8-4-4.4-4.3-7.4H27c0-2.4-1-4.6-3.6-6.2A5.5 5.5 0 0 0 20 7z" fill="${c === 'w' ? '#f1efea' : '#1b1a18'}" stroke="${c === 'w' ? '#9b968e' : '#8a857e'}" stroke-width="1.2"/></svg>`;
function renderPlayers(people) {
  const any = people.w?.name || people.b?.name;
  root.querySelectorAll('.players, .players-gap').forEach(el => { el.hidden = !any; });
  if (!any) return;
  const me = (site.me?.() || '').toLowerCase();
  for (const c of ['w', 'b']) {
    const p = people[c] || {};
    const C = c.toUpperCase();
    const nm = $(`#nm${C}`); nm.textContent = p.name || (c === 'w' ? 'White' : 'Black'); nm.title = nm.textContent;
    const slot = $(`#av${C}`); slot.textContent = '';
    const av = document.createElement('div'); av.className = 'av ' + c;
    if (me && (p.name || '').toLowerCase().split(' ').pop() === me) av.classList.add('me');
    if (p.avatar) { const img = document.createElement('img'); img.src = p.avatar; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.addEventListener('error', () => { av.innerHTML = PAWN(c); }); av.append(img); }
    else av.innerHTML = PAWN(c);
    slot.append(av);
  }
}

let gameActs = null;
function renderActions() {
  gameActs = site.gameActions?.() || null;
  const box = $('.actions');
  box.hidden = !gameActs;
  if (!gameActs) return;
  $('.act.new').textContent = gameActs.tc ? `New ${gameActs.tc}` : 'New game';
  $('.act.rem').hidden = !gameActs.round;
  box.style.gridTemplateColumns = gameActs.round ? '1fr 1fr' : '1fr';
}
$('.act.new').addEventListener('click', () => gameActs && site.newGame(gameActs));
$('.act.rem').addEventListener('click', () => gameActs && gameActs.round && site.rematch(gameActs));

function fmtScore(ev) {
  const s = ev?.lines?.[0]?.score;
  if (!s) return '';
  if (s.mate !== undefined) return s.mate === 0 ? '#' : (s.mate > 0 ? '+M' : '-M') + Math.abs(s.mate);
  const v = s.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}

let lastPanelKey = '';
function renderPanel(curPly, ctx) {
  const { n, quick, deep } = analysisStatus();
  $('.progress i').style.width = (100 * (quick + deep) / (2 * Math.max(1, n))) + '%';
  $('.progress').style.visibility = deep < n ? 'visible' : 'hidden';
  $('.st').textContent = !game.moves.length ? '' : quick < n ? `analysing ${quick}/${n}` : deep < n ? `refining ${deep}/${n}` : `depth ${settings.depth}`;
  const op = ctx.kind === 'side' ? (ctx.fen && bookName(ctx.fen)) || openingName(game.fens.length) : openingName(curPly);
  $('.opening').textContent = op && !site.showsOpening ? '📖 ' + op.replace(/^[A-E]\d\d /, '') : '';

  // current move
  const r = ctx.result;
  const nowEl = $('.now');
  const now = { set innerHTML(h) { if (nowEl._h !== h) { nowEl._h = h; nowEl.innerHTML = h; } } };
  const fenBefore = ctx.kind === 'main' ? game.fens[curPly - 1] : ctx.entry?.parentFen;
  const side = ctx.kind === 'side' ? '<span class="tag">side line</span>' : '';
  if (!game.moves.length && ctx.kind === 'main') now.innerHTML = '<span class="muted">Play or load some moves and they will be graded here.</span>';
  else if (ctx.kind === 'side' && !ctx.entry) now.innerHTML = '<span class="muted">Side line: working out this move…</span>';
  else if (ctx.kind === 'main' && curPly === 0) now.innerHTML = `<div class="big">Start position</div>`;
  else if (!r) now.innerHTML = `<span class="muted">Analysing this move…</span>${side}`;
  else {
    const c = CLASSES[r.cls];
    const full = +(fenBefore || '').split(' ')[5] || Math.ceil(r.ply / 2);
    const num = full + (r.color === 'w' ? '.' : '...');
    let sub = r.cls === 'book' ? 'Known opening theory' : '';
    if (!['best', 'brilliant', 'great', 'book'].includes(r.cls) && r.bestSan)
      sub = `Best was <span class="play" data-uci="${escapeHtml(r.bestUci || '')}" data-ply="${ctx.kind === 'main' ? curPly - 1 : ''}" title="Play it on the board">${escapeHtml(r.bestSan)}</span>`;
    const word = `<span style="color:${c.color}">${c.label.toLowerCase()}</span>`;
    const what = r.cls === 'book' ? 'a book move' : ['best', 'excellent', 'good'].includes(r.cls) ? word
      : `${/^[aeiou]/i.test(c.label) ? 'an' : 'a'} ${word}${r.cls === 'brilliant' || r.cls === 'great' ? ' move' : ''}`;
    // why: the engine line that punishes the move (or, for a miss, the line that wins)
    let why = '';
    if (['inaccuracy', 'mistake', 'blunder', 'miss'].includes(r.cls) && ctx.fen) {
      const missed = r.cls === 'miss';
      const lineFen = missed ? fenBefore : ctx.fen;
      const pv = evalFor(lineFen)?.lines?.[0]?.pv || [];
      const mateIn = missed ? 0 : allowedMate(ctx.fen, r.color);
      if (pv.length) {
        const ex = explainLine(lineFen, pv, r.color, missed ? null : fenBefore, missed ? -1 : 1);
        var mine = isMine(r.color);
        // only when material changes hands or there's a mate: an eval swing alone is hard to show
        const real = ex && (ex.mate || (!mateIn && (missed ? ex.net <= -1 : ex.net >= 1)));
        why = real ? explainHtml(ex, missed ? 'missed' : 'punish', null, mine) : '';
        if (real) {
          const k = TACTIC_KIND(tacticName(lineFen, ex.sans, missed ? (r.color === 'w' ? 'b' : 'w') : r.color));
          why = setHead(why, mateIn ? ALLOWS_MATE(mateIn) : shortHead(ex, missed, mine, k));
        }
        lineData = real ? { fen: lineFen, at: ctx.fen, moves: ex.sans, me: r.color, to: r.to, kind: missed ? 'missed' : 'punish',
          result: ex.mate ? 'Checkmate' : lostText(ex, missed, mine) } : null;
      } else lineData = null;
      // the best move won material that this move lets slip (e.g. Bxc4 was winning a knight)
      if (!lineData && !missed && !mateIn && fenBefore && r.bestUci && ['mistake', 'blunder'].includes(r.cls)) {
        const bpv = evalFor(fenBefore)?.lines?.[0]?.pv || [r.bestUci];
        const ex2 = explainLine(fenBefore, bpv[0] === r.bestUci ? bpv : [r.bestUci], r.color, null, -1);
        if (ex2 && (ex2.mate || ex2.net <= -1)) {
          const mine2 = isMine(r.color);
          const gain = ex2.mate ? 'gives checkmate' : `wins ${listTypes(ex2.theirs)}${ex2.mine.length ? ' for ' + listTypes(ex2.mine) : ''}`;
          const k = TACTIC_KIND(tacticName(fenBefore, ex2.sans, r.color === 'w' ? 'b' : 'w'));
          const res = ex2.mate ? (mine2 ? 'You missed checkmate' : 'Checkmate was missed') : lostText(ex2, true, mine2);
          why = setHead(explainHtml(ex2, 'missed', null, mine2), k ? shortHead(ex2, true, mine2, k) : `${res} with ${ex2.sans[0].san}.`);
          lineData = { fen: fenBefore, at: ctx.fen, moves: ex2.sans, me: r.color, to: r.to, kind: 'missed',
            result: ex2.mate ? 'Checkmate was there' : lostText(ex2, true, mine2) };
        }
      }
      // no material or mate: maybe a simple principle explains it (development, centre, castling…).
      // Only for the smaller slips: a blunder always has a concrete reason, never "develop a piece".
      if (!lineData && !mateIn && fenBefore && r.bestUci && ['inaccuracy', 'mistake'].includes(r.cls)) {
        const pr = explainPrinciple(fenBefore, r.from + r.to + (r.promotion || ''), r.bestUci, r.color);
        if (pr) {
          if (!isMine(r.color)) { pr.text = neutral(pr.text); pr.pill = neutral(pr.pill); }
          why = `<div class="why"><div class="wt">${escapeHtml(pr.text)}</div><div class="lms"><span class="lm ${pr.best.color}" data-i="0">${escapeHtml(pr.best.san)}</span><span class="lshow" title="Play it on the board">▶ Show</span></div></div>`;
          lineData = { fen: fenBefore, at: ctx.fen, moves: [pr.best], me: r.color, to: r.to, kind: 'principle', result: pr.pill };
        }
      }
      // a big blunder with no material in sight (deep attack, pawn race beyond the line): still
      // show what the opponent does next, so a game-deciding move never goes unexplained
      if (!lineData && missed && pv.length) {
        let c; try { c = new Chess(fenBefore); } catch {}
        const sans = [];
        for (const u of pv.slice(0, 5)) { let m; try { m = c?.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch {} if (!m) break; sans.push({ san: m.san, uci: u, color: m.color }); }
        if (sans.length) {
          const mine2 = isMine(r.color);
          why = explainHtml({ sans, mine: [], theirs: [], net: 0, mate: false }, 'missed', null, mine2)
            .replace('The best line:', mine2 ? 'You missed this winning line:' : 'The winning line was missed:');
          lineData = { fen: fenBefore, at: ctx.fen, moves: sans, me: r.color, to: r.to, kind: 'missed', result: mine2 ? 'This was winning for you' : 'This was winning' };
        }
      }
      if (!lineData && (r.cls === 'blunder' || mateIn) && !missed && pv.length >= 2) {
        let c; try { c = new Chess(ctx.fen); } catch {}
        const sans = [];
        for (const u of pv.slice(0, 6)) { let m; try { m = c?.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch {} if (!m) break; sans.push({ san: m.san, uci: u, color: m.color }); }
        if (sans.length >= 2) {
          const mine2 = isMine(r.color);
          why = explainHtml({ sans, mine: [], theirs: [], net: 0, mate: false }, 'punish', null, mine2)
            .replace(/Their best reply[^:]*:/, mine2 ? 'After this, your opponent takes over:' : 'After this, the other side takes over:');
          const k = TACTIC_KIND(tacticName(ctx.fen, sans, r.color));
          const L = { fork: 'fork', pin: 'pin', skewer: 'skewer', disc: 'discovered attack', backrank: 'back-rank attack' };
          if (mateIn) why = setHead(why, ALLOWS_MATE(mateIn));
          else if (k) why = setHead(why, mine2 ? `You walk into a ${L[k]}.` : `This walks into a ${L[k]}.`);
          else {
            const sr = strategicReason(fenBefore, r.from + r.to + (r.promotion || ''), ctx.fen, sans, r.color);
            if (sr) why = setHead(why, mine2 ? sr : neutral(sr).replace(/\bThey walk\b/, 'This walks').replace(/\bTheir pawn\b/, 'The other pawn'));
          }
          lineData = { fen: ctx.fen, at: ctx.fen, moves: sans, me: r.color, to: r.to, kind: 'punish', result: mateIn ? 'Checkmate is forced' : mine2 ? 'Your opponent takes over' : 'The game turns' };
        }
      }
    } else lineData = null;
    if (replay && lineData?.at !== replay.at) stopReplay();
    now.innerHTML = `<div class="big">${icon(r.cls)}${num} ${escapeHtml(r.san)} is ${what}</div>${sub ? `<div class="sub">${sub}</div>` : ''}${why}${side}`;
    paintLineChips();
  }

  // stepping through moves only moves the highlight; the heavy parts rebuild only when grades change
  const ratings = site.playerRatings?.() || {};
  const people = site.players?.() || {};
  const pkey = ['w', 'b'].map(c => (people[c]?.name || '') + '~' + (people[c]?.avatar || '')).join('|');
  const key = game.key + '|' + game.results.map(x => x ? x.cls : '-').join() + '|' + deep + '|' + quick + '|' + ratings.w + '|' + ratings.b + '|' + pkey;
  if (key === lastPanelKey) { highlightMove(curPly); return; }
  lastPanelKey = key;

  renderPlayers(people);
  renderActions();
  const sum = summarize(game.results, game.fens.map((f, i) => game.evals[i]?.lines?.[0] ? whiteWin(game.evals[i].lines[0].score) : null));
  for (const c of ['w', 'b']) {
    const a = sum[c].accuracy;
    $(`#acc${c.toUpperCase()}`).textContent = a == null ? '–' : a.toFixed(1);
    // anchor to the player's rating; if only the opponent's is shown, use that
    const g = a == null ? null : gameRating(a, sum[c].moves, ratings[c] || ratings[c === 'w' ? 'b' : 'w']);
    $(`#gr${c.toUpperCase()}`).textContent = g == null ? '–' : String(g);
  }
  $('.sec[data-sec="moves"] .cnt').textContent = game.moves.length ? `${Math.ceil(game.moves.length / 2)} moves` : '';
  const PRIMARY = ['great', 'best', 'excellent', 'mistake', 'miss', 'blunder'];
  const rows = ORDER.map(k => {
    const extra = !PRIMARY.includes(k) && !(k === 'brilliant' && (sum.w.counts[k] || sum.b.counts[k]));
    const col = CLASSES[k].color, x = extra ? ' extra' : '';
    return `<span class="lbl${x}">${CLASSES[k].label}</span><span class="n${x}" style="color:${col}">${sum.w.counts[k] || 0}</span>` +
      `<span class="ci${x}">${iconSvg(k, 26)}</span><span class="n${x}" style="color:${col}">${sum.b.counts[k] || 0}</span>`;
  }).join('');
  const counts = $('.counts');
  counts.innerHTML = rows + `<div class="more" title="Show all grades">${counts.classList.contains('all') ? '︿' : '﹀'}</div>`;

  const startBlack = game.fens[0]?.split(' ')[1] === 'b';
  const firstNo = game.fens[0] ? +game.fens[0].split(' ')[5] || 1 : 1;
  const cells = [];
  if (startBlack) cells.push(null);
  game.moves.forEach((m, i) => cells.push(i));
  let html = '';
  for (let k = 0; k < cells.length; k += 2) {
    html += `<div class="row"><span class="no">${firstNo + k / 2}.</span>`;
    for (const i of [cells[k], cells[k + 1]]) {
      if (i === undefined || i === null) { html += '<span></span>'; continue; }
      const res = game.results[i];
      html += `<span class="mv" data-ply="${i + 1}">${escapeHtml(game.moves[i].san)}${res ? icon(res.cls) : ''}</span>`;
    }
    html += '</div>';
  }
  $('.moves').innerHTML = html;
  renderGraph();
  highlighted = -1;
  highlightMove(curPly);
}

let highlighted = -1;
function highlightMove(curPly) {
  if (curPly === highlighted) return;
  highlighted = curPly;
  const cur = $('.graph .cur');
  if (cur) { const n = Math.max(1, game.moves.length); cur.setAttribute('x1', (curPly || 0) / n * 1000); cur.setAttribute('x2', (curPly || 0) / n * 1000); cur.style.display = curPly ? '' : 'none'; }
  $('.moves .mv.cur')?.classList.remove('cur');
  const el = curPly ? $(`.moves .mv[data-ply="${curPly}"]`) : null;
  if (!el) return;
  el.classList.add('cur');
  // keep it in view without scrolling the page itself
  const body = $('.body');
  const top = el.offsetTop - body.offsetTop, bottom = top + el.offsetHeight;
  if (top < body.scrollTop) body.scrollTop = top - 8;
  else if (bottom > body.scrollTop + body.clientHeight) body.scrollTop = bottom - body.clientHeight + 8;
}

const escapeHtml = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Eval graph like chess.com's: white area = White's winning chances, dots on key moves.
const GRAPH_DOTS = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];
function renderGraph() {
  const n = game.moves.length;
  const g = $('.graph');
  if (!n) { g.innerHTML = ''; return; }
  const W = 1000, H = 100;
  const pts = [];
  let last = 50;
  for (let i = 0; i <= n; i++) {
    const sc = game.evals[i]?.lines?.[0]?.score;
    if (sc) last = whiteWin(sc);
    pts.push([i / n * W, H - last / 100 * H]);
  }
  const area = `M0,${H} ` + pts.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(' ') + ` L${W},${H} Z`;
  // dots drawn in a second, unstretched layer so they stay round
  const dots = game.results.map((r, i) => r && GRAPH_DOTS.includes(r.cls)
    ? `<circle cx="${(pts[i + 1][0] / W * 100).toFixed(2)}%" cy="${(pts[i + 1][1] / H * 100).toFixed(2)}%" r="4.5" fill="${CLASSES[r.cls].color}"/>` : '').join('');
  g.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="position:absolute;inset:0">
    <path d="${area}" fill="#fff"/><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8b8987" stroke-width="1.5" vector-effect="non-scaling-stroke" opacity=".7"/>
    <line class="cur" x1="0" x2="0" y1="0" y2="${H}" stroke="#81b64c" stroke-width="2" vector-effect="non-scaling-stroke" style="display:none"/></svg>
    <svg style="position:absolute;inset:0">${dots}</svg>`;
  highlighted = -1;
}
// The punishing line: ▶ Show replays it with the real pieces and leaves the end position up until the user moves on.
let lineData = null, replay = null;
function paintLineChips() {
  $('.now').querySelectorAll('.lm').forEach(el => el.classList.toggle('on', !!replay && +el.dataset.i <= replay.step));
  const sh = $('.now').querySelector('.lshow'); if (sh) sh.textContent = replay ? '✕ Stop' : '▶ Show';
}
const ghostStyle = document.createElement('style');
function stopReplay() {
  document.querySelectorAll('.mr-replay').forEach(l => { if (!replay || l !== replay.layer) l.remove(); });
  if (!replay) return;
  clearTimeout(replay.timer);
  replay.layer.remove();
  ghostStyle.remove();
  arrow.style.visibility = ''; boardIcon.style.visibility = '';
  replay = null; paintLineChips();
}
function startReplay() {
  if (replay) return; // never two at once (a stray second one would leave pieces behind)
  document.querySelectorAll('.mr-replay').forEach(l => l.remove());
  const board = site.board();
  if (!lineData?.moves.length || !board || !site.ghostPiece) return;
  let chess; try { chess = new Chess(lineData.fen); } catch { return; }
  const layer = document.createElement('div');
  layer.className = 'mr-replay';
  Object.assign(layer.style, { position: 'absolute', inset: '0', zIndex: 35, pointerEvents: 'none' });
  const at = {}; // square -> element
  const place = (el, sq) => {
    const b = squareBox(sq, board, 1);
    el.style.transform = `translate(${b.col * 100}%, ${b.row * 100}%)`;
  };
  const make = (color, type, sq) => {
    const el = site.ghostPiece(color, type);
    el.classList.add('mr-ghost');
    Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '12.5%', height: '12.5%', backgroundSize: 'cover',
      transition: 'transform .35s ease, opacity .25s', visibility: 'visible', zIndex: 1, willChange: 'transform' });
    place(el, sq); layer.appendChild(el); at[sq] = el; return el;
  };
  for (const row of chess.board()) for (const p of row) if (p) make(p.color, p.type, p.square);
  const banner = document.createElement('div');
  banner.className = 'mr-banner';
  banner.innerHTML = `<i></i><span>${escapeHtml(lineData.result || '')}</span>`;
  layer.appendChild(banner);
  const tag = document.createElement('div');
  Object.assign(tag.style, { position: 'absolute', zIndex: 3, width: '5.5%', height: '5.5%', display: 'none', lineHeight: 0,
    filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.35))', transition: 'transform .2s cubic-bezier(.3,1.6,.6,1)' });
  layer.appendChild(tag);
  ghostStyle.textContent = site.hidePiecesCss + `
@keyframes mr-glow { 0%, 100% { box-shadow: inset 0 0 0 3px rgba(250,65,45,.85), inset 0 0 28px rgba(250,65,45,.35); } 50% { box-shadow: inset 0 0 0 3px rgba(250,65,45,.45), inset 0 0 12px rgba(250,65,45,.15); } }
@keyframes mr-in { from { opacity: 0; transform: translate(-50%, -8px); } to { opacity: 1; transform: translate(-50%, 0); } }
@keyframes mr-dot { 0%, 100% { opacity: .25; } 50% { opacity: 1; } }
.mr-replay::after { content: ''; position: absolute; inset: 0; z-index: 4; pointer-events: none; animation: mr-glow 1.2s ease-in-out infinite; }
.mr-replay::before { content: ''; position: absolute; inset: 0; z-index: 0; background: rgba(0,0,0,.12); }
.mr-replay .mr-banner { position: absolute; left: 50%; top: 2.5%; z-index: 5; transform: translate(-50%, 0); animation: mr-in .25s ease-out;
  display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: rgba(20,18,16,.88); color: #fff;
  font: 700 13px/1 system-ui, sans-serif; white-space: nowrap; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
.mr-replay .mr-banner i { width: 7px; height: 7px; border-radius: 50%; background: #fa412d; animation: mr-dot 1s infinite; }
.mr-replay.done::after { animation: none; box-shadow: inset 0 0 0 3px rgba(250,65,45,.6); }`;
  document.head.appendChild(ghostStyle);
  ensureIn(layer, board.overlayParent);
  arrow.style.visibility = 'hidden'; boardIcon.style.visibility = 'hidden';
  replay = { layer, step: -1, timer: 0, at: lineData.at };
  paintLineChips();
  const moves = lineData.moves;
  const score = evalFor(lineData.fen)?.lines?.[0]?.score;
  const next = () => {
    if (!replay) return;
    const i = ++replay.step;
    if (i >= moves.length) { layer.classList.add('done'); return; } // stays until the user moves on (arrow key, click, ✕ Stop)
    const fenBefore = chess.fen();
    let mv; try { mv = chess.move({ from: moves[i].uci.slice(0, 2), to: moves[i].uci.slice(2, 4), promotion: moves[i].uci[4] }); } catch { stopReplay(); return; }
    const capSq = mv.flags.includes('e') ? mv.to[0] + mv.from[1] : mv.to;
    const victim = at[capSq];
    if (victim && (mv.captured)) { victim.style.opacity = '0'; setTimeout(() => victim.remove(), 250); delete at[capSq]; }
    const el = at[mv.from]; delete at[mv.from];
    if (el) {
      el.style.zIndex = 2; place(el, mv.to); at[mv.to] = el;
      if (mv.promotion) setTimeout(() => { const n = make(mv.color, mv.promotion, mv.to); n.style.transition = 'none'; el.remove(); }, 350);
    }
    if (mv.flags.includes('k') || mv.flags.includes('q')) { // castling: move the rook too
      const r = mv.color === 'w' ? '1' : '8';
      const [rf, rt] = mv.flags.includes('k') ? ['h' + r, 'f' + r] : ['a' + r, 'd' + r];
      const rook = at[rf]; delete at[rf]; if (rook) { place(rook, rt); at[rt] = rook; }
    }
    const mate = chess.isCheckmate();
    // each move in the line is the engine's best: mark it like chess.com does (a sacrifice is brilliant)
    const sb = squareBox(mv.to, board, 1);
    tag.innerHTML = iconSvg(lineMoveClass(fenBefore, mv, score), 100);
    tag.firstElementChild?.setAttribute('width', '100%'); tag.firstElementChild?.setAttribute('height', '100%');
    Object.assign(tag.style, { left: `${(sb.col + .67) * 12.5}%`, top: `${(sb.row - .1) * 12.5}%`, display: 'block', transform: 'scale(0)' });
    setTimeout(() => { tag.style.transform = 'scale(1)'; }, 300);
    // the site's own sounds (or the other site's, if swapped), and a checkmate badge at the end
    const name = mate || mv.san.includes('+') ? 'move-check' : mv.flags.includes('k') || mv.flags.includes('q') ? 'castle'
      : mv.promotion ? 'promote' : mv.captured ? 'capture' : mv.color === lineData.me ? 'move-self' : 'move-opponent';
    window.postMessage({ type: 'mr-play', name, san: mv.san }, location.origin);
    if (mate) {
      setTimeout(() => window.postMessage({ type: 'mr-play', name: 'game-end', san: '#' }, location.origin), 350);
      const k = chess.board().flat().find(p => p && p.type === 'k' && p.color === chess.turn());
      if (k) {
        const b = squareBox(k.square, board, 1);
        const badge = document.createElement('div');
        badge.textContent = '#';
        Object.assign(badge.style, { position: 'absolute', zIndex: 3, width: '5.2%', height: '5.2%', left: `${(b.col + .7) * 12.5}%`, top: `${(b.row - .08) * 12.5}%`,
          borderRadius: '50%', background: '#e02828', color: '#fff', font: '800 clamp(10px, 2.6cqw, 22px)/1 system-ui, sans-serif',
          display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 1px 3px rgba(0,0,0,.4)', transform: 'scale(0)', transition: 'transform .25s cubic-bezier(.3,1.6,.6,1)' });
        layer.style.containerType = 'size';
        layer.appendChild(badge);
        requestAnimationFrame(() => requestAnimationFrame(() => { badge.style.transform = 'scale(1)'; }));
      }
    }
    paintLineChips();
    replay.timer = setTimeout(next, 800);
  };
  replay.timer = setTimeout(next, 250);
}
$('.now').addEventListener('click', e => {
  if (!e.target.closest('.lshow')) return;
  if (replay) stopReplay(); else startReplay();
});
// Clicking "Best was …": go back to the position before the move and play the best move there
// (lichess ignores scripted moves, so there it just goes back and the arrow shows the move).
$('.now').addEventListener('click', e => {
  const el = e.target.closest('.play'); if (!el) return;
  const uci = el.dataset.uci, ply = el.dataset.ply;
  if (ply !== '') site.goToPly(+ply);
  if (uci && site.playMove) setTimeout(() => site.playMove(uci), ply !== '' ? 250 : 0);
});
$('.graph').addEventListener('click', e => {
  const n = game.moves.length; if (!n) return;
  const r = e.currentTarget.getBoundingClientRect();
  site.goToPly(Math.max(0, Math.min(n, Math.round((e.clientX - r.left) / r.width * n))));
});
$('.counts').addEventListener('click', e => {
  if (!e.target.closest('.more')) return;
  const c = $('.counts'); c.classList.toggle('all');
  e.target.textContent = c.classList.contains('all') ? '︿' : '﹀';
  store.set({ allGrades: c.classList.contains('all') });
});
store.get('allGrades').then(v => { if (v.allGrades) $('.counts').classList.add('all'); });

$('.moves').addEventListener('click', e => {
  const el = e.target.closest('.mv');
  if (el) site.goToPly(+el.dataset.ply);
});

// eval bar (only where the site doesn't show its own, unless "always")
const bar = document.createElement('div');
bar.id = 'move-review-bar';
Object.assign(bar.style, { position: 'fixed', zIndex: 2147482000, background: '#403d39', borderRadius: '3px', overflow: 'hidden', display: 'none', pointerEvents: 'none' });
bar.innerHTML = '<div class="w" style="position:absolute;left:0;right:0;background:#fff;transition:height .3s"></div><div class="t" style="position:absolute;left:0;right:0;text-align:center;font:700 9px sans-serif;letter-spacing:-.3px"></div>';

function barEval(ctx) {
  const fen = ctx.fen || site.boardFen?.();
  if (!fen) return null;
  const ev = evalFor(fen);
  if (!ev && !fenEvals.has(fen + '#asked')) { fenEvals.set(fen + '#asked', true); analysePosition(fen); }
  return ev;
}

// keep the bar glued to the board every frame (layout switches move the board instantly)
let barBoard = null, barKey = '';
function placeBar(r) {
  const w = Math.max(20, Math.round(r.width / 28));
  const k = [r.left, r.top, r.width, r.height].map(Math.round).join();
  if (k === barKey && bar.style.display === 'block') return;
  barKey = k;
  Object.assign(bar.style, { display: 'block', left: (r.left - w - 6) + 'px', top: r.top + 'px', width: w + 'px', height: r.height + 'px' });
}
(function follow() {
  if (barBoard && bar.style.display === 'block' && barBoard.isConnected) {
    const r = barBoard.getBoundingClientRect();
    if (r.width) placeBar(r);
  }
  requestAnimationFrame(follow);
})();
function renderBar(ctx, board) {
  const want = settings.enabled && board && (settings.evalBar === 'always' || (settings.evalBar === 'auto' && !site.hasNativeBar()));
  if (!want) { bar.style.display = 'none'; return; }
  const r = board.el.getBoundingClientRect();
  if (!r.width) { bar.style.display = 'none'; return; }
  barBoard = board.el;
  placeBar(r);
  const ev = barEval(ctx);
  const pct = ev ? whiteWin(ev.lines[0].score) : 50;
  const white = bar.querySelector('.w'), txt = bar.querySelector('.t');
  white.style.height = pct + '%';
  white.style[board.flipped ? 'top' : 'bottom'] = '0';
  white.style[board.flipped ? 'bottom' : 'top'] = 'auto';
  txt.textContent = ev ? fmtScore(ev).replace('+', '') : '';
  const whiteAhead = pct >= 50;
  const atBottom = whiteAhead !== board.flipped;
  txt.style.color = whiteAhead ? '#403d39' : '#fff';
  txt.style.top = atBottom ? 'auto' : '4px';
  txt.style.bottom = atBottom ? '4px' : 'auto';
}

// icon on the board, on the square the current move landed on
const boardIcon = document.createElement('div');
boardIcon.id = 'move-review-board-icon';
Object.assign(boardIcon.style, { position: 'absolute', zIndex: 50, pointerEvents: 'none', display: 'none', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.35))' });

// ---------- why a move is bad: the engine line that punishes it ----------
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };
function material(chess) {
  const m = { w: [], b: [] };
  for (const row of chess.board()) for (const sq of row) if (sq && sq.type !== 'k') m[sq.color].push(sq.type);
  return m;
}
function lostTypes(before, after) {
  const left = [...after];
  return before.filter(t => { const i = left.indexOf(t); if (i >= 0) { left.splice(i, 1); return false; } return true; });
}
const article = t => (t === 'q' ? 'the queen' : 'a ' + NAME[t]);

// Is `color` the signed-in user's side? Unknown (or someone else's game) counts as not mine,
// so texts about the other side never say "you".
function isMine(color) {
  const me = (site.me?.() || '').toLowerCase();
  if (!me) return false;
  const n = (site.players?.() || {})[color]?.name || '';
  const nl = n.toLowerCase();
  return !!nl && (nl === me || nl.split(/\s+/).pop() === me || nl.split(/\s+/).includes(me));
}
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
// "your knight" -> "the knight" when the move isn't the user's
const neutral = t => t.replace(/\b([Yy])our\b/g, (m, y) => y === 'Y' ? 'The' : 'the').replace(/\b([Yy])ou\b/g, (m, y) => y === 'Y' ? 'They' : 'they');
function listTypes(ts) {
  const c = {}; for (const t of ts) c[t] = (c[t] || 0) + 1;
  const parts = Object.keys(c).sort((a, b) => VAL[b] - VAL[a]).map(t => c[t] > 1 ? `${c[t] === 2 ? 'two' : c[t]} ${NAME[t]}s` : article(t));
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0] || '';
}
// Plays `pv` from `fen` and describes what `me` ends up losing (or winning). The line stops as soon
// as the material is won (plus an immediate recapture), or at mate.
function explainLine(fen, pv, me, base, force) {
  let chess; try { chess = new Chess(fen); } catch { return null; }
  const opp = me === 'w' ? 'b' : 'w';
  // count from the position before the graded move, so a capture it made (Bxn) is part of the
  // trade: Bxn Qxb... is bishop-for-knight, not "you lose a bishop"
  let start; try { start = material(base ? new Chess(base) : chess); } catch { start = material(chess); }
  const steps = [];
  const sum = a => a.reduce((x, t) => x + VAL[t], 0);
  for (let i = 0; i < Math.min(pv.length, 16); i++) {
    let mv; try { mv = chess.move({ from: pv[i].slice(0, 2), to: pv[i].slice(2, 4), promotion: pv[i][4] }); } catch { break; }
    if (!mv) break;
    const m = material(chess);
    const mine = lostTypes(start[me], m[me]), theirs = lostTypes(start[opp], m[opp]);
    // cancel equal trades by value (a bishop for a knight is even)
    for (const t of [...theirs]) { const k = mine.findIndex(x => VAL[x] === VAL[t]); if (k >= 0) { mine.splice(k, 1); theirs.splice(theirs.indexOf(t), 1); } }
    // value-based, so a promotion counts too (a pawn becoming a queen is +8 for that side)
    const net = (sum(start[me]) - sum(m[me])) - (sum(start[opp]) - sum(m[opp]));
    steps.push({ san: mv.san, uci: pv[i], color: mv.color, mine, theirs, net, mate: chess.isCheckmate(), promo: mv.promotion ? mv.color : null });
    if (chess.isCheckmate()) break;
  }
  if (!steps.length) return null;
  // stop at the first material that changes hands for good (an immediate recapture back to even
  // doesn't count), or at mate. sign: +1 = `me` loses material, -1 = `me` wins it (a missed line).
  const sign = force || (steps.some(st => st.net >= 1) && !steps.some(st => st.net <= -1) ? 1
    : steps.some(st => st.net <= -1) && !steps.some(st => st.net >= 1) ? -1
    : (steps.find(st => st.net !== 0)?.net > 0 ? 1 : -1));
  let cut = steps.length - 1;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].mate) { cut = i; break; }
    if (steps[i].net * sign < 1) continue;
    const nx = steps[i + 1];
    if (nx && nx.net * sign < 1) { i++; continue; } // recaptured straight back: just a trade
    cut = nx && nx.net * sign < steps[i].net * sign ? i + 1 : i; // include a partial recapture
    // keep going while the other side keeps grabbing more (e.g. Qxg2 d3 Qxh1+)
    const grabbing = cut === i;
    // only the same piece rampaging on (Qxg2 then Qxh1); a new capture elsewhere is a new story
    while (grabbing && steps[cut + 2] && steps[cut + 2].uci.slice(0, 2) === steps[cut].uci.slice(2, 4)
      && steps[cut + 1].net * sign >= steps[cut].net * sign
      && (steps[cut + 2].net * sign > steps[cut].net * sign || steps[cut + 2].mate)) cut += 2;
    // and finish with the recapture if the last grab gets taken straight back
    if (steps[cut + 1] && !steps[cut].mate && steps[cut + 1].net * sign < steps[cut].net * sign && steps[cut + 1].net * sign >= 1) cut += 1;
    break;
  }
  const end = steps[cut];
  const upto = steps.slice(0, cut + 1);
  return { sans: upto, mine: end.mine, theirs: end.theirs, net: end.net, mate: end.mate,
    promoOpp: upto.some(st => st.promo === opp), promoMe: upto.some(st => st.promo === me) };
}

// ---------- named tactics inside a line: fork, pin, skewer, discovered attack, hanging piece, mate ----------
const DIRS = { b: [[1,1],[1,-1],[-1,1],[-1,-1]], r: [[1,0],[-1,0],[0,1],[0,-1]] };
DIRS.q = [...DIRS.b, ...DIRS.r];
const sqName = (f, r) => String.fromCharCode(97 + f) + (r + 1);
const PNAME = t => (t === 'k' ? 'king' : NAME[t]);
const listNames = ts => { const n = ts.map(PNAME); return n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n.at(-1) : n[0]; };
// A double attack is only a fork if it wins something: the attacker can't simply be taken,
// and it goes on to capture one of the pieces it attacked. `c` is the position after `mv`.
function forkWins(c, mv, targets, rest, att) {
  if (hangingMap(c.fen(), att)[mv.to]) return false;
  const next = rest.find(st => st.color === att && st.uci.slice(0, 2) === mv.to);
  return !!next && targets.some(p => p.type !== 'k' && p.square === next.uci.slice(2, 4));
}
// `victim` is the side the tactic is played against. Returns a sentence or null.
function tacticName(fen, sans, victim) {
  let c; try { c = new Chess(fen); } catch { return null; }
  const att = victim === 'w' ? 'b' : 'w';
  const plies = sans.length;
  for (let i = 0; i < plies; i++) {
    const st = sans[i];
    let before = null; try { before = new Chess(c.fen()); } catch {}
    let mv; try { mv = c.move({ from: st.uci.slice(0, 2), to: st.uci.slice(2, 4), promotion: st.uci[4] }); } catch { return null; }
    if (!mv) return null;
    if (mv.color !== att) { if (mv.captured) return null; continue; } // stop once the victim starts trading
    if (c.isCheckmate()) {
      const n = Math.ceil((i + 1) / 2);
      const backRank = ['r', 'q'].includes(mv.piece) && mv.to[1] === (victim === 'w' ? '1' : '8');
      return backRank ? `${mv.san} is a back-rank mate` : n > 1 ? `it allows mate in ${n}` : `${mv.san} is checkmate`;
    }
    if (mv.captured && i === 0) {
      // the very first reply just takes something that wasn't protected
      const back = c.attackers(mv.to, victim).length;
      if (!back) return `it leaves your ${PNAME(mv.captured)} on ${mv.to} undefended, and ${mv.san} takes it`;
    }
    if (mv.captured) continue;
    // pieces of the victim this move now attacks
    const targets = [];
    for (const row of c.board()) for (const p of row) {
      if (!p || p.color !== victim) continue;
      if (!c.attackers(p.square, att).includes(mv.to)) continue;
      const defended = c.attackers(p.square, victim).length > 0;
      if (p.type === 'k' || (VAL[p.type] >= 3 && (!defended || VAL[p.type] > (VAL[mv.piece] || 0)))) targets.push(p);
    }
    const doubleAttack = targets.length >= 2;
    if (doubleAttack && forkWins(c, mv, targets, sans.slice(i + 1), att)) {
      const named = targets.sort((a, b) => (b.type === 'k' ? 99 : VAL[b.type]) - (a.type === 'k' ? 99 : VAL[a.type])).slice(0, 2).map(p => p.type);
      return `${mv.san} forks your ${listNames(named)}`;
    }
    // pin / skewer along the line of a sliding piece
    if (DIRS[mv.piece] && !doubleAttack) {
      const f0 = mv.to.charCodeAt(0) - 97, r0 = +mv.to[1] - 1;
      for (const [df, dr] of DIRS[mv.piece]) {
        let f = f0 + df, r = r0 + dr, first = null;
        while (f >= 0 && f < 8 && r >= 0 && r < 8) {
          const p = c.get(sqName(f, r));
          if (p) {
            if (p.color !== victim) break;
            if (!first) first = p;
            else {
              const v1 = first.type === 'k' ? 99 : VAL[first.type], v2 = p.type === 'k' ? 99 : VAL[p.type];
              if (v1 > v2 && v2 >= 3) return `${mv.san} skewers your ${PNAME(first.type)} to your ${PNAME(p.type)}`;
              if (v2 > v1 && v2 > (VAL[mv.piece] || 0)) return `${mv.san} pins your ${PNAME(first.type)} to your ${PNAME(p.type)}`;
              break;
            }
          }
          f += df; r += dr;
        }
      }
    }
    // discovered attack: another piece's line opens up when this one moves
    if (before) {
      for (const row of c.board()) for (const p of row) {
        if (!p || p.color !== victim || (p.type !== 'k' && VAL[p.type] < 3)) continue;
        const now = c.attackers(p.square, att).filter(s => s !== mv.to);
        const was = before.attackers(p.square, att);
        const fresh = now.filter(s => !was.includes(s));
        if (fresh.length) return p.type === 'k' ? `${mv.san} is a discovered check` : `${mv.san} uncovers an attack on your ${PNAME(p.type)}`;
      }
    }
    if (mv.promotion) return null;
    if (c.isCheck() && i === 0) continue;
  }
  return null;
}
// ---------- simple, nameable reasons (when no material changes hands) ----------
// Only these get an explanation; a move that's merely "less good" by the engine gets none.
function explainPrinciple(fenBefore, playedUci, bestUci, me) {
  if (!bestUci || !playedUci || bestUci === playedUci) return null;
  let a, b; try { a = new Chess(fenBefore); b = new Chess(fenBefore); } catch { return null; }
  const mv = uci => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  let P, B; try { P = a.move(mv(playedUci)); B = b.move(mv(bestUci)); } catch { return null; }
  if (!P || !B) return null;
  if (P.captured || B.captured) return null; // a capture is about material, not development
  const full = +fenBefore.split(' ')[5] || 1;
  const home = me === 'w' ? '1' : '8', pawnHome = me === 'w' ? '2' : '7';
  const opening = full <= 12;
  const pieces = new Chess(fenBefore).board().flat().filter(Boolean);
  const nonPawn = c => pieces.filter(x => x.color === c && 'nbrq'.includes(x.type)).reduce((t, x) => t + VAL[x.type], 0);
  const endgame = !pieces.some(x => x.type === 'q') || (nonPawn('w') <= 13 && nonPawn('b') <= 13);
  const castles = m => m.flags.includes('k') || m.flags.includes('q');
  const isMinorDev = m => 'nb'.includes(m.piece) && m.from[1] === home;
  const centre = m => m.piece === 'p' && ['d4', 'e4', 'd5', 'e5'].includes(m.to);
  const king = pieces.find(x => x.type === 'k' && x.color === me);
  const best = B.san;
  const why = (text, pill) => ({ text, pill, best: { san: B.san, uci: bestUci, color: me } });

  // castle to safety
  if (castles(B) && !castles(P)) return why(`${best} castles and gets your king to safety.`, 'Castles to safety');
  // moving the king (not castling) while castling was still possible
  if (P.piece === 'k' && !castles(P) && !endgame && /[KQkq]/.test(fenBefore.split(' ')[2].replace(me === 'w' ? /[kq]/g : /[KQ]/g, '')))
    return why(`Moving your king gives up castling. ${best} was better.`, 'Keeps castling rights');
  if (opening) {
    // the queen out early
    if (P.piece === 'q' && B.piece !== 'q' && full <= 10)
      return why(`Bringing the queen out early lets your opponent attack it with tempo. ${best} was better.`, isMinorDev(B) ? 'Develops a piece' : 'Better was ' + best);
    // development
    if (isMinorDev(B) && !isMinorDev(P) && !castles(P)) {
      const extra = P.piece !== 'p' && P.from[1] !== home ? ' instead of moving the same piece twice'
        : P.piece === 'p' && !centre(P) ? ' instead of a pawn move' : '';
      return why(`${best} develops your ${NAME[B.piece]}${extra}.`, `Develops your ${NAME[B.piece]}`);
    }
    // the centre
    if (centre(B) && !centre(P)) return why(`${best} takes the centre.`, 'Takes the centre');
    // knight on the rim
    if (P.piece === 'n' && 'ah'.includes(P.to[0]) && !(B.piece === 'n' && 'ah'.includes(B.to[0])))
      return why(`A knight on the edge controls fewer squares. ${best} was better.`, 'Better was ' + best);
  }
  // pawns in front of your castled king
  if (!endgame && king && king.square[1] === home && P.piece === 'p' && P.from[1] === pawnHome && B.piece !== 'p') {
    const side = 'gh'.includes(king.square[0]) ? 'fgh' : 'abc'.includes(king.square[0]) ? 'abc' : '';
    if (side.includes(P.from[0])) return why(`${P.san} weakens the pawns in front of your king. ${best} was better.`, 'Keeps your king safe');
  }
  // rook to an open file
  if (!opening && B.piece === 'r' && B.from[0] !== B.to[0] && P.piece !== 'r' && !pieces.some(x => x.type === 'p' && x.square[0] === B.to[0]))
    return why(`${best} puts your rook on the open file.`, 'Rook to the open file');
  if (endgame) {
    // passed pawn
    if (B.piece === 'p' && P.piece !== 'p') {
      const f = B.from.charCodeAt(0), r = +B.from[1];
      const ahead = x => me === 'w' ? +x.square[1] > r : +x.square[1] < r;
      const passed = !pieces.some(x => x.type === 'p' && x.color !== me && Math.abs(x.square.charCodeAt(0) - f) <= 1 && ahead(x));
      if (passed) return why(`${best} pushes your passed pawn.`, 'Pushes the passed pawn');
    }
    // king activity
    if (B.piece === 'k' && P.piece !== 'k') {
      const dist = sq => Math.max(Math.abs(sq.charCodeAt(0) - 100.5), Math.abs(+sq[1] - 4.5));
      if (dist(B.to) < dist(B.from)) return why(`${best} brings your king into the game. In endgames the king is a strong piece.`, 'Activates your king');
    }
  }
  return null;
}

// Banner result: "You lose a queen" for the user's own move, "A queen is lost" otherwise.
function lostText(ex, missed, mine) {
  if (missed && ex.promoMe && !ex.theirs.length) return mine ? 'You’d get a new queen' : 'A pawn could queen';
  if (!missed && ex.promoOpp && !ex.mine.length) return mine ? 'Their pawn becomes a queen' : 'A pawn becomes a queen';
  const t = listTypes(missed ? ex.theirs : ex.mine);
  if (missed) return mine ? `You’d win ${t}` : `${cap(t)} could be won`;
  return mine ? `You lose ${t}` : `${cap(t)} ${/^(two|\d)|\band\b/.test(t) ? 'are' : 'is'} lost`;
}


// More named reasons for a blunder whose line has no material in it yet.
// Returns a short headline (from `victim`'s point of view, "you" = victim) or null.
function strategicReason(fenBefore, playedUci, fen, sans, victim) {
  const att = victim === 'w' ? 'b' : 'w';
  const flip = f => { const p = f.split(' '); p[1] = p[1] === 'w' ? 'b' : 'w'; p[3] = '-'; return p.join(' '); };
  const mateIn1 = ch => { for (const m of ch.moves({ verbose: true })) { const t = new Chess(ch.fen()); t.move(m); if (t.isCheckmate()) return m.san; } return null; };
  let c; try { c = new Chess(fen); } catch { return null; }
  // 1. the reply threatens mate (if it were their move again, they'd mate)
  if (sans[0]) {
    try {
      const a = new Chess(fen); a.move({ from: sans[0].uci.slice(0, 2), to: sans[0].uci.slice(2, 4), promotion: sans[0].uci[4] });
      if (!a.isCheck()) { const t = new Chess(flip(a.fen())); const m = mateIn1(t); if (m) return `You walk into a mate threat (${m}).`; }
    } catch {}
  }
  // 2. the move stopped defending one of your pieces, which is now attacked and loose
  try {
    const b = new Chess(fenBefore), from = playedUci.slice(0, 2);
    const d = new Chess(fen); if (sans[0]) d.move({ from: sans[0].uci.slice(0, 2), to: sans[0].uci.slice(2, 4), promotion: sans[0].uci[4] });
    for (const row of d.board()) for (const p of row) {
      if (!p || p.color !== victim || p.type === 'k' || VAL[p.type] < 3 || p.square === playedUci.slice(2, 4)) continue;
      const wasDef = b.attackers(p.square, victim).includes(from);
      if (wasDef && d.attackers(p.square, att).length && !d.attackers(p.square, victim).length)
        return `Your ${NAME[p.type]} on ${p.square} loses its defender.`;
    }
  } catch {}
  // 3. a run of checks: your king gets hunted
  const checks = sans.slice(0, 8).filter(m => m.color === att && /\+|#/.test(m.san)).length;
  if (checks >= 2) return 'Your king comes under attack.';
  // 4. their pawn races up the board
  const deep = att === 'w' ? '7' : '2';
  if (sans.slice(0, 8).some(m => { const t = m.san.replace(/[+#]|=.*/g, ''); return m.color === att && /^[a-h]/.test(t) && t.slice(-1) === deep; }))
    return 'Their pawn gets close to becoming a queen.';
  // 5. one of your pieces ends up trapped: attacked, and every move it has is unsafe
  try {
    const t = new Chess(fen); let ok = true;
    for (const m of sans.slice(0, 4)) { if (!t.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] })) { ok = false; break; } }
    if (ok && t.turn() === victim) for (const row of t.board()) for (const p of row) {
      if (!p || p.color !== victim || p.type === 'k' || VAL[p.type] < 3) continue;
      if (!t.attackers(p.square, att).length) continue;
      const moves = t.moves({ square: p.square, verbose: true });
      if (moves.length && moves.every(m => { const u = new Chess(t.fen()); u.move(m); return u.attackers(m.to, att).length && !(m.captured && VAL[m.captured] >= VAL[p.type]); }))
        return `Your ${NAME[p.type]} gets trapped.`;
    }
  } catch {}
  return null;
}
// Headline for a move that lets the other side force checkmate, whoever played it.
const ALLOWS_MATE = n => `This allows mate in ${n}.`;
// Moves until `color` gets mated by force in `fen` (0 if there's no forced mate).
function allowedMate(fen, color) {
  const m = evalFor(fen)?.lines?.[0]?.score?.mate || 0;
  return (color === 'w' ? m < 0 : m > 0) ? Math.abs(m) : 0;
}
// Short headline: "You get forked: you lose a rook." / "Fork: a rook is lost."
const TACTIC_KIND = t => !t ? null : /back-rank/.test(t) ? 'backrank' : /forks/.test(t) ? 'fork' : /pins/.test(t) ? 'pin'
  : /skewers/.test(t) ? 'skewer' : /discovered|uncovers/.test(t) ? 'disc' : null;
function shortHead(ex, missed, mine, kind) {
  const L = mine
    ? { fork: 'You get forked', pin: 'You get pinned', skewer: 'You get skewered', disc: 'Discovered attack', backrank: 'Back-rank mate' }
    : { fork: 'Fork', pin: 'Pin', skewer: 'Skewer', disc: 'Discovered attack', backrank: 'Back-rank mate' };
  const ML = mine
    ? { fork: 'You missed a fork', pin: 'You missed a pin', skewer: 'You missed a skewer', disc: 'You missed a discovered attack', backrank: 'You missed a back-rank mate' }
    : { fork: 'Missed fork', pin: 'Missed pin', skewer: 'Missed skewer', disc: 'Missed discovered attack', backrank: 'Missed back-rank mate' };
  let res;
  if (ex.mate) res = missed ? (mine ? 'you missed checkmate' : 'checkmate was missed') : (mine ? 'you get checkmated' : 'checkmate');
  else res = lostText(ex, missed, mine);
  if (kind === 'backrank') return (missed ? ML : L).backrank + '.';
  const lab = kind && (missed ? ML : L)[kind];
  return lab ? `${lab}: ${res.charAt(0).toLowerCase() + res.slice(1)}.` : cap(res) + '.';
}
const setHead = (html, head) => html.replace(/<div class="wt">[\s\S]*?<\/div>/, `<div class="wt">${escapeHtml(head)}</div>`);
function explainHtml(ex, kind, swing, mine) {
  if (!ex || !ex.sans.length) return '';
  let what = '';
  if (kind === 'missed') {
    if (ex.mate) what = 'gives checkmate';
    else if (ex.promoMe && !ex.theirs.length) what = mine ? 'gets your pawn to the end: a new queen' : 'gets a pawn to the end: a new queen';
    else if (ex.net < 0) what = `wins ${listTypes(ex.theirs)}${ex.mine.length ? ' for ' + listTypes(ex.mine) : ''}`;
  } else if (ex.mate) what = mine ? 'you get checkmated' : 'it’s checkmate';
  else if (ex.promoOpp && !ex.mine.length) what = mine ? 'their pawn can’t be stopped and becomes a queen' : 'the other pawn can’t be stopped and becomes a queen';
  else if (ex.net >= 1) {
    const t = listTypes(ex.mine), back = ex.theirs.length ? ' for ' + listTypes(ex.theirs) : '';
    const plural = /^(two|\d)|\band\b/.test(t);
    what = mine ? `you lose ${t}${back}` : `${t} ${plural ? 'are' : 'is'} lost${back}`;
  }
  const chips = ex.sans.map((m, i) => `<span class="lm ${m.color}" data-i="${i}">${escapeHtml(m.san)}</span>`).join('');
  const head = kind === 'missed' ? (what ? `This line ${what}:` : 'The best line:') : (what ? `After this, ${what}:` : `Their best reply${swing ? ` (eval ${swing})` : ''}:`);
  return `<div class="why"><div class="wt">${head}</div><div class="lms">${chips}<span class="lshow" title="Play the line on the board">▶ Show</span></div></div>`;
}

function squareBox(sq, board, size) {
  const file = sq.charCodeAt(0) - 97, rank = +sq[1] - 1;
  return { col: board.flipped ? 7 - file : file, row: board.flipped ? rank : 7 - rank, size };
}

const positioned = new WeakSet();
function ensureIn(el, container) {
  if (el.parentElement !== container) container.appendChild(el);
  if (!positioned.has(container)) {
    positioned.add(container);
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  }
}

function renderBoardIcon(ctx, board) {
  const r = ctx.result;
  if (!settings.enabled || !settings.boardIcons || !board || !r) { boardIcon.style.display = 'none'; return; }
  const container = board.overlayParent;
  ensureIn(boardIcon, container);
  const { col, row, size } = squareBox(r.to, board, container.clientWidth / 8);
  const d = Math.round(size * 0.44);
  Object.assign(boardIcon.style, { display: 'block', width: d + 'px', height: d + 'px',
    left: (col * size + size - d * 0.72) + 'px', top: (row * size - d * 0.28) + 'px' });
  const key = r.cls + '|' + d;
  if (boardIcon.dataset.key !== key) { boardIcon.dataset.key = key; boardIcon.innerHTML = iconSvg(r.cls, d); }
  // when there's a line that shows why, clicking the icon plays it
  const why = !!lineData && lineData.at === ctx.fen;
  boardIcon.style.pointerEvents = why ? 'auto' : 'none';
  boardIcon.style.cursor = why ? 'pointer' : '';
  boardIcon.title = why ? 'See why' : '';
}
for (const t of ['pointerdown', 'mousedown', 'touchstart', 'mouseup', 'pointerup']) boardIcon.addEventListener(t, e => { e.stopPropagation(); e.preventDefault(); });
// clicking the moved piece itself (not just its icon) also plays the line; a drag still moves it
let downAt = null;
document.addEventListener('pointerdown', e => {
  downAt = null;
  if (!lineData || replay || !e.isPrimary || e.button !== 0 || e.target === boardIcon || boardIcon.contains(e.target)) return;
  const board = site.board(); if (!board) return;
  const r = board.overlayParent.getBoundingClientRect();
  const col = Math.floor((e.clientX - r.left) / (r.width / 8)), row = Math.floor((e.clientY - r.top) / (r.height / 8));
  if (col < 0 || col > 7 || row < 0 || row > 7) return;
  const sq = board.flipped ? String.fromCharCode(104 - col) + (row + 1) : String.fromCharCode(97 + col) + (8 - row);
  if (sq === lineData.to && lastShownFen === lineData.at) downAt = { x: e.clientX, y: e.clientY };
}, true);
document.addEventListener('pointerup', e => {
  if (!downAt) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  downAt = null;
  if (moved < 6 && lineData && !replay) setTimeout(startReplay, 0);
}, true);
boardIcon.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); if (replay) stopReplay(); else startReplay(); });

// best-move arrow (chess.com only: lichess draws its own)
const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
arrow.id = 'move-review-arrow';
arrow.setAttribute('viewBox', '0 0 8 8');
Object.assign(arrow.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 40, display: 'none' });

function arrowShape(uci, board, color, opacity, label) {
  const a = squareBox(uci.slice(0, 2), board, 1), b = squareBox(uci.slice(2, 4), board, 1);
  const x1 = a.col + .5, y1 = a.row + .5, x2 = b.col + .5, y2 = b.row + .5;
  const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const head = .42, hw = .26, w = .15;
  const ex = x2 - ux * head, ey = y2 - uy * head;   // where the head starts
  const px = -uy, py = ux;
  const sx = x1 + ux * .18, sy = y1 + uy * .18;
  const pts = [
    [sx + px * w / 2, sy + py * w / 2], [ex + px * w / 2, ey + py * w / 2], [ex + px * hw, ey + py * hw], [x2 - ux * .05, y2 - uy * .05],
    [ex - px * hw, ey - py * hw], [ex - px * w / 2, ey - py * w / 2], [sx - px * w / 2, sy - py * w / 2],
  ].map(p => p.map(v => v.toFixed(3)).join(',')).join(' ');
  let svg = `<polygon points="${pts}" fill="${color}" opacity="${opacity}" stroke-linejoin="round"/>`;
  if (label) svg += `<circle cx="${(x1 + ux * .18).toFixed(3)}" cy="${(y1 + uy * .18).toFixed(3)}" r=".2" fill="${color}"/>`
    + `<text x="${(x1 + ux * .18).toFixed(3)}" y="${(y1 + uy * .18 + .085).toFixed(3)}" font-size=".24" font-weight="700" font-family="sans-serif" text-anchor="middle" fill="#fff">${label}</text>`;
  return svg;
}

function renderArrow(ctx, board) {
  // the engine's best move in the position on the board: what to play next
  const best = ctx.fen ? evalFor(ctx.fen)?.lines?.[0]?.pv?.[0] : null;
  const show = settings.enabled && settings.bestArrow && board && best && /^[a-h][1-8][a-h][1-8]/.test(best);
  if (!show) { arrow.style.display = 'none'; return; }
  ensureIn(arrow, board.overlayParent);
  arrow.style.display = 'block';
  const key = best + '|' + board.flipped;
  if (arrow.dataset.key === key) return;
  arrow.dataset.key = key;
  arrow.innerHTML = arrowShape(best, board, '#15781b', .62);
}

// small badges next to moves in the site's own move list
function renderBadges() {
  const els = site.moveElements();
  els.forEach((el, i) => {
    const r = game.results[i];
    let b = el.querySelector(':scope > .mr-badge');
    if (!settings.enabled || !settings.listBadges || !r || game.moves[i]?.san !== r.san) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('span');
      b.className = 'mr-badge';
      Object.assign(b.style, { display: 'inline-block', width: '16px', height: '16px', marginLeft: '5px', verticalAlign: 'middle', lineHeight: 0, flex: 'none' });
      el.appendChild(b);
    }
    if (b.dataset.cls !== r.cls) { b.dataset.cls = r.cls; b.innerHTML = iconSvg(r.cls, 16); b.title = CLASSES[r.cls].label; }
  });
}

function makeBadge(el) {
  let b = el.querySelector(':scope > .mr-badge');
  if (!b) {
    b = document.createElement('span');
    b.className = 'mr-badge';
    Object.assign(b.style, { display: 'inline-block', width: '16px', height: '16px', marginLeft: '5px', verticalAlign: 'middle', lineHeight: 0, flex: 'none' });
    el.appendChild(b);
  }
  return b;
}

// badge on the side-line move you're looking at (stays there once graded)
function renderSideBadge(ctx) {
  if (ctx.kind !== 'side' || !ctx.result || !settings.listBadges) return;
  const el = site.selectedElement?.();
  if (!el) return;
  const b = makeBadge(el), r = ctx.result;
  if (b.dataset.cls !== r.cls) { b.dataset.cls = r.cls; b.innerHTML = iconSvg(r.cls, 16); b.title = CLASSES[r.cls].label; }
}

function render() {
  if (!settings.enabled) {
    host.style.display = 'none'; bar.style.display = 'none'; boardIcon.style.display = 'none'; arrow.style.display = 'none'; renderBadges();
    return;
  }
  classifyAll();
  host.style.display = settings.panel && (panel.classList.contains('docked') || !settings.dock || !site.dockTarget) ? '' : 'none';
  const curPly = site.currentPly(game.moves.length);
  const board = site.board();
  const ctx = currentContext(curPly);
  renderPanel(curPly, ctx);
  renderBar(ctx, board);
  renderBoardIcon(ctx, board);
  // Only draw the best-move arrow when the board really shows the graded position: right after a
  // move the site can update the board and the move list a moment apart.
  const placed = settings.bestArrow ? site.boardPlacement?.() : null;
  const synced = !placed || !ctx.fen || ctx.fen.split(' ')[0] === placed;
  renderArrow(synced ? ctx : { fen: null }, board);
  if (!panel.classList.contains('docked')) renderBadges();
  renderSideBadge(ctx);
  if (ctx.fen) lastShownFen = ctx.fen;
  // a side-line move we couldn't trace yet (board still animating): look again next frame
  mustRetry = (ctx.kind === 'side' && !ctx.entry) || !synced;
}

// ---------- main loop ----------
function active() { return site.isAnalysisPage(); }

let lastSig = '';
let mustRetry = false;
let fallbackTimer = null;
function shutdown() {
  if (dead) return; dead = true;
  observer.disconnect();
  clearInterval(fallbackTimer);
  host.remove(); bar.remove(); boardIcon.remove(); arrow.remove();
  document.querySelectorAll('.mr-badge').forEach(b => b.remove());
}
// The panel floats in a corner, or (chess.com finished games) sits in place of chess.com's
// Game Review box when "In sidebar" is chosen.
let hiddenReviewBox = null;
function placeHost(measure) {
  if (!active()) { host.remove(); return; } // nothing of ours on pages without a review
  const target = settings.enabled && settings.panel && settings.dock ? site.dockTarget?.() : null;
  if (hiddenReviewBox && hiddenReviewBox !== target) { hiddenReviewBox.style.removeProperty('display'); hiddenReviewBox = null; }
  if (target) {
    const moved = host.nextElementSibling !== target;
    if (moved) target.before(host);
    if (hiddenReviewBox !== target) target.style.setProperty('display', 'none', 'important');
    hiddenReviewBox = target;
    panel.classList.add('docked');
    if (moved || measure) sizeDocked();
  } else {
    if (host.parentElement !== document.documentElement) { document.documentElement.appendChild(host); host.style.height = ''; host.style.flex = ''; }
    panel.classList.remove('docked');
    // On sites where the review lives in the sidebar, never pop up a floating box instead.
    if (settings.dock && site.dockTarget) host.style.display = 'none';
  }
}
// Fill the space the site's move list used: whatever the column has left over.
function sizeDocked() {
  const parent = host.parentElement;
  if (!parent) return;
  // chess.com focus mode / lichess game page: CSS sizes it (fills the space above the site's buttons, scrolls inside)
  if (parent.matches('.focus-mode-sidebar-middle') || parent.closest('main.round')) {
    Object.assign(host.style, { display: 'block', maxWidth: '100%', overflow: 'hidden', flex: '1 1 0', minHeight: '0', height: 'auto' });
    return;
  }
  let used = 0;
  for (const el of parent.children) if (el !== host && el.offsetParent !== null) used += el.offsetHeight;
  const avail = parent.clientHeight - used;
  host.style.display = 'block';
  host.style.maxWidth = '100%';
  host.style.overflow = 'hidden';
  host.style.flex = '1 1 auto';
  host.style.minHeight = '0';
  let h = avail > 160 ? avail : 420;
  // when the page itself can't scroll (chess.com side layout), the panel must end inside the window
  // and scroll within itself
  if (getComputedStyle(document.documentElement).overflowY === 'hidden') {
    const top = host.getBoundingClientRect().top;
    h = Math.max(200, Math.min(h, innerHeight - top - 10));
    host.style.flex = '0 0 auto'; // don't let the column stretch it back past the window
  } else host.style.flex = '1 1 auto';
  host.style.height = h + 'px';
}
function tick(force) {
  if (dead) return;
  if (!alive()) { shutdown(); return; }
  if (settings.enabled && settings.autoAnalysis) site.autoAnalysis?.();
  // our review replaces chess.com's Game Review button (kept when our panel is off)
  document.documentElement.classList.toggle('mr-review-on', !!(settings.enabled && settings.panel && site.showsOpening && active()));
  if (!active()) {
    lastSig = '';
    host.remove(); bar.remove(); boardIcon.remove(); arrow.remove();
    if (hiddenReviewBox) { hiddenReviewBox.style.removeProperty('display'); hiddenReviewBox = null; }
    return;
  }
  placeHost();
  if (!bar.isConnected) document.documentElement.appendChild(bar);
  if (settings.enabled && settings.evalBar !== 'off') site.ensureNativeEval?.();
  // Sites change their DOM constantly (clocks, their own eval bar…). Only do real work when the
  // move list, the selected move or the board orientation changed.
  const sig = site.signature();
  if (!force && !mustRetry && sig === lastSig) return;
  lastSig = sig;
  syncGame();
  render();
}

// React the instant the site changes the board or the selected move (same frame), instead of waiting for a timer.
const ours = n => {
  const el = n.nodeType === 1 ? n : n.parentElement;
  return !!el && (el === boardIcon || el === arrow || el.closest?.('#move-review-board-icon, #move-review-arrow, .mr-badge'));
};
// Runs right after the site changes the page, before it's painted. tick() bails out cheaply
// unless the moves, the selected move or the board orientation changed.
const observer = new MutationObserver(records => {
  if (records.every(r => ours(r.target) || [...r.addedNodes, ...r.removedNodes].every(ours) && r.type === 'childList')) return;
  tick();
});

// chess.com focus mode: the review takes the top of its sidebar, New game / Rematch stay below it
const focusDockStyle = document.createElement('style');
focusDockStyle.textContent = `
.focus-mode-sidebar-component:has(#mr-focus-slot) { display: flex !important; flex-direction: column !important; }
.focus-mode-sidebar-middle:has(> #mr-focus-slot) { display: flex !important; flex-direction: column !important; justify-content: flex-start !important;
  flex: 1 1 0 !important; min-height: 0 !important; height: auto !important; overflow: hidden !important; padding-top: 0 !important; padding-bottom: 12px; gap: 12px; box-sizing: border-box; }
.focus-mode-sidebar-middle:has(> #mr-focus-slot) > .new-game-buttons-component { position: static !important; flex: 0 0 auto !important; margin: 0 !important; }
.focus-mode-sidebar-component:has(#mr-focus-slot) .focus-mode-sidebar-bottom { flex: 0 0 auto !important; height: auto !important; }
.focus-mode-sidebar-component:has(#mr-focus-slot) .quick-analysis-component { display: none !important; }
.focus-mode-sidebar-middle > #move-review-host { background: #262421 !important; border-radius: 8px !important; }
main.round:has(#move-review-host) .round__app { grid-template-areas: "board moves" "board controls" !important; grid-template-rows: minmax(0, 1fr) auto !important; }
main.round:has(#move-review-host) .round__app > .rclock, main.round:has(#move-review-host) .round__app > .material, main.round:has(#move-review-host) .round__app > .ruser,
main.round:has(#move-review-host) .round__app > .round__app__table, main.round:has(#move-review-host) .round__app > [class^="expiration"], main.round:has(#move-review-host) .round__app > .voice-bar { display: none !important; }
main.round :has(> #move-review-host) { display: flex !important; flex-direction: column !important; min-height: 0 !important; height: 100% !important; }
main.round :has(> #move-review-host) > :not(#move-review-host) { flex: 0 0 auto !important; }
main.round #move-review-host { background: #262421 !important; border-radius: 8px !important; margin-top: 6px; }
main.round:has(#move-review-host) .rcontrols { padding: 0 !important; }
main.round:has(#move-review-host) .rcontrols .follow-up { display: flex !important; flex-direction: column !important; gap: 10px !important; padding: 12px 0 2px !important; background: none !important; }
main.round:has(#move-review-host) .rcontrols .fbt { all: unset; box-sizing: border-box; display: block; width: 100%; text-align: center; padding: 14px 0; border-radius: 6px;
  background: #3c3a38; color: #fff; font: 700 15px -apple-system, system-ui, "Segoe UI", Roboto, sans-serif; box-shadow: 0 3px 0 #2a2826; cursor: pointer; text-transform: none; letter-spacing: 0; }
main.round:has(#move-review-host) .rcontrols .fbt:hover { background: #4a4846; }
main.round:has(#move-review-host) .rcontrols .fbt.rematch:not([disabled]) { background: #81b64c; box-shadow: 0 3px 0 #45753c; }
main.round:has(#move-review-host) .rcontrols .fbt.rematch:not([disabled]):hover { background: #95c45f; }
main.round:has(#move-review-host) .rcontrols .fbt[disabled] { opacity: .45; cursor: default; }
main.round:has(#move-review-host) .rcontrols .fbt[disabled]:hover { background: #3c3a38; }
html.mr-review-on .game-review-buttons-component, html.mr-review-on .game-review-emphasis-component { display: none !important; }`;
(document.head || document.documentElement).appendChild(focusDockStyle);
// focus-mode game data from the page world (see sites.js ccFocusGame)
new MutationObserver(() => tick()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mr-game'] });

chrome.storage.sync.get(DEFAULTS).then(s => {
  settings = { ...DEFAULTS, ...s, bookMoves: true }; // book moves and opening names are always on
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'], characterData: true });
  let beats = 0; // light check every second, a full refresh every 5 s (ratings, docking, eval bar alignment)
  fallbackTimer = setInterval(() => { beats++; tick(beats % 5 === 0); if (beats % 5 === 0) placeHost(true); }, 1000);
  tick(true);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (dead) return;
  if (area !== 'sync') return;
  const depthChanged = changes.depth && changes.depth.newValue !== settings.depth;
  for (const k in changes) settings[k] = changes[k].newValue;
  settings.bookMoves = true;
  if (depthChanged || changes.enabled || changes.bookMoves) {
    cancelEngine(channel); channel++;
    game.evals = []; game.book = []; game.results = []; game.fens = []; game.key = ''; game.dirty = true; lastPanelKey = '';
  }
  tick(true);
});
addEventListener('resize', () => { if (panel.classList.contains('docked')) { host.style.height = '0px'; placeHost(true); } render(); });
addEventListener('scroll', () => render(), { passive: true });
