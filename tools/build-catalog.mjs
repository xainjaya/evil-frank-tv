#!/usr/bin/env node
// Evil Frank TV catalog builder  (npm run catalog)
//
// 1. Reads the lineup (channels, block pools, events) from public/lineup.json.
// 2. Searches the Internet Archive for every pool, most-viewed first, up to 10,000 results each.
// 3. Reads every tape's file list and keeps every video a browser can play (runtime + views).
//    Specific channels pick first; "generic" ones (Movie Vault, Classic TV) get what's left,
//    so a western lands on Dusty Trails, not Movie Vault. A tape only airs on one channel.
// 4. Writes public/catalog/index.json + one file per pool (the site loads them as needed), and:
//      reports/lineup-report.md        footage per channel, days before repeats, what needs work
//      reports/schedule-december.csv   every program on every channel for the month
//
//   npm run catalog                            # everything (first run: a few hours; later runs reuse the cache)
//   npm run catalog -- --budget 90             # stop after ~90 minutes and save; run again to continue
//   npm run catalog -- --per 400               # quick build: at most 400 tapes per pool
//   npm run catalog -- --only cn,as            # rebuild some pools, keep the rest
//   npm run catalog -- --recheck 14            # re-check tapes older than 14 days (default 30)
//   npm run report                             # just redo the reports
//
// Without --per it works in two passes: first every channel gets its 300 most-viewed tapes (so the
// whole site works early), then every channel gets everything. When it stops early (--budget) it
// leaves a .catalog-more file; the GitHub workflow sees that and starts the next chunk.
// Needs Node 18+. Progress is cached in .catalog-cache.json, so an interrupted run picks up where it stopped.

import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(a => { const [k, ...v] = a.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const PER = args.per ? +args.per : Infinity, SEARCH = Math.min(10000, +(args.search || 10000)), MAX_EPS = +(args.eps || 25), CONC = +(args.conc || 4);
const RECHECK = +(args.recheck || 30) * 864e5, BUDGET = args.budget ? +args.budget * 6e4 : Infinity, T0 = Date.now();
const over = () => Date.now() - T0 > BUDGET;
const ONLY = args.only ? String(args.only).split(',') : null;
const BASE = process.env.IA_BASE || 'https://archive.org';
const UA = 'EvilFrankTV-catalog/2.0 (+https://evilfrank.com)';
const here = f => new URL('../' + f, import.meta.url);

const CFG = JSON.parse(await readFile(here('public/lineup.json'), 'utf8'));
await import(pathToFileURL(new URL('../public/assets/engine.js', import.meta.url).pathname).href);
const { create, prepPool } = globalThis.EFEngine;
const fixQ = q => 'mediatype:movies AND ' + q.replace('$VHS', CFG.vhs);
const JUNK = new RegExp(CFG.junk, 'i');
const maxSec = p => (p.max || 150) * 60;
const order = [...CFG.channels.filter(c => !c.generic), ...CFG.channels.filter(c => c.generic), ...CFG.pools];

const cache = await readFile(here('.catalog-cache.json'), 'utf8').then(JSON.parse).catch(() => ({}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 6) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { if (i >= tries) throw e; await sleep(3000 * 2 ** i); }
  }
}
async function search(q) {                                              // cached for a day so chunked runs don't re-search
  const ck = '__search:' + q, hit = cache[ck]; if (hit && Date.now() - hit.at < 864e5) return hit.v;
  const out = [], rows = 500;
  for (let page = 1; out.length < SEARCH && page <= SEARCH / rows; page++) {
    const r = await get(BASE + '/advancedsearch.php?q=' + encodeURIComponent(q) + '&fl[]=identifier&fl[]=title&fl[]=downloads&sort[]=downloads+desc&rows=' + rows + '&page=' + page + '&output=json');
    const docs = r?.response?.docs || [];
    for (const d of docs) out.push([d.identifier, String(Array.isArray(d.title) ? d.title[0] : d.title || d.identifier).slice(0, 90), +d.downloads || 0]);
    if (docs.length < rows) break;
    await sleep(800);
  }
  const v = out.filter(([id, t]) => !JUNK.test(id + ' ' + t)); cache[ck] = { at: Date.now(), v }; return v;
}
const parseLen = v => { if (v == null) return 0; v = String(v); return v.includes(':') ? v.split(':').reduce((a, x) => a * 60 + (+x || 0), 0) : parseFloat(v) || 0; };
const base = n => n.replace(/\.(mp4|m4v|webm|ogv|avi|mpg|mpeg|mkv|mov|flv|wmv)$/i, '').replace(/(\.ia|_512kb|\.h264)$/i, '');
async function videos(id) {
  const c = cache[id]; if (c && Date.now() - c.at < RECHECK) return c.v;
  const m = await get(BASE + '/metadata/' + encodeURIComponent(id)); let v = [];
  if (m && m.files && !m.is_dark) {
    const g = {};
    for (const f of m.files) {
      if (f.private || /thumb|sample|\.gif$/i.test(f.name)) continue;
      const b = base(f.name), G = g[b] || (g[b] = { len: 0, best: null, r: 9 });
      const L = parseLen(f.length); if (L > G.len) G.len = L;
      if (/\.(mp4|m4v|webm|ogv)$/i.test(f.name)) { const r = /\.ia\.mp4$|h\.264/i.test(f.name + ' ' + (f.format || '')) ? 0 : /\.mp4$/i.test(f.name) ? 1 : 2; if (r < G.r) { G.r = r; G.best = f.name; } }
    }
    v = Object.values(g).filter(x => x.best && x.len >= 20 && x.len <= 12 * 3600).sort((a, b) => a.best < b.best ? -1 : 1).map(x => [x.best, Math.round(x.len)]);
  }
  cache[id] = { at: Date.now(), v }; return v;
}

// ---------- build ----------
await mkdir(here('public/catalog'), { recursive: true });
const pools = {};
for (const f of await readdir(here('public/catalog')).catch(() => [])) if (f.endsWith('.json') && f !== 'index.json')
  try { const j = JSON.parse(await readFile(here('public/catalog/' + f), 'utf8')); pools[j.k] = j.items; } catch {}
let finished = true;
if (!args.report) {
  let saved = Date.now();
  const passes = isFinite(PER) ? [PER] : [300, Infinity];
  passLoop: for (const cap of passes) {
    console.log(`\n=== Pass: ${isFinite(cap) ? 'top ' + cap + ' tapes per channel' : 'every tape'} ===`);
    const seen = new Set();
    if (ONLY) for (const p of order) if (p.n && !ONLY.includes(p.k)) for (const r of pools[p.k] || []) seen.add(r[0]);
    for (const p of order) {
      if (ONLY && !ONLY.includes(p.k)) continue;
      if (over()) { finished = false; break passLoop; }
      process.stdout.write(`\n${p.n ? String(p.n).padStart(2) : '--'} ${p.name}: searching… `);
      let ids; try { ids = await search(fixQ(p.q)); } catch (e) { console.log('search failed (' + e.message + '), keeping the old list'); continue; }
      if (p.n) ids = ids.filter(([id]) => !seen.has(id) || p.k === 'ads');
      process.stdout.write(`${ids.length} found, checking `);
      const rows = []; let kept = 0, i = 0, done = 0, stopped = false;
      async function worker() {
        while (kept < cap && i < ids.length) {
          if (over()) { stopped = true; return; }
          const [id, title, views] = ids[i++];
          let v; try { v = await videos(id); } catch { continue; }
          if (++done % 100 === 0) process.stdout.write('.');
          if (!v.length) continue;
          kept++; if (p.n) seen.add(id);
          for (const [file, len] of v.slice(0, MAX_EPS)) rows.push([id, title, file, len, views]);
          if (Date.now() - saved > 60e3) { saved = Date.now(); await writeFile(here('.catalog-cache.json'), JSON.stringify(cache)); }
        }
      }
      await Promise.all(Array.from({ length: CONC }, worker));
      rows.sort((a, b) => (a[0] + a[2] < b[0] + b[2] ? -1 : 1));
      const hrs = rows.reduce((s, r) => s + r[3], 0) / 3600;
      console.log(` ${kept} tapes, ${rows.length} videos, ${hrs.toFixed(0)} hours${stopped ? ' (time is up, saved what we have)' : ''}  [${((Date.now() - T0) / 6e4).toFixed(0)} min]`);
      if (rows.length && (!pools[p.k] || rows.length >= pools[p.k].length || !stopped)) { pools[p.k] = rows; await writeFile(here('public/catalog/' + p.k + '.json'), JSON.stringify({ k: p.k, items: rows })); }
      if (stopped) { finished = false; break passLoop; }
    }
  }
  await writeFile(here('.catalog-cache.json'), JSON.stringify(cache));
  const known = new Set(order.map(p => p.k));
  for (const f of await readdir(here('public/catalog'))) if (f !== 'index.json' && !known.has(f.replace(/\.json$/, ''))) await unlink(here('public/catalog/' + f));
  await unlink(here('public/catalog.json')).catch(() => {});             // old single-file format
  if (finished) await unlink(here('.catalog-more')).catch(() => {}); else await writeFile(here('.catalog-more'), new Date().toISOString());
  console.log(finished ? '\nCatalog complete.' : '\nOut of time for this run; progress saved. Run again to continue.');
}
const index = { v: 4, built: new Date().toISOString(), complete: finished, pools: {} };
for (const p of order) if (pools[p.k]) index.pools[p.k] = { videos: pools[p.k].length, hours: Math.round(pools[p.k].reduce((s, r) => s + r[3], 0) / 3600) };
if (!args.report || !existsSync(here('public/catalog/index.json'))) await writeFile(here('public/catalog/index.json'), JSON.stringify(index));
console.log(`\nCatalog: ${Object.keys(index.pools).length} pools, ${Object.values(index.pools).reduce((s, x) => s + x.videos, 0)} videos, ${Object.values(index.pools).reduce((s, x) => s + x.hours, 0)} hours.`);

// ---------- report + December schedule ----------
const prepped = {};
for (const p of order) if (pools[p.k]) prepped[p.k] = prepPool(pools[p.k].filter(r => !JUNK.test(r[0] + ' ' + r[1])).map(r => ({ id: r[0], title: r[1], file: r[2], len: r[3], dl: r[4] || 0 })), maxSec(p));
const getPool = k => prepped[k] || null;
const E = create(CFG);
const off = (CFG.utcOffset ?? -6) * 36e5;
const local = t => new Date(t + off).toISOString().slice(0, 16).replace('T', ' ');
const fmtH = s => Math.round(s / 3600).toLocaleString('en-US') + 'h';
const csvq = v => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : v;
const csv = ['channel,start_local,end_local,block,title,runtime_min,views,identifier,file,start_offset_sec,url'];
let totalSec = 0, totalVideos = 0;
const rows = [], empty = [], thin = [];
for (const c of CFG.channels) {
  const P = prepped[c.k], sec = P ? P.items.reduce((s, x) => s + x.len, 0) : 0, days = P ? E.freshDays(c, getPool) : 0;
  totalSec += sec; totalVideos += P ? P.items.length : 0;
  if (!P) empty.push(c); else if (days < 7) thin.push([c, days]);
  rows.push(`| ${c.n} | ${c.name} | ${P ? P.items.length.toLocaleString('en-US') : 0} | ${fmtH(sec)} | ${(sec / 86400).toFixed(1)} | ${days ? days.toFixed(0) : '—'} |`);
  for (const p of E.programs(c, E.dayStart(0), E.dayStart(31), getPool))
    csv.push([c.n + ' ' + c.name, local(p.start), local(p.end), p.block || (p.prime ? 'Prime time' : ''), p.title, Math.round(p.len / 6e4), p.dl ?? '', p.id ?? '', p.file ?? '', p.off || 0, p.id ? 'https://archive.org/details/' + p.id : ''].map(csvq).join(','));
}
const md = ['# Evil Frank TV lineup report', '',
  `Built ${new Date().toISOString().slice(0, 16)} UTC. Schedule times are UTC${CFG.utcOffset ?? -6}.`, '',
  `**${CFG.channels.length} channels · ${totalVideos.toLocaleString('en-US')} videos · ${fmtH(totalSec)} of footage = ${(totalSec / 86400).toFixed(0)} days of non-stop TV.**`, '',
  '"Fresh days" = how long a channel runs before its main shuffle comes back round (then it reshuffles, so the order is never the same twice).', '',
  '| Ch | Channel | Videos | Footage | Days of footage | Fresh days |', '|---|---|---|---|---|---|', ...rows,
  '', '## Block pools', '', '| Pool | Videos | Footage |', '|---|---|---|',
  ...CFG.pools.map(p => { const P = prepped[p.k]; return `| ${p.name} | ${P ? P.items.length : 0} | ${fmtH(P ? P.items.reduce((s, x) => s + x.len, 0) : 0)} |`; }),
  '', '## Programming blocks', '',
  ...CFG.blocks.map(b => `- **${b.name}** on ${[].concat(b.ch).join(', ')}: ${b.days ? 'days ' + b.days : b.dates ? 'on ' + b.dates : 'every day'} ${b.from}–${b.to}${b.pool ? ', from ' + b.pool : ''}${b.mode ? ' (' + b.mode + ')' : ''}`),
  '', '## Special events', '', ...CFG.events.map(e => `- **${e.name}**: ${e.from} → ${e.to} on ${[].concat(e.ch).join(', ')}`),
  '', '## Most-viewed tapes per channel (prime time plays these)', '',
  ...CFG.channels.filter(c => prepped[c.k]).map(c => `- **${c.n} ${c.name}**: ` + prepped[c.k].lists.best.slice(0, 5).map(i => prepped[c.k].items[i]).map(x => `${x.title} (${(x.dl || 0).toLocaleString('en-US')} views)`).join('; '))];
if (empty.length || thin.length) md.push('', '## Needs attention', '', ...empty.map(c => `- **${c.n} ${c.name}**: no playable tapes. Loosen its search (q) in public/lineup.json.`),
  ...thin.map(([c, d]) => `- **${c.n} ${c.name}**: only ${d.toFixed(1)} fresh days. Widen its search, or it will reshuffle often.`));
await mkdir(here('reports'), { recursive: true });
await writeFile(here('reports/lineup-report.md'), md.join('\n') + '\n');
await writeFile(here('reports/schedule-december.csv'), csv.join('\n') + '\n');
console.log(`Total: ${(totalSec / 86400).toFixed(0)} days of footage across ${CFG.channels.length} channels.`);
console.log(`Wrote reports/lineup-report.md and reports/schedule-december.csv (${csv.length - 1} programs).`);
