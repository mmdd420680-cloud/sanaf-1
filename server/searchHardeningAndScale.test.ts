import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import {
  buildExpandedQuery,
  buildProductSearchMetadata,
  damerauLevenshteinDistance,
  DEFAULT_PLACEHOLDER_ANIMATION_CONFIG,
  DEFAULT_SEARCH_ENGINE_CONFIG,
  DEFAULT_SEED_PLACEHOLDERS,
  DEFAULT_SEED_SYNONYMS,
  DEFAULT_SUGGESTIONS_UI_CONFIG,
  extractDeletionSignatures,
  scoreProductMatch,
} from '../shared/searchHelpers.ts';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import {
  BrandModel,
  CategoryModel,
  CollectionModel,
  ProductModel,
  SearchAnalyticsModel,
} from '../server/src/modules/catalog/catalog.model.ts';
import catalogRoutes, { formatProductForAdmin, formatProductForStorefront } from '../server/src/modules/catalog/catalog.routes.ts';
import {
  ensureProductSearchIndexes,
  streamReindexByFilter,
} from '../server/src/modules/catalog/productSearchIndex.ts';
import { InventoryMovementModel } from '../server/src/modules/inventory/inventory.model.ts';
import inventoryRoutes from '../server/src/modules/inventory/inventory.routes.ts';
import { ReviewModel } from '../server/src/modules/marketing/marketing.model.ts';
import { ProductQuestionModel } from '../server/src/modules/reviews/qa.model.ts';
import reviewsRoutes from '../server/src/modules/reviews/reviews.routes.ts';
import {
  getCachedSearch,
  getSearchCacheKey,
  getSearchCacheStats,
  invalidateSearchCache,
  invalidateSearchResultCache,
  setCachedSearch,
} from '../server/src/modules/search/search.cache.ts';
import {
  SearchConfigModel,
  SearchPlaceholderModel,
  SearchSynonymModel,
} from '../server/src/modules/search/search.model.ts';
import searchRoutes from '../server/src/modules/search/search.routes.ts';
import { getActiveSearchAdapterStatus } from '../server/src/modules/search/searchEngineAdapter.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import { UserModel } from '../server/src/modules/users/user.model.ts';

const ADMIN_ID = '507f1f77bcf86cd799439801';
const CUSTOMER_ID = '507f1f77bcf86cd799439802';
const CAT_PHONE_ID = '607f1f77bcf86cd799439811';
const CAT_AUDIO_ID = '607f1f77bcf86cd799439812';
const BRAND_APPLE_ID = '607f1f77bcf86cd799439821';

const recordedFindFilters: Array<Record<string, unknown>> = [];

const mockCategories = [
  { _id: CAT_PHONE_ID, name: 'Smartphones', nameBn: 'স্মার্টফোন ও মোবাইল', slug: 'smartphones', isActive: true },
  { _id: CAT_AUDIO_ID, name: 'Audio & Headphones', nameBn: 'হেডফোন', slug: 'audio', isActive: true },
];

const mockBrands = [{ _id: BRAND_APPLE_ID, name: 'Apple', slug: 'apple', isActive: true }];

function buildSeedProducts() {
  const baseDocs = [
    {
      _id: '607f1f77bcf86cd799439901',
      name: 'Apple iPhone 16 Pro Max',
      slug: 'apple-iphone-16-pro-max',
      sku: 'APL-IP16PM',
      brandId: mockBrands[0],
      categoryId: mockCategories[0],
      subcategoryId: null,
      bilingualKeywords: ['iphone', 'আইফোন', 'মোবাইল', 'smartphone'],
      metaKeywords: ['apple mobile'],
      features: ['A18 Pro', 'Titanium'],
      attributes: { Storage: '256GB' },
      shortDescription: 'Flagship Apple mobile phone.',
      description: 'Latest iPhone with A18 Pro chip.',
      basePrice: 175000,
      purchasePrice: 142000,
      costPrice: 145000,
      salePrice: 169000,
      stockOnHand: 12,
      reservedStock: 1,
      allowBackorders: false,
      variants: [],
      images: [{ publicId: 'img-1', url: '/assets/iphone.jpg' }],
      status: 'published',
      isFeatured: true,
      salesCount: 80,
      ratingAverage: 4.9,
      ratingCount: 12,
      backInStockSubscribers: ['vip-secret@example.com'],
      createdAt: new Date(),
    },
    {
      _id: '607f1f77bcf86cd799439902',
      name: 'ওয়্যারলেস হেডফোন প্রো',
      slug: 'wireless-headphone-pro',
      sku: 'AUD-WHP01',
      brandId: null,
      categoryId: mockCategories[1],
      subcategoryId: null,
      bilingualKeywords: ['হেডফোন', 'wireless headphones', 'bluetooth audio'],
      metaKeywords: ['noise cancelling'],
      features: ['ANC', '40h Battery'],
      attributes: { Color: 'Black' },
      shortDescription: 'প্রিমিয়াম ওয়্যারলেস হেডফোন।',
      description: 'Crisp studio audio with Bluetooth 5.3.',
      basePrice: 6500,
      purchasePrice: 4100,
      costPrice: 4300,
      salePrice: 5490,
      stockOnHand: 18,
      reservedStock: 0,
      allowBackorders: false,
      variants: [],
      images: [{ publicId: 'img-2', url: '/assets/headphone.jpg' }],
      status: 'published',
      isFeatured: false,
      salesCount: 34,
      ratingAverage: 4.7,
      ratingCount: 8,
      backInStockSubscribers: ['notify@example.com'],
      createdAt: new Date(),
    },
  ];

  return baseDocs.map((doc) => {
    const meta = buildProductSearchMetadata(
      {
        ...doc,
        attributes: doc.attributes as unknown as Record<string, string>,
        brandId: doc.brandId,
        categoryId: doc.categoryId,
      },
      DEFAULT_SEED_SYNONYMS
    );
    return {
      ...doc,
      searchTokens: meta.searchTokens,
      searchNormalizedText: meta.searchNormalizedText,
    };
  });
}

const seedProducts = buildSeedProducts();

function matchesFilter(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  if (!filter || Object.keys(filter).length === 0) return true;
  if (Array.isArray(filter.$and)) {
    return (filter.$and as Record<string, unknown>[]).every((clause) => matchesFilter(doc, clause));
  }
  if (Array.isArray(filter.$or)) {
    return (filter.$or as Record<string, unknown>[]).some((clause) => matchesFilter(doc, clause));
  }
  for (const [k, cond] of Object.entries(filter)) {
    if (k === '$and' || k === '$or') continue;
    const val = doc[k];
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof RegExp)) {
      const op = cond as Record<string, unknown>;
      if (Array.isArray(op.$in)) {
        const vals = Array.isArray(val) ? val.map(String) : [String(val)];
        const targets = op.$in;
        const ok = targets.some((t) =>
          t instanceof RegExp ? vals.some((v) => t.test(v)) : vals.includes(String(t))
        );
        if (!ok) return false;
        continue;
      }
      if (Array.isArray(op.$nin)) {
        const excluded = op.$nin.map(String);
        if (excluded.includes(String(val))) return false;
        continue;
      }
    }
    if (cond instanceof RegExp) {
      const vals = Array.isArray(val) ? val.map(String) : [String(val || '')];
      if (!vals.some((v) => cond.test(v))) return false;
      continue;
    }
    if (String(val) !== String(cond)) return false;
  }
  return true;
}

function makeQueryWrapper<T>(value: T) {
  const chain = {
    select: () => chain,
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    populate: () => chain,
    maxTimeMS: () => chain,
    lean: async () => JSON.parse(JSON.stringify(value)),
    then: (resolve: (v: T) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(value).then(resolve, reject),
  };
  return chain;
}

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  auditCreate: AuditLogModel.create,
  configFindOne: SearchConfigModel.findOne,
  placeholderFind: SearchPlaceholderModel.find,
  synonymFind: SearchSynonymModel.find,
  categoryFind: CategoryModel.find,
  categoryFindOne: CategoryModel.findOne,
  brandFind: BrandModel.find,
  brandFindOne: BrandModel.findOne,
  collectionFind: CollectionModel.find,
  productFind: ProductModel.find,
  productFindOne: ProductModel.findOne,
  productFindById: ProductModel.findById,
  productFindByIdAndUpdate: ProductModel.findByIdAndUpdate,
  productCountDocuments: ProductModel.countDocuments,
  productExists: ProductModel.exists,
  analyticsFindOneAndUpdate: SearchAnalyticsModel.findOneAndUpdate,
  analyticsFind: SearchAnalyticsModel.find,
  analyticsAggregate: SearchAnalyticsModel.aggregate,
  invMovementCreate: InventoryMovementModel.create,
  reviewFind: ReviewModel.find,
  reviewFindById: ReviewModel.findById,
  qaCountDocuments: ProductQuestionModel.countDocuments,
  collFind: ProductModel.collection.find,
  collBulkWrite: ProductModel.collection.bulkWrite,
  collCreateIndex: ProductModel.collection.createIndex,
};

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });

  UserModel.findById = ((id: string) =>
    makeQueryWrapper(
      id === ADMIN_ID
        ? { _id: ADMIN_ID, email: 'admin@novara.test', name: 'Admin User', role: 'admin', isActive: true, customPermissions: [] }
        : id === CUSTOMER_ID
        ? { _id: CUSTOMER_ID, email: 'cust@novara.test', name: 'Customer User', role: 'customer', isActive: true, customPermissions: [] }
        : null
    )) as never;

  AuditLogModel.create = (async () => ({})) as never;

  SearchConfigModel.findOne = (() =>
    makeQueryWrapper({
      key: 'primary',
      engine: DEFAULT_SEARCH_ENGINE_CONFIG,
      placeholderAnimation: DEFAULT_PLACEHOLDER_ANIMATION_CONFIG,
      suggestionsUi: DEFAULT_SUGGESTIONS_UI_CONFIG,
    })) as never;
  SearchPlaceholderModel.find = (() => makeQueryWrapper(DEFAULT_SEED_PLACEHOLDERS)) as never;
  SearchSynonymModel.find = (() => makeQueryWrapper(DEFAULT_SEED_SYNONYMS)) as never;

  CategoryModel.find = (() => makeQueryWrapper(mockCategories)) as never;
  CategoryModel.findOne = (({ slug }: { slug?: string }) =>
    makeQueryWrapper(mockCategories.find((c) => c.slug === slug) || null)) as never;
  BrandModel.find = (() => makeQueryWrapper(mockBrands)) as never;
  BrandModel.findOne = (({ slug }: { slug?: string }) =>
    makeQueryWrapper(mockBrands.find((b) => b.slug === slug) || null)) as never;

  CollectionModel.find = (() =>
    makeQueryWrapper([
      {
        _id: '707f1f77bcf86cd799439001',
        title: 'Featured Phones',
        slug: 'featured-phones',
        isActive: true,
        displayOrder: 0,
        productIds: [JSON.parse(JSON.stringify(seedProducts[0]))],
      },
    ])) as never;

  ProductModel.find = ((filter: Record<string, unknown> = {}) => {
    recordedFindFilters.push(filter);
    const matched = seedProducts.filter((p) => matchesFilter(p as unknown as Record<string, unknown>, filter));
    return makeQueryWrapper(matched);
  }) as never;

  ProductModel.findOne = ((filter: Record<string, unknown> = {}) => {
    const matched = seedProducts.find((p) => matchesFilter(p as unknown as Record<string, unknown>, filter)) || null;
    return makeQueryWrapper(matched);
  }) as never;

  ProductModel.findById = ((id: string) => {
    const found = seedProducts.find((p) => String(p._id) === String(id));
    if (!found) return makeQueryWrapper(null);
    const mutable = {
      ...JSON.parse(JSON.stringify(found)),
      save: async () => mutable,
    };
    return {
      ...makeQueryWrapper(mutable),
      then: (resolve: (v: unknown) => void) => Promise.resolve(mutable).then(resolve),
    };
  }) as never;

  ProductModel.findByIdAndUpdate = (async (id: string, update: Record<string, unknown>) => {
    const found = seedProducts.find((p) => String(p._id) === String(id));
    if (found) Object.assign(found, update);
    return found || null;
  }) as never;

  ProductModel.countDocuments = (async (filter: Record<string, unknown> = {}) =>
    seedProducts.filter((p) => matchesFilter(p as unknown as Record<string, unknown>, filter)).length) as never;
  ProductModel.exists = (async (filter: Record<string, unknown> = {}) =>
    seedProducts.some((p) => matchesFilter(p as unknown as Record<string, unknown>, filter)) ? { _id: '1' } : null) as never;

  SearchAnalyticsModel.findOneAndUpdate = (async () => null) as never;
  SearchAnalyticsModel.find = (() => makeQueryWrapper([])) as never;
  SearchAnalyticsModel.aggregate = (async () => []) as never;
  InventoryMovementModel.create = (async () => ({})) as never;
  ReviewModel.find = (() => makeQueryWrapper([{ rating: 5 }])) as never;
  ProductQuestionModel.countDocuments = (async () => 0) as never;

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/search', searchRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/reviews', reviewsRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (originalReadyState) Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
  UserModel.findById = originals.userFindById;
  AuditLogModel.create = originals.auditCreate;
  SearchConfigModel.findOne = originals.configFindOne;
  SearchPlaceholderModel.find = originals.placeholderFind;
  SearchSynonymModel.find = originals.synonymFind;
  CategoryModel.find = originals.categoryFind;
  CategoryModel.findOne = originals.categoryFindOne;
  BrandModel.find = originals.brandFind;
  BrandModel.findOne = originals.brandFindOne;
  CollectionModel.find = originals.collectionFind;
  ProductModel.find = originals.productFind;
  ProductModel.findOne = originals.productFindOne;
  ProductModel.findById = originals.productFindById;
  ProductModel.findByIdAndUpdate = originals.productFindByIdAndUpdate;
  ProductModel.countDocuments = originals.productCountDocuments;
  ProductModel.exists = originals.productExists;
  SearchAnalyticsModel.findOneAndUpdate = originals.analyticsFindOneAndUpdate;
  SearchAnalyticsModel.find = originals.analyticsFind;
  SearchAnalyticsModel.aggregate = originals.analyticsAggregate;
  InventoryMovementModel.create = originals.invMovementCreate;
  ReviewModel.find = originals.reviewFind;
  ReviewModel.findById = originals.reviewFindById;
  ProductQuestionModel.countDocuments = originals.qaCountDocuments;
  ProductModel.collection.find = originals.collFind;
  ProductModel.collection.bulkWrite = originals.collBulkWrite;
  ProductModel.collection.createIndex = originals.collCreateIndex;

  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('Typo distance & indexed deletion signatures handle single-edit typos cleanly without evicting primary tokens', () => {
  assert.equal(damerauLevenshteinDistance('ipohne', 'iphone'), 1);
  assert.equal(damerauLevenshteinDistance('aple', 'apple'), 1);
  assert.equal(damerauLevenshteinDistance('lptop', 'laptop'), 1);
  assert.equal(damerauLevenshteinDistance('completelydifferent', 'iphone', 2) > 2, true);

  const dels = extractDeletionSignatures('iphone');
  assert.equal(dels.includes('~iphon'), true);
  assert.equal(dels.includes('~iphoe'), true);
  assert.equal(dels.includes('~iphne'), true);
  assert.equal(dels.includes('~ihone'), true);
  assert.equal(dels.includes('~phone'), true);

  // Adjacent transposition "ipohne" also shares 1-edit deletion "~iphne" / "~ipone"? Wait:
  // "iphone" minus 'o' = "iphne"; "ipohne" minus 'o' = "iphne"! Same key!
  const queryDels = extractDeletionSignatures('ipohne');
  assert.equal(queryDels.some((k) => dels.includes(k)), true);

  const meta = buildProductSearchMetadata(
    {
      name: 'Apple iPhone 16 Pro Max',
      sku: 'APL-IP16PM',
      description: 'অনেক দীর্ঘ বিবরণ '.repeat(40),
      bilingualKeywords: ['মোবাইল', 'স্মার্টফোন'],
    },
    DEFAULT_SEED_SYNONYMS
  );
  assert.equal(meta.searchTokens.includes('iphone'), true);
  assert.equal(meta.searchTokens.includes('মোবাইল'), true);
  assert.equal(meta.searchTokens.some((t) => t.startsWith('~')), true);
  assert.equal(meta.searchTokens.length <= 450, true);

  const expanded = buildExpandedQuery('ipohne', DEFAULT_SEED_SYNONYMS);
  assert.equal(expanded.fuzzyTokens.some((ft) => meta.searchTokens.includes(ft)), true);

  const score = scoreProductMatch(
    { name: 'Apple iPhone 16 Pro Max', sku: 'APL-IP16PM', availableStock: 10 },
    expanded
  );
  assert.equal(score.matchedVia, 'typo');
  assert.equal(score.matchedField, 'typo');
  assert.equal(score.score > 0, true);
});

test('Dual-tier bounded LRU search cache protects configCache from result floods and selectively invalidates', () => {
  invalidateSearchCache();

  const cfgKey = getSearchCacheKey('public_config');
  setCachedSearch(cfgKey, { smartSearchEnabled: true }, 60_000);

  for (let i = 0; i < 650; i += 1) {
    setCachedSearch(getSearchCacheKey('products', `query-${i}`), { idx: i }, 60_000);
  }

  const stats = getSearchCacheStats();
  assert.equal(stats.resultEntries <= stats.resultMaxEntries, true);
  assert.equal(stats.resultEntries, 500);
  assert.equal(stats.configEntries, 1);
  assert.deepEqual(getCachedSearch(cfgKey), { smartSearchEnabled: true });

  // Evict only result cache, preserving config cache
  invalidateSearchResultCache();
  assert.equal(getSearchCacheStats().resultEntries, 0);
  assert.deepEqual(getCachedSearch(cfgKey), { smartSearchEnabled: true });

  invalidateSearchCache();
  assert.equal(getSearchCacheStats().configEntries, 0);
});

test('Public storefront formatters and API endpoints never leak purchasePrice, costPrice, or internal fields, while admin retains cost data', async () => {
  invalidateSearchCache();
  const publicFormatted = formatProductForStorefront(JSON.parse(JSON.stringify(seedProducts[0])));
  assert.equal('purchasePrice' in publicFormatted, false);
  assert.equal('costPrice' in publicFormatted, false);
  assert.equal('backInStockSubscribers' in publicFormatted, false);
  assert.equal('searchTokens' in publicFormatted, false);
  assert.equal('searchNormalizedText' in publicFormatted, false);

  const adminFormatted = formatProductForAdmin(
    JSON.parse(JSON.stringify(seedProducts[0]))
  ) as Record<string, unknown>;
  assert.equal(adminFormatted.purchasePrice, 142000);
  assert.equal(adminFormatted.costPrice, 145000);
  assert.equal('searchTokens' in adminFormatted, false);

  const [searchRes, suggRes, catRes, detailRes, collRes, byIdsRes] = await Promise.all([
    fetch(`${baseUrl}/api/search/products?q=${encodeURIComponent('আইফোন')}`),
    fetch(`${baseUrl}/api/search/suggestions?q=ipohne`),
    fetch(`${baseUrl}/api/catalog/products`),
    fetch(`${baseUrl}/api/catalog/products/apple-iphone-16-pro-max`),
    fetch(`${baseUrl}/api/catalog/collections`),
    fetch(`${baseUrl}/api/catalog/products/by-ids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['607f1f77bcf86cd799439901'] }),
    }),
  ]);

  assert.equal(searchRes.status, 200);
  assert.equal(suggRes.status, 200);
  assert.equal(catRes.status, 200);
  assert.equal(detailRes.status, 200);
  assert.equal(collRes.status, 200);
  assert.equal(byIdsRes.status, 200);

  const payloads = [
    ...(await searchRes.json()).products,
    ...(await catRes.json()).products,
    (await detailRes.json()).product,
    ...((await collRes.json()).collections[0]?.productIds || []),
    ...(await byIdsRes.json()).products,
  ];
  assert.equal(payloads.length >= 5, true);
  for (const prod of payloads) {
    assert.equal('purchasePrice' in prod, false, 'Public response leaked purchasePrice');
    assert.equal('costPrice' in prod, false, 'Public response leaked costPrice');
    assert.equal('backInStockSubscribers' in prod, false, 'Public response leaked subscribers');
    assert.equal('searchTokens' in prod, false, 'Public response leaked searchTokens');
  }

  const suggJson = await suggRes.json();
  assert.equal(suggJson.suggestions.length >= 1, true);
  assert.equal(suggJson.suggestions[0].slug, 'apple-iphone-16-pro-max');

  // Admin endpoint retains purchasePrice & costPrice
  const adminToken = signAuthToken(ADMIN_ID, 'admin', 0);
  const adminRes = await fetch(`${baseUrl}/api/catalog/admin/products`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminRes.status, 200);
  const adminJson = await adminRes.json();
  assert.equal(adminJson.products[0].purchasePrice, 142000);
  assert.equal(adminJson.products[0].costPrice, 145000);
});

test('Search & catalog endpoints enforce strict validation (400), regex safety, RBAC, and zero-result no-COLLSCAN safety', async () => {
  invalidateSearchCache();

  const [badPage, negMinPrice, badRange, badRating, tooLongQ] = await Promise.all([
    fetch(`${baseUrl}/api/search/products?page=abc`),
    fetch(`${baseUrl}/api/search/products?minPrice=-10`),
    fetch(`${baseUrl}/api/search/products?minPrice=5000&maxPrice=100`),
    fetch(`${baseUrl}/api/catalog/products?minRating=9`),
    fetch(`${baseUrl}/api/search/products?q=${encodeURIComponent('a'.repeat(350))}`),
  ]);
  assert.equal(badPage.status, 400);
  assert.equal(negMinPrice.status, 400);
  assert.equal(badRange.status, 400);
  assert.equal(badRating.status, 400);
  assert.equal(tooLongQ.status, 400);

  // Regex metacharacters never throw 500
  const regexRes = await fetch(`${baseUrl}/api/search/products?q=${encodeURIComponent('.*+?^$()[\\]')}`);
  assert.equal(regexRes.status, 200);

  // Zero-result search never runs unindexed full-collection name/description regex COLLSCAN
  recordedFindFilters.length = 0;
  const zeroRes = await fetch(`${baseUrl}/api/search/products?q=zzzznonexistentxyz98765`);
  assert.equal(zeroRes.status, 200);
  const zeroJson = await zeroRes.json();
  assert.equal(zeroJson.products.length, 0);
  assert.equal(zeroJson.total, 0);
  const hadDangerousSixFieldCollscan = recordedFindFilters.some((f) => {
    const serialized = JSON.stringify(f);
    return serialized.includes('searchNormalizedText') || serialized.includes('description');
  });
  assert.equal(hadDangerousSixFieldCollscan, false);

  // Bilingual Bengali->English & English->Bengali
  const bnHeadphoneRes = await fetch(`${baseUrl}/api/search/products?q=${encodeURIComponent('headphone')}`);
  assert.equal(bnHeadphoneRes.status, 200);
  const bnHeadphoneJson = await bnHeadphoneRes.json();
  assert.equal(bnHeadphoneJson.products.some((p: { slug: string }) => p.slug === 'wireless-headphone-pro'), true);

  // Admin reindex endpoints require auth & admin permission
  const customerToken = signAuthToken(CUSTOMER_ID, 'customer', 0);
  const unauthStatus = await fetch(`${baseUrl}/api/search/admin/reindex/status`);
  const custStatus = await fetch(`${baseUrl}/api/search/admin/reindex/status`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(unauthStatus.status, 401);
  assert.equal(custStatus.status, 403);

  const adminToken = signAuthToken(ADMIN_ID, 'admin', 0);
  const adminStatus = await fetch(`${baseUrl}/api/search/admin/reindex/status`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminStatus.status, 200);
  const statusJson = await adminStatus.json();
  assert.equal(statusJson.engineAdapter.activeProvider, 'mongodb-indexed');
  assert.equal(typeof statusJson.cache.resultMaxEntries, 'number');
});

test('streamReindexByFilter streams cursors sequentially in bounded bulkWrite batches with exponential retry and updates materialized fields', async () => {
  const totalDocs = 120;
  const syntheticDocs = Array.from({ length: totalDocs }, (_, idx) => ({
    _id: `707f1f77bcf86cd79943${String(idx).padStart(4, '0')}`,
    name: idx % 2 === 0 ? `Product Item ${idx}` : `পণ্য আইটেম ${idx}`,
    sku: `SKU-${idx}`,
    basePrice: 1000 + idx,
    salePrice: idx % 3 === 0 ? 800 + idx : null,
    stockOnHand: idx % 4 === 0 ? 0 : 10,
    reservedStock: 0,
    allowBackorders: false,
    variants: [],
  }));

  let cursorPos = 0;
  let closed = false;
  const bulkCalls: Array<{ size: number; firstEffectivePrice: unknown }> = [];
  let transientAttempts = 0;

  ProductModel.collection.find = (() => ({
    hasNext: async () => cursorPos < syntheticDocs.length,
    next: async () => syntheticDocs[cursorPos++] || null,
    close: async () => {
      closed = true;
    },
  })) as never;

  ProductModel.collection.bulkWrite = (async (ops: Array<{ updateOne: { update: { $set: Record<string, unknown> } } }>) => {
    transientAttempts += 1;
    if (transientAttempts === 1) {
      throw new Error('Simulated transient Mongo write error');
    }
    bulkCalls.push({
      size: ops.length,
      firstEffectivePrice: ops[0]?.updateOne?.update?.$set?.effectivePrice,
    });
    return { modifiedCount: ops.length };
  }) as never;

  ProductModel.collection.createIndex = (async () => 'ok') as never;

  const indexes = await ensureProductSearchIndexes();
  assert.equal(indexes.length >= 15, true);

  const report = await streamReindexByFilter({ filter: {}, batchSize: 50 });
  assert.equal(closed, true);
  assert.equal(report.totalScanned, 120);
  assert.equal(report.reindexedCount, 120);
  assert.equal(bulkCalls.length, 3); // 50 + 50 + 20
  assert.equal(bulkCalls[0].size, 50);
  assert.equal(bulkCalls[2].size, 20);
  assert.equal(typeof bulkCalls[0].firstEffectivePrice, 'number');
});

test('Inventory stock adjustment invalidates search result cache while preserving config cache and hybrid adapter status is valid', async () => {
  invalidateSearchCache();
  const cfgKey = getSearchCacheKey('public_config');
  const resKey = getSearchCacheKey('products', 'cached-test');
  setCachedSearch(cfgKey, { ok: true }, 60_000);
  setCachedSearch(resKey, { items: ['stale'] }, 60_000);

  const adminToken = signAuthToken(ADMIN_ID, 'admin', 0);

  const adjRes = await fetch(`${baseUrl}/api/inventory/adjust`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      productId: '607f1f77bcf86cd799439901',
      quantityDelta: 2,
      type: 'restock',
      reason: 'Verify search cache invalidation',
    }),
  });
  assert.equal(adjRes.status, 200);
  assert.equal(getCachedSearch(resKey), null);
  assert.deepEqual(getCachedSearch(cfgKey), { ok: true });

  const adapterStatus = getActiveSearchAdapterStatus();
  assert.equal(adapterStatus.activeProvider, 'mongodb-indexed');
  assert.equal(adapterStatus.circuitOpen, false);
});
