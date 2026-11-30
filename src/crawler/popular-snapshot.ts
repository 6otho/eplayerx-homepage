import type { ContentItem } from "./service.js";

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;

export const itemKey = (item: ContentItem) => String(item.tmdbId || item.title || "");
export const premiereField = (item: ContentItem) =>
  item.media_type === "movie" ? "release_date" : "first_air_date";

export function premiereDay(item: ContentItem): number | undefined {
  const value = item[premiereField(item)];
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  // A date-only field represents a calendar day, not a time to convert.
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
    ? ms / DAY_MS : undefined;
}

interface PinOrder {
  manual: string[];
  published: string[];
}

export interface PopularMetadata {
  parkedUpcoming?: ContentItem[];
  premierePinOrder?: PinOrder;
}

export function orderPopularSnapshot(
  items: ContentItem[],
  previous: ContentItem[],
  savedPins: PinOrder | undefined,
  now: Date,
): PopularMetadata & { data: ContentItem[] } {
  const today = Math.floor((now.getTime() + BEIJING_OFFSET_MS) / DAY_MS);
  const previousKeys = new Set(previous.map(itemKey));
  const oldPins = previous.filter(x => x.pinned).map(itemKey);
  // Honor manual edits to the visible order. Otherwise undo a previous temporary
  // promotion before ranking, so an expiring premiere doesn't reorder the pins.
  const unchangedPins = savedPins && oldPins.length === savedPins.published.length &&
    oldPins.every((id, i) => id === savedPins.published[i]);
  const pinIds = new Set(items.filter(x => x.pinned).map(itemKey));
  const manual = [...new Set([
    ...(unchangedPins ? savedPins.manual : oldPins), ...pinIds,
  ])].filter(id => pinIds.has(id));
  const pinIndex = new Map(manual.map((id, i) => [id, i]));
  const data: ContentItem[] = [];
  const parkedUpcoming: ContentItem[] = [];
  const rank = new Map<ContentItem, number>();
  for (const item of items) {
    const day = premiereDay(item);
    if (!item.pinned && day !== undefined && day > today) {
      parkedUpcoming.push(item);
      continue;
    }
    data.push(item);
    rank.set(item, day === today || day === today - 1 ? 0 : item.pinned ? 1 :
      previousKeys.has(itemKey(item)) ? 3 : 2);
  }
  // In the premiere tier, keep the same pin/new/history tie-breaks; within the
  // manual tier, compare the saved editorial order rather than crawler order.
  const fallbackRank = (x: ContentItem) => x.pinned ? 0 : previousKeys.has(itemKey(x)) ? 2 : 1;
  data.sort((a, b) => rank.get(a)! - rank.get(b)! || fallbackRank(a) - fallbackRank(b) ||
    (a.pinned && b.pinned ? pinIndex.get(itemKey(a))! - pinIndex.get(itemKey(b))! : 0));
  const published = data.filter(x => x.pinned).map(itemKey);
  return {
    data,
    ...(parkedUpcoming.length ? { parkedUpcoming } : {}),
    ...(published.some((id, i) => id !== manual[i]) ? { premierePinOrder: { manual, published } } : {}),
  };
}
