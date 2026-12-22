// Vector grade icons. Each is a self-contained SVG (no ids, so any number can live on a page).

const at = (x, s, body) => `<g transform="translate(${x} 12) scale(${s}) translate(-12 -12)">${body}</g>`;

const EXCL = `<rect x="10.35" y="4.6" width="3.3" height="9.6" rx="1.65"/><circle cx="12" cy="17.9" r="1.85"/>`;
const QUES = `<path d="M8.6 9.1C8.6 6.9 10.1 5.3 12.1 5.3C14.1 5.3 15.6 6.7 15.6 8.6C15.6 10.4 14.4 11.2 13.4 11.8C12.6 12.3 12.2 12.9 12.2 14.1" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12.2" cy="18" r="1.85"/>`;

function star() {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 3.1 : 7.2, a = -Math.PI / 2 + i * Math.PI / 5;
    pts.push((12 + r * Math.cos(a)).toFixed(2) + ' ' + (12.6 + r * Math.sin(a)).toFixed(2));
  }
  return `<path d="M${pts.join('L')}Z" stroke-width="1.4" stroke-linejoin="round"/>`;
}

const GLYPHS = {
  brilliant: at(8.6, 0.9, EXCL) + at(15.4, 0.9, EXCL),
  great: EXCL,
  best: star(),
  excellent: `<path d="M6 11.2h2.4v7.3H6z"/><path d="M9.4 11.2l2.7-5c.35-.65 1.1-.9 1.75-.6.7.35 1 1.1.8 1.8l-.75 2.75h3.6c1.1 0 1.9 1 1.65 2.05l-1.15 5c-.2.85-.95 1.45-1.8 1.45H9.4z"/>`,
  good: `<path d="M6.6 12.6l3.7 3.7 7.2-8" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
  book: `<path d="M5.2 7.3c2.3-.7 4.6-.4 6.3.9v9.6c-1.7-1.2-4-1.5-6.3-.9z"/><path d="M18.8 7.3c-2.3-.7-4.6-.4-6.3.9v9.6c1.7-1.2 4-1.5 6.3-.9z"/>`,
  inaccuracy: at(8.7, 0.8, QUES) + at(16.1, 0.8, EXCL),
  mistake: QUES,
  miss: `<path d="M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6" fill="none" stroke-width="3.1" stroke-linecap="round"/>`,
  blunder: at(8.2, 0.8, QUES) + at(15.9, 0.8, QUES),
};

export const ICON_COLORS = {
  brilliant: '#26c2a3', great: '#749bbf', best: '#81b64c', excellent: '#96bc4b', good: '#96af8b',
  book: '#a88865', inaccuracy: '#f0c15c', mistake: '#e58f2a', miss: '#ee6b55', blunder: '#ca3431',
};

export function iconSvg(cls, size = 18) {
  const c = ICON_COLORS[cls];
  const g = GLYPHS[cls];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" style="display:block;overflow:visible">`
    + `<circle cx="12" cy="12.6" r="11" fill="rgba(0,0,0,.28)"/>`
    + `<circle cx="12" cy="12" r="11" fill="${c}"/>`
    + `<path d="M2.2 10.2A10 10 0 0 1 21.8 10.2C18 8.3 6 8.3 2.2 10.2Z" fill="#fff" opacity=".16"/>`
    + `<circle cx="12" cy="12" r="10.5" fill="none" stroke="rgba(0,0,0,.14)" stroke-width="1"/>`
    + `<g fill="rgba(0,0,0,.22)" stroke="rgba(0,0,0,.22)" transform="translate(0 .7)">${g}</g>`
    + `<g fill="#fff" stroke="#fff">${g}</g>`
    + `</svg>`;
}
