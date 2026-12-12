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
  const oldPins = previous.filter(x => x.pinned).map(itemKey);
  // Recover editorial order unless an editor changed the published pin sequence.
  const unchangedPins = savedPins && oldPins.length === savedPins.published.length &&
    oldPins.every((id, i) => id === savedPins.published[i]);
  const pinIds = new Set(items.filter(x => x.pinned).map(itemKey));
  const manual = [...new Set([
    ...(unchangedPins ? savedPins.manual : oldPins), ...pinIds,
  ])].filter(id => pinIds.has(id));
  const data: ContentItem[] = [];
  const parkedUpcoming: ContentItem[] = [];
  const days = new Map<ContentItem, number>();
  for (const item of items) {
    const day = premiereDay(item);
    if (!item.pinned && day !== undefined && day > today) {
      parkedUpcoming.push(item);
      continue;
    }
    data.push(item);
    days.set(item, day ?? Number.NEGATIVE_INFINITY);
  }
  // Stable ties retain merge order; unknown or partial dates follow all full dates.
  data.sort((a, b) => {
    const left = days.get(a)!;
    const right = days.get(b)!;
    return left === right ? 0 : left > right ? -1 : 1;
  });
  const published = data.filter(x => x.pinned).map(itemKey);
  return {
    data,
    ...(parkedUpcoming.length ? { parkedUpcoming } : {}),
    ...(published.length ? { premierePinOrder: { manual, published } } : {}),
  };
}
