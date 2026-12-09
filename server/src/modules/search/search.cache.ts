interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 3 * 60 * 1000;
const SUGGESTIONS_TTL_MS = 45 * 1000;

const MAX_CONFIG_CACHE_ENTRIES = 64;
const MAX_RESULT_CACHE_ENTRIES = 500;

const CONFIG_SCOPES = new Set([
  'public_config',
  'active_synonyms',
  'ref_maps',
  'catalog_count',
  'best_seller_order_map',
  'popular',
]);

// Dual-tier bounded LRU caches so high-cardinality search queries cannot evict shared config/taxonomy maps
const configCache = new Map<string, CacheEntry<unknown>>();
const resultCache = new Map<string, CacheEntry<unknown>>();
let searchCacheGeneration = 1;
let cacheHits = 0;
let cacheMisses = 0;
let cacheEvictions = 0;

function extractScopeFromKey(key: string): string {
  const firstSep = key.indexOf('|');
  if (firstSep === -1) return '';
  const secondSep = key.indexOf('|', firstSep + 1);
  if (secondSep === -1) return key.slice(firstSep + 1);
  return key.slice(firstSep + 1, secondSep);
}

function getTargetStore(key: string): { store: Map<string, CacheEntry<unknown>>; maxSize: number } {
  const scope = extractScopeFromKey(key);
  if (CONFIG_SCOPES.has(scope)) {
    return { store: configCache, maxSize: MAX_CONFIG_CACHE_ENTRIES };
  }
  return { store: resultCache, maxSize: MAX_RESULT_CACHE_ENTRIES };
}

export function getSearchCacheKey(scope: string, detail = ''): string {
  return `${searchCacheGeneration}|${scope}|${detail}`;
}

export function getCachedSearch<T>(key: string): T | null {
  try {
    const { store } = getTargetStore(key);
    const entry = store.get(key);
    if (!entry) {
      cacheMisses += 1;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      store.delete(key);
      cacheMisses += 1;
      return null;
    }
    // Move to most-recently-used tail
    store.delete(key);
    store.set(key, entry);
    cacheHits += 1;
    return entry.value as T;
  } catch {
    return null;
  }
}

export function setCachedSearch<T>(
  key: string,
  value: T,
  ttlMs = DEFAULT_TTL_MS
): void {
  try {
    const { store, maxSize } = getTargetStore(key);
    if (store.has(key)) {
      store.delete(key);
    }
    while (store.size >= maxSize) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
      cacheEvictions += 1;
    }
    store.set(key, {
      value,
      expiresAt: Date.now() + Math.max(1000, ttlMs),
    });
  } catch {
    // Non-fatal cache write
  }
}

export function getSuggestionsTtlMs(): number {
  return SUGGESTIONS_TTL_MS;
}

export function invalidateSearchCache(): void {
  searchCacheGeneration += 1;
  configCache.clear();
  resultCache.clear();
}

export function invalidateSearchResultCache(): void {
  searchCacheGeneration += 1;
  resultCache.clear();
  // Also drop dynamic count/bestseller caches without wiping static config/synonym maps
  for (const key of Array.from(configCache.keys())) {
    const scope = extractScopeFromKey(key);
    if (scope === 'catalog_count' || scope === 'best_seller_order_map') {
      configCache.delete(key);
    }
  }
}

export function getSearchCacheGeneration(): number {
  return searchCacheGeneration;
}

export function getSearchCacheStats(): {
  generation: number;
  configSize: number;
  resultSize: number;
  maxConfigSize: number;
  maxResultSize: number;
  configEntries: number;
  resultEntries: number;
  configMaxEntries: number;
  resultMaxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
  distributedAdapter: 'in-memory-lru' | 'redis';
} {
  return {
    generation: searchCacheGeneration,
    configSize: configCache.size,
    resultSize: resultCache.size,
    maxConfigSize: MAX_CONFIG_CACHE_ENTRIES,
    maxResultSize: MAX_RESULT_CACHE_ENTRIES,
    configEntries: configCache.size,
    resultEntries: resultCache.size,
    configMaxEntries: MAX_CONFIG_CACHE_ENTRIES,
    resultMaxEntries: MAX_RESULT_CACHE_ENTRIES,
    hits: cacheHits,
    misses: cacheMisses,
    evictions: cacheEvictions,
    distributedAdapter: 'in-memory-lru',
  };
}
