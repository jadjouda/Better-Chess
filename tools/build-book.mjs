// Builds static/book.json from the lichess chess-openings TSV files (a.tsv..e.tsv).
import fs from 'fs';
import { Chess } from 'chess.js';
const dir = process.argv[2];
const names = [], nameIdx = new Map(), pos = {};
const epd = c => c.fen().split(' ').slice(0, 4).join(' ');
let lines = 0;
for (const f of ['a', 'b', 'c', 'd', 'e']) {
  for (const row of fs.readFileSync(`${dir}/${f}.tsv`, 'utf8').split('\n').slice(1)) {
    if (!row.trim()) continue;
    const [eco, name, pgn] = row.split('\t');
    const c = new Chess();
    const sans = pgn.split(/\s+/).filter(t => t && !/^\d+\.+$/.test(t));
    try { for (const s of sans) { c.move(s); const k = epd(c); if (!(k in pos)) pos[k] = -1; } } catch { continue; }
    if (!nameIdx.has(name)) { nameIdx.set(name, names.length); names.push(`${eco} ${name}`); }
    const k = epd(c);
    // prefer the shortest line that ends here (the most general name for transpositions)
    if (pos[k] === -1 || sans.length < (pos[k + '#len'] ?? 1e9)) { pos[k] = nameIdx.get(name); pos[k + '#len'] = sans.length; }
    lines++;
  }
}
for (const k of Object.keys(pos)) if (k.endsWith('#len')) delete pos[k];
fs.writeFileSync(process.argv[3], JSON.stringify({ names, pos }));
console.log(lines, 'lines', Object.keys(pos).length, 'positions', names.length, 'names');
