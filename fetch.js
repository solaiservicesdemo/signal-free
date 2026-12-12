#!/usr/bin/env node
/**
 * Signal Free — RSS feed fetcher
 * Reads feeds.json, fetches every RSS feed, deduplicates, and writes
 * a static index.html to the docs/ folder for GitHub Pages.
 *
 * Zero tokens. Zero API calls. Pure RSS.
 */

const https = require("https");
const http = require("http");
const { parseString } = require("xml2js");
const fs = require("fs");
const path = require("path");

const config = JSON.parse(
  fs.readFileSync(path.join(__dirname, "feeds.json"), "utf8")
);

/* ── helpers ──────────────────────────────────────────────────────── */

function get(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(url, { timeout: 15000, headers: { "User-Agent": "Signal-RSS/1.0" } }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        return resolve(get(res.headers.location, redirects - 1));
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error(`Timeout: ${url}`)); });
  });
}

function parseXml(xml) {
  return new Promise((resolve, reject) =>
    parseString(xml, { trim: true, explicitArray: false }, (err, r) => (err ? reject(err) : resolve(r)))
  );
}

function text(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node._) return node._;
  if (node.$?.href) return node.$.href;
  return String(node);
}

function stripHtml(s) {
  return s.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").trim();
}

function extractItems(parsed) {
  // RSS 2.0
  if (parsed.rss?.channel?.item) {
    const items = Array.isArray(parsed.rss.channel.item)
      ? parsed.rss.channel.item
      : [parsed.rss.channel.item];
    return items.map((it) => ({
      title: text(it.title),
      link: text(it.link),
      summary: stripHtml(text(it.description || it["content:encoded"] || "")),
      pubDate: it.pubDate || it["dc:date"] || "",
      author: text(it["dc:creator"] || it.author || ""),
    }));
  }
  // Atom
  if (parsed.feed?.entry) {
    const entries = Array.isArray(parsed.feed.entry)
      ? parsed.feed.entry
      : [parsed.feed.entry];
    return entries.map((e) => {
      let link = "";
      if (Array.isArray(e.link)) {
        const alt = e.link.find((l) => l.$?.rel === "alternate");
        link = alt?.$?.href || e.link[0]?.$?.href || "";
      } else {
        link = e.link?.$?.href || text(e.link);
      }
      return {
        title: text(e.title),
        link,
        summary: stripHtml(text(e.summary || e.content || "")),
        pubDate: text(e.updated || e.published || ""),
        author: text(e.author?.name || ""),
      };
    });
  }
  return [];
}

/* ── main ─────────────────────────────────────────────────────────── */

async function main() {
  const { categories, settings } = config;
  const maxAge = (settings.maxAgeDays || 3) * 86400000;
  const maxPerCat = settings.maxArticlesPerCategory || 8;
  const now = Date.now();
  const allArticles = {};

  for (const [catId, cat] of Object.entries(categories)) {
    allArticles[catId] = [];
    const seen = new Set();

    for (const feed of cat.feeds) {
      try {
        const xml = await get(feed.url);
        const parsed = await parseXml(xml);
        const items = extractItems(parsed);

        for (const item of items) {
          if (!item.title || !item.link) continue;
          const key = item.link.replace(/\/$/, "");
          if (seen.has(key)) continue;
          seen.add(key);

          const d = new Date(item.pubDate);
          if (isNaN(d.getTime())) continue;
          if (now - d.getTime() > maxAge) continue;

          // Truncate summary to ~300 chars
          let summary = item.summary || "";
          if (summary.length > 300) summary = summary.slice(0, 297) + "...";

          allArticles[catId].push({
            title: item.title,
            link: item.link,
            source: feed.name,
            summary,
            pubDate: d.toISOString(),
            author: item.author,
            category: catId,
          });
        }
      } catch (e) {
        console.error(`[${catId}] Failed to fetch ${feed.name}: ${e.message}`);
      }
    }

    // Sort newest first, cap per category
    allArticles[catId].sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
    allArticles[catId] = allArticles[catId].slice(0, maxPerCat);
  }

  // Count
  let total = 0;
  for (const cat of Object.values(allArticles)) total += cat.length;
  console.log(`Fetched ${total} articles across ${Object.keys(allArticles).length} categories`);

  // Build HTML
  const html = buildPage(allArticles, categories);
  const outDir = path.join(__dirname, "docs");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "index.html"), html, "utf8");
  console.log("Wrote docs/index.html");
}

/* ── HTML builder ─────────────────────────────────────────────────── */

function buildPage(allArticles, categories) {
  const catEntries = Object.entries(categories);
  const updated = new Date().toISOString();

  // Flatten for "all" view
  const all = [];
  for (const arts of Object.values(allArticles)) all.push(...arts);
  all.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));

  function escHtml(s) {
    return (s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function timeAgo(iso) {
    const diff = Date.now() - new Date(iso).getTime();
    const hrs = Math.floor(diff / 3600000);
    if (hrs < 1) return "just now";
    if (hrs < 24) return hrs + "h ago";
    const days = Math.floor(hrs / 24);
    return days + "d ago";
  }

  function articleCard(a) {
    const catMeta = categories[a.category];
    return `<article class="card" data-cat="${escHtml(a.category)}">
  <div class="card-header">
    <span class="pill" style="--pill-color:${catMeta?.color || '#666'}">${escHtml(catMeta?.label || a.category)}</span>
    <span class="meta">${escHtml(a.source)} &middot; ${timeAgo(a.pubDate)}</span>
  </div>
  <a href="${escHtml(a.link)}" target="_blank" rel="noopener" class="card-title">${escHtml(a.title)}</a>
  <p class="card-summary">${escHtml(a.summary)}</p>
  ${a.author ? `<span class="card-author">By ${escHtml(a.author)}</span>` : ""}
</article>`;
  }

  const articleHtml = all.map(articleCard).join("\n");

  const pillsHtml = catEntries
    .map(
      ([id, c]) =>
        `<button class="filter-pill" data-filter="${id}" style="--pill-color:${c.color}">${escHtml(c.label)}</button>`
    )
    .join("\n      ");

  // Embed article data as JSON for client-side filtering
  const jsonData = JSON.stringify(all);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signal</title>
<style>
:root {
  --bg: #f8f9fa; --bg2: #fff; --fg: #1a1a2e; --fg2: #555;
  --border: #e0e0e0; --shadow: rgba(0,0,0,.06);
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #0f0f1a; --bg2: #1a1a2e; --fg: #e8e8f0; --fg2: #999;
    --border: #2a2a3e; --shadow: rgba(0,0,0,.3);
  }
}
:root[data-theme="dark"] {
  --bg: #0f0f1a; --bg2: #1a1a2e; --fg: #e8e8f0; --fg2: #999;
  --border: #2a2a3e; --shadow: rgba(0,0,0,.3);
}
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: var(--font); background: var(--bg); color: var(--fg);
  line-height: 1.5; min-height: 100dvh;
}
.container { max-width: 720px; margin: 0 auto; padding: 16px; }

/* header */
header { display: flex; align-items: baseline; justify-content: space-between; padding: 24px 0 12px; }
header h1 { font-size: 1.5rem; font-weight: 700; letter-spacing: -.02em; }
header .updated { font-size: .75rem; color: var(--fg2); }

/* filter pills */
.filters {
  display: flex; flex-wrap: wrap; gap: 6px;
  padding: 8px 0 16px; position: sticky; top: 0;
  background: var(--bg); z-index: 10;
}
.filter-pill {
  font-size: .75rem; padding: 4px 10px; border-radius: 999px;
  border: 1.5px solid var(--pill-color, #666);
  color: var(--pill-color, #666); background: transparent;
  cursor: pointer; font-weight: 500; transition: .15s;
}
.filter-pill:hover, .filter-pill.active {
  background: var(--pill-color, #666); color: #fff;
}

/* cards */
.card {
  background: var(--bg2); border: 1px solid var(--border);
  border-radius: 10px; padding: 14px 16px; margin-bottom: 10px;
  box-shadow: 0 1px 3px var(--shadow);
}
.card-header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.pill {
  font-size: .65rem; font-weight: 600; text-transform: uppercase;
  padding: 2px 8px; border-radius: 999px; letter-spacing: .04em;
  background: var(--pill-color, #666); color: #fff;
}
.meta { font-size: .72rem; color: var(--fg2); }
.card-title {
  display: block; font-size: .95rem; font-weight: 600;
  color: var(--fg); text-decoration: none; margin-bottom: 6px;
  line-height: 1.35;
}
.card-title:hover { text-decoration: underline; }
.card-summary { font-size: .82rem; color: var(--fg2); line-height: 1.5; }
.card-author { font-size: .72rem; color: var(--fg2); margin-top: 6px; display: block; }

/* empty state */
.empty { text-align: center; padding: 48px 16px; color: var(--fg2); font-size: .9rem; }

footer { text-align: center; padding: 32px 0; font-size: .7rem; color: var(--fg2); }
</style>
</head>
<body>
<div class="container">
  <header>
    <h1>Signal</h1>
    <span class="updated">Updated ${new Date(updated).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
  </header>

  <nav class="filters">
    <button class="filter-pill active" data-filter="all" style="--pill-color:#444">All</button>
    ${pillsHtml}
  </nav>

  <main id="feed">
    ${articleHtml || '<div class="empty">No articles right now. Check back soon.</div>'}
  </main>

  <footer>Signal &mdash; free, no-clickbait news. Powered by RSS.</footer>
</div>
<script>
(function(){
  const pills = document.querySelectorAll('.filter-pill');
  const cards = document.querySelectorAll('.card');
  pills.forEach(pill => {
    pill.addEventListener('click', () => {
      pills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      const f = pill.dataset.filter;
      cards.forEach(c => {
        c.style.display = (f === 'all' || c.dataset.cat === f) ? '' : 'none';
      });
    });
  });
})();
</script>
</body>
</html>`;
}

main().catch((e) => { console.error(e); process.exit(1); });
