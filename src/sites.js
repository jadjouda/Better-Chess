// Site adapters: how to read the move list, the current move and the board on each site.
// Both only activate on analysis boards / finished-game analysis, never during a live game.

const visible = el => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

// Signed-in lichess user's rating (the time control they've played most), fetched once.
let acct = { started: false, rating: null };
function accountRating() {
  if (!acct.started) {
    acct.started = true;
    const user = document.body?.dataset.user;
    if (user) fetch('/api/user/' + encodeURIComponent(user)).then(r => r.ok ? r.json() : null).then(j => {
      const perfs = ['bullet', 'blitz', 'rapid', 'classical'].map(k => j?.perfs?.[k]).filter(p => p && p.games > 0);
      perfs.sort((a, b) => b.games - a.games);
      acct.rating = perfs[0]?.rating || null;
    }).catch(() => {});
  }
  return acct.rating;
}

// chess.com serves the same game page as /game/ID, /game/live/ID and /live/game/ID
const CC_GAME = /^\/(live\/)?game\//;

let rematchTries = 0, rematchBusy = false;
function pressRematch(id) {
  if (rematchBusy) return;
  const btn = document.querySelector('main.round button.fbt.rematch');
  const done = () => { try { sessionStorage.removeItem('mr-rematch'); } catch {} };
  if (btn?.classList.contains('me') || document.querySelector(`main.round .follow-up a[href^="/game/"]:not([href*="${id}"])`)) { done(); return; } // offer sent / new game ready
  if (!btn || btn.disabled || document.readyState !== 'complete' || performance.now() < 1500) return; // try again next tick
  if (rematchTries >= 4) { done(); return; }
  rematchTries++; rematchBusy = true;
  btn.click();
  setTimeout(() => { rematchBusy = false; }, 1500); // then check it took (lichess marks the button .me)
}

// lichess's game page after the game: its move list uses scrambled tag names that change between
// releases, so find it by the result line it ends with (div.result-wrap) and read its children.
function liRoundMoves() {
  const res = document.querySelector('main.round .result-wrap');
  const box = res?.parentElement;
  if (!box) return null;
  const moves = [...box.children].filter(c => c !== res && !/^\d+$/.test(c.textContent.trim()) && c.textContent.replace('½?', '').trim() && c.textContent.trim() !== '…');
  return { box, moves };
}
const liSan = el => el.textContent.replace('½?', '').trim();

export const lichess = {
  drawArrows: true,
  signature() {
    const rm = liRoundMoves();
    if (rm) {
      const act = rm.moves.find(m => m.className);
      return `round|${rm.moves.length}|${rm.moves.indexOf(act)}|${document.querySelector('.cg-wrap')?.className}|${location.pathname}`;
    }
    const t = document.querySelector('.tview2');
    const ms = t ? t.querySelectorAll(':scope > move:not(.empty)') : [];
    const act = t?.querySelector('move.active');
    const wrap = document.querySelector('.cg-wrap');
    return `${ms.length}|${ms[ms.length - 1]?.textContent}|${act?.getAttribute('p')}|${act?.textContent}|${wrap?.className}|${location.pathname}`;
  },
  isAnalysisPage() {
    // Only your game page once the game is over (the result is shown). lichess's own analysis
    // board stays exactly as lichess makes it.
    return !!liRoundMoves() && !document.querySelector('main.analyse, .round__app .rclock-running');
  },
  mainline() {
    const rm = liRoundMoves();
    if (rm) return rm.moves;
    const t = document.querySelector('.tview2');
    return t ? [...t.querySelectorAll(':scope > move:not(.empty)')] : [];
  },
  readSans() {
    if (liRoundMoves()) return this.mainline().map(liSan).filter(Boolean);
    return this.mainline().map(m => (m.querySelector('san')?.textContent || '').trim()).filter(Boolean);
  },
  startFen() {
    const m = location.pathname.match(/^\/analysis\/(?:[a-zA-Z0-9]+\/)?([^/]*\/[^/]*\/.*)$/);
    if (!m) return null;
    const fen = decodeURIComponent(m[1]).replace(/_/g, ' ').trim();
    return /^[pnbrqkPNBRQK1-8/]+ [wb]/.test(fen) ? fen + defaultsFor(fen) : null;
  },
  currentPly() {
    const rm = liRoundMoves();
    if (rm) { const i = rm.moves.findIndex(m => m.className); return i >= 0 ? i + 1 : 0; } // only the current move has a class
    const act = document.querySelector('.tview2 move.active');
    if (!act) return 0;
    const ml = this.mainline();
    const i = ml.indexOf(act);
    return i >= 0 ? i + 1 : null;
  },
  moveElements() { return this.mainline(); },
  goToPly(ply) {
    const el = this.mainline()[ply - 1];
    if (el) el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  },
  // a piece that looks like the site's own (same classes, so the same piece set), for replaying lines
  ghostPiece(color, type) {
    const ROLE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    const el = document.createElement('piece');
    el.className = `${color === 'w' ? 'white' : 'black'} ${ROLE[type]}`;
    return el;
  },
  hidePiecesCss: 'cg-board piece { visibility: hidden !important; }',
  board() {
    const wrap = document.querySelector('.main-board .cg-wrap') || document.querySelector('.cg-wrap');
    const container = wrap?.querySelector('cg-container');
    if (!container) return null;
    return { el: container, overlayParent: container, flipped: wrap.classList.contains('orientation-black') };
  },
  hasNativeBar() { return visible(document.querySelector('.eval-gauge')); },
  boardFen() { return null; },
  players() {
    const out = {};
    if (document.querySelector('main.round')) {
      // game page: player blocks above and below the clocks; the bottom one is the board's orientation
      const bottomWhite = !document.querySelector('.cg-wrap.orientation-black');
      for (const pos of ['top', 'bottom']) {
        const el = document.querySelector('main.round .ruser-' + pos);
        if (!el) continue;
        const name = (el.querySelector('a.user-link, a[href^="/@/"]')?.textContent || el.querySelector('name')?.textContent || '').replace(/\s+/g, ' ').trim();
        const rt = (el.querySelector('rating')?.textContent || '').match(/\d{3,4}/);
        const c = (pos === 'bottom') === bottomWhite ? 'w' : 'b';
        out[c] = { name: name || null, avatar: null, rating: rt ? +rt[0] : null };
      }
      return out;
    }
    document.querySelectorAll('.game__meta__players .player').forEach(p => {
      const c = p.classList.contains('white') ? 'w' : p.classList.contains('black') ? 'b' : null;
      if (!c) return;
      const t = p.textContent.replace(/\s+/g, ' ');
      // "GM Name (1500?) +8" on lichess games; "Name 1500" on imported games
      const m = t.match(/\((\d{3,4})\??\)/) || t.match(/\s(\d{3,4})\??\s*$/);
      const link = p.querySelector('a.user-link, a[href^="/@/"]');
      const name = (link ? link.textContent : t).replace(/\(.*$/, '').replace(/\s\d{3,4}\??\s*$/, '').replace(/\s+/g, ' ').trim();
      out[c] = { name: name || null, avatar: null, rating: m ? +m[1] : null };
    });
    return out;
  },
  me() { return document.body?.dataset.user || null; },
  // After your own game: Rematch (back to the game page, which has lichess's Rematch button) and
  // New game (a seek with the same time control).
  gameActions() {
    const m = location.pathname.match(/^(?:\/game)?\/(\w{8})(?:\/|$)/);
    if (!m || !document.querySelector('main.analyse')) return null;
    let round = null;
    try { round = sessionStorage.getItem('mr-round-' + m[1]); } catch {}
    const me = this.me(), p = this.players();
    const mine = round || (me && [p.w?.name, p.b?.name].some(n => (n || '').toLowerCase().split(' ').pop() === me.toLowerCase()));
    if (!mine) return null;
    const tc = (document.querySelector('.game__meta .setup, .game__meta')?.textContent || '').match(/(\d+)\+(\d+)/);
    return { id: m[1], round, tc: tc ? `${tc[1]}+${tc[2]}` : null };
  },
  rematch(a) { try { sessionStorage.setItem('mr-rematch', a.id); } catch {} location.assign(a.round); },
  newGame(a) { location.assign(a.tc ? '/#pool/' + a.tc : '/'); },
  // Docked panel replaces lichess's move list on the analysis page.
  dockTarget() { return liRoundMoves()?.box || null; },
  // When a game you played ends, lichess stays on the game page; jump to its analysis once.
  autoAnalysis() {
    return; // the review now shows on the game page itself, above lichess's own buttons
    // eslint-disable-next-line no-unreachable
    if (!document.querySelector('main.round')) return;
    // back here from the review's Rematch button: offer the rematch with lichess's own button, once
    // the page (and its connection to lichess) is ready, and check that the offer went out
    let want = null; try { want = sessionStorage.getItem('mr-rematch'); } catch {}
    if (want && location.pathname.includes(want)) { pressRematch(want); return; }
    if (document.querySelector('main.round .follow-up a.glowing[href^="/tournament"], main.round .follow-up a.glowing[href^="/swiss"]')) return;
    const RE = /^(?:\/game)?\/(\w{8})\/(?:white|black)(?:\/analysis)?(?:#\d+)?$/;
    const links = [...document.querySelectorAll('main.round a.fbt[href]')].filter(x => RE.test(x.getAttribute('href')));
    const a = links.find(x => x.classList.contains('analysis')) || links[0];
    if (!a) return;
    const id = a.getAttribute('href').match(RE)[1];
    try {
      if (sessionStorage.getItem('mr-auto-' + id)) return;
      sessionStorage.setItem('mr-auto-' + id, '1');
      sessionStorage.setItem('mr-round-' + id, location.pathname);
    } catch { return; }
    a.click();
  },
  playerRatings() {
    const p = this.players();
    const out = { w: p.w?.rating || null, b: p.b?.rating || null };
    // The plain analysis board shows no players: anchor to the signed-in user's own rating.
    if (!out.w && !out.b) {
      const mine = accountRating();
      if (mine) { out.w = mine; out.b = mine; }
    }
    return out;
  },
  selectedElement() { const rm = liRoundMoves(); return rm ? rm.moves.find(m => m.className) || null : document.querySelector('.tview2 move.active'); },
  selectedSan() { const el = this.selectedElement(); if (!el) return null; return liRoundMoves() ? liSan(el) || null : (el.querySelector('san')?.textContent || '').trim() || null; },
  // piece placement (first FEN field) read from the board's pieces
  boardPlacement() {
    const wrap = document.querySelector('.main-board .cg-wrap') || document.querySelector('.cg-wrap');
    const board = wrap?.querySelector('cg-board');
    if (!board || !board.offsetWidth) return null;
    const size = board.offsetWidth / 8;
    const white = !wrap.classList.contains('orientation-black');
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const ROLE = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
    for (const p of board.querySelectorAll('piece')) {
      if (p.classList.contains('ghost') || p.classList.contains('fading') || p.classList.contains('dragging')) continue;
      const m = (p.style.transform || '').match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
      const role = [...p.classList].map(c => ROLE[c]).find(Boolean);
      if (!m || !role) continue;
      let col = Math.round(+m[1] / size), row = Math.round(+m[2] / size);
      if (!white) { col = 7 - col; row = 7 - row; }
      if (col < 0 || col > 7 || row < 0 || row > 7) continue;
      grid[row][col] = p.classList.contains('white') ? role.toUpperCase() : role;
    }
    return placementFromGrid(grid);
  },
};

function placementFromGrid(grid) {
  return grid.map(r => { let s = '', e = 0; for (const x of r) { if (!x) e++; else { if (e) s += e; e = 0; s += x; } } return s + (e || ''); }).join('/');
}

function nodeSan(node) {
  const c = node.querySelector('.node-highlight-content') || node;
  let s = '';
  c.childNodes.forEach(ch => {
    if (ch.nodeType === 3) s += ch.textContent;
    else if (ch.classList?.contains('mr-badge')) return;
    else if (ch.dataset?.figurine) s += ch.dataset.figurine;
    else if (ch.querySelector?.('[data-figurine]')) s += ch.querySelector('[data-figurine]').dataset.figurine + ch.textContent;
    else s += ch.textContent || '';
  });
  return s.replace(/[^a-hKQRBNO1-8x=+#\-]/g, '');
}

let autoEvalDoneFor = null;

function defaultsFor(fen) {
  // fill in missing FEN fields
  const parts = fen.split(' ');
  const d = ['', 'w', '-', '-', '0', '1'];
  const rest = d.slice(parts.length);
  return rest.length ? ' ' + rest.join(' ') : '';
}

// chess.com's focus mode (body.theatre-mode) has no move list: sound-main.js publishes the game
// from chess.com's board API in <html data-mr-game> (finished games only).
function ccFocusGame() {
  if (!document.body?.classList.contains('theatre-mode') || document.querySelector('wc-simple-move-list, wc-move-list')) return null;
  try { const d = JSON.parse(document.documentElement.dataset.mrGame || 'null'); return d && d.over && Array.isArray(d.sans) ? d : null; } catch { return null; }
}

export const chesscom = {
  drawArrows: true,
  signature() {
    const fg = ccFocusGame();
    if (fg) return `focus|${fg.sans.length}|${fg.ply}|${fg.fen}|${document.querySelector('wc-chess-board')?.className}|${location.pathname}`;
    const ml = this.moveList();
    const nodes = ml.getElementsByClassName ? ml.getElementsByClassName('node') : [];
    const sel = this.selectedElement();
    const b = document.querySelector('wc-chess-board');
    const r = document.querySelector('.player-component .rating-score-rating');
    return `${nodes.length}|${nodes[nodes.length - 1]?.textContent}|${sel?.dataset.node}|${sel?.textContent}|${b?.className}|${r?.textContent}|${location.pathname}`;
  },
  isAnalysisPage() {
    if (!document.querySelector('wc-chess-board')) return false;
    if (/^\/analysis/.test(location.pathname)) return true;
    if (CC_GAME.test(location.pathname) && ccFocusGame()) return true;
    // finished games (/game/live/…, /game/daily/…): only once the result is shown, never mid-game
    return CC_GAME.test(location.pathname) && !!this.moveList().querySelector?.('.game-result, .result-row');
  },
  moveList() {
    return document.querySelector('wc-move-list') || document.querySelector('wc-simple-move-list') || document;
  },
  mainline() {
    return [...this.moveList().querySelectorAll('.node.main-line-ply')];
  },
  readSans() {
    const fg = ccFocusGame();
    if (fg) return fg.sans.filter(Boolean);
    const out = [];
    for (const node of this.mainline()) {
      const san = nodeSan(node);
      if (!san) break;
      out.push(san);
    }
    return out;
  },
  startFen() { return null; },
  currentPly() {
    const fg = ccFocusGame();
    if (fg) return fg.ply <= fg.sans.length ? fg.ply : null;
    const sel = this.moveList().querySelector('.node-highlight-content.selected, .node.selected');
    if (!sel) return 0;
    const node = sel.closest('.node');
    const i = this.mainline().indexOf(node);
    return i >= 0 ? i + 1 : null;
  },
  moveElements() { return this.mainline(); },
  goToPly(ply) {
    if (ccFocusGame()) { window.postMessage({ type: 'mr-goto', ply }, location.origin); return; }
    const n = this.mainline()[ply - 1];
    const t = n?.querySelector('.node-highlight-content') || n;
    if (t) t.click();
  },
  ghostPiece(color, type) {
    const el = document.createElement('div');
    el.className = `piece ${color}${type}`;
    return el;
  },
  hidePiecesCss: '.piece:not(.mr-ghost) { visibility: hidden !important; }',
  board() {
    const b = document.querySelector('wc-chess-board#board-analysis-board') || document.querySelector('wc-chess-board#board-single') || document.querySelector('wc-chess-board');
    if (!b) return null;
    return { el: b, overlayParent: b, flipped: b.classList.contains('flipped') };
  },
  hasNativeBar() {
    return [...document.querySelectorAll('.evaluation-bar-bar')].some(visible);
  },
  // chess.com's own eval bar is behind an "Analysis" switch that starts off: flip it on once per game page.
  ensureNativeEval() {
    if (autoEvalDoneFor === location.pathname) return;
    const sw = document.querySelector('input#evaluationSettings');
    if (!sw) return;
    autoEvalDoneFor = location.pathname; // only once, so turning it off yourself sticks
    if (!sw.checked) sw.click();
  },
  players() {
    // chess.com focus mode: names and ratings from the game's own headers, pictures from its player blocks
    const fg = ccFocusGame();
    if (fg?.h) {
      const pic = sel => { const img = document.querySelector(sel + ' img.cc-avatar-img'); const src = img?.currentSrc || img?.src || ''; return /^https:\/\/[\w.-]*chesscomfiles\.com\//.test(src) ? src : null; };
      const top = pic('.player-component.player-top'), bottom = pic('.player-component.player-bottom');
      const flipped = this.board()?.flipped;
      return { w: { name: fg.h.w, rating: fg.h.we, avatar: flipped ? top : bottom }, b: { name: fg.h.b, rating: fg.h.be, avatar: flipped ? bottom : top } };
    }
    const comps = [...document.querySelectorAll('.player-component')].filter(visible)
      .sort((x, y) => x.getBoundingClientRect().top - y.getBoundingClientRect().top);
    if (comps.length < 2) return {};
    const read = p => {
      const img = p.querySelector('img.cc-avatar-img');
      const src = img?.currentSrc || img?.src || '';
      const rt = p.querySelector('.rating-score-rating, [class*="user-rating"]')?.textContent.replace(/\D/g, '');
      return {
        name: p.querySelector('.cc-user-username-component')?.textContent.trim() || null,
        avatar: /^https:\/\/[\w.-]*chesscomfiles\.com\//.test(src) ? src : null,
        rating: +rt || null,
      };
    };
    const top = read(comps[0]), bottom = read(comps[comps.length - 1]);
    return this.board()?.flipped ? { w: top, b: bottom } : { w: bottom, b: top };
  },
  me() {
    const q = new URLSearchParams(location.search).get('username');
    if (q) return q;
    const a = document.querySelector('#sidebar-main-menu a[href*="/member/"]');
    return a ? decodeURIComponent(a.getAttribute('href').split('/member/')[1] || '').split(/[/?#]/)[0] || null : null;
  },
  playerRatings() {
    const p = this.players();
    return { w: p.w?.rating || null, b: p.b?.rating || null };
  },
  // Where the docked panel goes: in place of chess.com's Game Review box on finished-game pages.
  // Play a move on the board by tapping its two squares (works on chess.com's board).
  playMove(uci) {
    const b = this.board(); if (!b) return false;
    const R = b.el.getBoundingClientRect(), sq = R.width / 8;
    const pt = s => { const f = s.charCodeAt(0) - 97, r = +s[1] - 1; const c = b.flipped ? 7 - f : f, row = b.flipped ? r : 7 - r; return [R.left + (c + .5) * sq, R.top + (row + .5) * sq]; };
    const fire = (type, [x, y], C) => (document.elementFromPoint(x, y) || b.el).dispatchEvent(new C(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: type.endsWith('down') ? 1 : 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, view: window }));
    const tap = s => { const p = pt(s); fire('pointerdown', p, PointerEvent); fire('mousedown', p, MouseEvent); fire('pointerup', p, PointerEvent); fire('mouseup', p, MouseEvent); fire('click', p, MouseEvent); };
    tap(uci.slice(0, 2)); setTimeout(() => tap(uci.slice(2, 4)), 60);
    return true;
  },
  showsOpening: true, // chess.com prints the opening name above the moves already
  // Where the docked panel goes: in place of chess.com's own move list, under the opening name.
  dockTarget() {
    // focus mode: an empty slot at the top of its sidebar, above New game / Rematch
    if (ccFocusGame()) {
      const mid = document.querySelector('.focus-mode-sidebar-middle');
      if (!mid) return null;
      let slot = mid.querySelector(':scope > #mr-focus-slot');
      if (!slot) { slot = document.createElement('div'); slot.id = 'mr-focus-slot'; mid.prepend(slot); }
      return slot;
    }
    const ml = this.moveList();
    if (!ml || ml === document) return null;
    return ml.closest('.game-tab-scrollable, .analysis-view-scrollable, [id$="-scroll-container"], [class*="move-list-scroll"]') || ml;
  },
  selectedElement() {
    const sel = this.moveList().querySelector('.node-highlight-content.selected, .node.selected');
    return sel ? sel.closest('.node') : null;
  },
  selectedSan() { const n = this.selectedElement(); return n ? nodeSan(n) || null : null; },
  boardPlacement() { const f = this.boardFen(); return f ? f.split(' ')[0] : null; },
  // FEN of whatever is on the board (used for the eval bar in side lines).
  boardFen() {
    const b = this.board()?.el;
    if (!b) return null;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    b.querySelectorAll('.piece').forEach(p => {
      const cls = [...p.classList];
      const kind = cls.find(c => /^[wb][pnbrqk]$/.test(c));
      const sq = cls.find(c => /^square-\d\d$/.test(c));
      if (!kind || !sq) return;
      const file = +sq[7] - 1, rank = +sq[8] - 1;
      grid[7 - rank][file] = kind[0] === 'w' ? kind[1].toUpperCase() : kind[1];
    });
    const rows = grid.map(r => { let s = '', e = 0; for (const x of r) { if (!x) e++; else { if (e) s += e; e = 0; s += x; } } return s + (e || ''); });
    const sel = this.moveList().querySelector('.node-highlight-content.selected, .node.selected');
    const node = sel?.closest('.node');
    const turn = node ? (node.classList.contains('white-move') ? 'b' : 'w') : 'w';
    let castle = '';
    const at = (f, r) => grid[7 - r][f];
    if (at(4, 0) === 'K') { if (at(7, 0) === 'R') castle += 'K'; if (at(0, 0) === 'R') castle += 'Q'; }
    if (at(4, 7) === 'k') { if (at(7, 7) === 'r') castle += 'k'; if (at(0, 7) === 'r') castle += 'q'; }
    return `${rows.join('/')} ${turn} ${castle || '-'} - 0 1`;
  },
};
