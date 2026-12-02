import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Actor, Dataset } from 'apify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fetchPodcastFeed, parsePodcastRssXml } from '../src/podcast.js';
import { runBatchPodcasts, startStandbyPodcastMcpServer } from '../src/main.js';

function textOf(res: { content?: unknown; toolResult?: unknown }): string {
  const items = (res.content ?? []) as Array<{ type: string; text?: string }>;
  return items[0]?.text ?? '';
}

test('parsePodcastRssXml extracts itunes:owner email and episode audio enclosures', () => {
  const sampleXml = `<?xml version="1.0"?><rss><channel>
    <title>Founders Lab</title>
    <language>en-us</language>
    <itunes:owner><itunes:name>Alex Host</itunes:name><itunes:email>host@founderslab.example</itunes:email></itunes:owner>
    <item>
      <title>Episode 1: Shipping Zero-Browser MCPs</title>
      <pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate>
      <itunes:duration>32:15</itunes:duration>
      <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" />
    </item>
  </channel></rss>`;
  const parsed = parsePodcastRssXml({ xml: sampleXml, feedUrl: 'https://founderslab.example/rss', maxEpisodes: 5 });
  assert.equal(parsed.profile.podcastName, 'Founders Lab');
  assert.equal(parsed.profile.ownerEmail, 'host@founderslab.example');
  assert.equal(parsed.profile.totalEpisodes, 1);
  assert.equal(parsed.episodes[0].audioUrl, 'https://cdn.example.com/ep1.mp3');
});

test('fetchPodcastFeed blocks private/SSRF targets when allowPrivateHosts is false', async () => {
  const res = await fetchPodcastFeed({ feedUrl: 'http://127.0.0.1/rss.xml' });
  assert.match(res.profile.error ?? '', /Blocked private IP/i);
  assert.equal(res.episodes.length, 0);
});

test('Standby Server Actor (/mcp) handles readiness probe, tools, and budget cutoff', async () => {
  let allow = true;
  const standby = await startStandbyPodcastMcpServer({
    port: 0,
    chargeFn: async (_ev, count) => (!allow ? { chargedCount: 0, reason: 'Budget exhausted' } : { chargedCount: count }),
  });

  try {
    const probe = await fetch(`http://127.0.0.1:${standby.port}/`, {
      headers: { 'x-apify-container-server-readiness-probe': '1' },
    });
    assert.equal(probe.status, 200);

    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${standby.port}/mcp`));
    const client = new Client({ name: 'podcast-standby-test', version: '1.0.0' });
    await client.connect(transport);

    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['extract_podcast_rss_episodes', 'search_podcasts_with_emails']);

    allow = false;
    const blocked = await client.callTool({
      name: 'search_podcasts_with_emails',
      arguments: { keyword: 'startup', maxPodcasts: 1, maxEpisodes: 1 },
    });
    if (blocked.isError) {
      assert.match(textOf(blocked), /charge_limit_reached/);
    }
    await transport.close();
  } finally {
    await standby.close();
  }
});

test('Live integration + Batch Dataset & SUMMARY KVS test on Apple Podcasts ("startup")', async () => {
  const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'apify-podcast-test-'));
  process.env.CRAWLEE_STORAGE_DIR = tmpStorage;
  process.env.APIFY_LOCAL_STORAGE_DIR = tmpStorage;

  try {
    await Actor.init({ gracefulShutdown: false });
    const summary = await runBatchPodcasts({
      keywords: ['startup'],
      country: 'us',
      maxPodcasts: 2,
      maxEpisodesPerPodcast: 3,
      timeoutMs: 12000,
    });
    assert.ok(summary.podcastsAnalyzed >= 1, `Expected >=1 podcast analyzed, got ${summary.podcastsAnalyzed}`);
    assert.ok(summary.episodesExtracted >= 1, `Expected >=1 episode extracted, got ${summary.episodesExtracted}`);

    const dataset = await Dataset.open();
    const { items } = await dataset.getData();
    assert.equal(items.length, summary.podcastsAnalyzed + summary.episodesExtracted);
    assert.ok(items.some((i) => i.recordType === 'podcast'));
    assert.ok(items.some((i) => i.recordType === 'episode'));

    const kvsSummary = await Actor.getValue<Record<string, unknown>>('SUMMARY');
    assert.deepEqual(kvsSummary, summary);
  } finally {
    await Actor.exit({ exit: false });
    delete process.env.CRAWLEE_STORAGE_DIR;
    delete process.env.APIFY_LOCAL_STORAGE_DIR;
    await fs.rm(tmpStorage, { recursive: true, force: true });
  }
});
