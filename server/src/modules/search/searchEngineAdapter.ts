export type SearchEngineProviderId = 'mongodb-indexed' | 'mongodb-atlas-search' | 'typesense';

export interface SearchEngineAdapterStatus {
  activeProvider: SearchEngineProviderId;
  configuredProvider: SearchEngineProviderId;
  fallbackProvider: 'mongodb-indexed';
  atlasSearchConfigured: boolean;
  typesenseConfigured: boolean;
  externalReady: boolean;
  circuitBreakerOpen: boolean;
  circuitOpen: boolean;
  consecutiveFailures: number;
  lastError: string | null;
}

const FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

let consecutiveFailures = 0;
let circuitOpenedAt = 0;
let lastAdapterError: string | null = null;

export function resolveConfiguredSearchProvider(
  source: Record<string, string | undefined> = process.env
): SearchEngineProviderId {
  const raw = (source.SEARCH_ENGINE_PROVIDER || '').trim().toLowerCase();
  if (raw === 'typesense' && source.TYPESENSE_HOST?.trim() && source.TYPESENSE_API_KEY?.trim()) {
    return 'typesense';
  }
  if (raw === 'atlas_search' || raw === 'mongodb-atlas-search') {
    if (source.ATLAS_SEARCH_INDEX?.trim()) {
      return 'mongodb-atlas-search';
    }
  }
  return 'mongodb-indexed';
}

export function isSearchCircuitOpen(now = Date.now()): boolean {
  if (consecutiveFailures < FAILURE_THRESHOLD) return false;
  if (now - circuitOpenedAt >= CIRCUIT_COOLDOWN_MS) {
    // Half-open probe allowed
    return false;
  }
  return true;
}

export function recordExternalSearchSuccess(): void {
  consecutiveFailures = 0;
  circuitOpenedAt = 0;
  lastAdapterError = null;
}

export function recordExternalSearchFailure(err: unknown): void {
  consecutiveFailures += 1;
  circuitOpenedAt = Date.now();
  lastAdapterError = err instanceof Error ? err.message : String(err || 'Search provider error');
}

export function getActiveSearchAdapterStatus(
  source: Record<string, string | undefined> = process.env
): SearchEngineAdapterStatus {
  const configured = resolveConfiguredSearchProvider(source);
  const circuitOpen = configured !== 'mongodb-indexed' && isSearchCircuitOpen();
  const atlasSearchConfigured = Boolean(source.ATLAS_SEARCH_INDEX?.trim());
  const typesenseConfigured = Boolean(source.TYPESENSE_HOST?.trim() && source.TYPESENSE_API_KEY?.trim());
  return {
    activeProvider: circuitOpen ? 'mongodb-indexed' : configured,
    configuredProvider: configured,
    fallbackProvider: 'mongodb-indexed',
    atlasSearchConfigured,
    typesenseConfigured,
    externalReady: atlasSearchConfigured || typesenseConfigured,
    circuitBreakerOpen: circuitOpen,
    circuitOpen,
    consecutiveFailures,
    lastError: lastAdapterError,
  };
}

export interface ExternalSearchHit {
  id: string;
  score: number;
}

/**
 * Optional external Typesense query hook when TYPESENSE_HOST & TYPESENSE_API_KEY are provisioned.
 * Uses short strict timeout and automatically trips circuit breaker cleanly to fallback on error.
 */
export async function queryTypesenseIfConfigured(params: {
  q: string;
  limit: number;
  filterBy?: string;
}): Promise<ExternalSearchHit[] | null> {
  if (resolveConfiguredSearchProvider() !== 'typesense' || isSearchCircuitOpen()) {
    return null;
  }

  const host = (process.env.TYPESENSE_HOST || '').trim().replace(/\/$/, '');
  const apiKey = (process.env.TYPESENSE_API_KEY || '').trim();
  const collection = (process.env.TYPESENSE_COLLECTION || 'products').trim();
  if (!host || !apiKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);

  try {
    const qs = new URLSearchParams({
      q: params.q,
      query_by: 'name,brandName,categoryName,bilingualKeywords,sku',
      num_typos: '2',
      per_page: String(Math.min(100, Math.max(1, params.limit))),
      ...(params.filterBy ? { filter_by: params.filterBy } : {}),
    });
    const response = await fetch(
      `${host}/collections/${encodeURIComponent(collection)}/documents/search?${qs.toString()}`,
      {
        headers: { 'X-TYPESENSE-API-KEY': apiKey },
        signal: controller.signal,
      }
    );
    if (!response.ok) {
      throw new Error(`Typesense HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      hits?: Array<{ document?: { id?: string }; text_match?: number }>;
    };
    recordExternalSearchSuccess();
    return (payload.hits || [])
      .filter((h) => Boolean(h.document?.id))
      .map((h, idx) => ({
        id: String(h.document!.id),
        score: Number(h.text_match || Math.max(1, 1000 - idx)),
      }));
  } catch (err) {
    recordExternalSearchFailure(err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function buildAtlasSearchPipelineStage(params: {
  q: string;
  expandedTerms: string[];
  indexName?: string;
}): Record<string, unknown> {
  const indexName = params.indexName || process.env.ATLAS_SEARCH_INDEX || 'products_search';
  const queryTerms = [params.q, ...params.expandedTerms.slice(0, 6)].filter(Boolean);
  return {
    $search: {
      index: indexName,
      compound: {
        should: [
          {
            text: {
              query: params.q,
              path: ['name', 'sku', 'bilingualKeywords'],
              fuzzy: { maxEdits: 1, prefixLength: 2 },
              score: { boost: { value: 4 } },
            },
          },
          ...queryTerms.map((term) => ({
            text: {
              query: term,
              path: ['name', 'searchTokens', 'shortDescription'],
              fuzzy: { maxEdits: 1, prefixLength: 2 },
            },
          })),
        ],
        minimumShouldMatch: 1,
      },
    },
  };
}
