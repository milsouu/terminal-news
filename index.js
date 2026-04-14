#!/usr/bin/env node
'use strict';

const blessed   = require('blessed');
const RSSParser = require('rss-parser');

const DEMO_MODE = process.argv.includes('--demo');

// ─── Feed Configuration ──────────────────────────────────────────────────────

const FEEDS = [
  // Reuters
  { url: 'https://feeds.reuters.com/reuters/topNews',
    source: 'REUTERS',    color: 'yellow' },
  { url: 'https://feeds.reuters.com/reuters/businessNews',
    source: 'REUTERS',    color: 'yellow' },

  // WSJ / MarketWatch
  { url: 'https://www.marketwatch.com/rss/topstories',
    source: 'WSJ / MW',   color: 'red' },

  // Bloomberg proxy — Financial news via CNBC (Bloomberg no longer has free RSS)
  { url: 'https://search.cnbc.com/rs/search/combinedcomplexquery.xml?partnerId=wrss01&id=100003114',
    source: 'CNBC',       color: 'cyan' },
  { url: 'https://search.cnbc.com/rs/search/combinedcomplexquery.xml?partnerId=wrss01&id=10000664',
    source: 'CNBC',       color: 'cyan' },

  // Financial Times proxy — Yahoo Finance (FT requires login for RSS)
  { url: 'https://finance.yahoo.com/rss/topfinstories',
    source: 'YAHOO FIN',  color: 'green' },

  // Reuters World / Politics
  { url: 'https://feeds.reuters.com/Reuters/worldNews',
    source: 'REUTERS',    color: 'yellow' },

  // AP News (via RSSHub public instance)
  { url: 'https://rsshub.app/apnews/topics/apf-topnews',
    source: 'AP NEWS',    color: 'blue' },

  // Investing.com markets
  { url: 'https://www.investing.com/rss/news_301.rss',
    source: 'INVESTING',  color: 'magenta' },
];

const REFRESH_SECS = 120;
const MAX_ARTICLES = 500;

// ─── RSS Parser ──────────────────────────────────────────────────────────────

const parser = new RSSParser({
  timeout: 12000,
  headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Newswire/1.0)' },
  customFields: { item: [['media:thumbnail', 'thumbnail']] },
});

// ─── App State ───────────────────────────────────────────────────────────────

const state = {
  articles:    [],
  loading:     false,
  lastRefresh: null,
  countdown:   0,
  errors:      [],
  newIds:      new Set(),
  paused:      false,
};

// ─── Screen Setup ────────────────────────────────────────────────────────────

const screen = blessed.screen({
  smartCSR:    true,
  title:       'NEWSWIRE — Financial & World News',
  fullUnicode: true,
  dockBorders: false,
  forceUnicode: true,
});

const HDR = 3;
const FTR = 4;

// Header
const headerBox = blessed.box({
  parent: screen,
  top: 0, left: 0,
  width: '100%', height: HDR,
  tags: true,
  style: { bg: 'black', fg: 'white' },
});

// Separator line under header
const sepTop = blessed.box({
  parent: screen,
  top: HDR, left: 0,
  width: '100%', height: 1,
  tags: true,
  content: '',
  style: { bg: 'black', fg: 'green' },
});

// News list
const newsList = blessed.list({
  parent: screen,
  top:    HDR + 1,
  left:   0,
  width:  '100%',
  height: screen.height - HDR - 1 - FTR,
  scrollable:   true,
  alwaysScroll: true,
  keys:   true,
  vi:     true,
  mouse:  true,
  tags:   true,
  style: {
    bg:       'black',
    fg:       'white',
    selected: { bg: '#111827', fg: 'white', bold: true },
    item:     { bg: 'black',  fg: 'white' },
  },
  scrollbar: {
    ch: '▌',
    style:  { fg: 'green' },
    track: { style: { fg: '#1f2937' } },
  },
});

// Footer
const footerBox = blessed.box({
  parent: screen,
  bottom: 0, left: 0,
  width:  '100%', height: FTR,
  tags:   true,
  style:  { bg: 'black', fg: 'white' },
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

const pad2 = n => String(n).padStart(2, '0');

function fmtTime(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtDate(d) {
  const DAYS   = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
  const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN',
                  'JUL','AUG','SEP','OCT','NOV','DEC'];
  return `${DAYS[d.getDay()]} ${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function stripHtml(s) {
  return (s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g,  '&')
    .replace(/&lt;/g,   '<')
    .replace(/&gt;/g,   '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g,  "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function trunc(s, max) {
  s = stripHtml(s);
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

function sourceWidth() {
  // longest source name: 'INVESTING' = 9, padded to 10
  return 10;
}

// ─── Render ──────────────────────────────────────────────────────────────────

function renderHeader() {
  const now    = new Date();
  const brand  = ' ▌NEWSWIRE▐';
  const sub    = ' FINANCIAL & WORLD NEWS';
  const clock  = `${fmtTime(now)}  ${fmtDate(now)} `;
  const gap    = Math.max(1, screen.width - brand.length - sub.length - clock.length - 1);

  headerBox.setContent(
    `\n` +
    `{bold}{green-fg}${brand}{/green-fg}` +
    `{white-fg}${sub}{/white-fg}{/bold}` +
    `{''}${' '.repeat(gap)}` +
    `{white-fg}${clock}{/white-fg}`
  );

  // Separator
  sepTop.setContent(`{green-fg}${'─'.repeat(screen.width)}{/green-fg}`);
}

function renderFooter() {
  const status = state.loading
    ? '{yellow-fg}{bold}⟳ FETCHING…{/bold}{/yellow-fg}'
    : state.paused
      ? '{magenta-fg}⏸ PAUSED{/magenta-fg}'
      : '{green-fg}● LIVE{/green-fg}';

  const count       = state.articles.length;
  const lastUpdated = state.lastRefresh ? fmtTime(state.lastRefresh) : '--:--:--';
  const nextRefresh = (!state.loading && !state.paused)
    ? `  {white-fg}│  Next in: ${state.countdown}s{/white-fg}`
    : '';
  const errMsg = state.errors.length > 0
    ? `  {red-fg}│  ${state.errors.length} feed error(s){/red-fg}`
    : '';

  const divider = `{green-fg}${'─'.repeat(screen.width)}{/green-fg}`;

  const info = ` ${status}${nextRefresh}  {white-fg}│  ${count} articles  │  Updated: ${lastUpdated}${errMsg}{/white-fg}`;

  const keybinds =
    ` {white-fg}[{/white-fg}{yellow-fg}↑↓ / j k{/yellow-fg}{white-fg}] Scroll` +
    `  [{/white-fg}{yellow-fg}g/G{/yellow-fg}{white-fg}] Top/Bottom` +
    `  [{/white-fg}{yellow-fg}r{/yellow-fg}{white-fg}] Refresh` +
    `  [{/white-fg}{yellow-fg}p{/yellow-fg}{white-fg}] Pause` +
    `  [{/white-fg}{yellow-fg}q{/yellow-fg}{white-fg}] Quit{/white-fg}`;

  const sources =
    ` {white-fg}Sources:{/white-fg}` +
    ` {yellow-fg}REUTERS{/yellow-fg}` +
    ` {red-fg}WSJ/MW{/red-fg}` +
    ` {cyan-fg}CNBC{/cyan-fg}` +
    ` {green-fg}YAHOO FIN{/green-fg}` +
    ` {blue-fg}AP NEWS{/blue-fg}` +
    ` {magenta-fg}INVESTING{/magenta-fg}`;

  footerBox.setContent(`${divider}\n${info}\n${keybinds}   ${sources}`);
}

function renderArticles() {
  const srcW   = sourceWidth();
  const timeW  = 8;
  const tagW   = 4;  // 'NEW ' or '    '
  // 3 separators ' │ ' = 9 chars, plus leading space = 10
  const titleW = Math.max(10, screen.width - 1 - timeW - 3 - srcW - 3 - tagW - 3);

  const BREAKING_MS = 20 * 60 * 1000; // 20 minutes

  if (state.articles.length === 0) {
    newsList.setItems([
      '',
      `  {yellow-fg}${state.loading ? 'Connecting to news feeds…' : 'No articles. Press r to refresh.'}{/yellow-fg}`,
      '',
    ]);
    return;
  }

  const now = Date.now();
  const items = state.articles.map(a => {
    const color    = a.color;
    const time     = fmtTime(a.pubDate);
    const src      = a.source.padEnd(srcW);
    const isNew    = state.newIds.has(a.id);
    const isFresh  = (now - a.pubDate.getTime()) < BREAKING_MS;
    const dot      = (isNew && isFresh) ? `{yellow-fg}●{/yellow-fg}` : ' ';
    const newTag   = isNew ? `{green-fg}NEW{/green-fg} ` : '    ';
    const title    = trunc(a.title, titleW);

    return (
      `${dot}{white-fg}${time}{/white-fg} ` +
      `{${color}-fg}{bold}${src}{/bold}{/${color}-fg} ` +
      `${newTag}{white-fg}${title}{/white-fg}`
    );
  });

  newsList.setItems(items);
}

function render() {
  renderHeader();
  renderFooter();
  screen.render();
}

// ─── Feed Fetching ───────────────────────────────────────────────────────────

async function fetchFeed(feed) {
  const data = await parser.parseURL(feed.url);
  return data.items.map(item => ({
    id:      `${feed.source}::${item.guid || item.link || item.title || Math.random()}`,
    title:   item.title || item.contentSnippet || '(no title)',
    link:    item.link || '',
    pubDate: new Date(item.pubDate || item.isoDate || Date.now()),
    source:  feed.source,
    color:   feed.color,
  }));
}

// ─── Demo Data ───────────────────────────────────────────────────────────────

const DEMO_ARTICLES = [
  { source: 'REUTERS',   color: 'yellow',  title: 'Federal Reserve holds rates steady, signals two cuts possible in 2026' },
  { source: 'WSJ / MW',  color: 'red',     title: 'S&P 500 rises to record high as tech earnings beat expectations' },
  { source: 'CNBC',      color: 'cyan',    title: "Apple's Q2 revenue surges 12% driven by services and iPhone sales" },
  { source: 'REUTERS',   color: 'yellow',  title: 'OPEC+ agrees to extend production cuts through end of year' },
  { source: 'AP NEWS',   color: 'blue',    title: 'G7 nations reach agreement on new framework for AI governance' },
  { source: 'YAHOO FIN', color: 'green',   title: 'Tesla shares jump 8% after surprise profitability in Q1' },
  { source: 'INVESTING', color: 'magenta', title: 'Gold hits all-time high above $3,400/oz amid dollar weakness' },
  { source: 'WSJ / MW',  color: 'red',     title: 'JPMorgan raises S&P 500 year-end target to 5,800 on strong earnings outlook' },
  { source: 'REUTERS',   color: 'yellow',  title: 'China GDP growth beats forecast at 5.3% in first quarter' },
  { source: 'CNBC',      color: 'cyan',    title: 'Microsoft Azure cloud revenue grows 28% year-over-year in Q2' },
  { source: 'AP NEWS',   color: 'blue',    title: 'European Central Bank cuts interest rates by 25 basis points' },
  { source: 'YAHOO FIN', color: 'green',   title: 'Nvidia announces next-generation GPU architecture at annual developer conference' },
  { source: 'REUTERS',   color: 'yellow',  title: 'US trade deficit narrows as exports rise for third consecutive month' },
  { source: 'WSJ / MW',  color: 'red',     title: "Amazon's ad revenue tops $15 billion quarterly for the first time" },
  { source: 'INVESTING', color: 'magenta', title: 'Bitcoin surpasses $95,000 as institutional inflows accelerate' },
  { source: 'REUTERS',   color: 'yellow',  title: 'Saudi Arabia signals willingness to increase oil output if prices rise further' },
  { source: 'CNBC',      color: 'cyan',    title: 'Unemployment claims fall to six-month low, labor market remains resilient' },
  { source: 'AP NEWS',   color: 'blue',    title: 'US and EU reach new data-sharing agreement to replace Privacy Shield' },
  { source: 'YAHOO FIN', color: 'green',   title: 'Berkshire Hathaway discloses new $6.5 billion stake in major US bank' },
  { source: 'WSJ / MW',  color: 'red',     title: 'BlackRock AUM crosses $12 trillion milestone for the first time' },
  { source: 'REUTERS',   color: 'yellow',  title: 'Bank of Japan maintains ultra-loose policy but flags potential shift' },
  { source: 'CNBC',      color: 'cyan',    title: 'Meta Platforms reports 19% revenue growth, raises full-year forecast' },
  { source: 'INVESTING', color: 'magenta', title: 'Brent crude falls below $80 amid US supply build and demand concerns' },
  { source: 'AP NEWS',   color: 'blue',    title: 'IMF upgrades global growth forecast to 3.2% for 2026' },
  { source: 'REUTERS',   color: 'yellow',  title: 'UK inflation falls to 2.1%, near Bank of England target' },
];

function loadDemoArticles() {
  const now = Date.now();
  state.articles = DEMO_ARTICLES.map((a, i) => ({
    id:      `DEMO::${i}`,
    title:   a.title,
    link:    '',
    pubDate: new Date(now - i * 4 * 60 * 1000), // staggered every 4 minutes
    source:  a.source,
    color:   a.color,
  }));
  // Mark first 3 as new
  [0, 1, 2].forEach(i => state.newIds.add(`DEMO::${i}`));
  state.lastRefresh = new Date();
  state.countdown   = REFRESH_SECS;
  state.loading     = false;
  renderArticles();
  render();
}

async function refresh() {
  if (state.loading) return;
  if (DEMO_MODE) { loadDemoArticles(); return; }
  state.loading = true;
  state.errors  = [];
  render();

  const results = await Promise.allSettled(FEEDS.map(f => fetchFeed(f)));

  const existingIds = new Set(state.articles.map(a => a.id));
  state.newIds.clear();

  const fresh = [];
  for (const r of results) {
    if (r.status === 'fulfilled') {
      fresh.push(...r.value);
    } else {
      // Only log distinct messages
      const msg = (r.reason?.message || 'feed error').slice(0, 60);
      if (!state.errors.includes(msg)) state.errors.push(msg);
    }
  }

  // Mark brand-new articles
  fresh.forEach(a => {
    if (!existingIds.has(a.id)) state.newIds.add(a.id);
  });

  // Merge, deduplicate, sort newest-first, cap at MAX_ARTICLES
  const seen = new Set();
  state.articles = [...fresh, ...state.articles]
    .filter(a => {
      if (seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    })
    .sort((a, b) => b.pubDate - a.pubDate)
    .slice(0, MAX_ARTICLES);

  state.loading     = false;
  state.lastRefresh = new Date();
  state.countdown   = REFRESH_SECS;

  renderArticles();
  render();

  // Clear NEW tags after 3 minutes
  setTimeout(() => {
    state.newIds.clear();
    renderArticles();
    screen.render();
  }, 3 * 60 * 1000);
}

// ─── Key Bindings ────────────────────────────────────────────────────────────

screen.key(['q', 'C-c'], () => {
  screen.destroy();
  process.exit(0);
});

screen.key(['r', 'R'], () => refresh());

screen.key(['p', 'P'], () => {
  state.paused = !state.paused;
  render();
});

newsList.key(['g'], () => newsList.select(0));
newsList.key(['G'], () => newsList.select(Math.max(0, newsList.items.length - 1)));
newsList.key(['d', 'C-d'], () => {
  newsList.scroll(Math.floor(newsList.height / 2));
  screen.render();
});
newsList.key(['u', 'C-u'], () => {
  newsList.scroll(-Math.floor(newsList.height / 2));
  screen.render();
});

newsList.focus();

// ─── Countdown / Clock Loop ──────────────────────────────────────────────────

setInterval(() => {
  if (!state.loading && !state.paused) {
    state.countdown = Math.max(0, state.countdown - 1);
    if (state.countdown === 0) {
      refresh();
      return;
    }
  }
  render();
}, 1000);

// ─── Resize Handler ──────────────────────────────────────────────────────────

screen.on('resize', () => {
  newsList.height = screen.height - HDR - 1 - FTR;
  renderArticles();
  render();
});

// ─── Boot ────────────────────────────────────────────────────────────────────

renderHeader();
sepTop.setContent(`{green-fg}${'─'.repeat(screen.width)}{/green-fg}`);
renderFooter();
if (DEMO_MODE) {
  newsList.setItems(['', '  {yellow-fg}Loading demo data…{/yellow-fg}', '']);
} else {
  newsList.setItems(['', '  {yellow-fg}Connecting to news feeds…{/yellow-fg}', '']);
}
screen.render();

refresh();
