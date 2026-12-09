import mongoose from 'mongoose';
import {
  buildCatalogCursorFromProduct,
  clampCatalogPageSize,
  decodeCatalogCursor,
  normalizeCatalogSortMode,
  type CatalogCursorPayload,
  type CatalogSortMode,
} from '../../../../shared/paginationHelpers.ts';
import { resolveEffectiveUnitPrice } from '../../../../shared/pricing.ts';
import {
  buildExpandedQuery,
  DEFAULT_PLACEHOLDER_ANIMATION_CONFIG,
  DEFAULT_SEARCH_ENGINE_CONFIG,
  DEFAULT_SEED_PLACEHOLDERS,
  DEFAULT_SEED_SYNONYMS,
  DEFAULT_SUGGESTIONS_UI_CONFIG,
  normalizeSearchText,
  sanitizeEngineConfig,
  sanitizePlaceholderAnimationConfig,
  scoreProductMatch,
  type PublicSearchConfig,
  type SearchEngineConfig,
  type SearchPlaceholderMessageItem,
  type SearchSynonymEntry,
  type SearchableProductInput,
} from '../../../../shared/searchHelpers.ts';
import { escapeRegex } from '../../../../shared/security.ts';
import { calculateAvailableProductStock } from '../../../../shared/wishlistHelpers.ts';
import {
  BrandModel,
  CategoryModel,
  ProductModel,
  SearchAnalyticsModel,
} from '../catalog/catalog.model.ts';
import {
  getCachedSearch,
  getSearchCacheKey,
  getSuggestionsTtlMs,
  invalidateSearchCache,
  setCachedSearch,
} from './search.cache.ts';
import {
  SearchConfigModel,
  SearchPlaceholderModel,
  SearchSynonymModel,
} from './search.model.ts';

import { queryTypesenseIfConfigured } from './searchEngineAdapter.ts';

const CANDIDATE_SCORE_PROJECTION =
  '_id name nameBn slug sku barcode brandId categoryId subcategoryId shortDescription description features attributes specificationGroups bilingualKeywords metaKeywords variants basePrice salePrice flashSalePrice flashSaleStart flashSaleEnd effectivePrice isOnSale hasAvailableStock stockOnHand reservedStock allowBackorders status isFeatured isBestSeller isNewArrival ratingAverage ratingCount salesCount createdAt';

const SUGGESTIONS_CANDIDATE_PROJECTION =
  '_id name nameBn slug sku barcode brandId categoryId subcategoryId shortDescription features bilingualKeywords metaKeywords variants basePrice salePrice flashSalePrice flashSaleStart flashSaleEnd effectivePrice isOnSale hasAvailableStock stockOnHand reservedStock allowBackorders status isFeatured isBestSeller isNewArrival ratingAverage ratingCount salesCount createdAt';

const MAX_SUGGESTION_CANDIDATES = Math.min(500, Math.max(60, Number(process.env.SEARCH_MAX_SUGGESTION_CANDIDATES || 240)));
const MAX_PRODUCT_CANDIDATES = Math.min(3000, Math.max(400, Number(process.env.SEARCH_MAX_PRODUCT_CANDIDATES || 1500)));
const SEARCH_QUERY_MAX_TIME_MS = Math.min(8000, Math.max(500, Number(process.env.SEARCH_QUERY_MAX_TIME_MS || 3500)));

async function hasMaterializedIndexCoverage(): Promise<boolean> {
  if (!mongoose.connection?.db) return false;
  const cacheKey = getSearchCacheKey('mat_filter_coverage');
  const cached = getCachedSearch<boolean>(cacheKey);
  if (cached !== null) return cached;
  try {
    const missing = await ProductModel.exists({ effectivePrice: { $exists: false } });
    const covered = !missing;
    setCachedSearch(cacheKey, covered, 60 * 1000);
    return covered;
  } catch {
    return false;
  }
}

function applyBoundedMongoChain<T>(
  chain: T,
  options: { sort?: Record<string, 1 | -1>; limit?: number; maxTimeMS?: number }
): T {
  const c = chain as unknown as {
    sort?: (s: Record<string, 1 | -1>) => unknown;
    limit?: (n: number) => unknown;
    maxTimeMS?: (ms: number) => unknown;
  };
  let cur: unknown = c;
  if (options.sort && typeof (cur as typeof c).sort === 'function') {
    cur = (cur as typeof c).sort!(options.sort);
  }
  if (options.limit && typeof (cur as typeof c).limit === 'function') {
    cur = (cur as typeof c).limit!(options.limit);
  }
  if (options.maxTimeMS && typeof (cur as typeof c).maxTimeMS === 'function') {
    cur = (cur as typeof c).maxTimeMS!(options.maxTimeMS);
  }
  return cur as T;
}

interface CachedCategoryRef {
  _id: string;
  name: string;
  nameBn?: string;
  slug: string;
  parentId?: string | null;
}

interface CachedBrandRef {
  _id: string;
  name: string;
  slug: string;
}

interface ReferenceLookupMaps {
  categories: CachedCategoryRef[];
  brands: CachedBrandRef[];
  categoryById: Map<string, CachedCategoryRef>;
  brandById: Map<string, CachedBrandRef>;
}

interface RankedSearchEntry {
  id: string;
  score: number;
  matchedField: string;
  matchedText: string;
  matchedVia: string;
  inStock: boolean;
  effectivePrice: number;
  isFeatured: boolean;
  isNewArrival: boolean;
  isBestSeller: boolean;
  salesCount: number;
  basePrice: number;
  ratingAverage: number;
  ratingCount: number;
  createdAtIso: string;
  createdAtMs: number;
}

interface RankedSearchCacheEntry {
  items: RankedSearchEntry[];
  queryMeta: SmartSearchResult['queryMeta'];
  outOfStockDemote: boolean;
  sortMode: CatalogSortMode;
}

export function formatSearchProductForStorefront(
  product: Record<string, unknown>
): Record<string, unknown> {
  const now = new Date();
  const basePrice = Number(product.basePrice || 0);
  const pricing = resolveEffectiveUnitPrice(
    {
      basePrice,
      salePrice: product.salePrice as number | null | undefined,
      flashSalePrice: product.flashSalePrice as number | null | undefined,
      flashSaleStart: product.flashSaleStart as Date | null | undefined,
      flashSaleEnd: product.flashSaleEnd as Date | null | undefined,
    },
    now
  );

  const variants = Array.isArray(product.variants)
    ? (product.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
    : [];
  const totalAvailable = calculateAvailableProductStock({
    stockOnHand: Number(product.stockOnHand || 0),
    reservedStock: Number(product.reservedStock || 0),
    variants,
  });

  const {
    searchTokens: _searchTokens,
    searchNormalizedText: _searchNormalizedText,
    nameBn: _deprecatedNameBn,
    purchasePrice: _purchasePrice,
    costPrice: _costPrice,
    backInStockSubscribers: _backInStockSubscribers,
    __v: _versionKey,
    ...publicProduct
  } = product;

  return {
    ...publicProduct,
    effectivePrice: pricing.unitPrice,
    originalPrice: pricing.originalPrice,
    discountPercent: pricing.discountPercent,
    isFlashSaleActive: pricing.isFlashSaleActive,
    availableStock: totalAvailable,
  };
}

export async function ensureDefaultSearchDocuments(): Promise<void> {
  const existingConfig = await SearchConfigModel.findOne({ key: 'primary' }).lean();
  if (!existingConfig) {
    await SearchConfigModel.create({
      key: 'primary',
      engine: DEFAULT_SEARCH_ENGINE_CONFIG,
      placeholderAnimation: DEFAULT_PLACEHOLDER_ANIMATION_CONFIG,
      suggestionsUi: DEFAULT_SUGGESTIONS_UI_CONFIG,
      updatedByName: 'System Seed',
    });
  }

  const placeholderCount = await SearchPlaceholderModel.countDocuments();
  if (placeholderCount === 0) {
    await SearchPlaceholderModel.insertMany(
      DEFAULT_SEED_PLACEHOLDERS.map((item, idx) => ({
        text: item.text,
        language: item.language,
        isEnabled: item.isEnabled,
        displayOrder: item.displayOrder ?? idx,
        deviceScope: item.deviceScope,
        notes: item.notes || '',
      }))
    );
  }

  const synonymCount = await SearchSynonymModel.countDocuments();
  if (synonymCount === 0) {
    await SearchSynonymModel.insertMany(
      DEFAULT_SEED_SYNONYMS.map((item) => ({
        primaryTerm: item.primaryTerm,
        normalizedPrimary: normalizeSearchText(item.primaryTerm),
        aliases: item.aliases,
        languagePair: item.languagePair || 'bn-en',
        categoryHint: item.categoryHint || '',
        isActive: item.isActive,
        priority: item.priority ?? 80,
      }))
    );
  }
}

export async function getPublicSearchConfig(): Promise<PublicSearchConfig> {
  const cacheKey = getSearchCacheKey('public_config');
  const cached = getCachedSearch<PublicSearchConfig>(cacheKey);
  if (cached) return cached;

  const [configDoc, placeholderDocs] = await Promise.all([
    SearchConfigModel.findOne({ key: 'primary' }).lean(),
    SearchPlaceholderModel.find({ isEnabled: true }).sort({ displayOrder: 1, createdAt: 1 }).lean(),
  ]);

  const payload: PublicSearchConfig = {
    engine: sanitizeEngineConfig(configDoc?.engine as Partial<SearchEngineConfig> | undefined),
    placeholderAnimation: sanitizePlaceholderAnimationConfig(
      configDoc?.placeholderAnimation as Partial<PublicSearchConfig['placeholderAnimation']> | undefined
    ),
    suggestionsUi: {
      ...DEFAULT_SUGGESTIONS_UI_CONFIG,
      ...((configDoc?.suggestionsUi as Record<string, boolean> | undefined) || {}),
    },
    placeholders: (placeholderDocs || []).map((p) => ({
      _id: String(p._id),
      text: p.text,
      language: p.language,
      isEnabled: p.isEnabled,
      displayOrder: p.displayOrder,
      deviceScope: p.deviceScope,
      notes: p.notes || '',
    })) as SearchPlaceholderMessageItem[],
  };

  setCachedSearch(cacheKey, payload);
  return payload;
}

export async function getActiveSynonyms(): Promise<SearchSynonymEntry[]> {
  const cacheKey = getSearchCacheKey('active_synonyms');
  const cached = getCachedSearch<SearchSynonymEntry[]>(cacheKey);
  if (cached) return cached;

  const docs = await SearchSynonymModel.find({ isActive: true })
    .sort({ priority: -1, primaryTerm: 1 })
    .lean();

  const list: SearchSynonymEntry[] =
    docs.length > 0
      ? docs.map((d) => ({
          _id: String(d._id),
          primaryTerm: d.primaryTerm,
          aliases: d.aliases || [],
          languagePair: d.languagePair,
          categoryHint: d.categoryHint,
          isActive: d.isActive,
          priority: d.priority,
        }))
      : DEFAULT_SEED_SYNONYMS;

  setCachedSearch(cacheKey, list);
  return list;
}

async function getReferenceLookupMaps(): Promise<ReferenceLookupMaps> {
  const cacheKey = getSearchCacheKey('ref_maps');
  const cached = getCachedSearch<ReferenceLookupMaps>(cacheKey);
  if (cached) return cached;

  const [catDocs, brandDocs] = await Promise.all([
    CategoryModel.find({ isActive: true }).select('_id name nameBn slug parentId').lean(),
    BrandModel.find({ isActive: true }).select('_id name slug').lean(),
  ]);

  const categories: CachedCategoryRef[] = (catDocs || []).map((c) => ({
    _id: String(c._id),
    name: String(c.name || ''),
    nameBn: typeof c.nameBn === 'string' ? c.nameBn : undefined,
    slug: String(c.slug || ''),
    parentId: c.parentId ? String(c.parentId) : null,
  }));

  const brands: CachedBrandRef[] = (brandDocs || []).map((b) => ({
    _id: String(b._id),
    name: String(b.name || ''),
    slug: String(b.slug || ''),
  }));

  const payload: ReferenceLookupMaps = {
    categories,
    brands,
    categoryById: new Map(categories.map((c) => [c._id, c])),
    brandById: new Map(brands.map((b) => [b._id, b])),
  };

  setCachedSearch(cacheKey, payload, 60 * 1000);
  return payload;
}

export interface SmartSearchParams {
  q: string;
  mode: 'suggestions' | 'products';
  page?: number;
  limit?: number;
  cursor?: string;
  categorySlug?: string;
  brandSlug?: string;
  minPrice?: number | null;
  maxPrice?: number | null;
  minRating?: number | null;
  inStockOnly?: boolean;
  onSaleOnly?: boolean;
  featuredOnly?: boolean;
  topRatedOnly?: boolean;
  sort?: string;
  includeAllStatus?: boolean;
  logAnalytics?: boolean;
}

export interface SearchSuggestionPayloadItem {
  id: string;
  name: string;
  slug: string;
  sku: string;
  imageUrl: string;
  brandName?: string;
  categoryName?: string;
  effectivePrice: number;
  originalPrice: number | null;
  discountPercent: number;
  availableStock: number;
  inStock: boolean;
  allowBackorders: boolean;
  matchedField: string;
  matchedText: string;
  matchedVia: string;
  relevanceScore: number;
}

export interface SmartSearchResult {
  products: Array<Record<string, unknown>>;
  suggestions: SearchSuggestionPayloadItem[];
  popularSearches: string[];
  total: number;
  page: number;
  totalPages: number;
  nextCursor: string | null;
  hasMore: boolean;
  queryMeta: {
    raw: string;
    normalized: string;
    language: 'bn' | 'en' | 'mixed';
    expandedTerms: string[];
    crossLanguageApplied: boolean;
    isBoundedWindow?: boolean;
  };
}

export async function getPopularSearches(limit = 6): Promise<string[]> {
  const cacheKey = getSearchCacheKey('popular', String(limit));
  const cached = getCachedSearch<string[]>(cacheKey);
  if (cached) return cached;

  const popular = await SearchAnalyticsModel.find({ resultCount: { $gt: 0 } })
    .sort({ searchCount: -1 })
    .limit(limit)
    .select('query')
    .lean();

  const terms = popular.map((p) => p.query).filter(Boolean);
  setCachedSearch(cacheKey, terms, getSuggestionsTtlMs());
  return terms;
}

export async function recordSearchAnalytics(
  rawQuery: string,
  language: 'bn' | 'en' | 'mixed',
  resultCount: number
): Promise<void> {
  const trimmed = rawQuery.trim().slice(0, 120);
  const normalizedQuery = normalizeSearchText(trimmed).slice(0, 120);
  if (!normalizedQuery) return;

  await SearchAnalyticsModel.findOneAndUpdate(
    { normalizedQuery },
    {
      $set: {
        query: trimmed,
        language,
        resultCount,
        lastSearchedAt: new Date(),
      },
      $inc: {
        searchCount: 1,
        ...(resultCount === 0 ? { zeroResultCount: 1 } : {}),
      },
    },
    { upsert: true }
  ).catch(() => {});
}

function compareRankedEntries(
  a: RankedSearchEntry,
  b: RankedSearchEntry,
  sortMode: CatalogSortMode,
  outOfStockDemote: boolean
): number {
  if (sortMode === 'price_asc') {
    if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
    return a.id.localeCompare(b.id);
  }
  if (sortMode === 'price_desc') {
    if (b.effectivePrice !== a.effectivePrice) return b.effectivePrice - a.effectivePrice;
    return b.id.localeCompare(a.id);
  }
  if (sortMode === 'top_rated') {
    if (b.ratingAverage !== a.ratingAverage) return b.ratingAverage - a.ratingAverage;
    if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
    return b.id.localeCompare(a.id);
  }
  if (sortMode === 'best_selling') {
    if (b.salesCount !== a.salesCount) return b.salesCount - a.salesCount;
    return b.id.localeCompare(a.id);
  }
  if (sortMode === 'newest') {
    if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
    return b.id.localeCompare(a.id);
  }
  if (sortMode === 'featured') {
    if (a.isFeatured !== b.isFeatured) return b.isFeatured ? -1 : 1;
    if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
    return b.id.localeCompare(a.id);
  }

  // Default: relevance (respecting outOfStockBehavior === 'demote')
  if (outOfStockDemote && a.inStock !== b.inStock) {
    return a.inStock ? -1 : 1;
  }
  if (b.score !== a.score) return b.score - a.score;
  if (b.salesCount !== a.salesCount) return b.salesCount - a.salesCount;
  return b.id.localeCompare(a.id);
}

function resolveCursorStartIndex(
  items: RankedSearchEntry[],
  cursor: CatalogCursorPayload,
  sortMode: CatalogSortMode
): number {
  const exactIdx = items.findIndex((item) => item.id === cursor.id);
  if (exactIdx !== -1) {
    return exactIdx + 1;
  }

  // Fallback if previously returned boundary item was removed/edited
  if (sortMode === 'relevance' && cursor.score !== undefined) {
    const idx = items.findIndex(
      (item) =>
        item.score < cursor.score! ||
        (item.score === cursor.score! && item.id.localeCompare(cursor.id) < 0)
    );
    return idx === -1 ? items.length : idx;
  }

  if (typeof cursor.offset === 'number' && cursor.offset >= 0) {
    return Math.min(items.length, cursor.offset);
  }

  return 0;
}

function buildSearchCursorForEntry(
  entry: RankedSearchEntry,
  sortMode: CatalogSortMode,
  nextOffset: number
): string {
  return buildCatalogCursorFromProduct(
    {
      _id: entry.id,
      isFeatured: entry.isFeatured,
      isNewArrival: entry.isNewArrival,
      isBestSeller: entry.isBestSeller,
      salesCount: entry.salesCount,
      basePrice: entry.basePrice,
      ratingAverage: entry.ratingAverage,
      ratingCount: entry.ratingCount,
      createdAt: entry.createdAtIso,
    },
    sortMode,
    { score: entry.score, offset: nextOffset }
  );
}

export async function executeSmartSearch(params: SmartSearchParams): Promise<SmartSearchResult> {
  const q = (params.q || '').trim();
  const mode = params.mode;
  const page = Math.max(1, params.page || 1);
  const sortMode = normalizeCatalogSortMode(params.sort, true);

  const [publicConfig, synonyms, refMaps] = await Promise.all([
    getPublicSearchConfig(),
    getActiveSynonyms(),
    getReferenceLookupMaps(),
  ]);

  const engine = publicConfig.engine;
  const effectiveLimit =
    mode === 'suggestions'
      ? Math.min(15, Math.max(1, params.limit || engine.maxSuggestions || 8))
      : clampCatalogPageSize(params.limit, Boolean(params.cursor));

  if (!q || q.length < (mode === 'suggestions' ? engine.minQueryLength : 1)) {
    const popularSearches = mode === 'suggestions' ? await getPopularSearches(6) : [];
    return {
      products: [],
      suggestions: [],
      popularSearches,
      total: 0,
      page,
      totalPages: 0,
      nextCursor: null,
      hasMore: false,
      queryMeta: {
        raw: q,
        normalized: normalizeSearchText(q),
        language: 'en',
        expandedTerms: [],
        crossLanguageApplied: false,
      },
    };
  }

  // Check suggestion cache when mode === 'suggestions' and no category/brand overrides
  const suggestionCacheKey =
    mode === 'suggestions' && !params.categorySlug && !params.brandSlug && !params.includeAllStatus
      ? getSearchCacheKey('suggestions', `${normalizeSearchText(q)}:${effectiveLimit}`)
      : '';
  if (suggestionCacheKey) {
    const cached = getCachedSearch<SmartSearchResult>(suggestionCacheKey);
    if (cached) return cached;
  }

  const rankedCacheKey =
    mode === 'products'
      ? getSearchCacheKey(
          'ranked_search',
          JSON.stringify([
            normalizeSearchText(q),
            params.categorySlug || '',
            params.brandSlug || '',
            params.minPrice ?? '',
            params.maxPrice ?? '',
            params.minRating ?? '',
            Boolean(params.inStockOnly),
            Boolean(params.onSaleOnly),
            Boolean(params.featuredOnly),
            Boolean(params.topRatedOnly),
            sortMode,
            Boolean(params.includeAllStatus),
          ])
        )
      : '';

  let rankedCacheHit = rankedCacheKey
    ? getCachedSearch<RankedSearchCacheEntry>(rankedCacheKey)
    : null;

  if (!rankedCacheHit) {
    const expanded = engine.smartSearchEnabled
      ? buildExpandedQuery(q, synonyms, {
          crossLanguageEnabled: engine.crossLanguageEnabled,
          synonymMatchingEnabled: engine.synonymMatchingEnabled,
          transliterationEnabled: engine.transliterationEnabled,
        })
      : buildExpandedQuery(q, [], {
          crossLanguageEnabled: false,
          synonymMatchingEnabled: false,
          transliterationEnabled: false,
        });

    const queryMeta: SmartSearchResult['queryMeta'] = {
      raw: q,
      normalized: expanded.normalized,
      language: expanded.language,
      expandedTerms: Array.from(
        new Set([...expanded.synonymTerms, ...expanded.transliteratedTerms])
      ).slice(0, 12),
      crossLanguageApplied:
        expanded.synonymTerms.length > 0 || expanded.transliteratedTerms.length > 0,
    };

    const candidateTerms = expanded.allCandidateTerms.filter(Boolean);
    const exactSearchTokens = Array.from(
      new Set(
        candidateTerms
          .map((t) => normalizeSearchText(t))
          .filter((t) => t.length >= 2)
      )
    ).slice(0, 48);

    // Case-sensitive anchored prefix regexes on lowercase `searchTokens` hit MongoDB IXSCAN
    const prefixSearchRegexes = Array.from(
      new Set(
        candidateTerms
          .map((t) => normalizeSearchText(t))
          .filter((t) => t.length >= 2 || expanded.normalized.length === 1)
      )
    )
      .slice(0, 20)
      .map((t) => new RegExp(`^${escapeRegex(t)}`));

    // Case-sensitive anchored prefix regexes on uppercase `sku` hit MongoDB IXSCAN
    const skuPrefixRegexes = Array.from(
      new Set(
        candidateTerms
          .map((t) => t.trim().toUpperCase())
          .filter((t) => /^[A-Z0-9-]{2,}$/.test(t))
      )
    )
      .slice(0, 10)
      .map((t) => new RegExp(`^${escapeRegex(t)}`));

    const candidateRegexes = candidateTerms
      .filter((t) => t.length >= 2 || expanded.normalized.length === 1)
      .slice(0, 28)
      .map((t) => new RegExp(escapeRegex(t), 'i'));

    // Resolve explicit Category & Brand filters (if present) and match semantic categories/brands from cached maps
    const [explicitCategory, explicitBrand] = await Promise.all([
      params.categorySlug
        ? CategoryModel.findOne({ slug: params.categorySlug }).lean()
        : Promise.resolve(null),
      params.brandSlug
        ? BrandModel.findOne({ slug: params.brandSlug }).lean()
        : Promise.resolve(null),
    ]);

    if ((params.categorySlug && !explicitCategory) || (params.brandSlug && !explicitBrand)) {
      return {
        products: [],
        suggestions: [],
        popularSearches: [],
        total: 0,
        page,
        totalPages: 0,
        nextCursor: null,
        hasMore: false,
        queryMeta,
      };
    }

    const matchedCategoryIds = candidateRegexes.length
      ? refMaps.categories
          .filter((c) => candidateRegexes.some((rx) => rx.test(c.name) || (c.nameBn ? rx.test(c.nameBn) : false)))
          .map((c) => c._id)
      : [];

    const matchedBrandIds = candidateRegexes.length
      ? refMaps.brands
          .filter((b) => candidateRegexes.some((rx) => rx.test(b.name)))
          .map((b) => b._id)
      : [];

    const baseFilter: Record<string, unknown> = params.includeAllStatus
      ? {}
      : { status: 'published' };
    const andClauses: Record<string, unknown>[] = [];

    if (explicitCategory) {
      const subCats = await CategoryModel.find({ parentId: explicitCategory._id })
        .select('_id')
        .lean();
      const catIds = [explicitCategory._id, ...subCats.map((c) => c._id)];
      andClauses.push({
        $or: [{ categoryId: { $in: catIds } }, { subcategoryId: { $in: catIds } }],
      });
    }

    if (explicitBrand) {
      baseFilter.brandId = explicitBrand._id;
    }

    if (params.minRating !== null && params.minRating !== undefined && Number.isFinite(params.minRating)) {
      baseFilter.ratingAverage = { $gte: params.minRating };
    }
    if (params.featuredOnly) baseFilter.isFeatured = true;
    if (params.topRatedOnly) baseFilter.ratingCount = { $gt: 0 };

    const materializedCovered = await hasMaterializedIndexCoverage();
    if (materializedCovered) {
      if (
        params.minPrice !== null &&
        params.minPrice !== undefined &&
        Number.isFinite(params.minPrice)
      ) {
        baseFilter.effectivePrice = {
          ...(typeof baseFilter.effectivePrice === 'object' && baseFilter.effectivePrice !== null
            ? (baseFilter.effectivePrice as Record<string, unknown>)
            : {}),
          $gte: params.minPrice,
        };
      }
      if (
        params.maxPrice !== null &&
        params.maxPrice !== undefined &&
        Number.isFinite(params.maxPrice)
      ) {
        baseFilter.effectivePrice = {
          ...(typeof baseFilter.effectivePrice === 'object' && baseFilter.effectivePrice !== null
            ? (baseFilter.effectivePrice as Record<string, unknown>)
            : {}),
          $lte: params.maxPrice,
        };
      }
      if (params.onSaleOnly) {
        baseFilter.isOnSale = true;
      }
      if (params.inStockOnly || engine.outOfStockBehavior === 'hide') {
        baseFilter.hasAvailableStock = true;
      }
    }

    // Index-backed semantic candidate clauses ONLY (no unindexed COLLSCAN description/variant regexes)
    const semanticOrClauses: Record<string, unknown>[] = [];
    if (exactSearchTokens.length > 0) {
      semanticOrClauses.push({ searchTokens: { $in: exactSearchTokens } });
      semanticOrClauses.push({ bilingualKeywords: { $in: exactSearchTokens } });
    }
    for (const prefixRegex of prefixSearchRegexes) {
      semanticOrClauses.push({ searchTokens: prefixRegex });
    }
    for (const skuRegex of skuPrefixRegexes) {
      semanticOrClauses.push({ sku: skuRegex });
      semanticOrClauses.push({ 'variants.sku': skuRegex });
    }
    if (matchedCategoryIds.length > 0) {
      semanticOrClauses.push(
        { categoryId: { $in: matchedCategoryIds } },
        { subcategoryId: { $in: matchedCategoryIds } }
      );
    }
    if (matchedBrandIds.length > 0) {
      semanticOrClauses.push({ brandId: { $in: matchedBrandIds } });
    }

    const projection =
      mode === 'suggestions' ? SUGGESTIONS_CANDIDATE_PROJECTION : CANDIDATE_SCORE_PROJECTION;
    const candidateCap =
      mode === 'suggestions' ? MAX_SUGGESTION_CANDIDATES : MAX_PRODUCT_CANDIDATES;

    // Optional external engine (Typesense) fast-path when provisioned, with circuit-breaker fallback
    const externalHits = await queryTypesenseIfConfigured({
      q,
      limit: Math.min(candidateCap, 150),
    });

    let candidateDocs: unknown[] = [];

    if (externalHits && externalHits.length > 0) {
      const validIds = externalHits
        .map((h) => h.id)
        .filter((id) => mongoose.Types.ObjectId.isValid(id));
      if (validIds.length > 0) {
        const extFilter = { ...baseFilter, _id: { $in: validIds } };
        candidateDocs = await applyBoundedMongoChain(
          ProductModel.find(extFilter).select(projection),
          { limit: candidateCap, maxTimeMS: SEARCH_QUERY_MAX_TIME_MS }
        ).lean();
      }
    }

    if (candidateDocs.length === 0) {
      const primaryFilter: Record<string, unknown> = { ...baseFilter };
      const primaryAnd = [...andClauses];
      if (semanticOrClauses.length > 0) {
        primaryAnd.push({ $or: semanticOrClauses });
      }
      if (primaryAnd.length > 0) {
        primaryFilter.$and = primaryAnd;
      }

      // Pass 1: Bounded index scan ordered by commercial signal so hot matches are never truncated
      candidateDocs = await applyBoundedMongoChain(
        ProductModel.find(primaryFilter).select(projection),
        {
          sort: { isFeatured: -1, salesCount: -1, _id: -1 },
          limit: candidateCap,
          maxTimeMS: SEARCH_QUERY_MAX_TIME_MS,
        }
      ).lean();

      // Pass 2: Indexed fuzzy typo lookup (~1-edit deletion keys in searchTokens) if direct hits are sparse
      // NEVER performs unindexed multi-field COLLSCAN regexes on zero-result queries.
      const sparseThreshold = mode === 'suggestions' ? 12 : 40;
      if (
        candidateDocs.length < sparseThreshold &&
        expanded.fuzzyTokens.length > 0
      ) {
        const existingIds = new Set(
          candidateDocs.map((d) => String((d as { _id?: unknown })._id || ''))
        );
        const typoFilter: Record<string, unknown> = { ...baseFilter };
        const typoAnd = [
          ...andClauses,
          { searchTokens: { $in: expanded.fuzzyTokens } },
        ];
        typoFilter.$and = typoAnd;

        const typoCap = Math.max(20, candidateCap - candidateDocs.length);
        const typoDocs = await applyBoundedMongoChain(
          ProductModel.find(typoFilter).select(projection),
          {
            sort: { isFeatured: -1, salesCount: -1, _id: -1 },
            limit: typoCap,
            maxTimeMS: SEARCH_QUERY_MAX_TIME_MS,
          }
        ).lean();

        for (const doc of typoDocs) {
          const id = String((doc as { _id?: unknown })._id || '');
          if (id && !existingIds.has(id)) {
            existingIds.add(id);
            candidateDocs.push(doc);
          }
        }
      }
    }

    queryMeta.isBoundedWindow = candidateDocs.length >= candidateCap;

    const rankedItems: RankedSearchEntry[] = [];
    const seenIds = new Set<string>();

    for (const rawDoc of candidateDocs) {
      const rawRecord = rawDoc as unknown as Record<string, unknown>;
      const docId = String(rawRecord._id || '');
      if (docId && seenIds.has(docId)) continue;
      if (docId) seenIds.add(docId);

      // Attach preloaded Category / Brand objects in memory without N+1 DB .populate()
      const brandObj =
        rawRecord.brandId && typeof rawRecord.brandId === 'object' && 'name' in (rawRecord.brandId as Record<string, unknown>)
          ? rawRecord.brandId
          : rawRecord.brandId
          ? refMaps.brandById.get(String(rawRecord.brandId)) || null
          : null;
      const catObj =
        rawRecord.categoryId && typeof rawRecord.categoryId === 'object' && 'name' in (rawRecord.categoryId as Record<string, unknown>)
          ? rawRecord.categoryId
          : rawRecord.categoryId
          ? refMaps.categoryById.get(String(rawRecord.categoryId)) || null
          : null;
      const subCatObj =
        rawRecord.subcategoryId && typeof rawRecord.subcategoryId === 'object' && 'name' in (rawRecord.subcategoryId as Record<string, unknown>)
          ? rawRecord.subcategoryId
          : rawRecord.subcategoryId
          ? refMaps.categoryById.get(String(rawRecord.subcategoryId)) || null
          : null;

      const enrichedForScoring: Record<string, unknown> = {
        ...rawRecord,
        brandId: brandObj,
        categoryId: catObj,
        subcategoryId: subCatObj,
      };

      const formatted = formatSearchProductForStorefront(enrichedForScoring);
      const availableStock = Number(formatted.availableStock || 0);
      const allowBackorders = Boolean(formatted.allowBackorders);
      const inStock = availableStock > 0 || allowBackorders;

      if (engine.outOfStockBehavior === 'hide' && !inStock) {
        continue;
      }

      const effPrice = Number(formatted.effectivePrice || 0);
      if (
        params.minPrice !== null &&
        params.minPrice !== undefined &&
        Number.isFinite(params.minPrice) &&
        effPrice < params.minPrice
      ) {
        continue;
      }
      if (
        params.maxPrice !== null &&
        params.maxPrice !== undefined &&
        Number.isFinite(params.maxPrice) &&
        effPrice > params.maxPrice
      ) {
        continue;
      }
      if (params.inStockOnly && availableStock <= 0) {
        continue;
      }
      if (params.onSaleOnly && Number(formatted.discountPercent || 0) <= 0) {
        continue;
      }

      const evalResult = scoreProductMatch(
        enrichedForScoring as unknown as SearchableProductInput,
        expanded,
        engine
      );

      if (evalResult.score <= 0) continue;

      const createdAtIso =
        rawRecord.createdAt instanceof Date
          ? rawRecord.createdAt.toISOString()
          : typeof rawRecord.createdAt === 'string' && rawRecord.createdAt
          ? new Date(rawRecord.createdAt).toISOString()
          : new Date(0).toISOString();

      rankedItems.push({
        id: docId,
        score: evalResult.score,
        matchedField: evalResult.matchedField,
        matchedText: evalResult.matchedText,
        matchedVia: evalResult.matchedVia,
        inStock,
        effectivePrice: effPrice,
        isFeatured: Boolean(rawRecord.isFeatured),
        isNewArrival: Boolean(rawRecord.isNewArrival),
        isBestSeller: Boolean(rawRecord.isBestSeller),
        salesCount: Number(rawRecord.salesCount || 0),
        basePrice: Number(rawRecord.basePrice || 0),
        ratingAverage: Number(rawRecord.ratingAverage || 0),
        ratingCount: Number(rawRecord.ratingCount || 0),
        createdAtIso,
        createdAtMs: new Date(createdAtIso).getTime(),
      });
    }

    const outOfStockDemote = engine.outOfStockBehavior === 'demote';
    rankedItems.sort((a, b) => compareRankedEntries(a, b, sortMode, outOfStockDemote));
    const boundedRankedItems = rankedItems.slice(0, MAX_PRODUCT_CANDIDATES);

    rankedCacheHit = {
      items: boundedRankedItems,
      queryMeta,
      outOfStockDemote,
      sortMode,
    };

    if (rankedCacheKey) {
      setCachedSearch(rankedCacheKey, rankedCacheHit, getSuggestionsTtlMs());
    }
  }

  const rankedItems = rankedCacheHit.items;
  const total = rankedItems.length;
  const totalPages = Math.ceil(total / effectiveLimit);

  const decodedCursor = params.cursor ? decodeCatalogCursor(params.cursor, sortMode) : null;
  const startIdx = decodedCursor
    ? resolveCursorStartIndex(rankedItems, decodedCursor, sortMode)
    : (page - 1) * effectiveLimit;

  const pagedEntries = rankedItems.slice(startIdx, startIdx + effectiveLimit);
  const hasMore = startIdx + pagedEntries.length < total;
  const nextCursor =
    hasMore && pagedEntries.length > 0
      ? buildSearchCursorForEntry(
          pagedEntries[pagedEntries.length - 1],
          sortMode,
          startIdx + pagedEntries.length
        )
      : null;

  // Hydrate full storefront product payloads ONLY for the returned page slice (<= 48 docs), explicitly excluding internal fields
  const pagedIds = pagedEntries.map((entry) => entry.id);
  const hydratedById = new Map<string, Record<string, unknown>>();
  if (pagedIds.length > 0) {
    const hydratedQuery = ProductModel.find({ _id: { $in: pagedIds } });
    if (typeof (hydratedQuery as { select?: (p: string) => unknown }).select === 'function') {
      (hydratedQuery as { select: (p: string) => unknown }).select(
        '-purchasePrice -costPrice -backInStockSubscribers -searchTokens -searchNormalizedText -nameBn'
      );
    }
    const hydratedDocs = await applyBoundedMongoChain(
      hydratedQuery
        .populate('brandId', 'name slug')
        .populate('categoryId', 'name slug nameBn')
        .populate('subcategoryId', 'name slug nameBn'),
      { maxTimeMS: SEARCH_QUERY_MAX_TIME_MS }
    ).lean();

    for (const doc of hydratedDocs) {
      const rec = doc as unknown as Record<string, unknown>;
      const id = String(rec._id || '');
      if (id && pagedIds.includes(id)) {
        hydratedById.set(id, formatSearchProductForStorefront(rec));
      }
    }
  }

  const products: Array<Record<string, unknown>> = [];
  const suggestions: SearchSuggestionPayloadItem[] = [];

  for (const entry of pagedEntries) {
    const formatted = hydratedById.get(entry.id);
    if (!formatted) continue;

    products.push({
      ...formatted,
      searchMeta: {
        score: entry.score,
        matchedField: entry.matchedField,
        matchedText: entry.matchedText,
        matchedVia: entry.matchedVia,
      },
    });

    if (mode === 'suggestions') {
      const brandObj = formatted.brandId as { name?: string } | null | undefined;
      const catObj = formatted.categoryId as { name?: string } | null | undefined;
      const images = (formatted.images as Array<{ url?: string }> | undefined) || [];
      suggestions.push({
        id: String(formatted._id),
        name: String(formatted.name || ''),
        slug: String(formatted.slug || ''),
        sku: String(formatted.sku || ''),
        imageUrl: images[0]?.url || '',
        brandName: brandObj?.name || undefined,
        categoryName: catObj?.name || undefined,
        effectivePrice: Number(formatted.effectivePrice || 0),
        originalPrice:
          formatted.originalPrice !== null && formatted.originalPrice !== undefined
            ? Number(formatted.originalPrice)
            : null,
        discountPercent: Number(formatted.discountPercent || 0),
        availableStock: Number(formatted.availableStock || 0),
        inStock: entry.inStock,
        allowBackorders: Boolean(formatted.allowBackorders),
        matchedField: entry.matchedField,
        matchedText: entry.matchedText,
        matchedVia: entry.matchedVia,
        relevanceScore: entry.score,
      });
    }
  }

  const result: SmartSearchResult = {
    products,
    suggestions,
    popularSearches: [],
    total,
    page,
    totalPages,
    nextCursor,
    hasMore,
    queryMeta: rankedCacheHit.queryMeta,
  };

  if (suggestionCacheKey) {
    setCachedSearch(suggestionCacheKey, result, getSuggestionsTtlMs());
  }

  if (params.logAnalytics && !params.cursor) {
    void recordSearchAnalytics(q, rankedCacheHit.queryMeta.language, total);
  }

  return result;
}

export function clearAllSearchCaches() {
  invalidateSearchCache();
}

