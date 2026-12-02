// Evil Frank TV schedule engine (v2). Shared by the site (assets/app.js) and tools/build-catalog.mjs.
//
// Every channel is programmed one day at a time, midnight to midnight (UTC-6), and each day is
// worked out on its own, so any date — tomorrow or five years from now — costs the same to compute.
// Where a day starts in each tape pool comes from how much airtime that pool gets per week, so the
// channel walks through the whole pool before anything comes back round; each pass reshuffles.
//
// Programming rules come from lineup.json:
//   blocks    recurring slots (e.g. Action Hour weekdays 5–7 PM) with their own pool and mode
//   events    dated takeovers (e.g. Christmas Eve) that override blocks
//   primetime every channel plays its most-viewed tapes in this window
//   modes     normal = shuffled · best = most-viewed first · marathon = episodes in order
(function (G) {
  const DAY = 864e5, MIN = 6e4, FIVE = 3e5, STEP = 10 * MIN;
  const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const shuffle = (a, seed) => { const r = rng(seed); for (let i = a.length - 1; i > 0; i--) { const j = r() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const hm = s => { const [h, m] = String(s).split(':').map(Number); return (h * 60 + (m || 0)) * MIN; };
  const mod = (a, n) => ((a % n) + n) % n;

  // Split one pool into the views the scheduler needs. Tapes longer than maxSec are cut into
  // equal parts that air as separate programs ("Part 1 of 3"), so no footage is wasted.
  function prepPool(raw, maxSec = 9000) {
    const items = [];
    for (const it of raw) {
      if (!(it.len > 20)) continue;
      const n = Math.ceil(it.len / maxSec);
      if (n <= 1) { items.push(it); continue; }
      const pl = Math.ceil(it.len / n);
      for (let p = 0; p < n; p++) items.push({ ...it, title: it.title + ' (Part ' + (p + 1) + ' of ' + n + ')', off: p * pl, len: Math.min(pl, it.len - p * pl), part: p + 1, parts: n });
    }
    const n = items.length, idx = items.map((_, i) => i);
    const byViews = [...idx].sort((a, b) => (items[b].dl || 0) - (items[a].dl || 0) || (items[a].id < items[b].id ? -1 : 1));
    const topN = n < 24 ? n : Math.max(8, Math.round(n * 0.15));
    const best = byViews.slice(0, topN);                                   // prime time + "best" blocks
    const bestSet = new Set(best);
    const rest = n < 24 ? idx : idx.filter(i => !bestSet.has(i));          // everything else, shuffled
    const eps = {}; for (const it of items) eps[it.id] = (eps[it.id] || 0) + 1;
    let mar = idx.filter(i => eps[items[i].id] >= 3);
    if (mar.length < 10) mar = idx;
    const mk = i => items[i].id + ' ' + (items[i].file || '') + ' ' + String(items[i].off || 0).padStart(6, '0');
    mar.sort((a, b) => mk(a).localeCompare(mk(b), 'en', { numeric: true }));      // natural order: s1e2 before s1e10
    const avg = l => l.length ? l.reduce((s, i) => s + Math.max(60, items[i].len), 0) / l.length * 1000 + 2 * MIN : 30 * MIN;
    return { items, lists: { normal: rest, best, marathon: mar }, avg: { normal: avg(rest), best: avg(best), marathon: avg(mar) }, orders: {} };
  }

  function create(cfg) {
    const off = (cfg.utcOffset ?? -6) * 36e5;
    const EPOCH = Date.UTC(2026, 11, 1) - off;                             // Tue Dec 1 2026, local midnight
    const dayIndex = t => Math.floor((t - EPOCH) / DAY), dayStart = d => EPOCH + d * DAY;
    const parts = d => { const x = new Date(dayStart(d) + off); return { wd: x.getUTCDay(), md: String(x.getUTCMonth() + 1).padStart(2, '0') + '-' + String(x.getUTCDate()).padStart(2, '0') }; };
    const abs = s => { const m = String(s).match(/(\d+)-(\d+)-(\d+)T(\d+):(\d+)/); return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) - off; };
    const blocks = (cfg.blocks || []).map(b => ({ ...b, f: hm(b.from), t: hm(b.to), days: b.days != null ? String(b.days).split(',').map(Number) : null, dates: b.dates ? [].concat(b.dates) : null, chs: [].concat(b.ch) }));
    const events = (cfg.events || []).map(e => ({ ...e, a: abs(e.from), b: abs(e.to), chs: [].concat(e.ch) }));
    const PT = cfg.primetime ? { f: hm(cfg.primetime.from), t: hm(cfg.primetime.to) } : null;
    const bfor = k => blocks.filter(b => b.chs.includes(k) || b.chs.includes('*'));
    const efor = k => events.filter(e => e.chs.includes(k) || e.chs.includes('*'));
    const dayOk = (b, d) => { const p = parts(d); return (!b.days || b.days.includes(p.wd)) && (!b.dates || b.dates.includes(p.md)); };
    const span = (b, d) => { const s = dayStart(d) + b.f; return [s, dayStart(d) + b.t + (b.t <= b.f ? DAY : 0)]; };

    function blockAt(c, t, noEvents) {
      if (!noEvents) for (const e of efor(c.k)) if (t >= e.a && t < e.b) return { name: e.name, pool: e.pool || c.k, mode: e.mode || 'best', start: e.a, end: e.b, event: e };
      const d = dayIndex(t); let hit = null;
      for (const b of bfor(c.k)) for (const dd of [d - 1, d]) {
        if (!dayOk(b, dd)) continue; const [s, e] = span(b, dd);
        if (t >= s && t < e) hit = { name: b.name, pool: b.pool || c.k, mode: b.mode || 'normal', start: s, end: e };
      }
      if (hit) return hit;
      if (PT) { const s = dayStart(d) + PT.f, e = dayStart(d) + PT.t; if (t >= s && t < e) return { name: null, pool: c.k, mode: 'best', prime: true, start: s, end: e }; }
      return { name: null, pool: c.k, mode: 'normal' };
    }
    function nextEdge(c, t) {
      let m = dayStart(dayIndex(t) + 1); const d = dayIndex(t);              // midnight is always an edge
      for (const e of efor(c.k)) for (const x of [e.a, e.b]) if (x > t && x < m) m = x;
      for (const b of bfor(c.k)) for (const dd of [d - 1, d, d + 1]) { if (!dayOk(b, dd)) continue; for (const x of span(b, dd)) if (x > t && x < m) m = x; }
      if (PT) for (const x of [dayStart(d) + PT.f, dayStart(d) + PT.t]) if (x > t && x < m) m = x;
      return m;
    }

    // Airtime each pool+mode gets on this channel per weekday (ignores dated events), in ms.
    const airC = {};
    function airtime(c) {
      if (airC[c.k]) return airC[c.k];
      const out = {};                                                     // key -> [7 weekdays] ms
      for (let d = 0; d < 7; d++) {                                       // one week of weekly blocks
        const wd = parts(d).wd;
        for (let t = dayStart(d); t < dayStart(d + 1); t += STEP) {
          const b = blockAt(c, t, true), key = b.pool + '|' + b.mode;
          (out[key] || (out[key] = [0, 0, 0, 0, 0, 0, 0]))[wd] += STEP;
        }
      }
      return airC[c.k] = out;
    }
    // Index of the first tape this channel plays from pool+mode on day d, counted from Dec 1 2026.
    function startPick(c, key, P, mode, d) {
      const per = airtime(c)[key]; if (!per) return hash(c.k + key + d) % 997;
      const week = per.reduce((a, b) => a + b, 0), w = Math.floor(d / 7), r = mod(d, 7);
      let ms = w * week; for (let i = 0; i < r; i++) ms += per[parts(i).wd];
      return Math.floor(ms / P.avg[mode] * 1.2);                           // 20% headroom so days never overlap
    }
    function pickAt(c, P, mode, n) {                                     // n-th pick ever from this list
      const L = P.lists[mode]; if (!L.length) return null;
      if (mode !== 'normal') return P.items[L[mod(n, L.length)]];
      const cyc = Math.floor(n / L.length), key = c.k + '|' + cyc;
      const o = P.orders[key] || (P.orders[key] = shuffle([...L], hash(c.k + '|' + cyc)));
      if (Object.keys(P.orders).length > 64) for (const k in P.orders) { if (k !== key) { delete P.orders[k]; break; } }
      return P.items[o[mod(n, L.length)]];
    }

    const memo = new Map();
    function day(c, d, getPool) {
      const mk = c.k + '@' + d; if (memo.has(mk)) return memo.get(mk);
      const end = dayStart(d + 1), out = [], cursors = {}; let t = dayStart(d), guard = 0;
      while (t < end && guard++ < 4000) {
        const b = blockAt(c, t), edge = nextEdge(c, t);
        if (edge - t < 6 * MIN) { out.push({ kind: 'break', start: t, end: edge, len: 0, title: 'Station break', block: b.name, pool: b.pool, prime: !!b.prime, event: !!b.event }); t = edge; continue; }
        let pk = b.pool, P = getPool(pk); if (!P || !P.items.length) { pk = c.k; P = getPool(pk); }
        if (!P || !P.items.length) { out.push({ kind: 'break', start: t, end: edge, len: 0, title: 'No signal', pool: pk }); t = edge; continue; }
        const mode = b.mode in P.lists ? b.mode : 'normal', ck = pk + '|' + mode + (b.event ? '|' + b.event.name : '');
        if (!(ck in cursors)) cursors[ck] = b.event
          ? Math.floor((t - b.event.a) / P.avg[mode]) + hash(c.k) % Math.max(1, P.lists[mode].length)
          : startPick(c, b.pool + '|' + b.mode, P, mode, d);
        const it = pickAt(c, P, mode, cursors[ck]++);
        let len = Math.min(it.len * 1000, edge - t), trim = len < it.len * 1000;
        let pe = trim ? t + len : Math.ceil((t + len + 45e3) / FIVE) * FIVE;
        if (pe > edge) pe = edge;
        out.push({ kind: 'show', start: t, end: pe, len, id: it.id, title: it.title, file: it.file, off: it.off || 0, part: it.part || 0, parts: it.parts || 0, dl: it.dl || 0,
          pool: pk, block: b.name, mode, prime: !!b.prime, event: !!b.event, trim });
        t = pe;
      }
      memo.set(mk, out); if (memo.size > 600) memo.delete(memo.keys().next().value);
      return out;
    }
    function programs(c, a, b, getPool) {
      const out = [];
      for (let d = dayIndex(a); d <= dayIndex(b - 1); d++) for (const p of day(c, d, getPool)) if (p.end > a && p.start < b) out.push(p);
      return out;
    }
    function starts(c, a, b) {
      const out = []; let t = a, g = 0;
      while (g++ < 300) { const e = nextEdge(c, t); if (e >= b) break; const bl = blockAt(c, e); if (bl.name && bl.start === e) out.push({ ...bl, event: !!bl.event, at: e }); t = e; }
      return out;
    }
    // Days of fresh TV before the channel's main pool comes round again.
    function freshDays(c, getPool) {
      const P = getPool(c.k); if (!P) return 0; const per = airtime(c)[c.k + '|normal']; if (!per) return 0;
      const weekMs = per.reduce((a, b) => a + b, 0); if (!weekMs) return 0;
      const picksPerDay = weekMs / 7 / P.avg.normal * 1.2;
      return P.lists.normal.length / picksPerDay;
    }
    function reset() { memo.clear(); for (const k in airC) delete airC[k]; }
    return { EPOCH, dayIndex, dayStart, blockAt, nextEdge, programs, day, starts, freshDays, reset, hash, shuffle };
  }
  G.EFEngine = { create, prepPool, hash, shuffle };
})(typeof globalThis !== 'undefined' ? globalThis : window);
