/**
 * TMDB discover 型分类：从 movie-api 迁移到 GitHub Actions
 *
 * 设计（与上游一致）：
 *   1. discover 列表只用于拿 id（排序/筛选）
 *   2. poster_path 等图片信息一律来自 TMDB「详情」接口
 *   3. 与旧数据合并：同 tmdbId 用新数据覆盖；同名（剥离分季后缀）视为同一部剧
 */

import { tmdb } from "../tmdb/client.js";
import { buildContentItem, deduplicateByTmdbId } from "./crawlers.js";
import { fetchDailyTrendingPage } from "./freshness.js";
import { loadRawFile, saveRawFile } from "./service.js";
import type { TmdbSearchResult } from "./tmdb-enrich.js";

import { DISCOVER_CATEGORIES, type DiscoverCategory } from "./discover-catalog.js";
export { DISCOVER_CATEGORIES, type DiscoverCategory } from "./discover-catalog.js";

/** 抓一个分类：discover 列表 → 逐条取详情 → 合并保存 */
export async function crawlDiscoverCategory(cat: DiscoverCategory, limit = 100): Promise<number> {
	console.log(`\n🎬 [${cat.label}] ${cat.id}`);

	// 🔝 先把「已置顶 / 轮播位」的旧条目纳入刷新范围（它们可能不在 discover 前 N 条里）
	const raw: TmdbSearchResult[] = [];
	const seen = new Set<number>();
	try {
		const old = await loadRawFile(cat.fileName);
		const pinnedCount = old.filter((x) => (x as { pinned?: boolean }).pinned).length;
		console.log(`  📂 旧数据 ${old.length} 条，其中 pinned ${pinnedCount} 条`);
		// 前 20 条（首页展示位）也一并刷新，避免它们因不在 discover 里而字段陈旧
		const HEAD_REFRESH = 20;
		for (const [idx, it] of old.entries()) {
			const id = Number(it.tmdbId || (it as { id?: number }).id);
			if (!id || seen.has(id)) continue;
			const isPinned = !!(it as { pinned?: boolean }).pinned;
			if (!isPinned && idx >= HEAD_REFRESH) continue;
			const title = (it as { title?: string }).title || (it as { name?: string }).name || "";
			if (!title) continue;
			seen.add(id);
			// 用最小字段构造，buildContentItem 内部会重新拉详情
			raw.push({ id, name: title, title } as TmdbSearchResult);
			console.log(`  🔝 置顶补抓: ${title}`);
		}
	} catch { /* 首次运行没有旧文件 */ }

	const pages = Math.ceil(limit / 20);
	let discoverCount = 0;

	for (let page = 1; page <= pages; page++) {
		let results: TmdbSearchResult[] = [];
		try {
			if (cat.source === "trending-day") {
				results = await fetchDailyTrendingPage(tmdb, cat.mediaType, page);
			} else {
				const res = await tmdb.GET(`/3/discover/${cat.mediaType}`, {
					params: {
						query: {
							language: "zh-CN",
							sort_by: "popularity.desc",
							page: String(page),
							...cat.query,
						} as never,
					},
				});
				results = (res.data as { results?: TmdbSearchResult[] })?.results ?? [];
			}
		} catch (e) {
			console.error(`  ⚠️ 第 ${page} 页失败:`, (e as Error).message);
			break;
		}
		if (!results.length && cat.source !== "trending-day") break;
		for (const r of results) {
			const id = Number((r as { id?: number }).id);
			if (!id || seen.has(id)) continue;
			seen.add(id);
			raw.push(r);
			discoverCount++;
			if (discoverCount >= limit) break;
		}
		if (discoverCount >= limit) break;
		await new Promise((r) => setTimeout(r, 250));
	}
	console.log(`  📥 列表 ${raw.length} 条`);

	const results: (Awaited<ReturnType<typeof buildContentItem>>)[] = [];
	for (const item of raw) {
		const title = (item as { name?: string }).name || (item as { title?: string }).title || "";
		if (!title) continue;
		try {
			const content = await buildContentItem(title, item, cat.mediaType);
			if (content && (cat.source !== "trending-day" || !("__detailMissing" in content))) {
				results.push(content);
			}
		} catch (e) {
			// 单条失败不中断
		}
		await new Promise((r) => setTimeout(r, 180));
	}

	const ok = results.filter(Boolean) as NonNullable<(typeof results)[number]>[];
	if (!ok.length) {
		console.log(`  ⚠️ ${cat.label}: 无有效条目，跳过保存`);
		return 0;
	}
	const deduped = deduplicateByTmdbId(ok);
	// 🎯 与 movie-api 的 CATEGORY_CONFIGS 一致：movie → movie，tv → tv_series
	//    （之前统一写成 animation 会让客户端按动画分类处理，导致评分渲染异常）
	const typeLabel = cat.mediaType === "movie" ? "movie" : "tv_series";
	await saveRawFile(cat.fileName, deduped, "tmdb", typeLabel);
	console.log(`  💾 ${cat.label}: 保存 ${deduped.length} 条`);
	return deduped.length;
}

/** 跑全部 discover 分类（或按 CRAWL_ONLY 过滤） */
export async function crawlAllDiscoverCategories(only?: string[]): Promise<void> {
	const list = only?.length
		? DISCOVER_CATEGORIES.filter((c) => only.includes(c.id))
		: DISCOVER_CATEGORIES;
	for (const cat of list) {
		try {
			// 🎯 支持只抓前 N 条（默认 20），用 CRAWL_LIMIT 控制
			const lim = Number(process.env.CRAWL_LIMIT || 20);
			await crawlDiscoverCategory(cat, lim);
		} catch (e) {
			console.error(`❌ ${cat.id} 失败:`, (e as Error).message);
		}
	}
}
