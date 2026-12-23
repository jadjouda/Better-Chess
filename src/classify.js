// Move classification, modelled on chess.com's "expected points" system.
// All win chances are percentages (0-100) from the point of view of the side that moved.

import { Chess } from 'chess.js';

export const CLASSES = {
  brilliant:  { label: 'Brilliant',  symbol: '!!', color: '#26c2a3' },
  great:      { label: 'Great',      symbol: '!',  color: '#749bbf' },
  best:       { label: 'Best',       symbol: '★',  color: '#81b64c' },
  excellent:  { label: 'Excellent',  symbol: '👍', color: '#96bc4b' },
  good:       { label: 'Good',       symbol: '✓',  color: '#96af8b' },
  book:       { label: 'Book',       symbol: '📖', color: '#a88865' },
  inaccuracy: { label: 'Inaccuracy', symbol: '?!', color: '#f0c15c' },
  mistake:    { label: 'Mistake',    symbol: '?',  color: '#e58f2a' },
  miss:       { label: 'Miss',       symbol: '✕',  color: '#ee6b55' },
  blunder:    { label: 'Blunder',    symbol: '??', color: '#ca3431' },
};

export const ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder'];

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Win chance for white (0-100) from a white-POV score {cp} or {mate}.
export function whiteWin(score) {
  if (!score) return 50;
  if (score.mate !== undefined && score.mate !== null) {
    if (score.mate > 0) return 100;
    if (score.mate < 0) return 0;
    return score.whiteMated ? 0 : 100;
  }
  const cp = Math.max(-2000, Math.min(2000, score.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function winFor(color, score) {
  const w = whiteWin(score);
  return color === 'w' ? w : 100 - w;
}

export function moveAccuracy(loss) {
  const a = 103.1668 * Math.exp(-0.04354 * Math.max(0, loss)) - 3.1669;
  return Math.max(0, Math.min(100, a));
}

// Static exchange: how much material the opponent wins by starting a capture sequence on `square`.
function see(chess, square, owner) {
  const opp = owner === 'w' ? 'b' : 'w';
  const val = sq => { const t = chess.get(sq).type; return t === 'k' ? 100 : VALUE[t]; };
  // first capture must be legal (respects pins and checks); it's the opponent's turn here
  const legal = chess.turn() === opp
    ? chess.moves({ verbose: true }).filter(m => m.to === square && m.captured).map(m => m.from)
    : chess.attackers(square, opp);
  const atk = legal.map(val).sort((a, b) => a - b);
  const def = chess.attackers(square, owner).map(val).sort((a, b) => a - b);
  if (!atk.length) return 0;
  // swap list
  const gains = [];
  let onSquare = VALUE[chess.get(square).type];
  let side = 0; // 0 = opponent capturing, 1 = owner recapturing
  const lists = [atk, def];
  while (lists[side].length) {
    const piece = lists[side].shift();
    gains.push(onSquare);
    onSquare = piece;
    if (piece === 100 && lists[1 - side].length) { gains.pop(); break; } // king can't take a defended piece
    side = 1 - side;
  }
  // minimax back up: each side may stop capturing
  let score = 0;
  for (let i = gains.length - 1; i >= 0; i--) score = Math.max(0, gains[i] - score);
  return score;
}

// Material of `color` left en prise in `fen`, per square.
export function hangingMap(fen, color) {
  const chess = new Chess(fen);
  const out = {};
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color || sq.type === 'k' || sq.type === 'p') continue;
      const v = see(chess, sq.square, color);
      if (v > 0) out[sq.square] = v;
    }
  }
  return out;
}

// Is the move a real sacrifice (material given up that the engine still likes)?
export function isSacrifice(fenBefore, move) {
  const captured = move.captured ? VALUE[move.captured] : 0;
  const after = new Chess(fenBefore);
  after.move(move.san);
  const was = hangingMap(fenBefore, move.color);
  const now = hangingMap(after.fen(), move.color);
  // Only count pieces newly left en prise by this move (not ones that were already hanging).
  let given = 0;
  for (const [sq, v] of Object.entries(now)) {
    if (sq !== move.to && (was[sq] || 0) >= v) continue;
    given = Math.max(given, v);
  }
  return given >= 2 && given - captured >= 1;
}

// A brilliant move is a sound sacrifice: it keeps a playable position without already being won,
// or it forces mate.
export function isBrilliant(fenBefore, move, winBefore, winAfter, mating) {
  return ((winAfter >= 45 && winBefore < 95) || mating) && isSacrifice(fenBefore, move);
}

// Grade for a move replayed from an engine line. `score` (white POV) is the line's evaluation: every
// move in it is the engine's best, so it holds throughout and only a sacrifice needs telling apart.
export function lineMoveClass(fenBefore, move, score) {
  if (!score) return 'best';
  const win = winFor(move.color, score);
  const mating = move.color === 'w' ? score.mate > 0 : score.mate < 0;
  return isBrilliant(fenBefore, move, win, win, mating) ? 'brilliant' : 'best';
}

/**
 * Classify one move.
 * before / after: { lines: [{score:{cp|mate} (white POV), pv:[uci...]}], terminal?: {result} }
 * move: chess.js verbose move
 * prev: previous classification result (opponent's move) or null
 */
export function classifyMove({ fenBefore, move, before, after, prev, prevMove, ply }) {
  const color = move.color;
  const best = before.lines[0];
  const second = before.lines[1];
  const winBefore = winFor(color, best.score);
  const winAfter = winFor(color, after.lines[0]?.score ?? after.score);
  let loss = Math.max(0, winBefore - winAfter);
  const played = move.from + move.to + (move.promotion || '');
  const bestUci = best.pv?.[0];
  const isTop = played === bestUci;
  const isBest = isTop || loss <= 0.3;
  // Engine numbers wobble between depths; the engine's own top move never "loses" anything.
  if (isTop) loss = 0;

  let cls;
  if (isBest || loss < 2) {
    const mating = (after.lines[0]?.score?.mate ?? 0) !== 0 && winAfter === 100;
    if (isBrilliant(fenBefore, move, winBefore, winAfter, mating)) cls = 'brilliant';
    else if (isBest && second && !obviousCapture(fenBefore, move, prevMove) && winBefore - winFor(color, second.score) >= 15 && winAfter >= 25 && winBefore < 97) cls = 'great';
    else cls = isBest ? 'best' : 'excellent';
  } else if (loss < 5) cls = 'good';
  else if (loss < 10) cls = 'inaccuracy';
  else if (prev && (prev.cls === 'mistake' || prev.cls === 'blunder') && winAfter >= 40) cls = 'miss';
  else if (loss < 20) cls = 'mistake';
  else cls = 'blunder';

  return {
    ply, san: move.san, color, cls, loss, winBefore, winAfter,
    accuracy: moveAccuracy(loss),
    bestUci, bestSan: uciToSan(fenBefore, bestUci),
    to: move.to, from: move.from, promotion: move.promotion,
  };
}

// Recaptures and grabbing a loose piece are "only moves" but not worth a Great.
function obviousCapture(fenBefore, move, prevMove) {
  if (!move.captured) return false;
  if (prevMove && prevMove.captured && prevMove.to === move.to) return true;
  const opp = move.color === 'w' ? 'b' : 'w';
  // give the other side the move; its en-passant square would be illegal then, so clear it
  const f = fenBefore.split(' ');
  f[1] = opp; f[3] = '-';
  const loose = hangingMap(f.join(' '), opp);
  return (loose[move.to] || 0) >= 2;
}

export function uciToSan(fen, uci) {
  if (!uci) return null;
  try {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return m.san;
  } catch { return uci; }
}

// Convert an engine result (scores from side-to-move POV) into white POV.
export function toWhitePov(fen, result) {
  const stm = fen.split(' ')[1];
  const flip = s => {
    if (!s) return s;
    if (s.mate !== undefined) return { mate: stm === 'w' ? s.mate : -s.mate };
    return { cp: stm === 'w' ? s.cp : -s.cp };
  };
  return { lines: (result.lines || []).map(l => ({ ...l, score: flip(l.score) })) };
}

// Final evaluation for positions that are already over (mate/stalemate/draw).
export function terminalEval(chess) {
  if (chess.isCheckmate()) {
    const loser = chess.turn();
    return { lines: [{ score: { mate: loser === 'w' ? -0 : 0, whiteMated: loser === 'w' }, pv: [] }] };
  }
  if (chess.isGameOver()) return { lines: [{ score: { cp: 0 }, pv: [] }] };
  return null;
}

// Game accuracy the way lichess computes it: a volatility-weighted mean of per-move accuracy,
// averaged with the harmonic mean (so a single blunder hurts more than a plain average would).
// whiteWins: white win% for every position (index 0 = start), same indexing as results (+1).
export function summarize(results, whiteWins = []) {
  const out = { w: { counts: {}, acc: [], wts: [] }, b: { counts: {}, acc: [], wts: [] } };
  const n = whiteWins.length;
  const win = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const weights = [];
  for (let i = 0; i < Math.max(0, n - 1); i++) {
    const start = Math.max(0, Math.min(i - win + 2, n - win));
    const slice = whiteWins.slice(Math.max(0, start), Math.max(0, start) + win).filter(v => v != null);
    const mean = slice.reduce((a, b) => a + b, 0) / (slice.length || 1);
    const sd = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / (slice.length || 1));
    weights.push(Math.max(0.5, Math.min(12, sd)));
  }
  results.forEach((r, i) => {
    if (!r) return;
    const s = out[r.color];
    s.counts[r.cls] = (s.counts[r.cls] || 0) + 1;
    if (r.cls === 'book') return;
    s.acc.push(r.accuracy);
    s.wts.push(weights[i] ?? 1);
  });
  for (const c of ['w', 'b']) {
    const { acc, wts } = out[c];
    if (!acc.length) { out[c].accuracy = null; continue; }
    const wsum = wts.reduce((a, b) => a + b, 0);
    const weighted = acc.reduce((a, x, k) => a + x * wts[k], 0) / wsum;
    const harmonic = acc.length / acc.reduce((a, x) => a + 1 / Math.max(1, x), 0);
    out[c].accuracy = (weighted + harmonic) / 2;
    out[c].moves = acc.length;
  }
  return out;
}

// Accuracy -> rating, fitted to published chess.com data (average accuracy per rating band).
const ACC_ELO = [[30, 100], [50, 200], [60, 300], [68.8, 400], [72, 700], [75.7, 1000], [78.3, 1300], [80.6, 1600],
  [81.9, 1800], [83.9, 2000], [85.6, 2200], [86.8, 2300], [89.2, 2500], [91.5, 2750], [93.5, 2950], [96, 3150], [100, 3300]];
export function accuracyToRating(acc) {
  if (acc == null) return null;
  for (let i = 1; i < ACC_ELO.length; i++) {
    const [a1, e1] = ACC_ELO[i - 1], [a2, e2] = ACC_ELO[i];
    if (acc <= a2) return e1 + (Math.max(acc, a1) - a1) / (a2 - a1) * (e2 - e1);
  }
  return 3300;
}

// Like chess.com's Game Rating: anchored to the player's own rating. Changing the ratings in a PGN
// moves chess.com's estimate, so it is relative, not absolute. The game pulls the estimate away from
// the rating (less in short games), and a soft cap keeps one game within about ±650 of it.
// Example: an 800 who plays near-perfectly lands around 1450, not 3000.
// Without a known rating, the estimate comes from accuracy alone.
const CAP = 650;
export function gameRating(acc, moves, playerRating) {
  const fromAcc = accuracyToRating(acc);
  if (fromAcc == null) return null;
  if (!playerRating) return Math.round(fromAcc / 50) * 50;
  const w = Math.max(0.35, Math.min(0.75, (moves || 0) / 40));
  const shift = CAP * Math.tanh((w * (fromAcc - playerRating)) / CAP);
  return Math.max(100, Math.round((playerRating + shift) / 50) * 50);
}
