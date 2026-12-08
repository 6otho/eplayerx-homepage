// Shared by the crawler and the exact-key snapshot writer policy. No runtime crawler imports.
export interface DiscoverCategory {
	id: string;
	fileName: string;
	label: string;
	mediaType: "movie" | "tv";
	source?: "trending-day";
	/** discover 查询参数 */
	query: Record<string, string>;
	/** 从哪一页开始（默认 1），用于错开 */
	startPage?: number;
}

/** 一次性把 movie-api 的 tmdb_* 分类全部覆盖 */
export const DISCOVER_CATEGORIES: DiscoverCategory[] = [
	{
		id: "tmdb_popular_tv",
		fileName: "tmdb-popular-tv.json",
		label: "今日热门电视剧",
		mediaType: "tv",
		source: "trending-day",
		query: {},
	},
	{
		id: "tmdb_popular_movies",
		fileName: "tmdb-popular-movies.json",
		label: "今日热门电影",
		mediaType: "movie",
		source: "trending-day",
		query: {},
	},
	{
		id: "tmdb_anime_jp",
		fileName: "tmdb-anime-jp.json",
		label: "近期热门日本动漫",
		mediaType: "tv",
		query: { with_original_language: "ja", with_genres: "16", with_origin_country: "JP" },
	},
	{
		id: "tmdb_anime_cn",
		fileName: "tmdb-anime-cn.json",
		label: "热门国产动漫",
		mediaType: "tv",
		query: { with_original_language: "zh", with_origin_country: "CN", with_genres: "16" },
	},
	{
		id: "tmdb_anime_top_ja",
		fileName: "tmdb-anime-top-ja.json",
		label: "TMDB 高分神作日漫",
		mediaType: "tv",
		query: { with_original_language: "ja", with_genres: "16", with_origin_country: "JP", sort_by: "vote_average.desc", "vote_count.gte": "500" },
	},
	{
		id: "tmdb_anime_movie_ja",
		fileName: "tmdb-anime-movie-ja.json",
		label: "美到想截屏的动画电影",
		mediaType: "movie",
		query: { with_original_language: "ja", with_genres: "16", with_origin_country: "JP" },
	},
	{
		id: "tmdb_tv_netflix",
		fileName: "tmdb-tv-netflix.json",
		label: "Netflix 全球热播好剧",
		mediaType: "tv",
		query: { with_networks: "213", with_origin_country: "US|GB|CA|AU" },
	},
	{
		id: "tmdb_tv_hbo",
		fileName: "tmdb-tv-hbo.json",
		label: "HBO 高分神剧",
		mediaType: "tv",
		query: { with_networks: "49", with_origin_country: "US|GB|CA|AU" },
	},
	{
		id: "tmdb_tv_apple",
		fileName: "tmdb-tv-apple.json",
		label: "Apple TV+ 原创精品",
		mediaType: "tv",
		query: { with_networks: "2552", with_origin_country: "US|GB|CA|AU" },
	},
	{
		id: "tmdb_tv_ja",
		fileName: "tmdb-tv-ja.json",
		label: "专治精神内耗的日剧",
		mediaType: "tv",
		query: { with_original_language: "ja", without_genres: "16", with_origin_country: "JP" },
	},
	{
		id: "tmdb_tv_tw",
		fileName: "tmdb-tv-tw.json",
		label: "台味正浓的宝藏台剧",
		mediaType: "tv",
		query: { with_original_language: "zh", with_origin_country: "TW" },
	},
	{
		id: "tmdb_movie_tw",
		fileName: "tmdb-movie-tw.json",
		label: "台味正浓的宝藏台片",
		mediaType: "movie",
		query: { with_original_language: "zh", with_origin_country: "TW" },
	},
	{
		id: "tmdb_tv_th",
		fileName: "tmdb-tv-th.json",
		label: "别被语言劝退的泰剧",
		mediaType: "tv",
		query: { with_original_language: "th", with_origin_country: "TH" },
	},
	{
		id: "tmdb_movie_th",
		fileName: "tmdb-movie-th.json",
		label: "别只看鬼片的泰国电影",
		mediaType: "movie",
		query: { with_original_language: "th", with_origin_country: "TH" },
	},
	{
		id: "tmdb_tv_es",
		fileName: "tmdb-tv-es.json",
		label: "反转停不下来的西语爽剧",
		mediaType: "tv",
		query: { with_original_language: "es", with_origin_country: "ES|MX|AR|CO|CL" },
	},
	{
		id: "tmdb_tv_bl",
		fileName: "tmdb-tv-bl.json",
		label: "腐女必看的 BL 剧",
		mediaType: "tv",
		query: { with_keywords: "378193|207574", with_origin_country: "TH|JP|KR|TW|CN" },
	},
	{
		id: "netflix_tv_minor",
		fileName: "netflix-tv-minor.json",
		label: "冷门却惊艳的宝藏外国剧",
		mediaType: "tv",
		query: { with_networks: "213", sort_by: "vote_average.desc", "vote_count.gte": "200" },
	},
	{
		id: "netflix_movie_minor",
		fileName: "netflix-movie-minor.json",
		label: "冷门却惊艳的宝藏外国片",
		mediaType: "movie",
		query: { with_networks: "213", sort_by: "vote_average.desc", "vote_count.gte": "200" },
	},
];
