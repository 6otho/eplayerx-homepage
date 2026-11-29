import type { ContentItem } from "./service.js";
import type { TmdbClient, TmdbSearchResult } from "./tmdb-enrich.js";

export async function fetchDailyTrendingPage(
	client: TmdbClient,
	mediaType: "tv" | "movie",
	page: number,
): Promise<TmdbSearchResult[]> {
	const result = await client.GET(`/3/trending/${mediaType}/{time_window}`, {
		params: {
			path: { time_window: "day" },
			query: { language: "zh-CN", page },
		},
	});
	if (!result.response.ok || !Array.isArray(result.data?.results)) {
		throw new Error(`Cannot load trending ${mediaType}: ${result.response.status}`);
	}
	const rows = result.data.results as TmdbSearchResult[];
	// The trending API has no without_genres query. Keep the local TV policy.
	return mediaType === "tv" ? rows.filter((row) => !row.genre_ids?.includes(16)) : rows;
}

/** A failed or partial refresh must not erase previously published metadata. */
export function retainFreshnessMetadata(old: ContentItem, current: ContentItem): void {
  for (const key of ["overview", "tagline", "logo"] as const) {
    if (!current[key]?.trim() && old[key]?.trim()) current[key] = old[key];
  }
  for (const locale of ["en", "ar"] as const) {
    const previous = old.translations?.[locale];
    if (!previous) continue;
    current.translations ??= {};
    const translation = current.translations[locale];
    if (!translation) {
      current.translations[locale] = previous;
      continue;
    }
    for (const key of ["overview", "tagline", "logo"] as const) {
      if (!translation[key]?.trim() && previous[key]?.trim()) translation[key] = previous[key];
    }
  }
  if (old.ratings) {
    // Match refreshTrendingRatings: absent/nonpositive provider scores are not updates.
    const scored = Object.fromEntries(Object.entries(current.ratings ?? {}).filter(
      ([, score]) => typeof score === "number" && Number.isFinite(score) && score > 0,
    ));
    current.ratings = { ...old.ratings, ...scored };
  }
}
