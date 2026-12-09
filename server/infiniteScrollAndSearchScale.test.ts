import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import {
  DEFAULT_PLACEHOLDER_ANIMATION_CONFIG,
  DEFAULT_SEARCH_ENGINE_CONFIG,
  DEFAULT_SEED_SYNONYMS,
  DEFAULT_SUGGESTIONS_UI_CONFIG,
  buildProductSearchMetadata,
  generateProductSlug,
} from '../shared/searchHelpers.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import {
  BrandModel,
  CategoryModel,
  ProductModel,
  SearchAnalyticsModel,
} from '../server/src/modules/catalog/catalog.model.ts';
import catalogRoutes from '../server/src/modules/catalog/catalog.routes.ts';
import { OrderModel } from '../server/src/modules/orders/order.model.ts';
import { invalidateSearchCache } from '../server/src/modules/search/search.cache.ts';
import {
  SearchConfigModel,
  SearchPlaceholderModel,
  SearchSynonymModel,
} from '../server/src/modules/search/search.model.ts';
import searchRoutes from '../server/src/modules/search/search.routes.ts';

const CAT_TECH_ID = '617f1f77bcf86cd799439101';
const CAT_BOOK_ID = '617f1f77bcf86cd799439102';
const BRAND_APPLE_ID = '617f1f77bcf86cd799439201';
const BRAND_AERO_ID = '617f1f77bcf86cd799439202';

const categories = [
  { _id: CAT_TECH_ID, name: 'Electronics', nameBn: 'ইলেকট্রনিক্স', slug: 'electronics', isActive: true },
  { _id: CAT_BOOK_ID, name: 'Books', nameBn: 'বই ও স্টেশনারি', slug: 'books', isActive: true },
];

const brands = [
  { _id: BRAND_APPLE_ID, name: 'Apple', slug: 'apple', isActive: true },
  { _id: BRAND_AERO_ID, name: 'AeroTech', slug: 'aerotech', isActive: true },
];

interface SyntheticProduct {
  _id: string;
  name: string;
  slug: string;
  sku: string;
  brandId: (typeof brands)[number] | null;
  categoryId: (typeof categories)[number];
  subcategoryId: null;
  bilingualKeywords: string[];
  metaKeywords: string[];
  features: string[];
  attributes: Record<string, string>;
  specificationGroups: Array<{ groupTitle: string; items: Array<{ label: string; value: string }> }>;
  shortDescription: string;
  description: string;
  basePrice: number;
  salePrice: number | null;
  stockOnHand: number;
  reservedStock: number;
  allowBackorders: boolean;
  variants: unknown[];
  images: Array<{ publicId: string; url: string }>;
  status: 'published' | 'draft';
  isFeatured: boolean;
  isNewArrival: boolean;
  isBestSeller: boolean;
  salesCount: number;
  ratingAverage: number;
  ratingCount: number;
  createdAt: Date;
  searchTokens: string[];
  searchNormalizedText: string;
}

function makeHexId(index: number): string {
  return `627f1f77bcf86cd799${String(index + 1).padStart(6, '0')}`;
}

function buildSyntheticCatalog(): SyntheticProduct[] {
  const list: SyntheticProduct[] = [];
  const baseTime = new Date('2026-01-01T00:00:00.000Z').getTime();

  for (let i = 0; i < 420; i += 1) {
    let name = `Generic Home Gadget Edition ${i + 1}`;
    let brandObj: (typeof brands)[number] | null = null;
    let catObj = categories[0];
    let description = `Standard consumer accessory batch item number ${i + 1}.`;

    // Place key cross-language & camelCase targets well beyond old 250-item candidate ceiling
    if (i >= 260 && i < 310) {
      name = `Smart Wireless Earbuds Series ${i}`;
      brandObj = brands[1];
      description = `Crystal clear audio headset iteration ${i}.`;
    }
    if (i === 375) {
      name = 'অ্যাপল আইফোন ১৭ প্রো ম্যাক্স';
      brandObj = brands[0];
      description = 'ফ্ল্যাগশিপ স্মার্টফোন দীর্ঘস্থায়ী ব্যাটারিসহ।';
    }
    if (i === 392) {
      name = 'AeroBook Ultra16 Workstation';
      brandObj = brands[1];
      description = 'Lightweight aerospace aluminum laptop for creators and engineers.';
    }
    if (i === 410) {
      name = 'বাংলাদেশ ইতিহাস ও সাহিত্য সংকলন';
      catObj = categories[1];
      description = 'দুর্লভ ঐতিহাসিক প্রবন্ধ ও বই সংকলন।';
    }
    if (i === 418) {
      name = 'Samsung Galaxy Z Fold Special';
      description = 'Foldable AMOLED display smartphone with flagship camera.';
    }

    const sku = `SCALE-${String(i + 1).padStart(4, '0')}`;
    const meta = buildProductSearchMetadata(
      {
        name,
        sku,
        brandId: brandObj,
        categoryId: catObj,
        description,
      },
      DEFAULT_SEED_SYNONYMS
    );

    list.push({
      _id: makeHexId(i),
      name,
      slug: generateProductSlug(name, sku),
      sku,
      brandId: brandObj,
      categoryId: catObj,
      subcategoryId: null,
      bilingualKeywords: [],
      metaKeywords: [],
      features: [],
      attributes: {},
      specificationGroups: [],
      shortDescription: '',
      description,
      basePrice: 1000 + ((i * 137) % 15000),
      salePrice: i % 5 === 0 ? 850 + ((i * 137) % 12000) : null,
      stockOnHand: 20,
      reservedStock: 0,
      allowBackorders: false,
      variants: [],
      images: [{ publicId: `img-${i}`, url: `/assets/scale-${i}.jpg` }],
      status: 'published',
      isFeatured: i % 3 === 0,
      isNewArrival: i % 4 === 0,
      isBestSeller: i % 6 === 0,
      salesCount: (420 - i) % 90,
      ratingAverage: Number((3 + ((i % 20) * 0.1)).toFixed(1)),
      ratingCount: i % 15,
      createdAt: new Date(baseTime + i * 60_000),
      searchTokens: meta.searchTokens,
      searchNormalizedText: meta.searchNormalizedText,
    });
  }

  return list;
}

const syntheticProducts = buildSyntheticCatalog();

function matchesLeafCondition(doc: SyntheticProduct, cond: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(cond)) {
    if (key === '$or' && Array.isArray(expected)) {
      if (!expected.some((sub) => matchesLeafCondition(doc, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }
    if (key === '$and' && Array.isArray(expected)) {
      if (!expected.every((sub) => matchesLeafCondition(doc, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }

    const rawVal =
      key === 'brandId'
        ? doc.brandId?._id || null
        : key === 'categoryId'
        ? doc.categoryId?._id || null
        : (doc as unknown as Record<string, unknown>)[key];

    if (expected instanceof RegExp) {
      if (Array.isArray(rawVal)) {
        if (!rawVal.some((v) => expected.test(String(v)))) return false;
      } else if (!expected.test(String(rawVal || ''))) {
        return false;
      }
      continue;
    }

    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      const op = expected as Record<string, unknown>;
      if ('$in' in op && Array.isArray(op.$in)) {
        const wanted = op.$in.map((x) => String(x));
        if (Array.isArray(rawVal)) {
          if (!rawVal.some((v) => wanted.includes(String(v)))) return false;
        } else if (!wanted.includes(String(rawVal || ''))) {
          return false;
        }
      }
      if ('$gt' in op || '$lt' in op || '$gte' in op || '$lte' in op) {
        const cmpLeft =
          key === '_id'
            ? String(rawVal)
            : rawVal instanceof Date
            ? rawVal.getTime()
            : Number(rawVal);
        const normRight = (val: unknown) =>
          key === '_id'
            ? String(val)
            : val instanceof Date
            ? val.getTime()
            : Number(val);

        if ('$gt' in op && !(cmpLeft > normRight(op.$gt))) return false;
        if ('$lt' in op && !(cmpLeft < normRight(op.$lt))) return false;
        if ('$gte' in op && !(cmpLeft >= normRight(op.$gte))) return false;
        if ('$lte' in op && !(cmpLeft <= normRight(op.$lte))) return false;
      }
      continue;
    }

    const leftCmp = rawVal instanceof Date ? rawVal.getTime() : rawVal;
    const rightCmp = expected instanceof Date ? expected.getTime() : expected;
    if (String(leftCmp) !== String(rightCmp)) {
      return false;
    }
  }
  return true;
}

function makeFilteringProductQuery(filter: Record<string, unknown>) {
  let sortSpec: Record<string, 1 | -1> | null = null;
  let skipNum = 0;
  let limitNum: number | null = null;

  const run = () => {
    let rows = syntheticProducts.filter((doc) => matchesLeafCondition(doc, filter));
    if (sortSpec) {
      const entries = Object.entries(sortSpec);
      rows = rows.slice().sort((a, b) => {
        for (const [field, dir] of entries) {
          const av = (a as unknown as Record<string, unknown>)[field];
          const bv = (b as unknown as Record<string, unknown>)[field];
          const aCmp =
            field === '_id'
              ? String(av)
              : av instanceof Date
              ? av.getTime()
              : typeof av === 'boolean'
              ? Number(av)
              : Number(av || 0);
          const bCmp =
            field === '_id'
              ? String(bv)
              : bv instanceof Date
              ? bv.getTime()
              : typeof bv === 'boolean'
              ? Number(bv)
              : Number(bv || 0);
          if (aCmp < bCmp) return dir === 1 ? -1 : 1;
          if (aCmp > bCmp) return dir === 1 ? 1 : -1;
        }
        return 0;
      });
    }
    if (skipNum > 0) rows = rows.slice(skipNum);
    if (limitNum !== null) rows = rows.slice(0, limitNum);
    return rows;
  };

  const chain = {
    select: () => chain,
    populate: () => chain,
    sort: (s: Record<string, 1 | -1>) => {
      sortSpec = s;
      return chain;
    },
    skip: (n: number) => {
      skipNum = n;
      return chain;
    },
    limit: (n: number) => {
      limitNum = n;
      return chain;
    },
    lean: async () => JSON.parse(JSON.stringify(run())),
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(run()).then(resolve, reject),
  };
  return chain;
}

function makeSimpleWrapper<T>(val: T) {
  const chain = {
    select: () => chain,
    sort: () => chain,
    limit: () => chain,
    lean: async () => JSON.parse(JSON.stringify(val)),
  };
  return chain;
}

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  configFindOne: SearchConfigModel.findOne,
  phFind: SearchPlaceholderModel.find,
  synFind: SearchSynonymModel.find,
  catFindOne: CategoryModel.findOne,
  catFind: CategoryModel.find,
  brandFindOne: BrandModel.findOne,
  brandFind: BrandModel.find,
  prodFind: ProductModel.find,
  prodCount: ProductModel.countDocuments,
  orderAggregate: OrderModel.aggregate,
  analyticsFindOneAndUpdate: SearchAnalyticsModel.findOneAndUpdate,
};

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  SearchConfigModel.findOne = (() =>
    makeSimpleWrapper({
      _id: '617f1f77bcf86cd799439950',
      key: 'primary',
      engine: { ...DEFAULT_SEARCH_ENGINE_CONFIG },
      placeholderAnimation: { ...DEFAULT_PLACEHOLDER_ANIMATION_CONFIG },
      suggestionsUi: { ...DEFAULT_SUGGESTIONS_UI_CONFIG },
    })) as unknown as typeof SearchConfigModel.findOne;

  SearchPlaceholderModel.find = (() => makeSimpleWrapper([])) as unknown as typeof SearchPlaceholderModel.find;
  SearchSynonymModel.find = (() =>
    makeSimpleWrapper(
      DEFAULT_SEED_SYNONYMS.map((s, idx) => ({ ...s, _id: `617f1f77bcf86cd7994395${String(idx).padStart(2, '0')}` }))
    )) as unknown as typeof SearchSynonymModel.find;

  CategoryModel.findOne = ((filter: { slug?: string }) =>
    makeSimpleWrapper(categories.find((c) => c.slug === filter.slug) || null)) as unknown as typeof CategoryModel.findOne;
  CategoryModel.find = ((filter?: { parentId?: unknown }) =>
    makeSimpleWrapper(filter?.parentId ? [] : categories)) as unknown as typeof CategoryModel.find;

  BrandModel.findOne = ((filter: { slug?: string }) =>
    makeSimpleWrapper(brands.find((b) => b.slug === filter.slug) || null)) as unknown as typeof BrandModel.findOne;
  BrandModel.find = (() => makeSimpleWrapper(brands)) as unknown as typeof BrandModel.find;

  ProductModel.find = ((filter: Record<string, unknown> = {}) =>
    makeFilteringProductQuery(filter)) as unknown as typeof ProductModel.find;
  ProductModel.countDocuments = (async (filter: Record<string, unknown> = {}) =>
    syntheticProducts.filter((doc) => matchesLeafCondition(doc, filter)).length) as unknown as typeof ProductModel.countDocuments;
  OrderModel.aggregate = (async () => []) as unknown as typeof OrderModel.aggregate;
  SearchAnalyticsModel.findOneAndUpdate = (async () => null) as unknown as typeof SearchAnalyticsModel.findOneAndUpdate;

  invalidateSearchCache();

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/search', searchRoutes);
  app.use('/api/catalog', catalogRoutes);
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
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  if (originalReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
  }
  SearchConfigModel.findOne = originals.configFindOne;
  SearchPlaceholderModel.find = originals.phFind;
  SearchSynonymModel.find = originals.synFind;
  CategoryModel.findOne = originals.catFindOne;
  CategoryModel.find = originals.catFind;
  BrandModel.findOne = originals.brandFindOne;
  BrandModel.find = originals.brandFind;
  ProductModel.find = originals.prodFind;
  ProductModel.countDocuments = originals.prodCount;
  OrderModel.aggregate = originals.orderAggregate;
  SearchAnalyticsModel.findOneAndUpdate = originals.analyticsFindOneAndUpdate;
});

test('Full-catalog cross-language search finds products past index #250 (#375, #392, #410, #418) with camelCase & description tokens', async () => {
  const enToBn = await fetch(`${baseUrl}/api/catalog/products?q=iphone`);
  assert.equal(enToBn.status, 200);
  const enToBnBody = (await enToBn.json()) as { products: Array<{ sku: string }> };
  assert.ok(
    enToBnBody.products.some((p) => p.sku === 'SCALE-0376'),
    'Must discover Bengali-titled iPhone at #375 beyond old 250 cap'
  );

  const camelSearch = await fetch(`${baseUrl}/api/catalog/products?q=aero`);
  assert.equal(camelSearch.status, 200);
  const camelBody = (await camelSearch.json()) as { products: Array<{ sku: string }> };
  assert.ok(
    camelBody.products.some((p) => p.sku === 'SCALE-0393'),
    'Must discover camelCase AeroBook Ultra16 at #392 via indexed subtoken'
  );

  const bnBookSearch = await fetch(`${baseUrl}/api/catalog/products?q=${encodeURIComponent('বই')}`);
  assert.equal(bnBookSearch.status, 200);
  const bnBookBody = (await bnBookBodyOrParse(bnBookSearch)) as { products: Array<{ sku: string }> };
  assert.ok(
    bnBookBody.products.some((p) => p.sku === 'SCALE-0411'),
    'Must discover Bengali book at #410'
  );

  const bnToEn = await fetch(`${baseUrl}/api/search/suggestions?q=${encodeURIComponent('স্যামসাং')}`);
  assert.equal(bnToEn.status, 200);
  const bnToEnBody = (await bnToEn.json()) as { suggestions: Array<{ sku: string }> };
  assert.ok(
    bnToEnBody.suggestions.some((s) => s.sku === 'SCALE-0419'),
    'Autocomplete must suggest Samsung product at #418 beyond old 250 cap'
  );
});

async function bnBookBodyOrParse(res: Response) {
  return res.json();
}

test('Search cursor pagination walks 50 matching products (24 + 20 + 6) with zero duplicates and zero skips', async () => {
  const seenIds: string[] = [];
  let cursor: string | null = null;
  let batches = 0;
  let expectedTotal = 0;

  while (true) {
    const qs = new URLSearchParams({ q: 'earbuds' });
    if (cursor) {
      qs.set('cursor', cursor);
      qs.set('limit', '20');
    } else {
      qs.set('limit', '24');
    }

    const res = await fetch(`${baseUrl}/api/catalog/products?${qs.toString()}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      products: Array<{ _id: string }>;
      total: number;
      nextCursor: string | null;
      hasMore: boolean;
    };

    batches += 1;
    if (batches === 1) {
      expectedTotal = body.total;
      assert.equal(expectedTotal, 50);
      assert.equal(body.products.length, 24);
      assert.equal(body.hasMore, true);
    } else if (batches === 2) {
      assert.equal(body.products.length, 20);
      assert.equal(body.hasMore, true);
    } else {
      assert.equal(body.products.length, 6);
      assert.equal(body.hasMore, false);
      assert.equal(body.nextCursor, null);
    }

    for (const p of body.products) {
      seenIds.push(p._id);
    }

    if (!body.hasMore || !body.nextCursor) break;
    cursor = body.nextCursor;
  }

  assert.equal(batches, 3);
  assert.equal(seenIds.length, expectedTotal);
  assert.equal(new Set(seenIds).size, expectedTotal, 'Zero duplicates across search cursor pages');
});

test('Catalog keyset cursor pagination iterates complete 420-doc collection with zero duplicates across sort modes', async () => {
  const sortModes = ['featured', 'newest', 'price_asc', 'price_desc', 'best_selling', 'top_rated'];

  for (const sort of sortModes) {
    const collected: string[] = [];
    let cursor: string | null = null;

    while (true) {
      const qs = new URLSearchParams({ sort });
      if (cursor) {
        qs.set('cursor', cursor);
        qs.set('limit', '20');
      } else {
        qs.set('limit', '24');
      }
      const res = await fetch(`${baseUrl}/api/catalog/products?${qs.toString()}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        products: Array<{ _id: string }>;
        total: number;
        nextCursor: string | null;
        hasMore: boolean;
      };
      if (!cursor) {
        assert.equal(body.products.length, 24);
        assert.equal(body.total, 420);
      }
      for (const p of body.products) collected.push(p._id);
      if (!body.hasMore || !body.nextCursor) break;
      cursor = body.nextCursor;
    }

    assert.equal(collected.length, 420, `${sort} must return all 420 products across cursor pages`);
    assert.equal(new Set(collected).size, 420, `${sort} must have zero duplicate IDs`);
  }
});
