// Writes the FULL list of tapes, one readable file per channel: reports/all-tapes/<channel>.txt
// One line per tape: views | length | id | title  (tapes split into parts or files are merged into one line).
// Flags in front of a line show what live TV would skip: SERIES (series set / compilation / rip) , LONG (>3h), SHORT (<4 min).
import { readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const here = p => fileURLToPath(new URL('../' + p, import.meta.url));
const L = JSON.parse(await readFile(here('public/lineup.json'), 'utf8'));
const live = L.liveJunk ? new RegExp(L.liveJunk, 'i') : null, junk = new RegExp(L.junk, 'i');
const chan = Object.fromEntries(L.channels.map(c => [c.k, c]));
await rm(here('reports/all-tapes'), { recursive: true, force: true });
await mkdir(here('reports/all-tapes'), { recursive: true });
const hm = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? h + 'h' + String(m).padStart(2, '0') : m + 'm'; };
const idx = []; let total = 0;
for (const f of (await readdir(here('public/catalog'))).sort()) {
  if (f === 'index.json' || !f.endsWith('.json')) continue;
  const j = JSON.parse(await readFile(here('public/catalog/' + f), 'utf8')), k = j.k || f.replace(/\.json$/, '');
  const by = new Map();
  for (const [id, title, , len, dl] of j.items) { const t = String(title || '').replace(/\s*[\(\[]?part \d+ of \d+[\)\]]?\s*$/i, ''); const e = by.get(id) || { id, t, len: 0, dl: dl || 0 }; e.len += len || 0; by.set(id, e); }
  const rows = [...by.values()].sort((a, b) => b.dl - a.dl), c = chan[k], strict = live && !(c && c.lj === false);
  const out = rows.map(r => {
    const fl = []; if (junk.test(r.id + ' ' + r.t)) fl.push('JUNK');
    if (strict) { if (live.test(r.id + ' ' + r.t)) fl.push('SERIES'); if (r.len > 10800) fl.push('LONG'); if (r.len < 240) fl.push('SHORT'); }
    return (fl.length ? '[' + fl.join(',') + '] ' : '') + r.dl + ' | ' + hm(r.len) + ' | ' + r.id + ' | ' + r.t;
  });
  await writeFile(here('reports/all-tapes/' + k + '.txt'), '# ' + (c ? 'Ch ' + c.n + ' ' + c.name : k) + ' (' + k + '): ' + rows.length + ' tapes\n# [flags] views | length | archive id | title\n' + out.join('\n') + '\n');
  idx.push('- ' + (c ? c.n + ' ' + c.name : k) + ' (' + k + '): ' + rows.length + ' tapes, ' + out.filter(x => x.startsWith('[')).length + ' flagged'); total += rows.length;
}
await writeFile(here('reports/all-tapes/_index.md'), '# All tapes (' + total.toLocaleString() + ')\n\nOne file per channel, most-watched first. Flags show what live TV skips.\n\n' + idx.join('\n') + '\n');
console.log('wrote reports/all-tapes: ' + idx.length + ' channels, ' + total + ' tapes');
