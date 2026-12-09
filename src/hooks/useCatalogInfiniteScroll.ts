import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateScrollRearm,
  INFINITE_SCROLL_BATCH_SIZE,
  INITIAL_CATALOG_PAGE_SIZE,
  mergeUniqueProductsById,
} from '../../shared/paginationHelpers.ts';
import { ApiError, apiRequest } from '../lib/api.ts';
import type { Product } from '../types/domain.ts';

export interface CatalogInfiniteQueryParams {
  q: string;
  category: string;
  brand: string;
  sort: string;
  minPrice: string;
  maxPrice: string;
  minRating: string;
  onSale: boolean;
  inStock: boolean;
}

export interface CatalogQueryMeta {
  language?: string;
  expandedTerms?: string[];
  crossLanguageApplied?: boolean;
}

interface CatalogProductsResponse {
  products: Product[];
  total: number;
  page?: number;
  totalPages?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
  queryMeta?: CatalogQueryMeta;
}

function buildCatalogQueryString(
  query: CatalogInfiniteQueryParams,
  limit: number,
  cursor?: string | null
): string {
  const params = new URLSearchParams({
    limit: String(limit),
    sort: query.sort,
  });
  if (cursor) {
    params.set('cursor', cursor);
  } else {
    params.set('page', '1');
  }
  if (query.category) params.set('category', query.category);
  if (query.q) params.set('q', query.q);
  if (query.brand) params.set('brand', query.brand);
  if (query.minPrice) params.set('minPrice', query.minPrice);
  if (query.maxPrice) params.set('maxPrice', query.maxPrice);
  if (query.minRating) params.set('minRating', query.minRating);
  if (query.onSale) params.set('onSale', 'true');
  if (query.inStock) params.set('inStock', 'true');
  return params.toString();
}

export function useCatalogInfiniteScroll(query: CatalogInfiniteQueryParams) {
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [queryMeta, setQueryMeta] = useState<CatalogQueryMeta | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const queryKey = useMemo(
    () =>
      JSON.stringify([
        query.q,
        query.category,
        query.brand,
        query.sort,
        query.minPrice,
        query.maxPrice,
        query.minRating,
        query.onSale,
        query.inStock,
      ]),
    [
      query.q,
      query.category,
      query.brand,
      query.sort,
      query.minPrice,
      query.maxPrice,
      query.minRating,
      query.onSale,
      query.inStock,
    ]
  );

  // Refs for race-free request cancellation, keyset cursor tracking, and scrollbar-drag protection
  const generationRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const sentinelElRef = useRef<HTMLDivElement | null>(null);
  const nextCursorRef = useRef<string | null>(null);
  const hasMoreRef = useRef(false);
  const inFlightRef = useRef(false);
  const armedRef = useRef(false);
  const isIntersectingRef = useRef(false);
  const settledAtMsRef = useRef(0);
  const settledScrollYRef = useRef(0);
  const loadMoreErrorRef = useRef<string | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;

  const isNearSentinel = useCallback(() => {
    const el = sentinelElRef.current;
    if (!el || typeof window === 'undefined') return false;
    const rect = el.getBoundingClientRect();
    return rect.top <= window.innerHeight + 320;
  }, []);

  const fetchInitialBatch = useCallback(async () => {
    const requestGen = ++generationRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    inFlightRef.current = true;
    armedRef.current = false;
    hasMoreRef.current = false;
    nextCursorRef.current = null;
    loadMoreErrorRef.current = null;

    setLoadingInitial(true);
    setLoadingMore(false);
    setInitialError(null);
    setLoadMoreError(null);
    setProducts([]);
    setTotal(0);
    setHasMore(false);
    setNextCursor(null);

    try {
      const qs = buildCatalogQueryString(queryRef.current, INITIAL_CATALOG_PAGE_SIZE, null);
      const res = await apiRequest<CatalogProductsResponse>(`/api/catalog/products?${qs}`, {
        signal: controller.signal,
      });
      if (generationRef.current !== requestGen) return;

      const list = Array.isArray(res.products) ? res.products : [];
      const more = Boolean(res.hasMore && res.nextCursor);
      const cursorVal = more ? res.nextCursor || null : null;

      setProducts(list);
      setTotal(typeof res.total === 'number' ? res.total : list.length);
      setHasMore(more);
      setNextCursor(cursorVal);
      setQueryMeta(res.queryMeta || null);

      hasMoreRef.current = more;
      nextCursorRef.current = cursorVal;
      inFlightRef.current = false;
      settledAtMsRef.current = Date.now();
      settledScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
      armedRef.current = more;
      setLoadingInitial(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REQUEST_ABORTED') return;
      if (generationRef.current !== requestGen) return;

      inFlightRef.current = false;
      armedRef.current = false;
      setLoadingInitial(false);
      setInitialError(err instanceof Error ? err.message : 'Failed to load products.');
    }
  }, []);

  useEffect(() => {
    void fetchInitialBatch();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [queryKey, fetchInitialBatch]);

  const fetchNextBatch = useCallback(async () => {
    const cursorToFetch = nextCursorRef.current;
    if (
      !hasMoreRef.current ||
      !cursorToFetch ||
      inFlightRef.current ||
      !armedRef.current ||
      loadMoreErrorRef.current
    ) {
      return;
    }

    const requestGen = generationRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    // Immediately disarm so direct scrollbar drag to bottom triggers AT MOST 1 request
    armedRef.current = false;
    inFlightRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    loadMoreErrorRef.current = null;

    try {
      const qs = buildCatalogQueryString(
        queryRef.current,
        INFINITE_SCROLL_BATCH_SIZE,
        cursorToFetch
      );
      const res = await apiRequest<CatalogProductsResponse>(`/api/catalog/products?${qs}`, {
        signal: controller.signal,
      });
      if (generationRef.current !== requestGen) return;

      const incoming = Array.isArray(res.products) ? res.products : [];
      const more = Boolean(res.hasMore && res.nextCursor);
      const cursorVal = more ? res.nextCursor || null : null;

      setProducts((prev) => mergeUniqueProductsById(prev, incoming));
      if (typeof res.total === 'number' && res.total > 0) {
        setTotal(res.total);
      }
      setHasMore(more);
      setNextCursor(cursorVal);

      hasMoreRef.current = more;
      nextCursorRef.current = cursorVal;
      inFlightRef.current = false;
      settledAtMsRef.current = Date.now();
      settledScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
      // Keep armedRef false until user performs further deliberate scroll progression
      armedRef.current = false;
      setLoadingMore(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REQUEST_ABORTED') return;
      if (generationRef.current !== requestGen) return;

      const msg = err instanceof Error ? err.message : 'Unable to load more products.';
      inFlightRef.current = false;
      armedRef.current = false;
      loadMoreErrorRef.current = msg;
      setLoadMoreError(msg);
      setLoadingMore(false);
    }
  }, []);

  const retryLoadMore = useCallback(() => {
    if (!hasMoreRef.current || !nextCursorRef.current || inFlightRef.current) return;
    loadMoreErrorRef.current = null;
    setLoadMoreError(null);
    armedRef.current = true;
    void fetchNextBatch();
  }, [fetchNextBatch]);

  // Prevent browser scroll-anchoring from locking onto <footer> when batches append above it
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const htmlEl = document.documentElement;
    const bodyEl = document.body;
    const prevHtmlAnchor = htmlEl.style.overflowAnchor;
    const prevBodyAnchor = bodyEl.style.overflowAnchor;
    htmlEl.style.overflowAnchor = 'none';
    bodyEl.style.overflowAnchor = 'none';
    return () => {
      htmlEl.style.overflowAnchor = prevHtmlAnchor;
      bodyEl.style.overflowAnchor = prevBodyAnchor;
    };
  }, []);

  // Capture settled scroll metrics AFTER React commits the appended cards to the DOM
  useEffect(() => {
    if (loadingInitial || loadingMore) return;
    settledAtMsRef.current = Date.now();
    settledScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
  }, [products.length, loadingInitial, loadingMore]);

  // Observe sentinel for progressive scroll fetching
  const sentinelRef = useCallback(
    (node: HTMLDivElement | null) => {
      sentinelElRef.current = node;
    },
    []
  );

  useEffect(() => {
    const el = sentinelElRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const intersecting = Boolean(entry?.isIntersecting);
        isIntersectingRef.current = intersecting;
        if (intersecting && armedRef.current && !inFlightRef.current && hasMoreRef.current) {
          void fetchNextBatch();
        }
      },
      { rootMargin: '220px 0px', threshold: 0.01 }
    );

    observer.observe(el);
    return () => {
      observer.disconnect();
      isIntersectingRef.current = false;
    };
  }, [fetchNextBatch, products.length, hasMore]);

  // Re-arm loader ONLY on intentional post-settle scroll progression (prevents drag-to-bottom cascade)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleScrollOrIntent = (intentType: 'scroll' | 'wheel_down' | 'key_down') => {
      const shouldRearm = evaluateScrollRearm(
        {
          armed: armedRef.current,
          inFlight: inFlightRef.current,
          hasMore: hasMoreRef.current,
          hasError: Boolean(loadMoreErrorRef.current),
          settledAtMs: settledAtMsRef.current,
          settledScrollY: settledScrollYRef.current,
        },
        {
          nowMs: Date.now(),
          currentScrollY: window.scrollY,
          intentType,
          nearSentinel: isNearSentinel(),
        }
      );

      if (shouldRearm) {
        armedRef.current = true;
        if (isIntersectingRef.current || isNearSentinel()) {
          void fetchNextBatch();
        }
      }
    };

    const onScroll = () => handleScrollOrIntent('scroll');
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY > 12) handleScrollOrIntent('wheel_down');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'ArrowDown' ||
        e.key === 'PageDown' ||
        e.key === 'End' ||
        (e.key === ' ' && document.activeElement === document.body)
      ) {
        handleScrollOrIntent('key_down');
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fetchNextBatch, isNearSentinel]);

  return {
    products,
    total,
    hasMore,
    nextCursor,
    queryMeta,
    loadingInitial,
    loadingMore,
    initialError,
    loadMoreError,
    sentinelRef,
    retryInitial: fetchInitialBatch,
    retryLoadMore,
  };
}
