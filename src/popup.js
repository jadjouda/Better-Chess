import { iconSvg } from './icons.js';
import { FOCUS_ITEMS, FOCUS_DEFAULTS } from './focus-items.js';

// Put your Buy Me a Coffee / Ko-fi link here. Leave it empty to hide the button.
const SUPPORT_URL = 'https://buymeacoffee.com/jadmcoatesn';

const DEFAULTS = { focus: false, focusHide: {}, focusSites: null, focusHideBy: {}, dock: true, enabled: true, depth: 16, evalBar: 'auto', boardIcons: true, listBadges: true, panel: true, bookMoves: true, bestArrow: true, sounds: '' };

document.getElementById('logo').innerHTML = iconSvg('brilliant', 40);
document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = iconSvg(el.dataset.icon, 22); });
document.getElementById('ver').textContent = 'v' + chrome.runtime.getManifest().version;

const support = document.getElementById('support');
if (SUPPORT_URL) support.href = SUPPORT_URL; else support.classList.add('hidden');

function segment(id, key, parse, settings) {
  const seg = document.getElementById(id);
  const paint = v => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', parse(b.dataset.v) === v));
  // depth from older versions may be any number: snap to the nearest preset
  let cur = settings[key];
  if (key === 'depth') cur = [12, 16, 20].reduce((a, b) => Math.abs(b - cur) < Math.abs(a - cur) ? b : a);
  paint(cur);
  seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const v = parse(b.dataset.v); paint(v); chrome.storage.sync.set({ [key]: v });
  });
}

chrome.storage.sync.get(DEFAULTS).then(s => {
  // one switch for icons on the board and in the move list
  const gi = document.getElementById('gradeIcons');
  gi.checked = s.boardIcons || s.listBadges;
  gi.addEventListener('change', () => chrome.storage.sync.set({ boardIcons: gi.checked, listBadges: gi.checked }));
  for (const k of ['enabled', 'bestArrow']) {
    const el = document.getElementById(k);
    el.checked = !!s[k];
    el.addEventListener('change', () => {
      chrome.storage.sync.set({ [k]: el.checked });
      if (k === 'enabled') { document.body.classList.toggle('disabled', !el.checked); paintStatus(); }
    });
  }
  document.body.classList.toggle('disabled', !s.enabled);
  // Game Review list opens like the Focus mode list
  const rl = document.getElementById('reviewList'), rm = document.getElementById('reviewMore');
  const setOpen = open => { rl.hidden = !open; rm.classList.toggle('open', open); };
  chrome.storage.local.get({ reviewOpen: false }).then(v => setOpen(v.reviewOpen));
  rm.addEventListener('click', () => { const open = rl.hidden; setOpen(open); chrome.storage.local.set({ reviewOpen: open }); });
  focusUi(s);
  soundUi(s);
  segment('depthSeg', 'depth', Number, s);
  segment('evalSeg', 'evalBar', String, s);
  // review panel: off, floating, or in chess.com's sidebar
  const ps = document.getElementById('panelSeg');
  const pv = () => !s.panel ? 'off' : s.dock ? 'dock' : 'float';
  const pp = () => ps.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === pv()));
  pp();
  ps.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    s.panel = b.dataset.v !== 'off'; if (b.dataset.v !== 'off') s.dock = b.dataset.v === 'dock';
    chrome.storage.sync.set({ panel: s.panel, dock: s.dock }); pp();
  });
  paintStatus();
});

async function paintStatus() {
  const st = document.getElementById('status');
  const txt = st.querySelector('span');
  const on = document.getElementById('enabled').checked;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  let url = null; try { url = tab?.url ? new URL(tab.url) : null; } catch {}
  st.className = 'status';
  if (!on) { st.classList.add('off'); txt.textContent = 'Paused'; return; }
  if (url && /(^|\.)lichess\.org$/.test(url.hostname)) { st.classList.add('on'); txt.textContent = 'Active'; return; }
  if (url && url.hostname === 'www.chess.com') {
    const ok = /^\/(analysis|(live\/)?game\/)/.test(url.pathname);
    st.classList.add(ok ? 'on' : 'off');
    txt.textContent = ok ? 'Active' : 'Open a finished game';
    return;
  }
  st.classList.add('off');
  txt.textContent = 'Open a game on lichess or chess.com';
}

// Sounds: one choice for both sites ('' = each site's own, 'chesscom' or 'lichess').
function soundUi(s) {
  const seg = document.getElementById('soundSeg');
  let cur = s.sounds || '';
  const paint = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === cur));
  seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    cur = b.dataset.v; chrome.storage.sync.set({ sounds: cur }); paint();
  });
  paint();
}

// Focus mode: a switch and a list per site, since each site has different clutter.
function focusUi(s) {
  const hideBy = {};
  for (const k of ['chesscom', 'lichess']) hideBy[k] = { ...FOCUS_DEFAULTS, ...(s.focusHide || {}), ...(s.focusHideBy?.[k] || {}) };
  const sites = { chesscom: false, lichess: false, ...(s.focusSites || {}) };
  for (const site of ['chesscom', 'lichess']) focusCard(site, sites, hideBy);
}

function focusCard(site, sites, hideBy) {
  const $ = id => document.getElementById(`${id}-${site}`);
  const sw = $('focus'), list = $('focusList'), more = $('focusMore'), hide = hideBy[site];
  sw.checked = !!sites[site];
  list.classList.toggle('off', !sw.checked);
  // grouped: Hide (on = hidden), Layout, Show (on = shown, stored inverted)
  const groupOf = it => it.show ? 'Show' : it.key === 'layout' || it.key === 'ccfocus' ? 'Layout' : 'Hide';
  for (const g of ['Hide', 'Layout', 'Show']) {
    const items = FOCUS_ITEMS.filter(i => i.css[site] && !i.fixed && groupOf(i) === g);
    if (!items.length) continue;
    const sep = document.createElement('div'); sep.className = 'fsep'; sep.textContent = g; list.append(sep);
    for (const it of items) {
      const l = document.createElement('label'); l.className = 'frow';
      const t = document.createElement('span'); t.className = 'ft'; t.textContent = it.label;
      const sw2 = document.createElement('span'); sw2.className = 'switch sm';
      const cb = document.createElement('input'); cb.type = 'checkbox';
      cb.checked = it.show ? !hide[it.key] : !!hide[it.key];
      cb.addEventListener('change', () => { hide[it.key] = it.show ? !cb.checked : cb.checked; chrome.storage.sync.set({ focusHideBy: hideBy }); });
      sw2.append(cb, document.createElement('span'));
      l.append(t, sw2); list.append(l);
    }
  }
  sw.addEventListener('change', () => { sites[site] = sw.checked; chrome.storage.sync.set({ focusSites: sites }); list.classList.toggle('off', !sw.checked); });
  const key = 'focusOpen-' + site;
  const setOpen = open => { list.hidden = !open; more.classList.toggle('open', open); };
  chrome.storage.local.get({ [key]: false }).then(v => setOpen(v[key]));
  more.addEventListener('click', () => { const open = list.hidden; setOpen(open); chrome.storage.local.set({ [key]: open }); });
}
