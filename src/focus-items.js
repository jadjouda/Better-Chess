// What Focus mode can hide. Each item lists CSS selectors per site.
const BOARD_CC = 'body:has(#board-layout-main)';
// lichess's analysis board (main.analyse) is left exactly as lichess makes it: no item may touch it
// lichess layout: only a game you play, never puzzles, TV or someone else's game
const GAME_LI = 'main.round:not(.tv-single, .mr-watch)';
const BOARD_LI = `body:has(${GAME_LI})`;
const NOT_AN = 'body:not(:has(main.analyse))';

export const FOCUS_ITEMS = [
  { key: 'ads', label: 'Ads', css: {
      chesscom: ['#board-layout-ad', '[id$="-atf-ad"]', '[id$="-btf-ad"]', '[class*="-ad-slot"]', '.leaderboard-ad-component',
        '.medium-rectangle-ad-component', '.skyscraper-ad-component', '.game-over-ad-component', '.game-over-ad-sidecar-component',
        '[id^="google_ads"]', '.ad-upgrade-link-monetization-button', '#main-banner', '.main-banner-component'].join(', ') },
    // give the empty ad column's width back to the board and sidebar
    extra: { chesscom: `\n${BOARD_CC} { --adWidth: 0px !important; }` } },
  { key: 'upsell', label: 'Upgrade buttons', css: {
      chesscom: ['[class*="cc-button-monetization"]', '.sidebar-container a:has(.sidebar-link-text-monetization)'].join(', '),
      lichess: `${NOT_AN} .site-title-nav__donate` } },
  { key: 'review', label: 'Game Review box', css: { chesscom: '.game-review-emphasis-component' } },
  { key: 'chat', show: true, label: 'Chat', css: {
      chesscom: '#board-layout-sidebar [class*="chat"], .tv-chat-container, .event-chat-container',
      lichess: `${NOT_AN} .mchat, ${NOT_AN} .chat__members, .round__underchat` } },
  { key: 'menu', fixed: true, label: 'Side menu & top bar on game pages', css: { // lichess: hidden only with Big centred board
      // keep only the lichess.org logo (it links home), pinned to the top-left corner
      lichess: `${BOARD_LI} header#top .site-buttons, ${BOARD_LI} header#top #topnav, ${BOARD_LI} header#top .hbg, ${BOARD_LI} header#top #tn-tg` },
    extra: {
      lichess: `
${BOARD_LI} header#top { position: fixed !important; top: 0; left: 0; width: auto !important; max-width: none !important; margin: 0 !important;
  padding: 0 !important; background: none !important; border: 0 !important; box-shadow: none !important; transform: none !important;
  --mrb: min(calc(100vh - 96px), calc(100vw - 520px));
  left: max(48px, calc((100vw - var(--mrb) - 420px) / 4)) !important; top: 14px !important;
  translate: -50% 0; opacity: .85; transition: opacity .15s; }
${BOARD_LI} header#top .site-title { padding: 0 !important; margin: 0 !important; transform: none !important; display: flex !important; align-items: center !important; gap: 14px; line-height: 1; }
${BOARD_LI} header#top .site-title .site-name { display: block !important; font-size: min(46px, calc(var(--mr-chat-w, 320px) * .14)) !important; line-height: 1 !important; margin: 0 !important; }
html:not(.mr-logo-ok) ${BOARD_LI} header#top .site-title { visibility: hidden !important; }
${BOARD_LI} header#top .site-title .site-icon { display: block !important; font-size: min(58px, calc(var(--mr-chat-w, 320px) * .18)) !important; line-height: 1; }
${BOARD_LI} header#top:hover { opacity: 1; }` } },
  { key: 'ccfocus', label: 'Big centred board', css: { chesscom: '#mr-none' } },
  { key: 'layout', label: 'Big centred board', css: {
      lichess: `${GAME_LI} .round__underchat, ${GAME_LI} .round__underboard` },
    // a board as big as the window allows, centred, with the review (or the clocks) beside it;
    // the chat (when shown) sits in the space on the left
    extra: { lichess: `
#main-wrap:has(${GAME_LI}) { --mrb: min(calc(100vh - 96px), calc(100vw - 520px)); padding-top: 28px; }
${GAME_LI} { grid-template-columns: minmax(0, 416px) auto 0 !important; justify-content: center !important; column-gap: 0 !important; grid-template-rows: auto !important; grid-template-areas: "side app ." !important; }
${GAME_LI} .round__app { grid-template-columns: var(--mrb) 400px !important; column-gap: 16px; }
${GAME_LI} aside.round__side { grid-area: side !important; position: fixed !important; left: var(--mr-edge, 16px); top: var(--mr-chat-t, 108px); width: var(--mr-chat-w, 320px) !important;
  height: var(--mr-chat-h, 520px); max-height: none !important; margin: 0 !important; display: flex; flex-direction: column; z-index: 1; }
${GAME_LI} aside.round__side .mchat { background: #262421; border-radius: 8px; overflow: hidden; box-shadow: none !important; }
${GAME_LI} aside.round__side .mchat__tabs { background: #1f1d1b; border: 0 !important; }
${GAME_LI} aside.round__side .mchat__content { background: transparent !important; }
${GAME_LI} aside.round__side .mchat__say { margin: 8px 10px 0 !important; width: calc(100% - 20px) !important; border-radius: 6px !important; box-sizing: border-box; }
${GAME_LI} aside.round__side .mchat__presets { display: flex !important; gap: 6px !important; padding: 8px 10px 10px !important; border: 0 !important; }
${GAME_LI} aside.round__side .mchat__presets > * { flex: 1 1 0; border: 0 !important; border-radius: 6px; background: #3c3a38; padding: 7px 0 !important; text-align: center; cursor: pointer; }
${GAME_LI} aside.round__side .mchat__presets > *:hover { background: #4a4846; }
${GAME_LI} aside.round__side .game__meta { display: none !important; }
${GAME_LI} aside.round__side .mchat { flex: 1 1 auto; min-height: 0; }` } },
  { key: 'avatars', show: true, label: 'Player pictures', css: { chesscom: `${BOARD_CC} .player-avatar` } },
  { key: 'ratings', show: true, label: 'Player ratings', css: { chesscom: `${BOARD_CC} .player-tagline [class*="user-rating"]`, lichess: `${GAME_LI} .ruser rating` } },
  { key: 'flags', show: true, label: 'Flags & badges', css: {
      lichess: `${GAME_LI} .ruser .uflair, ${GAME_LI} .ruser img.flag, ${GAME_LI} .ruser .line`,
      // careful: the name block itself has "badge" in its class list, so only match inside/beside it
      chesscom: [' .player-tagline .cc-country-flag-component', ' .player-tagline [class*="flair"]',
        ' .player-tagline .cc-user-block-component > [class*="badge"]',
        ' .player-tagline [class*="connection"]', ' .player-tagline [class*="signal"]'].map(x => BOARD_CC + x).join(', ') } },
  { key: 'captured', show: true, label: 'Captured pieces', css: {
      chesscom: `${BOARD_CC} wc-captured-pieces .captured-pieces-icons` } },
  { key: 'home', label: 'Home page extras', css: {
      lichess: '.lobby__tv, .lobby__puzzle, .lobby__blog, .lobby__feed, .lobby__tournaments-simuls, .lobby__about, .lobby__support, .lobby__side' } },
];

export const FOCUS_DEFAULTS = Object.fromEntries(FOCUS_ITEMS.map(it => [it.key, !it.show])); // "show" items (pictures, flags, captured) are shown by default
