// Checks every channel search against the real Internet Archive and prints a table of how many tapes each finds.
// Run by the GitHub workflow before the first catalog chunk (result shows in the run's summary page), or: npm run verify
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const BASE = process.env.IA_BASE || 'https://archive.org';
const here = f => new URL('../' + f, import.meta.url);
const CFG = JSON.parse(await readFile(here('public/lineup.json'), 'utf8'));
const fixQ = q => 'mediatype:movies AND ' + q.replace('$VHS', CFG.vhs);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function count(q) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(BASE + '/advancedsearch.php?q=' + encodeURIComponent(q) + '&fl[]=identifier&rows=0&output=json', { headers: { 'User-Agent': 'EvilFrankTV-verify/1.0' } });
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      if (!r.ok) return -1;                                               // the archive rejected the query itself (syntax)
      return (await r.json()).response.numFound;
    } catch { await sleep(3000 * 2 ** i); }
  }
  return -2;
}
const rows = [];
for (const c of [...CFG.channels, ...CFG.pools]) {
  const strict = await count(fixQ(c.q)); await sleep(600);
  let loose = null;
  if (strict < 40 && c.q.includes('$VHS')) { loose = await count(fixQ(c.q.replace(/ AND \$VHS/g, ''))); await sleep(600); }
  const best = Math.max(strict, loose ?? 0);
  rows.push({ n: c.n ?? '-', name: c.name, strict, loose, best, flag: strict === -1 ? 'SEARCH REJECTED' : strict === -2 ? 'ARCHIVE NOT ANSWERING' : best === 0 ? 'EMPTY' : best < 40 ? 'THIN' : 'ok' });
}
const bad = rows.filter(r => r.flag !== 'ok');
const md = ['# Channel search check', '', `${rows.length} searches: ${rows.length - bad.length} fine, ${bad.length} need a look.`, '',
  '| Ch | Channel | Tapes found | If loosened | Status |', '|---|---|---|---|---|',
  ...[...bad, ...rows.filter(r => r.flag === 'ok')].map(r => `| ${r.n} | ${r.name} | ${r.strict} | ${r.loose ?? ''} | ${r.flag} |`)].join('\n');
console.log(md);
await mkdir(here('reports'), { recursive: true }); await writeFile(here('reports/verify.md'), md + '\n');
