// Spot-checks the built catalog against the real Internet Archive and measures how often things repeat.
//   1. Playability: asks the archive for the first bytes of a few videos per channel. Dead or non-video files are removed.
//   2. Repeats: simulates the next 14 days of every channel and reports repeated tapes and channels that will repeat soon.
// Usage: node tools/audit-catalog.mjs [--sample 3] [--budget 10]   (the GitHub workflow runs this after each build chunk)
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const args = Object.fromEntries(process.argv.slice(2).map((a, i, r) => a.startsWith('--') ? [a.slice(2), r[i + 1] && !r[i + 1].startsWith('--') ? r[i + 1] : true] : []).filter(Boolean));
const SAMPLE = +(args.sample || 3), BUDGET = +(args.budget || 10) * 6e4, T0 = Date.now();
const BASE = process.env.IA_BASE || 'https://archive.org';
const here = f => new URL('../' + f, import.meta.url);
const CFG = JSON.parse(await readFile(here('public/lineup.json'), 'utf8'));
await import(pathToFileURL(new URL('../public/assets/engine.js', import.meta.url).pathname).href);
const { create, prepPool } = globalThis.EFEngine;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dl = (id, name) => BASE + '/download/' + encodeURIComponent(id) + '/' + name.split('/').map(encodeURIComponent).join('/');
const files = (await readdir(here('public/catalog')).catch(() => [])).filter(f => f.endsWith('.json') && f !== 'index.json');
const pools = {};
for (const f of files) { const j = JSON.parse(await readFile(here('public/catalog/' + f), 'utf8')); pools[j.k] = j.items; }
if (!Object.keys(pools).length) { console.log('No catalog yet, nothing to audit.'); process.exit(0); }

async function probe(id, file) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(dl(id, file), { headers: { Range: 'bytes=0-2047', 'User-Agent': 'EvilFrankTV-audit/1.0' }, redirect: 'follow' });
      if (r.status === 429 || r.status >= 500) { await sleep(2500 * (i + 1)); continue; }
      if (r.status !== 200 && r.status !== 206) return 'HTTP ' + r.status;
      const ct = r.headers.get('content-type') || '';
      const buf = new Uint8Array(await r.arrayBuffer());
      if (/text\/html|json/.test(ct)) return 'not a video (' + ct + ')';
      if (/\.(mp4|m4v)$/i.test(file) && buf.length > 8 && String.fromCharCode(...buf.slice(4, 8)) !== 'ftyp' && String.fromCharCode(...buf.slice(4, 8)) !== 'moov') return 'not a valid mp4';
      return null;
    } catch { await sleep(2000); }
  }
  return 'no answer';                                                        // archive busy: not counted as a dead file
}
const dead = new Map(), noAnswer = new Set(), flagged = [];
let checked = 0, timedOut = false;
outer: for (const [k, rows] of Object.entries(pools)) {
  const byId = new Map(); for (const r of rows) if (!byId.has(r[0])) byId.set(r[0], r);
  const list = [...byId.values()], pick = [];
  const step = Math.max(1, Math.floor(list.length / SAMPLE));
  for (let i = 0; i < list.length && pick.length < SAMPLE; i += step) pick.push(list[i]);
  let fails = 0;
  for (const r of pick) {
    if (Date.now() - T0 > BUDGET) { timedOut = true; break outer; }
    const why = await probe(r[0], r[2]); checked++;
    if (why === 'no answer') { noAnswer.add(k); continue; }
    if (why) { fails++; dead.set(r[0], why); }
    await sleep(300);
  }
  if (pick.length && fails === pick.length) flagged.push([k, pick.length]);
}
// remember dead tapes so later catalog builds never put them back
const deadFile = here('tools/dead-tapes.json');
const deadAll = new Set(JSON.parse(await readFile(deadFile, 'utf8').catch(() => '[]')));
for (const id of dead.keys()) deadAll.add(id);
await writeFile(deadFile, JSON.stringify([...deadAll].sort()));
// remove dead tapes from the catalog files
const changed = new Set();
for (const [k, rows] of Object.entries(pools)) {
  const keep = rows.filter(r => !dead.has(r[0]));
  if (keep.length !== rows.length) { pools[k] = keep; changed.add(k); await writeFile(here('public/catalog/' + k + '.json'), JSON.stringify({ k, items: keep })); }
}
if (changed.size) {
  try { const ix = JSON.parse(await readFile(here('public/catalog/index.json'), 'utf8'));
    for (const k of changed) if (ix.pools[k]) ix.pools[k] = { videos: pools[k].length, hours: Math.round(pools[k].reduce((s, r) => s + r[3], 0) / 3600) };
    await writeFile(here('public/catalog/index.json'), JSON.stringify(ix)); } catch {}
}

// ---- repeat check: simulate 14 days ----
const prepped = {};
const maxSec = p => (p.max || 150) * 60;
for (const p of [...CFG.channels, ...CFG.pools]) if (pools[p.k]) prepped[p.k] = prepPool(pools[p.k].map(r => ({ id: r[0], title: r[1], file: r[2], len: r[3], dl: r[4] || 0 })), maxSec(p));
const getPool = k => prepped[k] || null;
const E = create(CFG), DAYS = 14;
const norm = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
const rep = [];
for (const c of CFG.channels) {
  if (!prepped[c.k]) { rep.push({ c, empty: true }); continue; }
  const ps = E.programs(c, E.dayStart(0), E.dayStart(DAYS), getPool).filter(p => p.id);
  const seenId = new Map(), seenTitle = new Map(); let sameTape = 0, sameShow = 0;
  for (const p of ps) { const key = p.id + '|' + (p.off || 0); if (seenId.has(key)) sameTape++; seenId.set(key, 1); const t = norm(String(p.title).replace(/\s*[\(\[]?part \d+ of \d+[\)\]]?\s*$/i, '')); if (t.length > 6) { if (seenTitle.has(t) && !seenId.has(key + 'x')) sameShow++; seenTitle.set(t, 1); } }
  rep.push({ c, shows: ps.length, sameTape, fresh: E.freshDays(c, getPool), tapes: prepped[c.k].items.length });
}
const worst = rep.filter(r => !r.empty).sort((a, b) => b.sameTape / Math.max(1, b.shows) - a.sameTape / Math.max(1, a.shows));
const md = ['# Catalog audit', '',
  `Playability: checked ${checked} videos${timedOut ? ' (stopped early: time limit)' : ''}. ${dead.size} dead or broken files removed from the catalog.` + (noAnswer.size ? ` The archive didn't answer for ${noAnswer.size} channels; they were not counted as broken.` : ''), '',
  ...(flagged.length ? ['**Channels where every sampled video failed (look at these first):** ' + flagged.map(f => f[0]).join(', '), ''] : []),
  ...(dead.size ? ['## Removed files', '', ...[...dead].slice(0, 60).map(([id, why]) => `- ${id}: ${why}`), ''] : []),
  `## Repeats in the next ${DAYS} days`, '',
  `Channels that will show the same tape twice inside ${DAYS} days (more tapes or looser searches fix this):`, '',
  '| Ch | Channel | Tapes | Fresh days | Repeats in 14 days |', '|---|---|---|---|---|',
  ...worst.filter(r => r.sameTape > 0 || r.fresh < DAYS).slice(0, 80).map(r => `| ${r.c.n} | ${r.c.name} | ${r.tapes} | ${r.fresh.toFixed(0)} | ${r.sameTape} of ${r.shows} |`),
  ...(rep.filter(r => r.empty).length ? ['', '## Empty channels (no tapes at all)', '', ...rep.filter(r => r.empty).map(r => `- ${r.c.n} ${r.c.name}`)] : [])].join('\n');
console.log(md);
await mkdir(here('reports'), { recursive: true }); await writeFile(here('reports/audit.md'), md + '\n');
