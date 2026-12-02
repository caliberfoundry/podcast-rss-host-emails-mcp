import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { fetchPodcastFeed, searchApplePodcasts } from './podcast.js';

export interface McpServerOptions {
  allowPrivateHosts?: boolean;
  onCharge?: (eventName: 'podcast-analyzed' | 'episode-extracted', count: number) => Promise<{ chargedCount: number; reason?: string }>;
}

/**
 * Builds an MCP server exposing Apple Podcasts discovery, RSS host email extraction, and episode tools.
 */
export function createPodcastMcpServer(options?: McpServerOptions): McpServer {
  const server = new McpServer({
    name: 'caliberfoundry-podcast-rss-host-emails',
    version: '1.0.0',
  });

  server.registerTool(
    'search_podcasts_with_emails',
    {
      title: 'Search Podcasts & Extract RSS Host Emails',
      description:
        'Use when finding podcast hosts for PR outreach, sponsorships, or niche research. Searches Apple Podcasts by keyword and parses each show RSS XML for itunes:email, host name, episode counts, and recent titles.',
      inputSchema: {
        keyword: z.string().min(1).describe('Podcast topic or show query (e.g. startup, ai agents, b2b saas).'),
        country: z.string().length(2).optional().default('us').describe('Two-letter Apple Podcasts country code.'),
        maxPodcasts: z.number().int().min(1).max(25).optional().default(5).describe('Max shows to resolve and inspect.'),
        maxEpisodes: z.number().int().min(0).max(20).optional().default(3).describe('Recent episodes to return per show.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ keyword, country, maxPodcasts, maxEpisodes }) => {
      const res = await searchApplePodcasts({
        keyword,
        country,
        maxPodcasts,
        maxEpisodes,
        allowPrivateHosts: options?.allowPrivateHosts ?? false,
      });
      if (options?.onCharge && res.profiles.length > 0) {
        const ch = await options.onCharge('podcast-analyzed', res.profiles.length);
        if (ch.chargedCount < 1) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'charge_limit_reached', reason: ch.reason }) }] };
        }
        res.profiles = res.profiles.slice(0, ch.chargedCount);
      }
      if (options?.onCharge && res.episodes.length > 0) {
        const ch = await options.onCharge('episode-extracted', res.episodes.length);
        if (ch.chargedCount < 1) {
          res.episodes = [];
        } else {
          res.episodes = res.episodes.slice(0, ch.chargedCount);
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.registerTool(
    'extract_podcast_rss_episodes',
    {
      title: 'Extract Podcast RSS Show Info & Episodes',
      description:
        'Use when given a direct public podcast RSS XML feed URL. Parses itunes:owner email, host metadata, total episode count, publish dates, durations, and MP3 audio enclosure URLs.',
      inputSchema: {
        feedUrl: z.string().url().describe('Public RSS XML URL of the podcast feed.'),
        maxEpisodes: z.number().int().min(1).max(50).optional().default(10).describe('Max recent episodes to extract.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ feedUrl, maxEpisodes }) => {
      const res = await fetchPodcastFeed({
        feedUrl,
        maxEpisodes,
        allowPrivateHosts: options?.allowPrivateHosts ?? false,
      });
      if (options?.onCharge) {
        const ch = await options.onCharge('podcast-analyzed', 1);
        if (ch.chargedCount < 1) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'charge_limit_reached', reason: ch.reason }) }] };
        }
        if (res.episodes.length > 0) {
          const epCh = await options.onCharge('episode-extracted', res.episodes.length);
          res.episodes = res.episodes.slice(0, Math.max(0, epCh.chargedCount));
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  return server;
}
