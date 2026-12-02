import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { Actor, log } from 'apify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { fetchPodcastFeed, searchApplePodcasts, type PodcastEpisodeRecord, type PodcastProfileRecord } from './podcast.js';
import { createPodcastMcpServer } from './mcpServer.js';

const ActorInputSchema = z.object({
  keywords: z.array(z.string().min(1)).optional().default(['startup']),
  feedUrls: z.array(z.string().min(4)).optional().default([]),
  country: z.string().min(2).max(2).optional().default('us'),
  maxPodcasts: z.number().int().min(1).max(50).optional().default(5),
  maxEpisodesPerPodcast: z.number().int().min(0).max(50).optional().default(5),
  timeoutMs: z.number().int().min(1000).max(30000).optional().default(10000),
});

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 1024 * 1024) throw new Error('Request payload exceeds 1MB limit');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : undefined;
}

/**
 * Starts the Apify Standby Server Actor HTTP listener at /mcp with multi-tenant PPE billing.
 */
export async function startStandbyPodcastMcpServer(options?: {
  port?: number;
  chargeFn?: (
    eventName: 'podcast-analyzed' | 'episode-extracted',
    count: number,
    requestId?: string
  ) => Promise<{ chargedCount: number; reason?: string }>;
}): Promise<{ httpServer: http.Server; port: number; close: () => Promise<void> }> {
  const envPort = Number(process.env.PORT || process.env.ACTOR_WEB_SERVER_PORT || 0) || undefined;
  const targetPort = options?.port ?? envPort ?? (Actor.config.get('standbyPort') || 8080);
  const chargeFn =
    options?.chargeFn ??
    (async (eventName: 'podcast-analyzed' | 'episode-extracted', count: number, requestId?: string) => {
      const pricingInfo = Actor.getChargingManager().getPricingInfo();
      if (!pricingInfo.isPayPerEvent) return { chargedCount: count };
      const res = await Actor.charge({
        eventName,
        count,
        requestId,
        idempotencyKey: requestId ? `req-${requestId}-${crypto.randomUUID()}` : crypto.randomUUID(),
      });
      return {
        chargedCount: res.chargedCount,
        reason: res.chargedCount < 1 ? 'Pay-per-event budget limit reached.' : undefined,
      };
    });

  const httpServer = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers['x-apify-container-server-readiness-probe']) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Readiness probe OK\n');
      return;
    }
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    if (reqUrl.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', mode: 'standby-mcp' }));
      return;
    }
    if (reqUrl.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found', expectedMcpPath: '/mcp' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'method_not_allowed', message: 'Standby /mcp expects POST JSON-RPC.' }));
      return;
    }

    const reqIdHdr = req.headers['x-actor-request-id'] ?? req.headers['x-apify-request-id'];
    const apifyRequestId = Array.isArray(reqIdHdr) ? reqIdHdr[0] : reqIdHdr;

    try {
      const parsedBody = await readJsonBody(req);
      const server = createPodcastMcpServer({
        onCharge: (ev, count) => chargeFn(ev, count, apifyRequestId),
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      log.error('Standby Podcast MCP request failed', { error: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad_request', message: err instanceof Error ? err.message : String(err) }));
      }
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(targetPort, '0.0.0.0', resolve));
  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address ? address.port : targetPort;

  return {
    httpServer,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Runs batch Apple Podcasts discovery + RSS feed parsing, charges PPE, pushes Dataset, and stores SUMMARY KVS.
 */
export async function runBatchPodcasts(rawInput: unknown): Promise<{
  podcastsAnalyzed: number;
  emailsFound: number;
  episodesExtracted: number;
}> {
  const input = ActorInputSchema.parse(rawInput ?? {});
  const pricingInfo = Actor.getChargingManager().getPricingInfo();
  const profiles: PodcastProfileRecord[] = [];
  const episodes: PodcastEpisodeRecord[] = [];

  for (const kw of input.keywords) {
    const res = await searchApplePodcasts({
      keyword: kw,
      country: input.country,
      maxPodcasts: input.maxPodcasts,
      maxEpisodes: input.maxEpisodesPerPodcast,
      timeoutMs: input.timeoutMs,
    });
    for (const p of res.profiles) {
      if (!profiles.some((x) => x.feedUrl === p.feedUrl)) profiles.push(p);
    }
    episodes.push(...res.episodes);
  }

  for (const feedUrl of input.feedUrls) {
    if (profiles.some((x) => x.feedUrl === feedUrl)) continue;
    const res = await fetchPodcastFeed({
      feedUrl,
      maxEpisodes: input.maxEpisodesPerPodcast,
      timeoutMs: input.timeoutMs,
    });
    profiles.push(res.profile);
    episodes.push(...res.episodes);
  }

  let keptProfiles = profiles;
  let keptEpisodes = episodes;
  if (pricingInfo.isPayPerEvent) {
    if (keptProfiles.length > 0) {
      const ch = await Actor.charge({ eventName: 'podcast-analyzed', count: keptProfiles.length, idempotencyKey: crypto.randomUUID() });
      keptProfiles = keptProfiles.slice(0, ch.chargedCount);
    }
    if (keptEpisodes.length > 0) {
      const ch = await Actor.charge({ eventName: 'episode-extracted', count: keptEpisodes.length, idempotencyKey: crypto.randomUUID() });
      keptEpisodes = keptEpisodes.slice(0, ch.chargedCount);
    }
  }

  const allItems = [...keptProfiles, ...keptEpisodes];
  if (allItems.length > 0) await Actor.pushData(allItems);

  const summary = {
    podcastsAnalyzed: keptProfiles.length,
    emailsFound: keptProfiles.filter((p) => Boolean(p.ownerEmail)).length,
    episodesExtracted: keptEpisodes.length,
  };
  await Actor.setValue('SUMMARY', summary);
  return summary;
}

/**
 * Starts the local stdio MCP transport (default for Glama, Claude Desktop, Cursor, and self-hosted CLI).
 */
export async function startStdioMcpServer(options?: { allowPrivateHosts?: boolean }): Promise<void> {
  const server = createPodcastMcpServer({ allowPrivateHosts: options?.allowPrivateHosts ?? process.env.ALLOW_PRIVATE_FETCH === 'true' });
  const transport = new StdioServerTransport();
  const shutdown = async () => {
    try { await transport.close(); } catch {}
    try { await server.close(); } catch {}
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  await server.connect(transport);
}

async function main(): Promise<void> {
  const isExplicitStdio = process.argv.includes('--stdio') || process.env.MCP_TRANSPORT === 'stdio';
  const isExplicitHttp =
    process.argv.includes('--http') ||
    process.env.APIFY_META_ORIGIN === 'STANDBY' ||
    process.env.MCP_STANDBY_MODE === 'true' ||
    process.env.MCP_TRANSPORT === 'http';
  const isApifyBatch =
    process.argv.includes('--batch') ||
    process.env.APIFY_IS_AT_HOME === '1' ||
    Boolean(process.env.APIFY_ACTOR_RUN_ID);

  const useStdio = isExplicitStdio || (!isExplicitHttp && !isApifyBatch);
  if (useStdio) {
    await startStdioMcpServer();
    return;
  }

  const inApifyCloud = process.env.APIFY_IS_AT_HOME === '1' || process.env.APIFY_META_ORIGIN === 'STANDBY';
  if (inApifyCloud || isApifyBatch) {
    await Actor.init();
  }

  if (isExplicitHttp) {
    const standby = await startStandbyPodcastMcpServer();
    log.info('Standby Streamable HTTP MCP server listening', { port: standby.port, path: '/mcp' });
    const shutdown = async () => {
      await standby.close();
      if (inApifyCloud) await Actor.exit();
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
    return;
  }

  try {
    const rawInput = await Actor.getInput();
    const summary = await runBatchPodcasts(rawInput ?? {});
    log.info('Batch run finished', summary);
  } finally {
    await Actor.exit();
  }
}

const isEntrypoint = Boolean(
  process.argv[1] && (process.argv[1].endsWith('main.js') || process.argv[1].endsWith('main.ts'))
);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
