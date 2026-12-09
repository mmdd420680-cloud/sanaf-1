import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCatalogCursorFromProduct,
  buildMongoKeysetCondition,
  clampCatalogPageSize,
  decodeCatalogCursor,
  encodeCatalogCursor,
  evaluateScrollRearm,
  getMongoSortSpec,
  INFINITE_SCROLL_BATCH_SIZE,
  INITIAL_CATALOG_PAGE_SIZE,
  MAX_CATALOG_PAGE_SIZE,
  mergeUniqueProductsById,
  MIN_SCROLL_PROGRESSION_PX,
  normalizeCatalogSortMode,
  SCROLL_SETTLE_COOLDOWN_MS,
} from './paginationHelpers.ts';

test('clampCatalogPageSize enforces 24 initial, 20 scroll batch, and max 48 ceiling', () => {
  assert.equal(clampCatalogPageSize(undefined, false), INITIAL_CATALOG_PAGE_SIZE);
  assert.equal(clampCatalogPageSize(undefined, true), INFINITE_SCROLL_BATCH_SIZE);
  assert.equal(clampCatalogPageSize('12', true), 12);
  assert.equal(clampCatalogPageSize(500, false), MAX_CATALOG_PAGE_SIZE);
  assert.equal(clampCatalogPageSize(-5, false), INITIAL_CATALOG_PAGE_SIZE);
});

test('encodeCatalogCursor and decodeCatalogCursor roundtrip safely and reject tampered or mismatched cursors', () => {
  const cursor = buildCatalogCursorFromProduct(
    {
      _id: '607f1f77bcf86cd799439301',
      isFeatured: true,
      basePrice: 24999,
      salesCount: 42,
      ratingAverage: 4.8,
      ratingCount: 19,
      createdAt: '2026-10-01T10:00:00.000Z',
    },
    'price_asc',
    { score: 910, offset: 24 }
  );

  const decoded = decodeCatalogCursor(cursor, 'price_asc');
  assert.ok(decoded);
  assert.equal(decoded?.id, '607f1f77bcf86cd799439301');
  assert.equal(decoded?.basePrice, 24999);
  assert.equal(decoded?.score, 910);

  // Mismatched sort rejects cleanly
  assert.equal(decodeCatalogCursor(cursor, 'price_desc'), null);
  // Malformed or invalid ObjectId rejects cleanly
  assert.equal(decodeCatalogCursor('not-valid-cursor'), null);
  assert.equal(
    decodeCatalogCursor(
      encodeCatalogCursor({ v: 1, sort: 'featured', id: 'bad-id' }),
      'featured'
    ),
    null
  );
});

test('buildMongoKeysetCondition and getMongoSortSpec include _id tie-breakers for all sort modes', () => {
  const oid = (id: string) => `OID(${id})`;
  const modes = [
    'featured',
    'newest',
    'price_asc',
    'price_desc',
    'best_selling',
    'top_rated',
  ] as const;

  for (const mode of modes) {
    const sortSpec = getMongoSortSpec(mode);
    assert.ok('_id' in sortSpec, `Sort spec for ${mode} must include _id tie-breaker`);
    const decoded = decodeCatalogCursor(
      buildCatalogCursorFromProduct(
        {
          _id: '607f1f77bcf86cd799439301',
          isFeatured: true,
          isNewArrival: true,
          isBestSeller: true,
          basePrice: 1200,
          salesCount: 10,
          ratingAverage: 4.5,
          ratingCount: 3,
          createdAt: '2026-10-01T00:00:00.000Z',
        },
        mode
      ),
      mode
    )!;
    const cond = buildMongoKeysetCondition(decoded, oid);
    assert.ok(Array.isArray(cond.$or) && cond.$or.length >= 2);
  }

  assert.equal(normalizeCatalogSortMode(undefined, true), 'relevance');
  assert.equal(normalizeCatalogSortMode(undefined, false), 'featured');
});

test('mergeUniqueProductsById deduplicates overlapping IDs while preserving order', () => {
  const existing = [
    { _id: '1', name: 'A' },
    { _id: '2', name: 'B' },
  ];
  const incoming = [
    { _id: '2', name: 'B dup' },
    { _id: '3', name: 'C' },
  ];
  const merged = mergeUniqueProductsById(existing, incoming);
  assert.deepEqual(
    merged.map((x) => x._id),
    ['1', '2', '3']
  );
});

test('evaluateScrollRearm prevents direct scrollbar-drag cascades and re-arms only on post-settle user progression', () => {
  const baseState = {
    armed: false,
    inFlight: false,
    hasMore: true,
    hasError: false,
    settledAtMs: 1000,
    settledScrollY: 2000,
  };

  // Within cooldown (even if scrollY moved): blocked
  assert.equal(
    evaluateScrollRearm(baseState, {
      nowMs: 1000 + SCROLL_SETTLE_COOLDOWN_MS - 10,
      currentScrollY: 2200,
      intentType: 'scroll',
      nearSentinel: true,
    }),
    false
  );

  // After cooldown, same scrollY (e.g. user dragged scrollbar directly to bottom and stopped): blocked
  assert.equal(
    evaluateScrollRearm(baseState, {
      nowMs: 1000 + SCROLL_SETTLE_COOLDOWN_MS + 50,
      currentScrollY: 2010,
      intentType: 'scroll',
      nearSentinel: true,
    }),
    false
  );

  // After cooldown AND scroll progressed beyond MIN_SCROLL_PROGRESSION_PX: re-arms cleanly
  assert.equal(
    evaluateScrollRearm(baseState, {
      nowMs: 1000 + SCROLL_SETTLE_COOLDOWN_MS + 50,
      currentScrollY: 2000 + MIN_SCROLL_PROGRESSION_PX,
      intentType: 'scroll',
      nearSentinel: true,
    }),
    true
  );

  // Explicit downward wheel intent near sentinel after cooldown: re-arms cleanly
  assert.equal(
    evaluateScrollRearm(baseState, {
      nowMs: 1000 + SCROLL_SETTLE_COOLDOWN_MS + 20,
      currentScrollY: 2000,
      intentType: 'wheel_down',
      nearSentinel: true,
    }),
    true
  );

  // Blocked if an error is pending or inFlight
  assert.equal(
    evaluateScrollRearm(
      { ...baseState, hasError: true },
      {
        nowMs: 2000,
        currentScrollY: 2500,
        intentType: 'scroll',
        nearSentinel: true,
      }
    ),
    false
  );
});
