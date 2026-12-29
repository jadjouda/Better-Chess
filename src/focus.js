// Focus mode: hides clutter on lichess and chess.com with a stylesheet. Runs at document_start
// so hidden parts never flash in. It only hides page elements, so playing works as normal.
import { FOCUS_ITEMS, FOCUS_DEFAULTS } from './focus-items.js';

const host = location.hostname.endsWith('lichess.org') ? 'lichess' : 'chesscom';
const style = document.createElement('style');
style.id = 'move-review-focus';

// Each site has its own switch and its own list (focusSites / focusHideBy). v1.6.0 had one shared
// switch (focus / focusHide), which still counts as the starting point for both sites.
let applied = false;
function apply(s) {
  const on = s.focusSites?.[host] ?? false; // off by default (recommended in the popup)
  const hide = { ...FOCUS_DEFAULTS, ...(s.focusHide || {}), ...(s.focusHideBy?.[host] || {}) };
  for (const it of FOCUS_ITEMS) if (it.fixed) hide[it.key] = it.key === 'menu' ? !!hide.layout : true; // not in the list; lichess's top bar goes only with Big centred board
  const css = !on ? '' : FOCUS_ITEMS
    .filter(it => hide[it.key] && it.css[host])
    .map(it => `${it.css[host]} { display: none !important; }${it.extra?.[host] || ''}`)
    .join('\n');
  style.textContent = css;
  if (host === 'lichess') settle(alignLogo);
  else ccFocus(on && hide.ccfocus, applied);
  applied = true;
  if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
}

// Your own game has a 12-character URL, or your name beside the board. Anything else is someone else's.
function markWatched() {
  const main = document.querySelector('main.round');
  if (!main) return;
  const me = document.body.dataset.user?.toLowerCase();
  const mine = /^(?:\/game)?\/\w{12}$/.test(location.pathname) || [...main.querySelectorAll('.ruser a[href^="/@/"]')]
    .some(a => a.getAttribute('href').slice(3).toLowerCase() === me);
  main.classList.toggle('mr-watch', !mine);
}

// add() rewrites <html class> even when the class is already there, and this runs every second
function showLogo() {
  const c = document.documentElement.classList;
  if (!c.contains('mr-logo-ok')) c.add('mr-logo-ok');
}

// lichess: line the pinned logo up with the top edge of the board.
function alignLogo() {
  markWatched();
  const h = document.querySelector('header#top');
  const t = h?.querySelector('.site-title');
  const b = document.querySelector('main.round:not(.tv-single, .mr-watch) .cg-wrap');
  if (!h || !t || !b) return;
  if (getComputedStyle(h).position !== 'fixed') { h.style.removeProperty('top'); h.style.removeProperty('left'); showLogo(); return; }
  const cur = parseFloat(getComputedStyle(h).top) || 0;
  const delta = b.getBoundingClientRect().top - t.getBoundingClientRect().top;
  if (Math.abs(delta) > 0.5) h.style.setProperty('top', Math.max(0, cur + delta) + 'px', 'important');
  // 16px between boxes: chat -> eval bar, board -> panel
  const GAP = 16;
  // the left edge gap mirrors the space right of the review column
  const col = document.querySelector('main.round .round__app');
  const cr = col?.getBoundingClientRect();
  const EDGE = cr?.width ? Math.min(160, Math.max(GAP, document.documentElement.clientWidth - cr.right)) : GAP;
  const curL = parseFloat(getComputedStyle(h).left) || 0;
  const dx = EDGE - t.getBoundingClientRect().left;
  if (Math.abs(dx) > 0.5) h.style.setProperty('left', (curL + dx) + 'px', 'important');
  const br = b.getBoundingClientRect(), tr = t.getBoundingClientRect();
  const bar = document.getElementById('move-review-bar');
  const right = (bar && bar.getBoundingClientRect().width ? bar.getBoundingClientRect().left : br.left) - GAP;
  const top = Math.max(br.top, tr.bottom + GAP);
  const st = document.documentElement.style;
  st.setProperty('--mr-chat-w', Math.max(0, right - EDGE) + 'px');
  st.setProperty('--mr-edge', EDGE + 'px');
  st.setProperty('--mr-chat-t', top + 'px');
  st.setProperty('--mr-chat-h', Math.max(0, br.bottom - top) + 'px');
  if (b.getBoundingClientRect().height > 50) showLogo(); // show it only once in place
}
// keep lining up every frame while the page settles (first ~4s), so the logo appears already in place
function settle(fn) {
  const t0 = performance.now();
  const loop = () => { fn(); if (performance.now() - t0 < 4000) requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}
if (host === 'lichess') {
  settle(alignLogo);
  setTimeout(showLogo, 4000); // never leave it hidden
  addEventListener('load', alignLogo);
  addEventListener('resize', () => requestAnimationFrame(alignLogo));
  setInterval(alignLogo, 1000);
}

const KEYS = { focus: false, focusHide: {}, focusSites: {}, focusHideBy: {} };
const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
try {
  chrome.storage.sync.get(KEYS).then(apply).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'sync' || !alive() || !(ch.focus || ch.focusHide || ch.focusSites || ch.focusHideBy)) return;
    chrome.storage.sync.get(KEYS).then(apply).catch(() => {});
  });
} catch {}

// Sound swap: tell sound-main.js (page world) which sounds to use, and on lichess hand it
// chess.com's files, fetched by the extension because lichess's page rules block them.
const SOUND_FILES = ['move-self', 'move-opponent', 'capture', 'castle', 'move-check', 'promote', 'notify', 'game-end', 'tenseconds', 'illegal'];
let soundSent = false;
function applySound(s) {
  const on = !!s.sounds && s.sounds !== host;
  document.documentElement.dataset.mrSound = on ? '1' : '0';
  try { localStorage.setItem('mr-sound-swap', on ? '1' : '0'); } catch {}
  if (!on || host !== 'lichess' || soundSent) return;
  soundSent = true;
  chrome.runtime.sendMessage({ target: 'sound', names: SOUND_FILES }).then(res => {
    if (!res?.files) { soundSent = false; return; }
    const files = {};
    for (const [n, b64] of Object.entries(res.files)) {
      const bin = atob(b64); const a = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
      files[n] = a.buffer;
    }
    window.postMessage({ type: 'mr-sound-bytes', files }, location.origin);
  }).catch(() => { soundSent = false; });
}
try {
  chrome.storage.sync.get({ sounds: '' }).then(applySound).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'sync' && ch.sounds && alive()) applySound({ sounds: ch.sounds.newValue || '' });
  });
} catch {}

// chess.com: switch its own focus mode on for every game, including ones that start without a page
// load. Turned off by hand, it stays off for that game (also after a refresh).
let ccTimer = null, ccWanted = null, ccDone = null, ccTries = 0;
const ccGameId = () => location.pathname.match(/^\/(?:live\/)?game\/(?:[a-z]+\/)?(\d+)/)?.[1] || null;
const ccIsOn = () => !!document.body?.classList.contains('theatre-mode');
const ccLeft = (id, v) => {
  try {
    const k = 'mr-ccleft-' + id;
    if (v === undefined) return !!sessionStorage.getItem(k);
    if (v) sessionStorage.setItem(k, '1'); else sessionStorage.removeItem(k);
  } catch {}
  return false;
};
function ccStep() {
  const id = ccGameId();
  if (!id) { ccDone = null; ccTries = 0; return; }
  if (ccDone === id) return;
  if (ccIsOn() || ccLeft(id)) { ccDone = id; ccTries = 0; return; }
  const btn = document.querySelector('#board-controls-focus');
  if (!btn) return;
  // the button can be on the page before it works, so press it until focus mode is really on
  if (++ccTries > 12) { ccDone = id; ccTries = 0; return; }
  btn.click();
}
function ccFocus(want, changed) {
  const flipped = ccWanted !== null && ccWanted !== want;
  ccWanted = want;
  const id = ccGameId();
  // switched in the popup: follow it right away on the open page, either way
  if (changed && flipped && id) {
    ccLeft(id, false); ccDone = null; ccTries = 0;
    if (!want && ccIsOn()) document.querySelector('#board-controls-focus')?.click();
  }
  clearInterval(ccTimer);
  if (want) { ccStep(); ccTimer = setInterval(() => { if (alive()) ccStep(); else clearInterval(ccTimer); }, 700); }
}
if (host === 'chesscom') document.addEventListener('click', e => {
  if (!e.isTrusted || !ccWanted || !e.target.closest?.('#board-controls-focus')) return;
  const id = ccGameId();
  if (id) { ccLeft(id, ccIsOn()); ccDone = id; } // still on at this point = the user is leaving it
}, true);
