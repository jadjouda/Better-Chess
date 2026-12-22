// Routes engine requests from the pages to the offscreen document that runs Stockfish.
let creating = null;

async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen.html');
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (existing.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Run the Stockfish chess engine in a web worker',
    }).finally(() => { creating = null; });
  }
  await creating;
}

// chess.com's board sounds, fetched live for lichess pages (never bundled with the extension).
const CC_SOUNDS = 'https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/';
let soundCache = null;
async function chesscomSounds(names) {
  if (soundCache) return soundCache;
  const files = {};
  await Promise.all(names.filter(n => /^[a-z-]+$/.test(n)).map(async n => {
    const r = await fetch(CC_SOUNDS + n + '.mp3');
    if (!r.ok) return;
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    files[n] = btoa(bin);
  }));
  return (soundCache = { files });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'sound') {
    chesscomSounds(msg.names || []).then(sendResponse).catch(err => sendResponse({ error: String(err) }));
    return true;
  }
  if (msg.target !== 'bg') return false;
  const tabId = sender.tab ? sender.tab.id : -1;
  (async () => {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen', owner: tabId });
    sendResponse(res);
  })().catch(err => sendResponse({ error: String(err) }));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'cancel', owner: tabId }).catch(() => {});
});
