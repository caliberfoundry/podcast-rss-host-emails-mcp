import { assertSafePublicUrl } from './ssrf.js';

export interface PodcastProfileRecord {
  recordType: 'podcast';
  podcastId: string | null;
  podcastName: string;
  artistName: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  feedUrl: string;
  appleUrl: string | null;
  primaryGenre: string | null;
  language: string | null;
  totalEpisodes: number;
  error: string | null;
  extractedAt: string;
}

export interface PodcastEpisodeRecord {
  recordType: 'episode';
  podcastName: string;
  feedUrl: string;
  episodeTitle: string;
  pubDate: string | null;
  duration: string | null;
  audioUrl: string | null;
  link: string | null;
  summary: string | null;
  extractedAt: string;
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstTag(block: string, tag: string): string | null {
  const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = block.match(new RegExp(`<${esc}\\b[^>]*>([\\s\\S]*?)<\\/${esc}>`, 'i'));
  if (!m) return null;
  const cleaned = decodeXml(m[1]);
  return cleaned || null;
}

/**
 * Parses a podcast RSS XML string into show metadata (including itunes:email) and latest episodes.
 */
export function parsePodcastRssXml(options: {
  xml: string;
  feedUrl: string;
  podcastId?: string | null;
  podcastNameHint?: string | null;
  artistHint?: string | null;
  appleUrl?: string | null;
  primaryGenre?: string | null;
  maxEpisodes?: number;
}): { profile: PodcastProfileRecord; episodes: PodcastEpisodeRecord[] } {
  const extractedAt = new Date().toISOString();
  const itemSplit = options.xml.split(/<item\b/i);
  const channelHeader = itemSplit[0] ?? options.xml;
  const ownerBlock = channelHeader.match(/<itunes:owner\b[^>]*>([\s\S]*?)<\/itunes:owner>/i)?.[1] ?? '';

  const ownerEmail =
    firstTag(ownerBlock, 'itunes:email') ??
    firstTag(channelHeader, 'itunes:email') ??
    firstTag(channelHeader, 'managingEditor');
  const ownerName = firstTag(ownerBlock, 'itunes:name') ?? firstTag(channelHeader, 'itunes:author') ?? options.artistHint ?? null;
  const podcastName = firstTag(channelHeader, 'title') ?? options.podcastNameHint ?? 'Untitled Podcast';
  const language = firstTag(channelHeader, 'language');

  const itemMatches = Array.from(options.xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  const maxEp = Math.max(0, Math.min(options.maxEpisodes ?? 5, 50));
  const episodes: PodcastEpisodeRecord[] = [];

  for (const m of itemMatches.slice(0, maxEp)) {
    const b = m[1];
    const encTag = b.match(/<enclosure\b[^>]*>/i)?.[0] ?? '';
    const audioUrl = encTag.match(/\burl=["']([^"']+)["']/i)?.[1] ?? null;
    const rawDesc = firstTag(b, 'itunes:summary') ?? firstTag(b, 'description');
    episodes.push({
      recordType: 'episode',
      podcastName,
      feedUrl: options.feedUrl,
      episodeTitle: firstTag(b, 'title') ?? 'Untitled Episode',
      pubDate: firstTag(b, 'pubDate'),
      duration: firstTag(b, 'itunes:duration'),
      audioUrl,
      link: firstTag(b, 'link'),
      summary: rawDesc ? rawDesc.slice(0, 300) : null,
      extractedAt,
    });
  }

  return {
    profile: {
      recordType: 'podcast',
      podcastId: options.podcastId ?? null,
      podcastName,
      artistName: options.artistHint ?? ownerName,
      ownerName,
      ownerEmail: ownerEmail && ownerEmail.includes('@') ? ownerEmail.trim().toLowerCase() : ownerEmail,
      feedUrl: options.feedUrl,
      appleUrl: options.appleUrl ?? null,
      primaryGenre: options.primaryGenre ?? null,
      language,
      totalEpisodes: itemMatches.length,
      error: null,
      extractedAt,
    },
    episodes,
  };
}

/**
 * Fetches and parses a direct public podcast RSS XML feed URL with SSRF protection.
 */
export async function fetchPodcastFeed(options: {
  feedUrl: string;
  podcastId?: string | null;
  podcastNameHint?: string | null;
  artistHint?: string | null;
  appleUrl?: string | null;
  primaryGenre?: string | null;
  maxEpisodes?: number;
  timeoutMs?: number;
  allowPrivateHosts?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ profile: PodcastProfileRecord; episodes: PodcastEpisodeRecord[] }> {
  const extractedAt = new Date().toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;

  let safeUrl: URL;
  try {
    safeUrl = await assertSafePublicUrl(options.feedUrl, options.allowPrivateHosts ?? false);
  } catch (err) {
    return {
      profile: {
        recordType: 'podcast',
        podcastId: options.podcastId ?? null,
        podcastName: options.podcastNameHint ?? options.feedUrl,
        artistName: options.artistHint ?? null,
        ownerName: null,
        ownerEmail: null,
        feedUrl: options.feedUrl,
        appleUrl: options.appleUrl ?? null,
        primaryGenre: options.primaryGenre ?? null,
        language: null,
        totalEpisodes: 0,
        error: err instanceof Error ? err.message : String(err),
        extractedAt,
      },
      episodes: [],
    };
  }

  try {
    const res = await fetchImpl(safeUrl.toString(), {
      headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml,application/xml,text/xml' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
    });
    if (!res.ok) throw new Error(`RSS feed HTTP ${res.status}`);
    const xml = await res.text();
    return parsePodcastRssXml({
      xml,
      feedUrl: res.url || safeUrl.toString(),
      podcastId: options.podcastId,
      podcastNameHint: options.podcastNameHint,
      artistHint: options.artistHint,
      appleUrl: options.appleUrl,
      primaryGenre: options.primaryGenre,
      maxEpisodes: options.maxEpisodes,
    });
  } catch (err) {
    return {
      profile: {
        recordType: 'podcast',
        podcastId: options.podcastId ?? null,
        podcastName: options.podcastNameHint ?? safeUrl.toString(),
        artistName: options.artistHint ?? null,
        ownerName: null,
        ownerEmail: null,
        feedUrl: safeUrl.toString(),
        appleUrl: options.appleUrl ?? null,
        primaryGenre: options.primaryGenre ?? null,
        language: null,
        totalEpisodes: 0,
        error: err instanceof Error ? err.message : String(err),
        extractedAt,
      },
      episodes: [],
    };
  }
}

/**
 * Searches Apple Podcasts API and extracts RSS profiles + host emails for matching shows.
 */
export async function searchApplePodcasts(options: {
  keyword: string;
  country?: string;
  maxPodcasts?: number;
  maxEpisodes?: number;
  timeoutMs?: number;
  allowPrivateHosts?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ profiles: PodcastProfileRecord[]; episodes: PodcastEpisodeRecord[] }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const country = (options.country ?? 'us').toLowerCase().slice(0, 2);
  const limit = Math.max(1, Math.min(options.maxPodcasts ?? 5, 50));
  const qs = new URLSearchParams({
    term: options.keyword.trim(),
    entity: 'podcast',
    country,
    limit: String(limit * 2),
  });

  const res = await fetchImpl(`https://itunes.apple.com/search?${qs.toString()}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
  });
  if (!res.ok) throw new Error(`Apple Podcasts search HTTP ${res.status}`);
  const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
  const candidates = (data.results ?? []).filter((r) => typeof r.feedUrl === 'string' && r.feedUrl).slice(0, limit);

  const parsed = await Promise.all(
    candidates.map((c) =>
      fetchPodcastFeed({
        feedUrl: String(c.feedUrl),
        podcastId: c.collectionId ? String(c.collectionId) : null,
        podcastNameHint: typeof c.collectionName === 'string' ? c.collectionName : null,
        artistHint: typeof c.artistName === 'string' ? c.artistName : null,
        appleUrl: typeof c.collectionViewUrl === 'string' ? c.collectionViewUrl : null,
        primaryGenre: typeof c.primaryGenreName === 'string' ? c.primaryGenreName : null,
        maxEpisodes: options.maxEpisodes ?? 5,
        timeoutMs: options.timeoutMs,
        allowPrivateHosts: options.allowPrivateHosts,
        fetchImpl,
      })
    )
  );

  return {
    profiles: parsed.map((p) => p.profile),
    episodes: parsed.flatMap((p) => p.episodes),
  };
}
