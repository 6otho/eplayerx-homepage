import type { trailerCandidates } from "../tmdb/trailer-candidates.js";
/**
 * JSON storage service using Cloudflare R2
 */

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { ItemRatings } from "../ratings/types.js";
import { DISCOVER_CATEGORIES } from "./discover-catalog.js";
import { retainFreshnessMetadata } from "./freshness.js";
import { itemKey, orderPopularSnapshot, premiereDay, premiereField, type PopularMetadata } from "./popular-snapshot.js";

const MOVIES_BLOB_KEY = "douban-movies.json";
const TV_BLOB_KEY = "douban-tv.json";
const KOREAN_TV_BLOB_KEY = "douban-korean-tv.json";
const JAPANESE_TV_BLOB_KEY = "douban-japanese-tv.json";
const HAMI_TAIWANESE_TV_BLOB_KEY = "hami-taiwanese-tv.json";
const DOUBAN_ANIMATION_BLOB_KEY = "douban-animation.json";
const HOT_VARIETY_SHOWS_BLOB_KEY = "douban-hot-variety-shows.json";
const BANGUMI_ANIMATION_BLOB_KEY = "bangumi-animation.json";
const DISCOVER_TV_BY_LANGUAGE_BLOB_KEY = "discover-tv-by-language.json";
const DISCOVER_TV_BY_NETWORK_BLOB_KEY = "discover-tv-by-network.json";

// Validate required environment variables
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME;

if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
  console.warn(
    "Warning: R2 credentials not fully configured. R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME are required."
  );
}

// Initialize R2 client
// Priority: explicit endpoint > account ID endpoint
const r2Endpoint =
  process.env.R2_ENDPOINT ||
  (process.env.R2_ACCOUNT_ID
    ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
    : undefined);

const r2Client = new S3Client({
  region: "auto",
  endpoint: r2Endpoint,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID || "",
    secretAccessKey: R2_SECRET_ACCESS_KEY || "",
  },
  forcePathStyle: true, // Use path-style for R2 endpoint
});

/** Localized overlay fields stored under ContentItem.translations. */
export interface ContentItemTranslation {
  trailer?: ReturnType<typeof trailerCandidates>;
  title: string;
  overview?: string | null;
  tagline?: string | null;
  thumb?: string | null;
  logo?: string | null;
  noLogoPoster?: string | null;
  hasNoLogoPoster?: boolean;
  poster_path?: string | null;
  backdrop_path?: string | null;
}

export interface ContentItem {
  pinned?: boolean;
	trailer?: ReturnType<typeof trailerCandidates>;
  title: string;
  tmdbId: number;
  imdbId?: string | null;
  tvdbId?: number | null;
  vote_average: number | null;
  ratings?: ItemRatings;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids: number[];
  media_type: "movie" | "tv";
  release_date?: string | null;
  first_air_date?: string | null;
  overview?: string | null;
  tagline?: string | null;
  /** 与上游一致的基础字段（客户端渲染需要） */
  vote_count?: number | null;
  popularity?: number | null;
  original_title?: string | null;
  original_name?: string | null;
  original_language?: string | null;
  origin_country?: string[];
  original_name?: string | null;
  adult?: boolean;
  video?: boolean;
  softcore?: boolean;
  id?: number;
  thumb?: string | null;
  logo?: string | null;
  noLogoPoster?: string | null;
  hasNoLogoPoster?: boolean;
  /** Extra locales from TMDB (zh stays on top-level fields). */
  translations?: {
    en?: ContentItemTranslation;
    ar?: ContentItemTranslation;
  };
  crawledAt: string;
}

interface BlobData extends PopularMetadata {
  platform: string;
  type: string;
  count: number;
  lastUpdated: string;
  data: ContentItem[];
}

/**
 * Load blob content by pathname
 */
async function loadBlobContent(pathname: string): Promise<BlobData | null> {
  try {
    // Use custom domain for reading (default: assets.eplayerx.com)
    const customDomain = process.env.R2_CUSTOM_DOMAIN || "assets.eplayerx.com";
    const url = `https://${customDomain}/${pathname}`;
    const response = await fetch(url);

    if (!response.ok) {
      if (response.status === 404) {
        return null;
      }
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const text = await response.text();
    return JSON.parse(text) as BlobData;
  } catch (error: any) {
    // If blob doesn't exist (404), return null
    if (error.$metadata?.httpStatusCode === 404) {
      return null;
    }
    // Log other errors for debugging
    if (error.$metadata?.httpStatusCode === 401) {
      console.error(
        "R2 authentication error (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    } else {
      console.error("Error loading blob content:", error.message || error);
    }
    return null;
  }
}

const FRESHNESS_FILES = new Set([
  "tmdb-popular-tv.json",
  "tmdb-popular-movies.json",
  "bangumi-airing.json",
]);

// Only flat category snapshots published by crawler:run. Never infer ownership from a prefix.
const CRAWLER_CATEGORY_FILES = new Set([
  ...DISCOVER_CATEGORIES.map(category => category.fileName),
  "bangumi-airing.json", "tmdb-movie-hk-erotic-comedy.json",
  MOVIES_BLOB_KEY, TV_BLOB_KEY, KOREAN_TV_BLOB_KEY, JAPANESE_TV_BLOB_KEY,
  HAMI_TAIWANESE_TV_BLOB_KEY, DOUBAN_ANIMATION_BLOB_KEY,
  HOT_VARIETY_SHOWS_BLOB_KEY, BANGUMI_ANIMATION_BLOB_KEY,
  "douban-tv-custom.json", "variety-cn.json", "variety-kr.json",
  "variety-global.json", "trakt-movies.json", "trakt-shows.json",
]);

/** Merge incremental results rather than replacing the published list. */
async function mergeWithExisting(
  key: string,
  incoming: ContentItem[],
  keepAll = false,
  appendOnly = false,
): Promise<Pick<BlobData, "data" | "count" | "lastUpdated"> & PopularMetadata> {
  const map = new Map<string, ContentItem>();
  const keyOf = itemKey;
  const managed = CRAWLER_CATEGORY_FILES.has(key);
  let previous: ContentItem[] = [];
  let savedPins: PopularMetadata["premierePinOrder"];

  try {
    const existing = await r2Client.send(
      new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key })
    );
    const body = await existing.Body?.transformToString();
    const requireValidExisting = appendOnly || managed;
    if (requireValidExisting && !body) throw new Error(`缺少旧榜单：${key}`);
    if (body) {
      const old = JSON.parse(body) as BlobData;
      if (requireValidExisting && !Array.isArray(old?.data)) throw new Error(`旧榜单格式无效：${key}`);
      previous = Array.isArray(old.data) ? old.data : [];
      if (managed) {
        if (old.parkedUpcoming !== undefined && !Array.isArray(old.parkedUpcoming)) {
          throw new Error(`旧榜单待上映数据格式无效：${key}`);
        }
        savedPins = old.premierePinOrder;
      }
      for (const item of previous) map.set(keyOf(item), item);
      if (managed) for (const item of old.parkedUpcoming ?? []) {
        // A manually restored/pinned visible entry takes precedence.
        if (!map.has(keyOf(item))) map.set(keyOf(item), item);
      }
    }
  } catch (e: any) {
    if (appendOnly) throw e;
    if (e?.$metadata?.httpStatusCode !== 404 && e?.name !== "NoSuchKey") {
      if (managed) throw e;
      console.warn(`读取旧数据失败(${key})，按新增处理:`, e?.message);
    }
  }

  // 🔒 新数据覆盖旧的同一条，但保留人工标记与手动素材
  const IMG_SRC: Record<string, string> = {
    poster_path: "poster_source",
    logo: "logo_source",
    thumb: "thumb_source",
    backdrop_path: "backdrop_source",
    noLogoPoster: "no_logo_poster_source",
  };
  const previousKeys = new Set(map.keys());
  for (const item of incoming) {
    const k = keyOf(item);
    const existing = map.get(k);
    if (appendOnly && existing) {
      // Keep append-only editorial fields; permit confirmed release-date corrections.
      if (managed && existing.media_type === item.media_type && premiereDay(item) !== undefined) {
        const field = premiereField(item);
        map.set(k, { ...existing, [field]: item[field] });
      }
      continue;
    }
    const old = map.get(k) as Record<string, unknown> | undefined;
    const cur = item as Record<string, unknown>;
    if (old) {
      if (FRESHNESS_FILES.has(key)) retainFreshnessMetadata(map.get(k)!, item);
      if (managed && existing?.media_type === item.media_type &&
        premiereDay(item) === undefined && premiereDay(existing) !== undefined) {
        const field = premiereField(item);
        item[field] = existing[field];
      }
      if (old.pinned !== undefined) cur.pinned = old.pinned;
      for (const [imgKey, srcKey] of Object.entries(IMG_SRC)) {
        if (old[srcKey] === "manual" && old[imgKey] !== undefined) {
          cur[imgKey] = old[imgKey];
          cur[srcKey] = "manual";
        }
      }
    }
    map.set(k, item);
  }

  // 默认去掉过老的（保留近 3 年首播）；keepAll=true 时不过滤（tmdb discover 类用）
  const now = new Date();
  const minYear = now.getFullYear() - 3;
  const merged = Array.from(map.values()).filter((x) => {
    if (keepAll || x.pinned) return true;
    const y = Number.parseInt(
      (x.first_air_date || x.release_date || "").slice(0, 4),
      10
    );
    return !Number.isFinite(y) || y >= minYear;
  });

  const lastUpdated = now.toISOString();
  if (managed) {
    const ranked = orderPopularSnapshot(merged, previous, savedPins, now);
    return { ...ranked, count: ranked.data.length, lastUpdated };
  }

  // 稳定排序：置顶沿用手排，只让首次入库的条目领先普通历史条目。
  merged.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    (!a.pinned && !b.pinned ? Number(previousKeys.has(keyOf(a))) - Number(previousKeys.has(keyOf(b))) : 0));

  return { data: merged, count: merged.length, lastUpdated };
}

export async function saveMovies(movies: ContentItem[]) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  // 🔑 增量合并，避免只抓到 20 条就覆盖历史数据
  const merged = await mergeWithExisting(MOVIES_BLOB_KEY, movies);

  const data: BlobData = {
    platform: "douban",
    type: "movie",
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: MOVIES_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Save TV series to R2
 */
export async function saveTVSeries(tvSeries: ContentItem[]) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  // 🔑 增量合并，避免只抓到 20 条就覆盖历史数据
  const merged = await mergeWithExisting(TV_BLOB_KEY, tvSeries);

  const data: BlobData = {
    platform: "douban",
    type: "tv_series",
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: TV_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

async function saveTVSeriesCollection(
  key: string,
  type: string,
  tvSeries: ContentItem[],
  platform = "douban"
) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  // 🔑 增量合并，避免只抓到 20 条就覆盖历史数据
  const merged = await mergeWithExisting(key, tvSeries);

  const data: BlobData = {
    platform,
    type,
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: key,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

export async function saveKoreanTVSeries(tvSeries: ContentItem[]) {
  return saveTVSeriesCollection(
    KOREAN_TV_BLOB_KEY,
    "korean_tv_series",
    tvSeries
  );
}

export async function saveJapaneseTVSeries(tvSeries: ContentItem[]) {
  return saveTVSeriesCollection(
    JAPANESE_TV_BLOB_KEY,
    "japanese_tv_series",
    tvSeries
  );
}

export async function saveHamiTaiwaneseTVSeries(tvSeries: ContentItem[]) {
  return saveTVSeriesCollection(
    HAMI_TAIWANESE_TV_BLOB_KEY,
    "taiwanese_tv_series",
    tvSeries,
    "hami"
  );
}

/**
 * Load movies from R2
 */
export async function loadMovies(): Promise<ContentItem[]> {
  try {
    const blobData = await loadBlobContent(MOVIES_BLOB_KEY);
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading movies:", error);
    return [];
  }
}

/**
 * Load TV series from R2
 */
export async function loadTVSeries(): Promise<ContentItem[]> {
  try {
    const blobData = await loadBlobContent(TV_BLOB_KEY);
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading TV series:", error);
    return [];
  }
}

/**
 * Get last update time for movies
 */
export async function getMoviesLastUpdate(): Promise<string | null> {
  try {
    const blobData = await loadBlobContent(MOVIES_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

/**
 * Get last update time for TV series
 */
export async function getTVSeriesLastUpdate(): Promise<string | null> {
  try {
    const blobData = await loadBlobContent(TV_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

/**
 * Save Douban animation to R2
 */
export async function saveDoubanAnimation(animation: ContentItem[]) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  // 🔑 增量合并，避免只抓到 20 条就覆盖历史数据
  const merged = await mergeWithExisting(DOUBAN_ANIMATION_BLOB_KEY, animation);

  const data: BlobData = {
    platform: "douban",
    type: "animation",
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: DOUBAN_ANIMATION_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Load Douban animation from R2
 */
export async function loadDoubanAnimation(): Promise<ContentItem[]> {
  try {
    const blobData = await loadBlobContent(DOUBAN_ANIMATION_BLOB_KEY);
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading Douban animation:", error);
    return [];
  }
}

/**
 * Get last update time for Douban animation
 */
export async function getDoubanAnimationLastUpdate(): Promise<string | null> {
  try {
    const blobData = await loadBlobContent(DOUBAN_ANIMATION_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

/**
 * Save hot variety shows to R2
 */
export async function saveHotVarietyShows(varietyShows: ContentItem[]) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  const merged = await mergeWithExisting(HOT_VARIETY_SHOWS_BLOB_KEY, varietyShows);

  const data: BlobData = {
    platform: "douban",
    type: "hot_variety_show",
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: HOT_VARIETY_SHOWS_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Load hot variety shows from R2
 */
export async function loadHotVarietyShows(): Promise<ContentItem[]> {
  try {
    const blobData = await loadBlobContent(HOT_VARIETY_SHOWS_BLOB_KEY);
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading hot variety shows:", error);
    return [];
  }
}

/**
 * Get last update time for hot variety shows
 */
export async function getHotVarietyShowsLastUpdate(): Promise<string | null> {
  try {
    const blobData = await loadBlobContent(HOT_VARIETY_SHOWS_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

/**
 * Save Bangumi animation to R2
 */
export async function saveBangumiAnimation(animation: ContentItem[]) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  // 🔑 增量合并，避免只抓到 20 条就覆盖历史数据
  const merged = await mergeWithExisting(BANGUMI_ANIMATION_BLOB_KEY, animation);

  const data: BlobData = {
    platform: "bangumi",
    type: "animation",
    ...merged,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: BANGUMI_ANIMATION_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Load Bangumi animation from R2
 */
export async function loadBangumiAnimation(): Promise<ContentItem[]> {
  try {
    const blobData = await loadBlobContent(BANGUMI_ANIMATION_BLOB_KEY);
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading Bangumi animation:", error);
    return [];
  }
}

/**
 * Get last update time for Bangumi animation
 */
export async function getBangumiAnimationLastUpdate(): Promise<string | null> {
  try {
    const blobData = await loadBlobContent(BANGUMI_ANIMATION_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

// Discover TV by language types
export interface DiscoverTVByLanguageItem {
  language: string;
  languageName: string;
  id: number;
  name: string;
  original_name: string;
  overview: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  first_air_date: string | null;
  vote_average: number;
  vote_count: number;
  genre_ids: number[];
}

interface DiscoverTVByLanguageBlobData {
  type: string;
  count: number;
  lastUpdated: string;
  data: DiscoverTVByLanguageItem[];
}

/**
 * Save discover TV by language to R2
 */
export async function saveDiscoverTVByLanguage(
  items: DiscoverTVByLanguageItem[]
) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  const data: DiscoverTVByLanguageBlobData = {
    type: "discover_tv_by_language",
    count: items.length,
    lastUpdated: new Date().toISOString(),
    data: items,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: DISCOVER_TV_BY_LANGUAGE_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Load discover TV by language from R2
 */
export async function loadDiscoverTVByLanguage(): Promise<
  DiscoverTVByLanguageItem[]
> {
  try {
    const blobData = (await loadBlobContent(
      DISCOVER_TV_BY_LANGUAGE_BLOB_KEY
    )) as DiscoverTVByLanguageBlobData | null;
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading discover TV by language:", error);
    return [];
  }
}

/**
 * Get last update time for discover TV by language
 */
export async function getDiscoverTVByLanguageLastUpdate(): Promise<
  string | null
> {
  try {
    const blobData = await loadBlobContent(DISCOVER_TV_BY_LANGUAGE_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}

// Discover TV by network types
export interface DiscoverTVByNetworkItem {
  networkId: number;
  networkName: string;
  networkLogoPath: string | null;
  network?: string;
  watchProvider?: string;
  watchRegion?: string;
  id: number;
  name: string;
  original_name: string;
  overview: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  first_air_date: string | null;
  vote_average: number;
  vote_count: number;
  genre_ids: number[];
}

interface DiscoverTVByNetworkBlobData {
  type: string;
  count: number;
  lastUpdated: string;
  data: DiscoverTVByNetworkItem[];
}

/**
 * Save discover TV by network to R2
 */
export async function saveDiscoverTVByNetwork(
  items: DiscoverTVByNetworkItem[]
) {
  if (!R2_BUCKET_NAME) {
    throw new Error("R2_BUCKET_NAME is not configured");
  }

  const data: DiscoverTVByNetworkBlobData = {
    type: "discover_tv_by_network",
    count: items.length,
    lastUpdated: new Date().toISOString(),
    data: items,
  };
  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: DISCOVER_TV_BY_NETWORK_BLOB_KEY,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  });

  try {
    await r2Client.send(command);
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode === 401) {
      throw new Error(
        "R2 authentication failed (401). Please check your R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY environment variables."
      );
    }
    throw error;
  }
}

/**
 * Load discover TV by network from R2
 */
export async function loadDiscoverTVByNetwork(): Promise<
  DiscoverTVByNetworkItem[]
> {
  try {
    const blobData = (await loadBlobContent(
      DISCOVER_TV_BY_NETWORK_BLOB_KEY
    )) as DiscoverTVByNetworkBlobData | null;
    return blobData?.data || [];
  } catch (error) {
    console.error("Error loading discover TV by network:", error);
    return [];
  }
}

/**
 * Get last update time for discover TV by network
 */
export async function getDiscoverTVByNetworkLastUpdate(): Promise<
  string | null
> {
  try {
    const blobData = await loadBlobContent(DISCOVER_TV_BY_NETWORK_BLOB_KEY);
    return blobData?.lastUpdated || null;
  } catch (error) {
    return null;
  }
}


/**
 * 通用：按文件名读取已有数据（供 tmdb discover 类分类合并用）
 */
export async function loadRawFile(fileName: string): Promise<ContentItem[]> {
  // 直接用 S3 读（自定义域名在某些环境不可达，之前导致读到 0 条）
  try {
    const obj = await r2Client.send(
      new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: fileName })
    );
    const body = await obj.Body?.transformToString();
    if (!body) return [];
    const parsed = JSON.parse(body) as BlobData;
    return Array.isArray(parsed?.data) ? parsed.data : [];
  } catch (e: any) {
    if (e?.$metadata?.httpStatusCode !== 404 && e?.name !== "NoSuchKey") {
      console.warn(`读取 ${fileName} 失败:`, e?.message);
    }
    return [];
  }
}

/**
 * 通用：按文件名保存（与其它分类同样的增量合并 + 去重规则）
 */
export async function saveRawFile(
  fileName: string,
  items: ContentItem[],
  platform = "tmdb",
  type = "tv_series",
  appendOnly = false,
): Promise<void> {
  if (!R2_BUCKET_NAME) throw new Error("R2_BUCKET_NAME is not configured");
  // 🔓 discover 类分类：新抓的全都要，不做年份过滤
  const merged = await mergeWithExisting(fileName, items, true, appendOnly);
  const data: BlobData = {
    platform,
    type,
    ...merged,
  };
  await r2Client.send(new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileName,
    Body: JSON.stringify(data, null, 2),
    ContentType: "application/json",
  }));
}
