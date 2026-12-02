# Evil Frank TV

88 live cable channels of forgotten VHS tapes and recorded TV, streamed from the Internet Archive.
The schedule runs on the clock like real cable: everyone sees the same show at the same moment.
Prime time plays Frank's picks (the most-watched tapes), there are programming blocks (Thunder Hour, Night Ghouls,
Cereal Killer Saturday…) and dated events (Frankmas Eve Takeover, New Year's Evil), and
the schedule can run for years: every day is worked out on its own, and each channel plays its
whole pool before anything comes back round (then it reshuffles). Channels use their real names, with an Evil Frank parody name shown as "aka" (switch in Settings). Evil Frank TV is an unofficial fan project and is not affiliated with any of those channels.

## Layout

```
public/                  ← the website (this is what Cloudflare Pages serves)
  index.html             page markup
  lineup.json            channels, blocks, events: edit this to change programming
  catalog/               index.json + one file per channel: every tape, video file, runtime, views
                         (made by npm run catalog; the site loads each channel's file when needed)
  assets/styles.css      Netflix/Discord layout with a 90s VHS/CRT skin
  assets/fonts/          self-hosted VT323, Anton and Inter (SIL Open Font License)
  assets/app.js          the intro, player, channel list, guide, schedule, reminders
  assets/engine.js       the scheduler (shared with the catalog builder)
  icons/                 favicon, app icons, og.png share image
  404.html  robots.txt  sitemap.xml  manifest.webmanifest
  _headers               security + cache headers for Cloudflare Pages
tools/
  build-catalog.mjs      builds public/catalog/ and the reports (GitHub runs this for you)
  dev-server.mjs         local test server (applies the same headers as production)
reports/                 lineup-report.md and schedule-december.csv (not committed)
.github/workflows/       builds the catalog in chunks + weekly refresh
```

No dependencies. Needs Node 18 or newer.

## Launch (nothing to run on your computer)

GitHub builds the tape catalog for you, and Cloudflare publishes the site every time it changes.

1. **Put the folder on GitHub.** Easiest: GitHub Desktop → File → Add local repository → pick this
   folder → Publish repository (e.g. `samappl/evil-frank-tv`). If you upload through the GitHub
   website instead, check that `.github/workflows/catalog.yml` made it up (some browsers skip
   folders starting with a dot); if not, use Add file → Create new file with that exact name and
   paste the file's contents in.
2. **Let the robot commit**: repo → Settings → Actions → General → Workflow permissions →
   *Read and write permissions* → Save.
3. **Start the first build**: repo → Actions → *Build catalog* → Run workflow. It works in
   ~90-minute chunks and starts the next chunk by itself. After the first chunk every channel has
   its 300 most-watched tapes; later chunks add everything else. Each chunk commits, so the site
   fills up as it goes. Every Monday it refreshes on its own.
4. **Cloudflare Pages**: Workers & Pages → Create → Pages → Connect to Git → pick the repo.
   Framework preset *None*, build command *empty*, **build output directory `public`**. Deploy.
5. **Domain**: in the Pages project → Custom domains → add `evilfrank.com` (this replaces whatever
   is on evilfrank.com now).

The site works straight away: until the first chunk lands it searches archive.org live, which is
slower but fine. To see what you've got, open the latest *Build catalog* run in the Actions tab:
its log ends with the total days of footage. Settings → Signal check on the site shows the same.

### Optional: build on your own computer

`npm run catalog` (Node 18+) does the same build locally and also writes `reports/lineup-report.md`
(footage and "fresh days" per channel, most-watched tapes, channels that need attention) and
`reports/schedule-december.csv` (every program of the month). `npm run dev` serves the site at
http://localhost:8080 with the same security headers as Cloudflare.

## Changing the programming

Everything is in `public/lineup.json` (times are UTC-6, days 0 = Sunday):

- **channels**: number `n`, key `k`, `name` (shown on the site), `group` (sidebar section), `desc`,
  Internet Archive search `q` (`$VHS` adds the "taped off TV" words), optional `max` (tapes longer
  than this many minutes are split into parts), `slot` (block length when there's no catalog) and
  `generic: true` for catch-all channels that should only get tapes no other channel claimed.
- **pools**: extra tape pools used only by blocks (Nick at Nite, SNICK, horror hosts…).
- **blocks**: recurring programming, e.g. Thunder Hour on Toon Inferno weekdays 5–7 PM. `days` or
  `dates` limit when it runs; `pool` swaps in other tapes; `mode` is `best` (most-watched first)
  or `marathon` (episodes in order).
- **events**: one-off takeovers with exact start and end times.
- **primetime**: when every channel plays its most-watched tapes first.
- **junk**: filter for screen recordings, Minecraft videos and similar uploads.

After changing a search: `npm run catalog -- --only <key>`. After changing blocks or events only:
`npm run report` to check the new schedule, then push.

## When something's wrong

Open **Settings → Signal check**. It tests each step and says which one fails.

- **Search failed** but the catalog loaded: fine, the catalog means search isn't needed.
- **Video failed**: some school/work networks block archive.org, or that tape is broken. Broken
  tapes are skipped automatically for that viewer and dropped from the catalog by the weekly refresh.
- **Couldn't load the channel lineup**: the site was opened as a file. Use `npm run dev`.
- **No catalog** on the live site: the site still works by searching archive.org live, but it's
  slower and can get rate-limited. Build and commit the catalog.

## Content policy

The site hosts no video. Every tape streams from archive.org and links back to its source page.
If a rights holder removes a tape from the Internet Archive, the next weekly refresh drops it.

## Quality rules (what keeps junk out)

- Broadcasts only: commercial-only tapes and compilations, bumpers, trailers, promos, clips, AI uploads, gameplay and screen recordings are filtered by the `junk` pattern in `public/lineup.json`.
- `minViews` (20) and `minLen` (240 s) drop barely-watched or tiny uploads. Override per channel with the same keys.
- There are no commercial breaks between shows. If a tape ends early the screen shows a "we'll be right back" card until the next show.
- Mono button (O): mixes left and right together for tapes with sound in only one ear.

## Where the newer channels come from

Most of the 88 channels use whole Internet Archive collections, which are cleaner than keyword searches: `gorelicktv` (US TV 1986-2014), `vhstvshows`, `vhsmovies`, `televisionmovies`, `classic_tv_1950s` to `classic_tv_1990s`, `gameshow_jeopardy`, `gameshow_tpir`, `flemishdog` (Australian/Japanese off-air), `louisbbcvhs`, `cliffhangers`, `Comedy_Films` and more. Nirvanna the Band the Show is small (about 20-60 tapes, plus The Dirties, Operation Avalanche and BlackBerry), so it repeats sooner than the rest; it runs a daily episodes-in-order marathon from 2 PM to 10 PM.

Also wired in: `musicvideobin` + `artsandmusicvideos` (Music Video Vault), `nasa` (NASA TV), `anime-series`, `tvprograms`, `worldTV`, `quebec-tele`, `southkoreantv`, `411vm`, `professionaldartscorporation`, `georgesretrochannel`. Left out on purpose: political ads, US news-station captures (`TV-*`), classroom films and lectures (not broadcasts), and the G4 website clip dump (74,000 tiny clips).

## On Demand and checking the searches

- **On Demand** (button in the top bar, or the tab under the player): pick any channel's tapes and play them right now with full seeking, or search all of archive.org. "Back to live TV" returns to the schedule.
- Every channel is shown as "Evil <name>" (a parody). The funny Frank name shows as "aka".
- `npm run verify` (and the first Build catalog run on GitHub) tests each channel search against the real archive and lists empty or thin ones in the run's Summary page. Channels that find fewer than 40 tapes are automatically retried with looser wording.

## Less repeats, no bad recordings (automatic checks)

Every catalog build now does these (details in the run's Summary page on GitHub):

- **Duplicate uploads dropped:** the same show uploaded twice is kept once (the most-viewed copy), so the schedule doesn't "repeat" an episode under two names.
- **Bad picture dropped:** videos with a starved bitrate (under 90 kbps) or tiny height (under 180 px) are skipped, and so are tapes whose real archive title looks like junk. Tune with `minKbps` / `minHeight` in `public/lineup.json`.
- **Playability spot-check:** `tools/audit-catalog.mjs` requests the first bytes of a few videos per channel, removes dead or non-video files, and remembers them in `tools/dead-tapes.json` so they never come back.
- **Repeat report:** it simulates the next 14 days of every channel and lists channels that will show the same tape twice, so you know which ones need more tapes or a looser search.
- Run by hand with `npm run audit` (after `npm run catalog`).

## Relevance checks (so a channel only plays what it is about)

Every tape must pass these before it joins a channel:

- **Subject match.** The tape's title, tags, creator, collection or id must contain one of the channel's subject words (taken from its search). A tape that only matched on a stray description line is dropped. Per channel you can add `must` (a regex the tape's title/tags must match) or `gate: false` to switch it off.
- **Banned content.** `ban` blocks adult and hate content everywhere. `warBan` blocks Hitler/Nazi/WWII material everywhere except channels marked `"war": true` (History, A&E, Discovery, NatGeo, True Crime, War Movies, Documentaries).
- Everything the checks throw out is listed in `reports/filtered-out.md` after each build, so you can see what was dropped and why.

`npm run check` also runs `tools/lint-lineup.mjs`: duplicate numbers/keys, unbalanced search queries, bad regexes, unknown channels in blocks, and the Favorites section. The GitHub workflow runs it before every build.

## Live vs On Demand tapes

Live channels only air broadcast-style tapes. Titles that look like complete series, season sets, multi-episode packs, compilations, DVD or video rips (`liveJunk` in `lineup.json`) and commercial compilations (`junk`) are skipped on live TV. Live TV also skips anything longer than 3 hours or shorter than 4 minutes (marathon uploads, promos, bumpers). Movie channels and DVD Extras are exempt from the DVD/rip and length filters. On Demand still shows full series, DVDs and rips, but never commercial compilations. Both filters run in the browser, so changing them in `lineup.json` takes effect without a rebuild.

## Full tape lists

Each build writes `reports/all-tapes/<channel>.txt` (every tape, most-watched first, with flags for what live TV skips) and `reports/all-tapes/_index.md`. Use them to spot tapes that don't belong, then add a rule to `junk` or the channel's `must` in `lineup.json`.

## Channel list

Live cable order: Cartoons & Kids (2-29), Movies (30-51), Anime & Japan, Classic TV, Frankmas, Music, Sports, True Crime & Docs (including Science TV, which replaced Doctor Who), War, History, Home & Hobbies, Video Games, World TV, Random. Each category starts at the next multiple of 10, with no category bars in the sidebar. **Evil Frank's Favorites** (channels with `"fav": true`: Nirvanna, Classic Sesame Street, SpongeBob) sits at the bottom.

On Demand is its own page: the channel list, guide and channel buttons are hidden, and a "Back to cable" button returns to live TV. When the site opens you pick **Live Cable** or **On Demand**. On Demand is a Netflix-style page: a featured pick, category chips, and a scrolling row of the most-watched tapes for every channel; While a tape plays there are Previous / Next buttons, ±10 second skips and a seek bar; the next tape in the list starts automatically when one ends. "See all" opens a channel's full grid with sorting and filtering, and the search box searches all of archive.org. (`"od": true` on a channel makes it On Demand only; none use it right now.)

When a channel has a gap with nothing to play, a silent Evil Frank commercial fills it. The intro has no sound.

The lineup is 88 channels. Related channels are merged into one (all sports on ESPN Classic & Sports, all music on MTV & Music TV, anime split into categories (shonen, mecha, magical girl, classic, dark, comedy & sports), regional World TV channels, merged movie genres, etc.). The merges are listed in `tools/lineup-merges.txt`. Channel numbers follow the cable-style grouping above.

Why: the catalog build checks each channel's tapes one at a time, so fewer channels means a full catalog in a couple of chunks instead of many. The build is also faster now: it checks each tape's title, tags and collection from the search results before fetching its file list (most off-topic tapes are skipped that way), and it checks 10 tapes at a time.
