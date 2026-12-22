// Hosts a pool of Stockfish workers (positions are analysed in parallel) and the opening book.
// Half the cores (max 4): fast, while leaving the browser and the site room to stay smooth.
const POOL = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
const HASH_MB = 16;

function parseInfo(line) {
  const t = line.split(' ');
  if (!t.includes('pv') || !t.includes('score')) return null;
  const get = k => { const i = t.indexOf(k); return i >= 0 ? t[i + 1] : null; };
  const si = t.indexOf('score');
  const score = t[si + 1] === 'mate' ? { mate: +t[si + 2] } : { cp: +t[si + 2] };
  return { depth: +get('depth'), multipv: +(get('multipv') || 1), score, pv: t.slice(t.indexOf('pv') + 1) };
}

class Engine {
  constructor() {
    this.w = new Worker('engine/stockfish-19-lite-single.js');
    this.listener = null;
    this.job = null;
    this.w.onmessage = e => this.listener && this.listener(String(e.data));
    this.ready = this.init();
  }
  send(c) { this.w.postMessage(c); }
  waitFor(pred) { return new Promise(r => { this.listener = l => { if (pred(l)) { this.listener = null; r(l); } }; }); }
  async init() {
    let p = this.waitFor(l => l === 'uciok'); this.send('uci'); await p;
    this.send(`setoption name Hash value ${HASH_MB}`);
    p = this.waitFor(l => l === 'readyok'); this.send('isready'); await p;
  }
  async run(job) {
    await this.ready;
    this.job = job;
    const lines = [];
    this.send('setoption name MultiPV value ' + (job.multipv || 1));
    this.send('position fen ' + job.fen);
    await new Promise(resolve => {
      this.listener = line => {
        if (line.startsWith('info ')) { const i = parseInfo(line); if (i) lines[i.multipv - 1] = i; }
        else if (line.startsWith('bestmove')) { this.listener = null; resolve(); }
      };
      this.send(`go depth ${job.depth || 16} movetime ${job.movetime || 5000}`);
    });
    this.job = null;
    return { lines: lines.filter(Boolean).map(l => ({ score: l.score, pv: l.pv.slice(0, 8), depth: l.depth })) };
  }
  stop() { this.send('stop'); }
}

const engines = Array.from({ length: POOL }, () => new Engine());
const queue = [];
const cache = new Map(); // fen|depth|multipv -> result (kept while the browser is open)

function cacheKey(j) { return `${j.fen}|${j.depth}|${j.multipv || 1}`; }

function pump() {
  for (const e of engines) {
    while (!e.busy && queue.length) {
      const job = queue.shift();
      const hit = cache.get(cacheKey(job));
      if (hit) { job.respond(hit); continue; }
      e.busy = true;
      e.run(job).then(res => {
        if (job.cancelled) job.respond({ cancelled: true });
        else {
          cache.set(cacheKey(job), res);
          if (cache.size > 20000) cache.delete(cache.keys().next().value);
          job.respond(res);
        }
      }, err => job.respond({ error: String(err) })).finally(() => { e.busy = false; pump(); });
    }
  }
}

// ---- opening book (lichess chess-openings data set) ----
let book = null;
const bookReady = fetch('book.json').then(r => r.json()).then(b => { book = b; });
const epd = fen => fen.split(' ').slice(0, 4).join(' ');

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  const match = j => j.owner === msg.owner && (!msg.channel || j.channel === msg.channel);
  if (msg.type === 'cancel') {
    for (let i = queue.length - 1; i >= 0; i--) if (match(queue[i])) { queue[i].respond({ cancelled: true }); queue.splice(i, 1); }
    for (const e of engines) if (e.job && match(e.job)) { e.job.cancelled = true; e.stop(); }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'eval') {
    const hit = cache.get(cacheKey(msg));
    if (hit) { sendResponse(hit); return false; }
    const job = { ...msg, respond: sendResponse };
    if (msg.priority) queue.unshift(job); else queue.push(job);
    pump();
    return true;
  }
  if (msg.type === 'book') {
    bookReady.then(() => {
      sendResponse({ names: msg.fens.map(f => { const v = book.pos[epd(f)]; return v === undefined ? null : (v >= 0 ? book.names[v] : ''); }) });
    }, err => sendResponse({ error: String(err) }));
    return true;
  }
  return false;
});
