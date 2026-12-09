import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import type { PublicSearchConfig, SearchSuggestionItem } from '../types/domain.ts';

export interface UseSearchAutocompleteOptions {
  searchConfig?: PublicSearchConfig | null;
  initialQuery?: string;
  enabled?: boolean;
  onNavigate?: (path: string) => void;
  onBeforeNavigate?: () => void;
}

export function recordSearchInteraction(searchTerm: string, productId?: string) {
  const clean = searchTerm.trim();
  if (!clean) return;
  try {
    sessionStorage.setItem(
      'novara_last_search',
      JSON.stringify({ query: clean, productId: productId || null, at: Date.now() })
    );
  } catch {
    // Ignore storage quota errors
  }
  if (productId) {
    void apiRequest('/api/search/track-click', {
      method: 'POST',
      body: JSON.stringify({ query: clean, productId }),
    }).catch(() => {});
  }
}

export function useSearchAutocomplete({
  searchConfig,
  initialQuery = '',
  enabled = true,
  onNavigate,
  onBeforeNavigate,
}: UseSearchAutocompleteOptions) {
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<SearchSuggestionItem[]>([]);
  const [popularSearches, setPopularSearches] = useState<string[]>([]);
  const [expandedTerms, setExpandedTerms] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const requestSeqRef = useRef(0);

  const minLen = searchConfig?.engine?.minQueryLength || 1;
  const debounceMs = searchConfig?.engine?.debounceMs || 220;
  const maxSug = searchConfig?.engine?.maxSuggestions || 8;

  useEffect(() => {
    if (!enabled) return;
    const trimmed = query.trim();

    if (trimmed.length > 0 && trimmed.length < minLen) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const reqSeq = ++requestSeqRef.current;

    if (trimmed.length > 0) {
      setLoading(true);
    }

    const timer = window.setTimeout(
      async () => {
        try {
          setError(false);
          const res = await apiRequest<{
            suggestions: SearchSuggestionItem[];
            popularSearches?: string[];
            queryMeta?: { expandedTerms?: string[] };
          }>(`/api/search/suggestions?q=${encodeURIComponent(trimmed)}&limit=${maxSug}`, {
            signal: controller.signal,
          });
          if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
          setSuggestions(res.suggestions || []);
          if (res.popularSearches) setPopularSearches(res.popularSearches);
          setExpandedTerms(res.queryMeta?.expandedTerms || []);
          setActiveIndex(-1);
        } catch (err) {
          if (
            controller.signal.aborted ||
            (err instanceof DOMException && err.name === 'AbortError')
          ) {
            return;
          }
          setError(true);
        } finally {
          if (!controller.signal.aborted && reqSeq === requestSeqRef.current) {
            setLoading(false);
          }
        }
      },
      trimmed.length === 0 ? 40 : debounceMs
    );

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, enabled, debounceMs, minLen, maxSug]);

  const handleSelectSuggestion = useCallback(
    (item: SearchSuggestionItem) => {
      recordSearchInteraction(query, item.id);
      setOpen(false);
      onBeforeNavigate?.();
      onNavigate?.(`/product/${item.slug}`);
    },
    [query, onBeforeNavigate, onNavigate]
  );

  const handleSelectPopular = useCallback(
    (term: string) => {
      setQuery(term);
      recordSearchInteraction(term);
      setOpen(false);
      onBeforeNavigate?.();
      onNavigate?.(`/search?q=${encodeURIComponent(term)}`);
    },
    [onBeforeNavigate, onNavigate]
  );

  const handleViewAll = useCallback(() => {
    const trimmed = query.trim();
    if (trimmed) {
      recordSearchInteraction(trimmed);
    }
    setOpen(false);
    onBeforeNavigate?.();
    onNavigate?.(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/shop');
  }, [query, onBeforeNavigate, onNavigate]);

  const clearSearch = useCallback(() => {
    setQuery('');
    setSuggestions([]);
    setActiveIndex(-1);
    setOpen(true);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, onOpenDropdown?: () => void) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setActiveIndex(-1);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true);
        onOpenDropdown?.();
        setActiveIndex((prev) => Math.min(suggestions.length - 1, prev + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => Math.max(-1, prev - 1));
      } else if (e.key === 'Enter' && activeIndex >= 0 && suggestions[activeIndex]) {
        e.preventDefault();
        handleSelectSuggestion(suggestions[activeIndex]);
      }
    },
    [suggestions, activeIndex, handleSelectSuggestion]
  );

  return {
    query,
    setQuery,
    open,
    setOpen,
    suggestions,
    popularSearches,
    expandedTerms,
    loading,
    error,
    activeIndex,
    setActiveIndex,
    handleSelectSuggestion,
    handleSelectPopular,
    handleViewAll,
    clearSearch,
    handleKeyDown,
  };
}
