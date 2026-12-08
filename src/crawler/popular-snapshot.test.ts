import assert from "node:assert/strict";
import test from "node:test";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { orderPopularSnapshot, type PopularMetadata } from "./popular-snapshot.js";
import { DISCOVER_CATEGORIES } from "./discover-catalog.js";
import type { ContentItem } from "./service.js";

const tv = (tmdbId: number, extra: Partial<ContentItem> = {}): ContentItem => ({
  tmdbId, title: `TV ${tmdbId}`, media_type: "tv", vote_average: null,
  genre_ids: [], crawledAt: "2026-11-01T00:00:00Z", ...extra,
});
const ids = (items: ContentItem[] = []) => items.map(x => x.tmdbId);
const beijingNov30 = new Date("2026-11-29T16:00:00Z");

test("Beijing today/yesterday outrank pins; future ordinary titles are parked", () => {
  const previous = [tv(1, { pinned: true }), tv(2, { pinned: true, first_air_date: "2026-12-01" }),
    ...Array.from({ length: 15 }, (_, i) => tv(10 + i)),
    tv(3, { title: "古乐风华录", first_air_date: "2026-11-29" })];
  const result = orderPopularSnapshot([...previous,
    tv(4, { first_air_date: "2026-11-30" }), tv(5, { first_air_date: "2026-12-01" }),
    tv(6, { first_air_date: "2027" }), tv(7, { first_air_date: "2026-11-31" }),
    tv(8, { media_type: "movie", release_date: "2026-12-02", first_air_date: "2026-11-30" }),
  ], previous, undefined, beijingNov30);
  assert.deepEqual(ids(result.data).slice(0, 6), [4, 3, 1, 2, 6, 7]);
  assert.deepEqual(ids(result.parkedUpcoming), [5, 8]);
  const before = orderPopularSnapshot([tv(4, { first_air_date: "2026-11-30" })], [], undefined,
    new Date(beijingNov30.getTime() - 1));
  assert.deepEqual(ids(before.parkedUpcoming), [4]);
});

test("temporary premiere promotion does not permanently reorder pins", () => {
  const pins = [tv(1, { pinned: true }), tv(2, { pinned: true, first_air_date: "2026-11-29" }), tv(3, { pinned: true })];
  const ranked = orderPopularSnapshot(pins, pins, undefined, beijingNov30);
  assert.deepEqual(ids(ranked.data), [2, 1, 3]);
  const afterWindow = new Date("2026-11-30T16:00:00Z");
  assert.deepEqual(ids(orderPopularSnapshot(ranked.data, ranked.data, ranked.premierePinOrder, afterWindow).data), [1, 2, 3]);
  const reordered = [pins[2], pins[0], pins[1]];
  assert.deepEqual(ids(orderPopularSnapshot(reordered, reordered, ranked.premierePinOrder, afterWindow).data), [3, 1, 2]);
});

test("save paths atomically carry parked films and re-admit without another source hit", async t => {
  const env = ["R2_BUCKET_NAME", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
  for (const name of env) {
    const original = process.env[name];
    process.env[name] = "local-test";
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  t.mock.timers.enable({ apis: ["Date"], now: beijingNov30 });
  const upcoming = tv(5, { first_air_date: "2026-12-01", overview: "editorial" });
  const pin = tv(1, { pinned: true, first_air_date: "2027-01-01" });
  type Snapshot = PopularMetadata & { data: ContentItem[]; count?: number };
  const blobs = new Map<string, Snapshot>();
  let failGet = false;
  let puts = 0;
  t.mock.method(S3Client.prototype, "send", async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      if (failGet) throw new Error("local read failure");
      return { Body: { transformToString: async () => JSON.stringify(blobs.get(command.input.Key!) ?? { data: [pin, upcoming] }) } };
    }
    assert.ok(command instanceof PutObjectCommand);
    puts++;
    blobs.set(command.input.Key!, JSON.parse(String(command.input.Body)));
    return {};
  });
  const service = await import("./service.js");
  const tvInput = [tv(6, { first_air_date: "2026-11-29" })];
  const writers: [string, (items: ContentItem[]) => Promise<unknown>][] = [
    ["douban-tv.json", service.saveTVSeries], ["douban-korean-tv.json", service.saveKoreanTVSeries],
    ["douban-japanese-tv.json", service.saveJapaneseTVSeries], ["hami-taiwanese-tv.json", service.saveHamiTaiwaneseTVSeries],
    ["douban-animation.json", service.saveDoubanAnimation], ["bangumi-animation.json", service.saveBangumiAnimation],
    ["douban-hot-variety-shows.json", service.saveHotVarietyShows],
    ...[...DISCOVER_CATEGORIES.map(cat => cat.fileName), "tmdb-movie-hk-erotic-comedy.json", "bangumi-airing.json", "variety-cn.json", "variety-kr.json",
      "variety-global.json", "trakt-movies.json", "trakt-shows.json", "douban-tv-custom.json"].map(
      (key): [string, (items: ContentItem[]) => Promise<unknown>] => [key, items => service.saveRawFile(key, items, "tmdb", "tv_series", key === "douban-tv-custom.json")]),
  ];
  for (const [key, write] of writers) {
    await write(tvInput);
    assert.deepEqual(ids(blobs.get(key)?.data), [6, 1], key);
    assert.equal(blobs.get(key)?.count, 2, key);
    assert.deepEqual(ids(blobs.get(key)?.parkedUpcoming), [5], key);
  }
  await service.saveMovies([tv(6, { media_type: "movie", release_date: "2026-11-29" })]);
  assert.deepEqual(ids(blobs.get("douban-movies.json")?.data), [6, 1]);
  for (const key of ["tmdb-tv-netflix-2.json", "tmdb-movie-sea.json", "layout-config.json"]) {
    await service.saveRawFile(key, tvInput);
    assert.deepEqual(ids(blobs.get(key)?.data), [1, 6, 5], key);
    assert.equal(blobs.get(key)?.parkedUpcoming, undefined, key);
  }
  await service.saveRawFile("douban-tv-custom.json", [tv(5, { first_air_date: "2026-12-02", overview: "replaced?" })], "douban", "tv_series", true);
  assert.equal(blobs.get("douban-tv-custom.json")?.parkedUpcoming?.[0].overview, "editorial");
  assert.equal(blobs.get("douban-tv-custom.json")?.parkedUpcoming?.[0].first_air_date, "2026-12-02");
  await service.saveTVSeries([tv(5, { first_air_date: "2026" })]);
  assert.equal(blobs.get("douban-tv.json")?.parkedUpcoming?.[0].first_air_date, "2026-12-01");
  t.mock.timers.setTime(new Date("2026-11-30T16:00:00Z").getTime());
  for (const [key, write] of writers.filter(([key]) => key !== "douban-tv-custom.json")) {
    await write([]);
    assert.deepEqual(ids(blobs.get(key)?.data), [5, 1, 6], key);
    assert.equal(blobs.get(key)?.parkedUpcoming, undefined, key);
  }
  const before = puts;
  failGet = true;
  await assert.rejects(service.saveTVSeries(tvInput), /local read failure/);
  assert.equal(puts, before);
});
