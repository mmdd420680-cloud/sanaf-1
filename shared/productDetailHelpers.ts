export type StockStatusKey = 'in_stock' | 'limited_stock' | 'out_of_stock' | 'pre_order';

export interface StockStateResult {
  status: StockStatusKey;
  label: string;
}

export function computeProductStockState(input: {
  availableStock: number;
  lowStockThreshold?: number;
  allowBackorders?: boolean;
}): StockStateResult {
  const avail = Math.max(0, Math.floor(Number(input.availableStock) || 0));
  const threshold = Math.max(1, Math.floor(Number(input.lowStockThreshold) || 5));

  if (avail === 0) {
    if (input.allowBackorders) {
      return { status: 'pre_order', label: 'Pre-order' };
    }
    return { status: 'out_of_stock', label: 'Out of Stock' };
  }

  if (avail <= threshold) {
    return { status: 'limited_stock', label: `Limited Stock (${avail} left)` };
  }

  return { status: 'in_stock', label: 'In Stock' };
}

export function computeDiscountAndSavings(
  currentPrice: number,
  originalPrice: number | null | undefined
): { discountPercent: number; savingsAmount: number } {
  const current = Math.max(0, Number(currentPrice) || 0);
  const original = originalPrice ? Math.max(0, Number(originalPrice) || 0) : 0;

  if (original <= current || original <= 0) {
    return { discountPercent: 0, savingsAmount: 0 };
  }

  const savingsAmount = Math.round(original - current);
  const discountPercent = Math.round(((original - current) / original) * 100);
  return { discountPercent, savingsAmount };
}

export interface VariantLike {
  _id: string;
  sku: string;
  title: string;
  options?: Record<string, string>;
  price?: number | null;
  stockOnHand: number;
  reservedStock: number;
  isActive?: boolean;
}

export interface VariantAttributeGroup {
  name: string;
  values: string[];
}

export function extractVariantAttributeGroups(variants: VariantLike[]): VariantAttributeGroup[] {
  const active = variants.filter((v) => v.isActive !== false);
  const keyOrder: string[] = [];
  const valueMap = new Map<string, string[]>();

  for (const variant of active) {
    const opts = variant.options || {};
    for (const [rawKey, rawVal] of Object.entries(opts)) {
      const key = rawKey.trim();
      const val = String(rawVal || '').trim();
      if (!key || !val) continue;
      if (!valueMap.has(key)) {
        keyOrder.push(key);
        valueMap.set(key, []);
      }
      const list = valueMap.get(key)!;
      if (!list.includes(val)) {
        list.push(val);
      }
    }
  }

  return keyOrder.map((name) => ({
    name,
    values: valueMap.get(name) || [],
  }));
}

export function findMatchingVariant<T extends VariantLike>(
  variants: T[],
  selectedOptions: Record<string, string>
): T | null {
  const active = variants.filter((v) => v.isActive !== false);
  if (active.length === 0) return null;

  const selectedEntries = Object.entries(selectedOptions).filter(([, v]) => Boolean(v));
  if (selectedEntries.length === 0) {
    return active.find((v) => v.stockOnHand - v.reservedStock > 0) || active[0];
  }

  const exactMatch = active.find((v) => {
    const opts = v.options || {};
    return selectedEntries.every(([k, val]) => opts[k] === val);
  });

  return exactMatch || null;
}

export function isOptionValueAvailable(
  variants: VariantLike[],
  selectedOptions: Record<string, string>,
  optionKey: string,
  optionValue: string
): { exists: boolean; inStock: boolean } {
  const active = variants.filter((v) => v.isActive !== false);
  const candidate = { ...selectedOptions, [optionKey]: optionValue };
  const otherKeys = Object.keys(candidate).filter((k) => k !== optionKey && Boolean(candidate[k]));

  const matchingWithOthers = active.filter((v) => {
    const opts = v.options || {};
    if (opts[optionKey] !== optionValue) return false;
    return otherKeys.every((k) => !opts[k] || opts[k] === candidate[k]);
  });

  if (matchingWithOthers.length > 0) {
    return {
      exists: true,
      inStock: matchingWithOthers.some((v) => v.stockOnHand - v.reservedStock > 0),
    };
  }

  const anyWithOption = active.filter((v) => (v.options || {})[optionKey] === optionValue);
  return {
    exists: anyWithOption.length > 0,
    inStock: anyWithOption.some((v) => v.stockOnHand - v.reservedStock > 0),
  };
}

export function clampPurchaseQuantity(input: {
  requested: number;
  availableStock: number;
  maxOrderQuantity?: number | null;
  allowBackorders?: boolean;
}): number {
  const qty = Math.floor(Number(input.requested) || 1);
  const maxLimit =
    input.maxOrderQuantity && input.maxOrderQuantity > 0
      ? Math.min(50, Math.floor(input.maxOrderQuantity))
      : 50;

  if (input.allowBackorders && input.availableStock <= 0) {
    return Math.max(1, Math.min(maxLimit, qty));
  }

  if (input.availableStock <= 0) {
    return 1;
  }

  const upper = Math.min(maxLimit, Math.floor(input.availableStock));
  return Math.max(1, Math.min(upper, qty));
}

export function computeReviewDistributionPercentages(
  distribution: Record<number, number>,
  total: number
): Record<1 | 2 | 3 | 4 | 5, number> {
  if (total <= 0) {
    return { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  }
  return {
    5: Math.min(100, Math.max(0, Math.round(((distribution[5] || 0) / total) * 100))),
    4: Math.min(100, Math.max(0, Math.round(((distribution[4] || 0) / total) * 100))),
    3: Math.min(100, Math.max(0, Math.round(((distribution[3] || 0) / total) * 100))),
    2: Math.min(100, Math.max(0, Math.round(((distribution[2] || 0) / total) * 100))),
    1: Math.min(100, Math.max(0, Math.round(((distribution[1] || 0) / total) * 100))),
  };
}

export interface ParsedVideoEmbed {
  valid: boolean;
  type: 'youtube' | 'vimeo' | 'direct' | 'none';
  embedUrl?: string;
  fallbackEmbedUrl?: string;
  watchUrl?: string;
  videoId?: string;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{6,20}$/;

function extractYouTubeVideoId(parsed: URL, host: string): string | null {
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (host === 'youtu.be') {
    const seg = cleanPath.replace(/^\//, '').split('/')[0] || '';
    return YOUTUBE_ID_REGEX.test(seg) ? seg : null;
  }

  if (YOUTUBE_HOSTS.has(host)) {
    const vParam = parsed.searchParams.get('v')?.trim();
    if (vParam && YOUTUBE_ID_REGEX.test(vParam)) {
      return vParam;
    }
    const pathMatch = cleanPath.match(/^\/(?:embed|shorts|live|v)\/([a-zA-Z0-9_-]{6,20})$/);
    if (pathMatch && YOUTUBE_ID_REGEX.test(pathMatch[1])) {
      return pathMatch[1];
    }
  }

  return null;
}

function extractYouTubeStartSeconds(parsed: URL): number | null {
  const raw = parsed.searchParams.get('start') || parsed.searchParams.get('t') || '';
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+s?$/i.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    return Number.isFinite(secs) && secs > 0 ? secs : null;
  }

  const hmsMatch = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number.parseInt(hmsMatch[1] || '0', 10);
    const mins = Number.parseInt(hmsMatch[2] || '0', 10);
    const secs = Number.parseInt(hmsMatch[3] || '0', 10);
    const total = hours * 3600 + mins * 60 + secs;
    return total > 0 ? total : null;
  }

  return null;
}

export function buildYouTubeModalEmbedSrc(
  embedUrl: string,
  origin?: string,
  pageUrl?: string
): string {
  try {
    const url = new URL(embedUrl);
    if (!url.searchParams.has('autoplay')) url.searchParams.set('autoplay', '1');
    url.searchParams.set('rel', '0');
    url.searchParams.set('playsinline', '1');
    url.searchParams.set('enablejsapi', '1');
    if (origin && /^https?:\/\//i.test(origin)) {
      url.searchParams.set('origin', origin);
    }
    const referrerTarget =
      pageUrl && /^https?:\/\//i.test(pageUrl)
        ? pageUrl
        : origin && /^https?:\/\//i.test(origin)
        ? origin
        : '';
    if (referrerTarget) {
      url.searchParams.set('widget_referrer', referrerTarget);
    }
    return url.toString();
  } catch {
    return embedUrl;
  }
}

export function parseSafeProductVideoUrl(rawUrl?: string | null): ParsedVideoEmbed {
  if (!rawUrl || !rawUrl.trim()) {
    return { valid: false, type: 'none' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return { valid: false, type: 'none' };
    return { valid: true, type: 'direct', embedUrl: trimmed, watchUrl: trimmed };
  }

  const candidate = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)\//i.test(
    trimmed
  )
    ? `https://${trimmed}`
    : trimmed;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, type: 'none' };
    }
    const host = parsed.hostname.toLowerCase();

    const ytId = extractYouTubeVideoId(parsed, host);
    if (ytId) {
      const startSec = extractYouTubeStartSeconds(parsed);
      const startQuery = startSec ? `&start=${startSec}` : '';
      const watchTimeQuery = startSec ? `&t=${startSec}s` : '';
      return {
        valid: true,
        type: 'youtube',
        videoId: ytId,
        embedUrl: `https://www.youtube.com/embed/${ytId}?autoplay=1${startQuery}`,
        fallbackEmbedUrl: `https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1${startQuery}`,
        watchUrl: `https://www.youtube.com/watch?v=${ytId}${watchTimeQuery}`,
      };
    }

    if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const vimeoMatch = cleanPath.match(/^(?:\/video)?\/(\d{4,15})$/);
      if (vimeoMatch) {
        const id = vimeoMatch[1];
        return {
          valid: true,
          type: 'vimeo',
          videoId: id,
          embedUrl: `https://player.vimeo.com/video/${id}?autoplay=1`,
          watchUrl: `https://vimeo.com/${id}`,
        };
      }
    }

    if (/\.(mp4|webm|ogg)(\?.*)?$/i.test(parsed.pathname)) {
      const safeDirect = parsed.toString();
      return { valid: true, type: 'direct', embedUrl: safeDirect, watchUrl: safeDirect };
    }

    return { valid: false, type: 'none' };
  } catch {
    return { valid: false, type: 'none' };
  }
}

export function reorderArrayItem<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export interface ReviewPreviewResult {
  preview: string;
  isTruncated: boolean;
  wordCount: number;
}

/**
 * Formats a product review comment into a safe word-bounded preview without
 * slicing inside words or Unicode combining sequences (supports Bengali + English)
 * and without mutating the source text.
 */
export function formatReviewPreview(
  rawText: string | null | undefined,
  maxWords: number = 50
): ReviewPreviewResult {
  const safeText = typeof rawText === 'string' ? rawText.trim() : '';
  if (!safeText) {
    return { preview: '', isTruncated: false, wordCount: 0 };
  }

  const normalizedLimit = Math.max(1, Math.floor(maxWords));
  const wordRegex = /\S+/gu;
  let wordCount = 0;
  let cutoffEndIndex = safeText.length;
  let match: RegExpExecArray | null;

  while ((match = wordRegex.exec(safeText)) !== null) {
    wordCount += 1;
    if (wordCount === normalizedLimit) {
      cutoffEndIndex = match.index + match[0].length;
    }
  }

  if (wordCount <= normalizedLimit) {
    return {
      preview: safeText,
      isTruncated: false,
      wordCount,
    };
  }

  const sliced = safeText.slice(0, cutoffEndIndex).replace(/[.,;:!?।]+$/u, '');
  return {
    preview: `${sliced}...`,
    isTruncated: true,
    wordCount,
  };
}

