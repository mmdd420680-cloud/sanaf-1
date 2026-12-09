import mongoose from 'mongoose';
import {
  buildProductSearchMetadata,
  DEFAULT_SEED_SYNONYMS,
  type SearchSynonymEntry,
  type SearchableProductInput,
} from '../../../../shared/searchHelpers.ts';
import { connectDatabase, disconnectDatabase } from '../../database/connection.ts';
import { SearchSynonymModel } from '../search/search.model.ts';
import { invalidateSearchCache } from '../search/search.cache.ts';
import {
  BrandModel,
  CategoryModel,
  computeMaterializedProductFields,
  ProductModel,
  type IBrand,
  type ICategory,
} from './catalog.model.ts';

export interface ProductSearchRefs {
  brand?: { name?: string; slug?: string } | null;
  category?: { name?: string; nameBn?: string; slug?: string } | null;
  subcategory?: { name?: string; nameBn?: string; slug?: string } | null;
}

export async function loadActiveSearchSynonyms(): Promise<SearchSynonymEntry[]> {
  try {
    const docs = await SearchSynonymModel.find({ isActive: true })
      .sort({ priority: -1, primaryTerm: 1 })
      .lean();
    if (Array.isArray(docs) && docs.length > 0) {
      return docs.map((d) => ({
        _id: String(d._id),
        primaryTerm: String(d.primaryTerm || ''),
        aliases: Array.isArray(d.aliases) ? d.aliases : [],
        languagePair: d.languagePair,
        categoryHint: d.categoryHint,
        isActive: d.isActive !== false,
        priority: Number(d.priority ?? 80),
      }));
    }
  } catch {
    // Fallback cleanly in isolated test contexts
  }
  return DEFAULT_SEED_SYNONYMS;
}

export async function resolveProductSearchRefs(ids: {
  brandId?: unknown;
  categoryId?: unknown;
  subcategoryId?: unknown;
}): Promise<ProductSearchRefs> {
  const brandIdStr = ids.brandId ? String(ids.brandId) : '';
  const categoryIdStr = ids.categoryId ? String(ids.categoryId) : '';
  const subcategoryIdStr = ids.subcategoryId ? String(ids.subcategoryId) : '';

  try {
    const [brand, category, subcategory] = await Promise.all([
      brandIdStr && mongoose.Types.ObjectId.isValid(brandIdStr)
        ? BrandModel.findById(brandIdStr).select('name slug').lean<Pick<IBrand, 'name' | 'slug'>>()
        : Promise.resolve(null),
      categoryIdStr && mongoose.Types.ObjectId.isValid(categoryIdStr)
        ? CategoryModel.findById(categoryIdStr)
            .select('name nameBn slug')
            .lean<Pick<ICategory, 'name' | 'nameBn' | 'slug'>>()
        : Promise.resolve(null),
      subcategoryIdStr && mongoose.Types.ObjectId.isValid(subcategoryIdStr)
        ? CategoryModel.findById(subcategoryIdStr)
            .select('name nameBn slug')
            .lean<Pick<ICategory, 'name' | 'nameBn' | 'slug'>>()
        : Promise.resolve(null),
    ]);

    return { brand, category, subcategory };
  } catch {
    return { brand: null, category: null, subcategory: null };
  }
}

export function computeProductSearchFields(
  productInput: Omit<SearchableProductInput, 'brandId' | 'categoryId' | 'subcategoryId'>,
  refs: ProductSearchRefs,
  activeSynonyms: SearchSynonymEntry[] = DEFAULT_SEED_SYNONYMS
): { searchTokens: string[]; searchNormalizedText: string } {
  return buildProductSearchMetadata(
    {
      ...productInput,
      brandId: refs.brand || null,
      categoryId: refs.category || null,
      subcategoryId: refs.subcategory || null,
    },
    activeSynonyms
  );
}

const INDEX_BUILD_PROJECTION = {
  _id: 1,
  name: 1,
  nameBn: 1,
  sku: 1,
  barcode: 1,
  brandId: 1,
  categoryId: 1,
  subcategoryId: 1,
  shortDescription: 1,
  description: 1,
  features: 1,
  attributes: 1,
  specificationGroups: 1,
  bilingualKeywords: 1,
  metaKeywords: 1,
  variants: 1,
  basePrice: 1,
  salePrice: 1,
  flashSalePrice: 1,
  flashSaleStart: 1,
  flashSaleEnd: 1,
  stockOnHand: 1,
  reservedStock: 1,
  allowBackorders: 1,
} as const;

export function buildReindexUpdateSet(
  raw: Record<string, unknown>,
  refs: {
    categoryById: Map<string, { name?: string; nameBn?: string; slug?: string }>;
    brandById: Map<string, { name?: string; slug?: string }>;
    synonyms: SearchSynonymEntry[];
  }
): { updateSet: Record<string, unknown>; hadNameBn: boolean; backfilledName: boolean } {
  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  const rawNameBn = typeof raw.nameBn === 'string' ? raw.nameBn.trim() : '';
  const effectiveName = rawName || rawNameBn;

  const brand = raw.brandId ? refs.brandById.get(String(raw.brandId)) || null : null;
  const category = raw.categoryId ? refs.categoryById.get(String(raw.categoryId)) || null : null;
  const subcategory = raw.subcategoryId
    ? refs.categoryById.get(String(raw.subcategoryId)) || null
    : null;

  const computed = computeProductSearchFields(
    {
      name: effectiveName,
      nameBn: rawNameBn || undefined,
      sku: String(raw.sku || ''),
      barcode: typeof raw.barcode === 'string' ? raw.barcode : undefined,
      shortDescription:
        typeof raw.shortDescription === 'string' ? raw.shortDescription : undefined,
      description: typeof raw.description === 'string' ? raw.description : undefined,
      features: Array.isArray(raw.features) ? (raw.features as string[]) : [],
      attributes: raw.attributes as Record<string, string> | undefined,
      specificationGroups: raw.specificationGroups as SearchableProductInput['specificationGroups'],
      bilingualKeywords: Array.isArray(raw.bilingualKeywords)
        ? (raw.bilingualKeywords as string[])
        : [],
      metaKeywords: Array.isArray(raw.metaKeywords) ? (raw.metaKeywords as string[]) : [],
      variants: raw.variants as SearchableProductInput['variants'],
    },
    { brand, category, subcategory },
    refs.synonyms
  );

  const materialized = computeMaterializedProductFields({
    basePrice: Number(raw.basePrice || 0),
    salePrice: raw.salePrice as number | null | undefined,
    flashSalePrice: raw.flashSalePrice as number | null | undefined,
    flashSaleStart: raw.flashSaleStart as Date | null | undefined,
    flashSaleEnd: raw.flashSaleEnd as Date | null | undefined,
    stockOnHand: Number(raw.stockOnHand || 0),
    reservedStock: Number(raw.reservedStock || 0),
    allowBackorders: Boolean(raw.allowBackorders),
    variants: Array.isArray(raw.variants)
      ? (raw.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
      : [],
  });

  const updateSet: Record<string, unknown> = {
    searchTokens: computed.searchTokens,
    searchNormalizedText: computed.searchNormalizedText,
    effectivePrice: materialized.effectivePrice,
    isOnSale: materialized.isOnSale,
    hasAvailableStock: materialized.hasAvailableStock,
  };

  let backfilledName = false;
  if (!rawName && rawNameBn) {
    updateSet.name = rawNameBn;
    backfilledName = true;
  }

  return {
    updateSet,
    hadNameBn: Boolean(rawNameBn),
    backfilledName,
  };
}

async function bulkWriteWithRetry(
  ops: Array<{
    updateOne: {
      filter: { _id: unknown };
      update: { $set: Record<string, unknown> };
    };
  }>,
  maxRetries = 3
): Promise<number> {
  if (ops.length === 0) return 0;
  let attempt = 0;
  while (true) {
    try {
      const result = await ProductModel.collection.bulkWrite(ops as never, { ordered: false });
      return Number(result?.modifiedCount ?? result?.matchedCount ?? ops.length);
    } catch (err) {
      attempt += 1;
      if (attempt >= maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** (attempt - 1)));
    }
  }
}

export async function syncProductSearchIndex(
  productDoc: Record<string, unknown>,
  preloadedSynonyms?: SearchSynonymEntry[]
): Promise<{ searchTokens: string[]; searchNormalizedText: string }> {
  const [refs, synonyms] = await Promise.all([
    resolveProductSearchRefs({
      brandId: productDoc.brandId,
      categoryId: productDoc.categoryId,
      subcategoryId: productDoc.subcategoryId,
    }),
    preloadedSynonyms ? Promise.resolve(preloadedSynonyms) : loadActiveSearchSynonyms(),
  ]);

  const computed = computeProductSearchFields(
    {
      name: String(productDoc.name || ''),
      nameBn: typeof productDoc.nameBn === 'string' ? productDoc.nameBn : undefined,
      sku: String(productDoc.sku || ''),
      barcode: typeof productDoc.barcode === 'string' ? productDoc.barcode : undefined,
      shortDescription:
        typeof productDoc.shortDescription === 'string' ? productDoc.shortDescription : undefined,
      description: typeof productDoc.description === 'string' ? productDoc.description : undefined,
      features: Array.isArray(productDoc.features) ? (productDoc.features as string[]) : [],
      attributes: productDoc.attributes as Record<string, string> | Map<string, string> | undefined,
      specificationGroups: productDoc.specificationGroups as SearchableProductInput['specificationGroups'],
      bilingualKeywords: Array.isArray(productDoc.bilingualKeywords)
        ? (productDoc.bilingualKeywords as string[])
        : [],
      metaKeywords: Array.isArray(productDoc.metaKeywords)
        ? (productDoc.metaKeywords as string[])
        : [],
      variants: productDoc.variants as SearchableProductInput['variants'],
    },
    refs,
    synonyms
  );

  const materialized = computeMaterializedProductFields({
    basePrice: Number(productDoc.basePrice || 0),
    salePrice: productDoc.salePrice as number | null | undefined,
    flashSalePrice: productDoc.flashSalePrice as number | null | undefined,
    flashSaleStart: productDoc.flashSaleStart as Date | null | undefined,
    flashSaleEnd: productDoc.flashSaleEnd as Date | null | undefined,
    stockOnHand: Number(productDoc.stockOnHand || 0),
    reservedStock: Number(productDoc.reservedStock || 0),
    allowBackorders: Boolean(productDoc.allowBackorders),
    variants: Array.isArray(productDoc.variants)
      ? (productDoc.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
      : [],
  });

  if (productDoc._id && ProductModel.collection && typeof ProductModel.collection.updateOne === 'function') {
    await ProductModel.collection.updateOne(
      { _id: productDoc._id as mongoose.Types.ObjectId },
      {
        $set: {
          searchTokens: computed.searchTokens,
          searchNormalizedText: computed.searchNormalizedText,
          effectivePrice: materialized.effectivePrice,
          isOnSale: materialized.isOnSale,
          hasAvailableStock: materialized.hasAvailableStock,
        },
      }
    );
  }

  return computed;
}

/**
 * Memory-safe streamed cursor + bulkWrite helper (never uses unbounded .toArray() or sequential N+1 updates).
 */
export async function streamReindexByFilter(options: {
  filter: Record<string, unknown>;
  batchSize?: number;
  resumeAfterId?: string | null;
  onBatchProgress?: (info: {
    batchProcessed: number;
    lastProcessedId: string;
    legacyWithNameBnCount: number;
    legacyBackfilledNameCount: number;
  }) => void;
  shouldCancel?: () => boolean;
}): Promise<{
  totalScanned: number;
  reindexedCount: number;
  legacyWithNameBnCount: number;
  legacyBackfilledNameCount: number;
  lastProcessedId: string | null;
  cancelled: boolean;
}> {
  const batchSize = Math.min(1000, Math.max(25, Math.floor(options.batchSize ?? 250)));

  const [categories, brands, synonyms] = await Promise.all([
    CategoryModel.find().select('_id name nameBn slug').lean(),
    BrandModel.find().select('_id name slug').lean(),
    loadActiveSearchSynonyms(),
  ]);

  const categoryById = new Map(categories.map((c) => [String(c._id), c]));
  const brandById = new Map(brands.map((b) => [String(b._id), b]));

  const queryFilter: Record<string, unknown> = { ...options.filter };
  if (options.resumeAfterId && mongoose.Types.ObjectId.isValid(options.resumeAfterId)) {
    queryFilter._id = { $gt: new mongoose.Types.ObjectId(options.resumeAfterId) };
  }

  const cursor = ProductModel.collection.find(queryFilter, {
    projection: INDEX_BUILD_PROJECTION,
    sort: { _id: 1 },
    batchSize,
  });

  let totalScanned = 0;
  let reindexedCount = 0;
  let legacyWithNameBnCount = 0;
  let legacyBackfilledNameCount = 0;
  let lastProcessedId: string | null = options.resumeAfterId || null;
  let cancelled = false;

  let batchOps: Array<{
    updateOne: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } };
  }> = [];

  try {
    while (await cursor.hasNext()) {
      if (options.shouldCancel?.()) {
        cancelled = true;
        break;
      }

      const raw = (await cursor.next()) as Record<string, unknown> | null;
      if (!raw) break;

      totalScanned += 1;
      lastProcessedId = String(raw._id);

      const { updateSet, hadNameBn, backfilledName } = buildReindexUpdateSet(raw, {
        categoryById,
        brandById,
        synonyms,
      });
      if (hadNameBn) legacyWithNameBnCount += 1;
      if (backfilledName) legacyBackfilledNameCount += 1;

      batchOps.push({
        updateOne: {
          filter: { _id: raw._id },
          update: { $set: updateSet },
        },
      });

      if (batchOps.length >= batchSize) {
        await bulkWriteWithRetry(batchOps);
        const flushed = batchOps.length;
        reindexedCount += flushed;
        batchOps = [];
        options.onBatchProgress?.({
          batchProcessed: flushed,
          lastProcessedId,
          legacyWithNameBnCount,
          legacyBackfilledNameCount,
        });
        // Yield cleanly to the Express event loop between batches
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    if (batchOps.length > 0 && !cancelled) {
      await bulkWriteWithRetry(batchOps);
      const flushed = batchOps.length;
      reindexedCount += flushed;
      options.onBatchProgress?.({
        batchProcessed: flushed,
        lastProcessedId: lastProcessedId || '',
        legacyWithNameBnCount,
        legacyBackfilledNameCount,
      });
    }
  } finally {
    if (typeof (cursor as { close?: () => Promise<void> }).close === 'function') {
      await (cursor as { close: () => Promise<void> }).close().catch(() => {});
    }
  }

  return {
    totalScanned,
    reindexedCount,
    legacyWithNameBnCount,
    legacyBackfilledNameCount,
    lastProcessedId,
    cancelled,
  };
}

export async function syncProductsForCategory(
  categoryId: string | mongoose.Types.ObjectId,
  batchSize = 250
): Promise<number> {
  const catObjId =
    typeof categoryId === 'string' ? new mongoose.Types.ObjectId(categoryId) : categoryId;
  const res = await streamReindexByFilter({
    filter: { $or: [{ categoryId: catObjId }, { subcategoryId: catObjId }] },
    batchSize,
  });
  invalidateSearchCache();
  return res.reindexedCount;
}

export async function syncProductsForBrand(
  brandId: string | mongoose.Types.ObjectId,
  batchSize = 250
): Promise<number> {
  const brandObjId = typeof brandId === 'string' ? new mongoose.Types.ObjectId(brandId) : brandId;
  const res = await streamReindexByFilter({
    filter: { brandId: brandObjId },
    batchSize,
  });
  invalidateSearchCache();
  return res.reindexedCount;
}

export interface ReindexReport {
  totalScanned: number;
  reindexedCount: number;
  legacyWithNameBnCount: number;
  legacyBackfilledNameCount: number;
  indexesEnsured: string[];
  lastProcessedId?: string | null;
  cancelled?: boolean;
}

export interface ReindexJobState {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';
  scope: 'all' | 'unindexed_only' | 'category' | 'brand' | 'synonym';
  totalEstimated: number;
  processedCount: number;
  reindexedCount: number;
  failedCount: number;
  lastProcessedId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  cancelRequested: boolean;
}

let activeJobState: ReindexJobState = {
  jobId: '',
  status: 'idle',
  scope: 'all',
  totalEstimated: 0,
  processedCount: 0,
  reindexedCount: 0,
  failedCount: 0,
  lastProcessedId: null,
  startedAt: null,
  finishedAt: null,
  error: null,
  cancelRequested: false,
};

let activeJobPromise: Promise<void> | null = null;

export function getReindexJobStatus(): ReindexJobState {
  return { ...activeJobState };
}

export function requestCancelReindexJob(): ReindexJobState {
  if (activeJobState.status === 'running') {
    activeJobState = { ...activeJobState, cancelRequested: true };
  }
  return getReindexJobStatus();
}

export function startBackgroundReindexJob(options?: {
  scope?: 'all' | 'unindexed_only' | 'category' | 'brand' | 'synonym';
  filter?: Record<string, unknown>;
  batchSize?: number;
  resumeAfterId?: string | null;
}): { started: boolean; job: ReindexJobState } {
  if (activeJobState.status === 'running' && activeJobPromise) {
    return { started: false, job: getReindexJobStatus() };
  }

  const scope = options?.scope || 'all';
  const targetFilter: Record<string, unknown> = options?.filter
    ? { ...options.filter }
    : scope === 'unindexed_only'
    ? {
        $or: [
          { searchTokens: { $exists: false } },
          { searchTokens: { $size: 0 } },
          { effectivePrice: { $exists: false } },
          { isOnSale: { $exists: false } },
          { hasAvailableStock: { $exists: false } },
        ],
      }
    : {};

  const jobId = `reindex-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  activeJobState = {
    jobId,
    status: 'running',
    scope,
    totalEstimated: 0,
    processedCount: 0,
    reindexedCount: 0,
    failedCount: 0,
    lastProcessedId: options?.resumeAfterId || null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    cancelRequested: false,
  };

  activeJobPromise = (async () => {
    try {
      await ensureProductSearchIndexes();
      const estimated = await ProductModel.collection.countDocuments(targetFilter).catch(() => 0);
      activeJobState.totalEstimated = estimated;

      const res = await streamReindexByFilter({
        filter: targetFilter,
        batchSize: options?.batchSize || 250,
        resumeAfterId: options?.resumeAfterId || null,
        shouldCancel: () => activeJobState.cancelRequested,
        onBatchProgress: ({ batchProcessed, lastProcessedId }) => {
          activeJobState.processedCount += batchProcessed;
          activeJobState.reindexedCount += batchProcessed;
          activeJobState.lastProcessedId = lastProcessedId;
        },
      });

      activeJobState.status = res.cancelled ? 'cancelled' : 'completed';
      activeJobState.finishedAt = new Date().toISOString();
      activeJobState.lastProcessedId = res.lastProcessedId;
      invalidateSearchCache();
    } catch (err) {
      activeJobState.status = 'failed';
      activeJobState.failedCount += 1;
      activeJobState.error = err instanceof Error ? err.message : 'Background reindex failed';
      activeJobState.finishedAt = new Date().toISOString();
    } finally {
      activeJobPromise = null;
    }
  })();

  return { started: true, job: getReindexJobStatus() };
}

export async function ensureProductSearchIndexes(): Promise<string[]> {
  const indexSpecs: Array<Record<string, 1 | -1>> = [
    { status: 1, searchTokens: 1, salesCount: -1, _id: -1 },
    { status: 1, searchTokens: 1 },
    { searchTokens: 1 },
    { status: 1, isFeatured: -1, createdAt: -1, _id: -1 },
    { status: 1, isNewArrival: -1, createdAt: -1, _id: -1 },
    { status: 1, basePrice: 1, _id: 1 },
    { status: 1, basePrice: -1, _id: -1 },
    { status: 1, effectivePrice: 1, _id: 1 },
    { status: 1, effectivePrice: -1, _id: -1 },
    { status: 1, isOnSale: 1, createdAt: -1, _id: -1 },
    { status: 1, hasAvailableStock: 1, createdAt: -1, _id: -1 },
    { status: 1, categoryId: 1, effectivePrice: 1, _id: 1 },
    { status: 1, isBestSeller: -1, salesCount: -1, createdAt: -1, _id: -1 },
    { status: 1, ratingAverage: -1, ratingCount: -1, _id: -1 },
    { status: 1, createdAt: -1, _id: -1 },
    { status: 1, categoryId: 1, isFeatured: -1, createdAt: -1, _id: -1 },
    { status: 1, brandId: 1, isFeatured: -1, createdAt: -1, _id: -1 },
  ];

  return Promise.all(
    indexSpecs.map((spec) => ProductModel.collection.createIndex(spec, { background: true }))
  );
}

/**
 * Memory-safe cursor + bulkWrite full reindex for single-title bilingual & typo search + materialized filters.
 */
export async function reindexAllProducts(options?: {
  onlyUnindexed?: boolean;
  batchSize?: number;
  resumeAfterId?: string | null;
}): Promise<ReindexReport> {
  const indexesEnsured = await ensureProductSearchIndexes();
  const filter: Record<string, unknown> = options?.onlyUnindexed
    ? {
        $or: [
          { searchTokens: { $exists: false } },
          { searchTokens: { $size: 0 } },
          { effectivePrice: { $exists: false } },
          { isOnSale: { $exists: false } },
          { hasAvailableStock: { $exists: false } },
        ],
      }
    : {};

  const streamReport = await streamReindexByFilter({
    filter,
    batchSize: options?.batchSize || 250,
    resumeAfterId: options?.resumeAfterId || null,
  });

  invalidateSearchCache();

  return {
    totalScanned: streamReport.totalScanned,
    reindexedCount: streamReport.reindexedCount,
    legacyWithNameBnCount: streamReport.legacyWithNameBnCount,
    legacyBackfilledNameCount: streamReport.legacyBackfilledNameCount,
    indexesEnsured,
    lastProcessedId: streamReport.lastProcessedId,
    cancelled: streamReport.cancelled,
  };
}

// Allow direct CLI execution: `npx tsx server/src/modules/catalog/productSearchIndex.ts`
const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('productSearchIndex');

if (isDirectExecution) {
  (async () => {
    const onlyUnindexed = process.argv.includes('--unindexed-only');
    const connected = await connectDatabase();
    if (!connected) {
      console.error('[Reindex] Could not connect to MongoDB.');
      process.exitCode = 1;
      return;
    }
    try {
      const report = await reindexAllProducts({ onlyUnindexed });
      console.log('[Reindex] Completed product search reindex:', JSON.stringify(report));
    } finally {
      await disconnectDatabase();
    }
  })().catch((err) => {
    console.error('[Reindex] Failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
