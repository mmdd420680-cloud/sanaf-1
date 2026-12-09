import { useEffect } from 'react';
import { sanitizeHref } from '../../../shared/security.ts';

interface SeoHeadProps {
  title: string;
  description?: string;
  canonicalUrl?: string;
  ogImage?: string;
  ogType?: 'website' | 'product' | 'article';
  noindex?: boolean;
  structuredData?: Record<string, unknown> | null;
}

const DEFAULT_DESCRIPTION =
  'Shop authentic electronics, fashion, books, beauty, and home essentials across Bangladesh with Cash on Delivery, secure payments, and 7-day easy returns at NOVARA COMMERCE.';

export function SeoHead({
  title,
  description,
  canonicalUrl,
  ogImage,
  ogType = 'website',
  noindex = false,
  structuredData,
}: SeoHeadProps) {
  useEffect(() => {
    document.title = title;

    const setMeta = (selector: string, attr: 'name' | 'property', key: string, content: string) => {
      let el = document.querySelector<HTMLMetaElement>(selector);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', content);
    };

    const removeMeta = (selector: string) => {
      document.querySelectorAll(selector).forEach((el) => el.remove());
    };

    const resolvedDescription = (description || DEFAULT_DESCRIPTION).trim();
    setMeta('meta[name="description"]', 'name', 'description', resolvedDescription);
    setMeta('meta[property="og:description"]', 'property', 'og:description', resolvedDescription);
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', resolvedDescription);
    setMeta('meta[property="og:title"]', 'property', 'og:title', title);
    setMeta('meta[property="og:type"]', 'property', 'og:type', ogType);
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', title);

    const safeCanonical = sanitizeHref(canonicalUrl);
    const resolvedCanonical = safeCanonical
      ? safeCanonical.startsWith('/')
        ? `${window.location.origin}${safeCanonical}`
        : safeCanonical
      : `${window.location.origin}${window.location.pathname}`;

    setMeta('meta[property="og:url"]', 'property', 'og:url', resolvedCanonical);

    const safeOgImage = sanitizeHref(ogImage);
    if (safeOgImage) {
      const resolvedOgImage = safeOgImage.startsWith('/')
        ? `${window.location.origin}${safeOgImage}`
        : safeOgImage;
      setMeta('meta[property="og:image"]', 'property', 'og:image', resolvedOgImage);
      setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', resolvedOgImage);
    } else {
      removeMeta('meta[property="og:image"]');
      removeMeta('meta[name="twitter:image"]');
    }

    if (noindex) {
      setMeta('meta[name="robots"]', 'name', 'robots', 'noindex, nofollow');
    } else {
      removeMeta('meta[name="robots"]');
    }

    let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = resolvedCanonical;

    document.getElementById('novara-ssr-structured-data')?.remove();
    const ldId = 'novara-structured-data';
    const existingLd = document.getElementById(ldId);
    if (existingLd) existingLd.remove();
    if (structuredData) {
      const script = document.createElement('script');
      script.id = ldId;
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify(structuredData);
      document.head.appendChild(script);
    }
  }, [title, description, canonicalUrl, ogImage, ogType, noindex, structuredData]);

  return null;
}
