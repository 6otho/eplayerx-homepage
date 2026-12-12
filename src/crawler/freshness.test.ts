import assert from "node:assert/strict";
import { test } from "node:test";
import { itemRatingsFromPayload } from "../ratings/mdblist.js";
import { fetchDailyTrendingPage, retainFreshnessMetadata } from "./freshness.js";
import type { ContentItem } from "./service.js";
import { searchBangumiAnimation, type TmdbClient } from "./tmdb-enrich.js";

test("popular seeds use TMDB daily trending; only TV excludes animation", async () => {
	const requests: unknown[] = [];
	const client = {
		GET: async (...args: unknown[]) => {
			requests.push(args);
			return { response: new Response(), data: { results: [
				{ id: 1, genre_ids: [16] }, { id: 2, genre_ids: [18] }, { id: 3, genre_ids: [35] },
			] } };
		},
	} as unknown as TmdbClient;
	assert.deepEqual((await fetchDailyTrendingPage(client, "tv", 1)).map(x => x.id), [2, 3]);
	assert.deepEqual((await fetchDailyTrendingPage(client, "movie", 2)).map(x => x.id), [1, 2, 3]);
	assert.deepEqual(requests, [
		["/3/trending/tv/{time_window}", { params: { path: { time_window: "day" }, query: { language: "zh-CN", page: 1 } } }],
		["/3/trending/movie/{time_window}", { params: { path: { time_window: "day" }, query: { language: "zh-CN", page: 2 } } }],
	]);
});

test("trending errors are not accepted as a list", async () => {
	const client = { GET: async () => ({ response: new Response(null, { status: 503 }) }) } as unknown as TmdbClient;
	await assert.rejects(fetchDailyTrendingPage(client, "tv", 1), /503/);
});

test("Bangumi scans past wrong type, genre and origin before selecting the first eligible match", async () => {
	const client = { GET: async (path: string, args: unknown) => {
		assert.equal(path, "/3/search/multi");
		assert.deepEqual(args, { params: { query: { query: "番组", language: "zh-CN" } } });
		return { response: new Response(), data: { results: [
			{ id: 1, media_type: "movie", genre_ids: [16], origin_country: ["JP"] },
			{ id: 2, media_type: "tv", genre_ids: [18], origin_country: ["JP"] },
			{ id: 3, media_type: "tv", genre_ids: [16], origin_country: ["CN"] },
			{ id: 4, media_type: "tv", genre_ids: [16], origin_country: ["JP"] },
			{ id: 5, media_type: "tv", genre_ids: [16], origin_country: ["JP"] },
		] } };
	} } as unknown as TmdbClient;
	assert.equal((await searchBangumiAnimation("番组", client))?.id, 4);
});

test("ratings keep upstream provider names and native value units, not normalized score", () => {
	const ratings = [
		{ source: "imdb", value: 8.2, score: 82 }, { source: "tmdb", value: 77 },
		{ source: "tomatoes", value: 92 }, { source: "metacritic", value: 71 },
		{ source: "trakt", value: 83 }, { source: "letterboxd", value: 3.9 },
		{ source: "mal", value: 8.4 },
	];
	for (const source of ["popcorn", "tomatoesaudience"]) {
		assert.deepEqual(itemRatingsFromPayload({ score_average: 79, ratings: [...ratings, { source, value: 89 }] }), {
			average: 79, imdb: 8.2, tmdb: 77, tomatoes: 92, tomatoesAudience: 89,
			metacritic: 71, trakt: 83, letterboxd: 3.9, mal: 8.4,
		});
	}
});

test("freshness merge preserves missing intros, logos and provider scores without changing TMDB vote_average", () => {
	const base: ContentItem = { tmdbId: 1, title: "A", vote_average: 7, genre_ids: [], media_type: "tv", crawledAt: "2026-01-01" };
	const old: ContentItem = { ...base, overview: "旧简介", logo: "https://example.invalid/a.png", ratings: { imdb: 8, tomatoes: 80, tmdb: 70 } };
	const missing = { ...base, vote_average: 7.2, overview: " ", logo: null };
	retainFreshnessMetadata(old, missing);
	assert.deepEqual(missing, { ...old, vote_average: 7.2 });
	const partial: ContentItem = { ...base, overview: "新简介", ratings: { imdb: 8.5, tomatoes: 0 } };
	retainFreshnessMetadata(old, partial);
	assert.equal(partial.overview, "新简介");
	assert.deepEqual(partial.ratings, { imdb: 8.5, tomatoes: 80, tmdb: 70 });
});


test("raw freshness saves retain merge order for undated items and fail closed if old data cannot be read", async (t) => {
	const { S3Client, GetObjectCommand, PutObjectCommand } = await import("@aws-sdk/client-s3");
	const env = ["R2_BUCKET_NAME", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
	for (const name of env) {
		const old = process.env[name];
		process.env[name] = "local-test";
		t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
	}
	const item = (tmdbId: number, extra: Partial<ContentItem> = {}): ContentItem => ({
		tmdbId, title: `Item ${tmdbId}`, vote_average: 7, genre_ids: [], media_type: "tv", crawledAt: "2026-01-01", ...extra,
	});
	const old = [item(9, { pinned: true }), { ...item(5, { pinned: true, overview: "旧简介", logo: "/manual.svg" }), logo_source: "manual" }, item(7), item(2)];
	const written: { type: string; data: ContentItem[] }[] = [];
	let readError = false;
	t.mock.method(S3Client.prototype, "send", async (command: unknown) => {
		if (command instanceof GetObjectCommand) {
			if (readError) throw new Error("test read failure");
			return { Body: { transformToString: async () => JSON.stringify({ data: old }) } };
		}
		assert.ok(command instanceof PutObjectCommand);
		written.push(JSON.parse(String(command.input.Body)));
		return {};
	});
	const { saveRawFile } = await import("./service.js");
	await saveRawFile("tmdb-popular-tv.json", [item(5, { logo: "/automatic.png" }), item(2), item(10), item(11)]);
	assert.equal(written.length, 1);
	assert.equal(written[0].type, "tv_series");
	assert.deepEqual(written[0].data.map(x => x.tmdbId), [9, 5, 7, 2, 10, 11]);
	assert.equal(written[0].data[1].logo, "/manual.svg");
	assert.equal(written[0].data[1].overview, "旧简介");
	readError = true;
	await assert.rejects(saveRawFile("tmdb-popular-tv.json", [item(12)]), /test read failure/);
	assert.equal(written.length, 1);
});
