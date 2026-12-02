# Podcast Scraper, Host Emails Finder & RSS Episodes Extractor (MCP)

[![M8ven Score](https://m8ven.ai/badge/mcp/caliberfoundry-podcast-rss-host-emails-mcp-k99es8)](https://m8ven.ai/mcp/caliberfoundry/podcast-rss-host-emails-mcp?s=readme)
[![caliberfoundry/podcast-rss-host-emails-mcp MCP server](https://glama.ai/mcp/servers/caliberfoundry/podcast-rss-host-emails-mcp/badges/score.svg)](https://glama.ai/mcp/servers/caliberfoundry/podcast-rss-host-emails-mcp)

Podcast Scraper, Apple Podcasts Discovery & RSS Host Email Finder. Built by **Caliber Foundry** (`https://caliberfoundry.com/`) with dual **Apify Batch Actor** + real-time **Apify Standby Server Actor (`/mcp`)** support, **Pay-Per-Event** billing (`$0` start fee), and RFC 6890 SSRF protection.

---

## For AI Agents (MCP & Dynamic Tool Discovery)

- **When to call this Actor / MCP server:**
  - Find podcast shows by niche/topic for PR guesting, B2B sponsorship outreach, or media monitoring.
  - Extract verified `<itunes:owner><itunes:email>` host/producer addresses directly from public RSS XML feeds.
  - Pull latest episode titles, durations, publish dates, show notes, and MP3/audio enclosure URLs cleanly.
- **Why choose this over browser scrapers:** Queries Apple Podcasts JSON API and parses RSS XML directly in ~500ms without Spotify/Apple WebKit scraping, proxies, or actor start fees.
- **Key-Value Store summary:** Inspect `SUMMARY` for `podcastsAnalyzed`, `emailsFound`, and `episodesExtracted`.

| MCP Tool Name | Purpose |
| :--- | :--- |
| `search_podcasts_with_emails` | Searches Apple Podcasts by topic and parses each show's RSS XML for `<itunes:email>`, host name, and episode counts |
| `extract_podcast_rss_episodes` | Parses any public podcast RSS XML URL for show owner email and recent episodes with audio enclosures |

## Example Input JSON

```json
{
  "keywords": ["startup"],
  "country": "us",
  "maxPodcasts": 5,
  "maxEpisodesPerPodcast": 5
}
```

## Example Output JSON

```json
{
  "recordType": "podcast",
  "podcastName": "Y Combinator Startup Podcast",
  "ownerEmail": "podcast@ycombinator.com",
  "feedUrl": "https://anchor.fm/s/8c1524bc/podcast/rss",
  "totalEpisodes": 352
}
```

## Pay-Per-Event Pricing & Apify Store Discounts

Zero monthly rental and zero actor start fee:

| Charge Event | Free Tier | Per 1,000 Units | Bronze (-10%) | Silver (-20%) | Gold (-30%) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `podcast-analyzed` (Primary) | $0.003 | $3.00 / 1,000 | $2.70 | $2.40 | $2.10 |
| `episode-extracted` | $0.0005 | $0.50 / 1,000 | $0.45 | $0.40 | $0.35 |

## Connect via Streamable HTTP MCP

```json
{
  "mcpServers": {
    "podcast-rss-host-emails-mcp": {
      "type": "streamable-http",
      "url": "https://caliberfoundry--podcast-rss-host-emails-mcp.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_APIFY_TOKEN"
      }
    }
  }
}
```

## FAQ & Companion CLI Skill

- **Where do the podcaster emails come from?** Directly from standard public `<itunes:owner><itunes:email>` tags in each podcast's RSS feed.
- **Can I parse custom RSS URLs directly?** Yes — pass `feedUrls` in batch input or call `extract_podcast_rss_episodes` via MCP.
- **Local CLI Skill ($19.00 on Agensi):** [https://www.agensi.io/skills/podcast-rss-host-emails-episodes-intel](https://www.agensi.io/skills/podcast-rss-host-emails-episodes-intel)
- **Full Caliber Foundry MCP Catalog:** [https://caliberfoundry.com/mcp/](https://caliberfoundry.com/mcp/)

## Self-Hosted & Local stdio Mode (Glama / Claude Desktop / Cursor)

Running without Apify runtime environment variables automatically starts standard MCP `stdio` transport:

```json
{
  "mcpServers": {
    "podcast-rss-host-emails-mcp": {
      "command": "node",
      "args": ["dist/src/main.js", "--stdio"]
    }
  }
}
```

Or run via Docker directly over `stdio` or standalone HTTP (`--http`, `PORT=8080`):

```bash
docker build -t caliberfoundry/podcast-rss-host-emails-mcp .
docker run -i --rm caliberfoundry/podcast-rss-host-emails-mcp
```
