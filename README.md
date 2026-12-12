# Signal Free

A free, no-clickbait, no-paywall news feed that runs entirely on RSS + GitHub Actions + GitHub Pages. Zero API tokens. Zero cost.

## How it works

1. `feeds.json` lists RSS feeds organized by category (national, politics, science, health, etc.)
2. `fetch.js` reads every feed, extracts articles published in the last 3 days, and generates a static HTML page
3. A GitHub Actions workflow runs every 4 hours, rebuilds the page, and deploys to GitHub Pages

## Setup

1. Fork this repo
2. Go to Settings > Pages and set the source to `gh-pages` branch
3. The workflow runs automatically — or trigger it manually from the Actions tab

The page will be live at `https://<your-username>.github.io/signal-free/`

## Customizing

Edit `feeds.json` to add, remove, or reorder feeds and categories. Settings:
- `maxArticlesPerCategory` — how many articles to keep per category (default: 8)
- `maxAgeDays` — drop articles older than this (default: 3)

## Local development

```bash
npm install
npm run build   # generates docs/index.html
```
