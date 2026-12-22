// Runs in the page's own JavaScript world (MAIN) at document_start, so it can swap the sounds the
// site plays. The choice comes from focus.js through <html data-mr-sound> and a localStorage copy
// (read synchronously, before the extension's storage has answered).
// No sound files are bundled: they're loaded live from the other site.
(() => {
  const isLichess = location.hostname.endsWith('lichess.org');
  const KEY = 'mr-sound-swap';
  const swapped = () => {
    const d = document.documentElement?.dataset.mrSound;
    if (d) return d === '1';
    try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
  };

  if (!isLichess) {
    // chess.com's focus mode drops the move list, so Move Review reads the game from chess.com's own
    // board API here (page world) and gets it through an attribute on <html>. Finished games only.
    let lastGame = '';
    const publish = () => {
      const g = document.querySelector('wc-chess-board')?.game;
      if (!g?.getHistorySANs || !document.body?.classList.contains('theatre-mode')) {
        if (lastGame) { lastGame = ''; delete document.documentElement.dataset.mrGame; }
        return;
      }
      let d;
      try {
        if (!g.isGameOver?.()) d = { over: false };
        else {
          const h = g.getHeaders?.() || {};
          d = { over: true, sans: g.getHistorySANs(), ply: g.getCurrentFullLine().length, fen: g.getFEN(),
            h: { w: h.White || null, b: h.Black || null, we: +h.WhiteElo || null, be: +h.BlackElo || null } };
        }
      } catch { return; }
      const j = JSON.stringify(d);
      if (j !== lastGame) { lastGame = j; document.documentElement.dataset.mrGame = j; }
    };
    setInterval(publish, 150);
    new MutationObserver(publish).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('message', e => {
      if (e.source !== window || e.data?.type !== 'mr-goto') return;
      const g = document.querySelector('wc-chess-board')?.game;
      if (!g) return;
      try {
        let cur = g.getCurrentFullLine().length, n = 0;
        while (cur > e.data.ply && n++ < 400) { g.moveBackward(); cur = g.getCurrentFullLine().length; }
        while (cur < e.data.ply && n++ < 400) { if (!g.canMoveForward?.()) break; g.moveForward(); cur = g.getCurrentFullLine().length; }
      } catch {}
      publish();
    });
    const LI = 'https://lichess.org/assets/sound/standard/';
    const MAP = {
      'move-self': 'Move', 'move-opponent': 'Move', premove: 'Move', castle: 'Move', promote: 'Move',
      'move-check': 'Move', capture: 'Capture', 'game-start': 'GenericNotify', 'game-end': 'GenericNotify',
      notify: 'GenericNotify', tenseconds: 'LowTime', illegal: 'Error',
    };
    const origFetch = window.fetch;
    let replayCtx = null;
    // lichess's standard set has no check sound (Check.mp3 is silence): a check plays its move/capture sound
    const liUrl = m => m.includes('/') ? 'https://lichess.org/assets/sound/' + m + '.mp3' : LI + m + '.mp3';
    // sounds for Move Review's line replays
    window.addEventListener('message', e => {
      if (e.source !== window || e.data?.type !== 'mr-play' || !MAP[e.data.name]) return;
      const n = e.data.name;
      // same sound as the real move: lichess's (decoded like the live swap, chess.com's page won't
      // stream lichess audio) or, for checks and with Default sounds, chess.com's own
      if (swapped() && n !== 'move-check') {
        const t = ready[44100] || ready[48000] || Object.values(ready)[0];
        const buf = t && (t.li[MAP[n]] || t.li.Move);
        if (buf) {
          try {
            replayCtx ??= new AudioContext();
            replayCtx.resume?.();
            const src = replayCtx.createBufferSource(); const gain = replayCtx.createGain();
            gain.gain.value = 0.8; bd.set.call(src, buf); src.connect(gain).connect(replayCtx.destination); src.start();
            return;
          } catch {}
        }
      }
      const m = getComputedStyle(document.documentElement).getPropertyValue(`--theme-sound-set-mp3-${n}`).match(/url\(\s*['"]?([^'")]+)/);
      const url = m && m[1] ? m[1] : `https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/${n}.mp3`;
      const a = new Audio(url); a.volume = 0.8; a.play().catch(() => {});
    });
    // chess.com: whatever way it loads its sounds, it plays them as AudioBuffers. We recognise each
    // of its board sounds by a fingerprint of the decoded audio and swap in lichess's buffer.
    const NAMES = ['move-self', 'move-opponent', 'premove', 'castle', 'promote', 'move-check', 'capture', 'game-start', 'game-end', 'notify', 'tenseconds', 'illegal'];
    const silents = {};
    const silent = rate => silents[rate] ??= new AudioBuffer({ length: 1, sampleRate: rate });
    const sig = b => {
      const d = b.getChannelData(0); let s = 0;
      for (let i = 0; i < d.length; i += 13) s += Math.abs(d[i]);
      return { len: b.length, rate: b.sampleRate, sum: s };
    };
    // decoders differ slightly, so match loosely: same rate, length within 1%, loudness within 3%
    const match = (list, b) => {
      const v = sig(b); let best = null, bd = 1;
      for (const e of list) {
        if (e.rate !== v.rate) continue;
        const dl = Math.abs(e.len - v.len) / e.len;
        if (dl > 0.004) continue;
        const d = Math.abs(e.sum - v.sum) / Math.max(e.sum, 1e-6) + dl;
        if (d < 0.02 && d < bd) { bd = d; best = e.name; }
      }
      return best;
    };
    // game end after a mate: lichess's checkmate sound
    const lastIsCapture = () => {
      const els = document.querySelectorAll('wc-simple-move-list .node, .main-line-ply .node-highlight-content');
      const last = els[els.length - 1];
      return !!last && /x/.test(last.textContent || '');
    };
    const tables = {}; // sampleRate -> Map(fingerprint -> lichess AudioBuffer)
    const swapFor = new WeakMap();
    const raw = {};
    let rawReady = null;
    const loadRaw = () => rawReady ??= (async () => {
      const cs = getComputedStyle(document.documentElement);
      const theme = n => {
        const out = [];
        for (const fm of ['webm', 'ogg', 'mp3', 'wav']) {
          const m = cs.getPropertyValue(`--theme-sound-set-${fm}-${n}`).match(/url\(\s*['"]?([^'")]+)/);
          if (m && m[1]) out.push(m[1]);
        }
        return out;
      };
      const urls = n => [...new Set([...theme(n), `https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/${n}.mp3`])];
      const get = async u => { try { const r = await origFetch.call(window, u); return r.ok ? await r.arrayBuffer() : null; } catch { return null; } };
      await Promise.all(NAMES.map(async n => {
        raw[n] = (await Promise.all(urls(n).map(get))).filter(Boolean);
      }));
      const li = {};
      await Promise.all([...new Set([...Object.values(MAP), 'Move'])].map(async m => { li[m] = await get(liUrl(m)); }));
      raw.__li = li;
    })();
    const buildTable = rate => tables[rate] ??= (async () => {
      await loadRaw();
      const ctx = new OfflineAudioContext(1, 1, rate);
      const dec = buf => buf ? ctx.decodeAudioData(buf.slice(0)).catch(() => null) : null;
      const li = {};
      for (const [m, buf] of Object.entries(raw.__li)) li[m] = await dec(buf);
      const list = [];
      for (const n of NAMES) for (const buf of raw[n] || []) {
        const b = await dec(buf);
        if (b) list.push({ name: n, ...sig(b) });
      }
      return { list, li };
    })();
    const ready = {};
    const warm = () => { for (const r of [44100, 48000]) buildTable(r).then(m => { ready[r] = m; }); };
    // start once the theme stylesheet (which names the sound files) has loaded
    // switched on in the popup: get the lichess sounds ready at once (no refresh needed)
    new MutationObserver(() => { if (swapped()) warm(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mr-sound'] });
    if (document.readyState === 'complete') { if (swapped()) warm(); }
    else window.addEventListener('load', () => { if (swapped()) warm(); }, { once: true });
    const bd = Object.getOwnPropertyDescriptor(AudioBufferSourceNode.prototype, 'buffer');
    if (bd?.set) Object.defineProperty(AudioBufferSourceNode.prototype, 'buffer', {
      ...bd,
      set(v) {
        if (v && swapped()) {
          const t = ready[v.sampleRate];
          if (!t) buildTable(v.sampleRate).then(m => { ready[v.sampleRate] = m; });
          else {
            let name = swapFor.get(v);
            if (name === undefined) { name = match(t.list, v); if (name) swapFor.set(v, name); } // misses are retried
            if (name === 'premove') v = silent(v.sampleRate); // lichess is silent when a premove is set
            else if (name === 'move-check') { /* lichess has no check sound: keep chess.com's */ }
            else if (name) {
              let m = MAP[name];
              if (name === 'move-check' && lastIsCapture()) m = 'Capture';
              const rep = t.li[m] || t.li.Move;
              if (rep) v = rep;
            }
          }
        }
        bd.set.call(this, v);
      },
    });

    return;
  }

  // lichess: its page rules only allow sounds from lichess itself or blob: URLs, so focus.js fetches
  // chess.com's files through the extension and posts the bytes here.
  const blobs = {};
  window.addEventListener('message', e => {
    if (e.source !== window || e.data?.type !== 'mr-sound-bytes') return;
    for (const [n, buf] of Object.entries(e.data.files)) {
      blobs[n] = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    }
    hook();
  });

  let hooked = false, origPlay = null;
  function hook() {
    const snd = window.site?.sound;
    if (!snd || hooked || !blobs['move-self']) return;
    hooked = true;
    for (const [n, u] of Object.entries(blobs)) snd.load('cc-' + n, u).catch(() => {});

    // Who just moved: white if the number of moves on the page is odd.
    const mover = () => {
      const n = document.querySelectorAll('rm6 l4x kwdb, .tview2 move:not(.empty), .moves move').length;
      const me = document.querySelector('.cg-wrap.orientation-black') ? 'black' : 'white';
      if (!n) return 'self';
      return (n % 2 ? 'white' : 'black') === me ? 'self' : 'opponent';
    };
    const OTHER = {
      genericNotify: 'notify', victory: 'game-end', defeat: 'game-end', draw: 'game-end',
      lowTime: 'tenseconds', error: 'illegal', confirmation: 'notify',
    };
    // In a game lichess plays the move/capture sound, then a separate check/checkmate sound.
    // chess.com plays one sound for a checking move, so the move sound waits a moment and
    // gives way if a check follows.
    let pending = null;
    const later = (n, vol) => {
      clearTimeout(pending);
      pending = setTimeout(() => { pending = null; play('cc-' + (n || (mover() === 'self' ? 'move-self' : 'move-opponent')), vol); }, 40);
    };
    const cancel = () => { clearTimeout(pending); pending = null; };
    const play = snd.play.bind(snd);
    origPlay = play;
    snd.play = (name, volume) => {
      if (!swapped()) return play(name, volume);
      if (name === 'check' || name === 'checkmate') { cancel(); return play('cc-move-check', volume); }
      if (name === 'move' || name === 'capture') return later(name === 'capture' ? 'capture' : '', volume ?? 1);
      if (OTHER[name] && blobs[OTHER[name]]) return play('cc-' + OTHER[name], volume);
      return play(name, volume);
    };
    const move = snd.move.bind(snd);
    snd.move = o => {
      if (!swapped() || o?.filter === 'music') return move(o);
      const vol = o?.volume ?? 1;
      if (o?.name === 'capture') return later('capture', vol);
      if (o?.name === 'move') return later('', vol);
      if (o?.name) return move(o);
      const san = o?.san || '';
      if (/[+#]/.test(san)) { cancel(); return play('cc-move-check', vol); }
      if (san.startsWith('O-O')) return later('castle', vol);
      if (san.includes('=')) return later('promote', vol);
      if (san.includes('x')) return later('capture', vol);
      return later('', vol);
    };
  }
  // sounds for Move Review's line replays, through lichess's own player (so volume and swap apply)
  window.addEventListener('message', e => {
    if (e.source !== window || e.data?.type !== 'mr-play') return;
    const snd = window.site?.sound; if (!snd) return;
    const n = e.data.name, san = e.data.san || '';
    if (n === 'game-end') { snd.play(swapped() ? 'victory' : 'genericNotify'); return; }
    const p = origPlay || snd.play.bind(snd);
    if (swapped() && blobs[n]) { p('cc-' + n); return; } // chess.com's sound for exactly this kind of move
    // lichess's own: capture or move (its standard set has no check sound)
    p(san.includes('x') ? 'capture' : 'move');
  });
  const t = setInterval(() => { hook(); if (hooked) clearInterval(t); }, 200);
  setTimeout(() => clearInterval(t), 30000);
})();
