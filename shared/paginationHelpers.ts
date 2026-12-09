export const INITIAL_CATALOG_PAGE_SIZE = 24;
export const INFINITE_SCROLL_BATCH_SIZE = 20;
export const MAX_CATALOG_PAGE_SIZE = 48;

export type CatalogSortMode =
  | 'featured'
  | 'newest'
  | 'price_asc'
  | 'price_desc'
  | 'best_selling'
  | 'top_rated'
  | 'relevance';

export interface CatalogCursorPayload {
  v: 1;
  sort: CatalogSortMode;
  id: string;
  // Sort-specific tie-break values
  isFeatured?: boolean;
  isNewArrival?: boolean;
  isBestSeller?: boolean;
  salesCount?: number;
  basePrice?: number;
  ratingAverage?: number;
  ratingCount?: number;
  createdAt?: string;
  score?: number;
  offset?: number;
}

export function normalizeCatalogSortMode(sort?: string, hasQuery = false): CatalogSortMode {
  switch (sort) {
    case 'newest':
    case 'price_asc':
    case 'price_desc':
    case 'best_selling':
    case 'top_rated':
    case 'featured':
      return sort;
    case 'relevance':
      return hasQuery ? 'relevance' : 'featured';
    default:
      return hasQuery ? 'relevance' : 'featured';
  }
}

export function clampCatalogPageSize(requestedLimit: unknown, isCursorRequest: boolean): number {
  const numeric = Number(requestedLimit);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return isCursorRequest ? INFINITE_SCROLL_BATCH_SIZE : INITIAL_CATALOG_PAGE_SIZE;
  }
  return Math.min(MAX_CATALOG_PAGE_SIZE, Math.max(1, Math.floor(numeric)));
}

export function encodeCatalogCursor(payload: CatalogCursorPayload): string {
  const json = JSON.stringify(payload);
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeCatalogCursor(
  rawCursor: unknown,
  expectedSort?: CatalogSortMode
): CatalogCursorPayload | null {
  if (typeof rawCursor !== 'string' || !rawCursor.trim() || rawCursor.length > 1024) {
    return null;
  }
  try {
    const json = Buffer.from(rawCursor.trim(), 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<CatalogCursorPayload>;
    if (!parsed || parsed.v !== 1 || typeof parsed.id !== 'string' || !/^[a-f0-9]{24}$/i.test(parsed.id)) {
      return null;
    }
    if (expectedSort && parsed.sort !== expectedSort) {
      return null;
    }
    return parsed as CatalogCursorPayload;
  } catch {
    return null;
  }
}

export function buildCatalogCursorFromProduct(
  doc: Record<string, unknown>,
  sortMode: CatalogSortMode,
  options?: { score?: number; offset?: number }
): string {
  const id = String(doc._id || '');
  const createdAt =
    doc.createdAt instanceof Date
      ? doc.createdAt.toISOString()
      : typeof doc.createdAt === 'string' && doc.createdAt
      ? new Date(doc.createdAt).toISOString()
      : new Date(0).toISOString();

  return encodeCatalogCursor({
    v: 1,
    sort: sortMode,
    id,
    isFeatured: Boolean(doc.isFeatured),
    isNewArrival: Boolean(doc.isNewArrival),
    isBestSeller: Boolean(doc.isBestSeller),
    salesCount: Number(doc.salesCount || 0),
    basePrice: Number(doc.basePrice || 0),
    ratingAverage: Number(doc.ratingAverage || 0),
    ratingCount: Number(doc.ratingCount || 0),
    createdAt,
    ...(options?.score !== undefined ? { score: options.score } : {}),
    ...(options?.offset !== undefined ? { offset: options.offset } : {}),
  });
}

/**
 * Builds an index-friendly MongoDB keyset pagination predicate for deterministic ordering
 * with `_id` tie-breaking across all catalog sort modes.
 */
export function buildMongoKeysetCondition(
  cursor: CatalogCursorPayload,
  objectIdFactory: (id: string) => unknown
): Record<string, unknown> {
  const cursorObjId = objectIdFactory(cursor.id);
  const createdAtDate = cursor.createdAt ? new Date(cursor.createdAt) : new Date(0);

  if (cursor.sort === 'price_asc') {
    const price = Number(cursor.basePrice ?? 0);
    return {
      $or: [
        { basePrice: { $gt: price } },
        { basePrice: price, _id: { $gt: cursorObjId } },
      ],
    };
  }

  if (cursor.sort === 'price_desc') {
    const price = Number(cursor.basePrice ?? 0);
    return {
      $or: [
        { basePrice: { $lt: price } },
        { basePrice: price, _id: { $lt: cursorObjId } },
      ],
    };
  }

  if (cursor.sort === 'top_rated') {
    const ratingAvg = Number(cursor.ratingAverage ?? 0);
    const ratingCnt = Number(cursor.ratingCount ?? 0);
    return {
      $or: [
        { ratingAverage: { $lt: ratingAvg } },
        { ratingAverage: ratingAvg, ratingCount: { $lt: ratingCnt } },
        { ratingAverage: ratingAvg, ratingCount: ratingCnt, _id: { $lt: cursorObjId } },
      ],
    };
  }

  if (cursor.sort === 'newest') {
    const isNew = Boolean(cursor.isNewArrival);
    const branches: Record<string, unknown>[] = [];
    if (isNew) {
      branches.push({ isNewArrival: false });
    }
    branches.push(
      { isNewArrival: isNew, createdAt: { $lt: createdAtDate } },
      { isNewArrival: isNew, createdAt: createdAtDate, _id: { $lt: cursorObjId } }
    );
    return { $or: branches };
  }

  if (cursor.sort === 'best_selling') {
    const isBest = Boolean(cursor.isBestSeller);
    const sales = Number(cursor.salesCount ?? 0);
    const branches: Record<string, unknown>[] = [];
    if (isBest) {
      branches.push({ isBestSeller: false });
    }
    branches.push(
      { isBestSeller: isBest, salesCount: { $lt: sales } },
      { isBestSeller: isBest, salesCount: sales, createdAt: { $lt: createdAtDate } },
      { isBestSeller: isBest, salesCount: sales, createdAt: createdAtDate, _id: { $lt: cursorObjId } }
    );
    return { $or: branches };
  }

  // Default: featured ({ isFeatured: -1, createdAt: -1, _id: -1 })
  const isFeat = Boolean(cursor.isFeatured);
  const branches: Record<string, unknown>[] = [];
  if (isFeat) {
    branches.push({ isFeatured: false });
  }
  branches.push(
    { isFeatured: isFeat, createdAt: { $lt: createdAtDate } },
    { isFeatured: isFeat, createdAt: createdAtDate, _id: { $lt: cursorObjId } }
  );
  return { $or: branches };
}

export function getMongoSortSpec(sortMode: CatalogSortMode): Record<string, 1 | -1> {
  switch (sortMode) {
    case 'price_asc':
      return { basePrice: 1, _id: 1 };
    case 'price_desc':
      return { basePrice: -1, _id: -1 };
    case 'best_selling':
      return { isBestSeller: -1, salesCount: -1, createdAt: -1, _id: -1 };
    case 'top_rated':
      return { ratingAverage: -1, ratingCount: -1, _id: -1 };
    case 'newest':
      return { isNewArrival: -1, createdAt: -1, _id: -1 };
    case 'featured':
    default:
      return { isFeatured: -1, createdAt: -1, _id: -1 };
  }
}

export function mergeUniqueProductsById<T extends { _id: string }>(
  existing: T[],
  incoming: T[]
): T[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((item) => String(item._id)));
  const additions: T[] = [];
  for (const item of incoming) {
    const id = String(item._id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    additions.push(item);
  }
  if (additions.length === 0) return existing;
  return [...existing, ...additions];
}

export interface ScrollProgressionState {
  armed: boolean;
  inFlight: boolean;
  hasMore: boolean;
  hasError: boolean;
  settledAtMs: number;
  settledScrollY: number;
}

export const SCROLL_SETTLE_COOLDOWN_MS = 280;
export const MIN_SCROLL_PROGRESSION_PX = 48;

/**
 * Determines whether a user scroll progression should re-arm the infinite scroll loader
 * after a previous batch settled. Prevents direct scrollbar dragging to the bottom from
 * causing uncontrolled chained fetches when the sentinel remains near the viewport.
 */
export function evaluateScrollRearm(
  state: ScrollProgressionState,
  event: {
    nowMs: number;
    currentScrollY: number;
    intentType: 'scroll' | 'wheel_down' | 'key_down';
    nearSentinel: boolean;
  }
): boolean {
  if (state.armed || state.inFlight || !state.hasMore || state.hasError) {
    return false;
  }
  if (event.nowMs - state.settledAtMs < SCROLL_SETTLE_COOLDOWN_MS) {
    return false;
  }
  if (event.intentType === 'scroll') {
    return event.currentScrollY >= state.settledScrollY + MIN_SCROLL_PROGRESSION_PX;
  }
  return event.nearSentinel;
}
