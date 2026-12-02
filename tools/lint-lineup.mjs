// Sanity checks for public/lineup.json. Run by `npm run check` and the GitHub workflow. Exits 1 on any ERROR.
import { readFile } from 'node:fs/promises';
const L = JSON.parse(await readFile(new URL('../public/lineup.json', import.meta.url), 'utf8'));
const errs = [], warns = [];
const seenK = new Set(), seenN = new Set();
for (const c of L.channels) {
  const id = `${c.n} ${c.k}`;
  if (seenK.has(c.k)) errs.push(id + ': duplicate key'); seenK.add(c.k);
  if (seenN.has(c.n)) errs.push(id + ': duplicate channel number'); seenN.add(c.n);
  if (!L.groups.includes(c.group)) errs.push(id + ': group "' + c.group + '" is not in groups');
  if (!c.name || !c.fx || !c.desc || !c.q) errs.push(id + ': missing name/fx/desc/q');
  const q = c.q || '';
  if ((q.match(/\(/g) || []).length !== (q.match(/\)/g) || []).length) errs.push(id + ': unbalanced parentheses in q');
  if ((q.match(/"/g) || []).length % 2) errs.push(id + ': odd number of quotes in q');
  if (/\bAND\s*$|^\s*AND\b|\bOR\s*\)|\(\s*OR\b/.test(q)) errs.push(id + ': dangling AND/OR in q');
  if (c.must) try { new RegExp(c.must, 'i'); } catch { errs.push(id + ': bad "must" regex'); }
  if (!/collection:/.test(q) && !/ AND /.test(q) && c.gate !== false) warns.push(id + ': single-group search, relies only on the subject check');
}
for (const k of ['junk', 'ban', 'warBan']) try { new RegExp(L[k], 'i'); } catch { errs.push(k + ': bad regex'); }
const ids = new Set(L.channels.map(c => c.k)), pools = new Set((L.pools || []).map(p => p.k));
for (const b of [...L.blocks, ...L.events]) { for (const k of [].concat(b.ch)) if (!ids.has(k)) errs.push(`block/event "${b.name}": unknown channel ${k}`); if (b.pool && !pools.has(b.pool) && !ids.has(b.pool)) errs.push(`block/event "${b.name}": unknown pool ${b.pool}`); }
for (const g of L.groups) if (!L.channels.some(c => c.group === g)) warns.push('group "' + g + '" has no channels');
const fav = L.channels.filter(c => c.group === L.groups[0]).map(c => c.k);
for (const k of ['ntbts', 'mj', 'sponge']) if (!fav.includes(k)) errs.push('favorites section is missing ' + k);
warns.forEach(w => console.log('warn  ' + w)); errs.forEach(e => console.log('ERROR ' + e));
console.log(`${L.channels.length} channels, ${errs.length} errors, ${warns.length} warnings`);
process.exit(errs.length ? 1 : 0);
