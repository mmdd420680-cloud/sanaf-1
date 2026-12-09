import mongoose from 'mongoose';
import { resolveEffectiveUnitPrice } from '../../../shared/pricing.ts';
import { escapeXml } from '../../../shared/security.ts';

export interface SitemapImageEntry {
  url: string;
  title?: string;
}

export interface SitemapUrlEntry {
  loc: string;
  lastmod?: string;
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: string;
  images?: SitemapImageEntry[];
}

export interface RouteSeoMetadata {
  statusCode: 200 | 404;
  title: string;
  description: string;
  canonicalUrl: string;
  ogType: 'website' | 'product' | 'article';
  ogImage?: string;
  noindex: boolean;
  structuredData?: Record<string, unknown> | null;
}

const DEFAULT_TITLE = 'NOVARA COMMERCE – Smart Shopping, Bigger Savings Across Bangladesh';
const DEFAULT_DESCRIPTION =
  'Shop authentic electronics, fashion, books, beauty, and home essentials across Bangladesh with Cash on Delivery, secure payments, and 7-day easy returns at NOVARA COMMERCE.';

const KNOWN_INDEXABLE_EXACT_ROUTES = new Set([
  '/',
  '/shop',
  '/deals',
  '/search',
  '/track-order',
  '/contact',
  '/blog',
  '/faq',
  '/about',
  '/policies/about',
  '/policies/return',
  '/policies/shipping',
  '/policies/privacy',
  '/policies/terms',
]);

const KNOWN_NOINDEX_EXACT_ROUTES = new Set([
  '/cart',
  '/checkout',
  '/wishlist',
  '/login',
  '/signin',
  '/register',
  '/signup',
  '/verify-email',
  '/reset-password',
  '/account',
  '/account/settings',
  '/account/orders',
  '/account/addresses',
  '/account/wishlist',
  '/account/reviews',
  '/account/coupons',
  '/admin',
  '/admin/products',
  '/admin/products/new',
  '/admin/taxonomy',
  '/admin/brands',
  '/admin/attributes',
  '/admin/inventory',
  '/admin/orders',
  '/admin/orders/pending',
  '/admin/orders/processing',
  '/admin/orders/shipped',
  '/admin/orders/delivered',
  '/admin/orders/cancelled',
  '/admin/orders/cancellations',
  '/admin/orders/returns',
  '/admin/orders/create',
  '/admin/customers',
  '/admin/customer-groups',
  '/admin/reviews',
  '/admin/qa',
  '/admin/marketing',
  '/admin/marketing/coupons',
  '/admin/marketing/rules',
  '/admin/marketing/offers',
  '/admin/marketing/campaigns',
  '/admin/marketing/ads',
  '/admin/marketing/popups',
  '/admin/cms',
  '/admin/cms/hero',
  '/admin/cms/homepage',
  '/admin/cms/cart-banners',
  '/admin/cms/checkout-banner',
  '/admin/cms/wishlist-slides',
  '/admin/cms/banners',
  '/admin/cms/banner-creator',
  '/admin/cms/slideshows',
  '/admin/cms/slideshows/homepage',
  '/admin/cms/slideshows/cart',
  '/admin/cms/slideshows/wishlist',
  '/admin/cms/slideshows/checkout',
  '/admin/cms/promotions',
  '/admin/cms/pages',
  '/admin/cms/faqs',
  '/admin/cms/blog',
  '/admin/cms/navigation',
  '/admin/cms/navigation/menus',
  '/admin/cms/navigation/slides',
  '/admin/cms/navigation/placements',
  '/admin/cms/footer',
  '/admin/reports/sales',
  '/admin/reports/revenue',
  '/admin/reports/products',
  '/admin/reports/customers',
  '/admin/reports/inventory',
  '/admin/settings',
  '/admin/settings/search',
  '/admin/website/header',
  '/admin/website/footer',
  '/admin/settings/shipping-tax',
  '/admin/settings/email',
  '/admin/settings/seo',
  '/admin/settings/security',
  '/admin/payments',
  '/admin/payments/methods',
  '/admin/staff',
  '/admin/roles',
  '/admin/tools/health',
  '/admin/tools/audit-logs',
  '/admin/support',
  '/admin/support/messages',
]);

const KNOWN_NOINDEX_DYNAMIC_PATTERNS = [
  /^\/account\/orders\/[^/]+$/,
  /^\/order-success\/[^/]+$/,
  /^\/checkout\/success\/[^/]+$/,
];

const KNOWN_INDEXABLE_DYNAMIC_PATTERNS = [
  /^\/brand\/[^/]+$/,
  /^\/product\/[^/]+$/,
  /^\/category\/[^/]+$/,
  /^\/blog\/[^/]+$/,
  /^\/page\/[^/]+$/,
];

function isKnownNoindexRoute(normalizedPath: string): boolean {
  if (KNOWN_NOINDEX_EXACT_ROUTES.has(normalizedPath)) return true;
  return KNOWN_NOINDEX_DYNAMIC_PATTERNS.some((pattern) => pattern.test(normalizedPath));
}

function isKnownStorefrontOrAdminRoute(normalizedPath: string): boolean {
  if (KNOWN_INDEXABLE_EXACT_ROUTES.has(normalizedPath) || isKnownNoindexRoute(normalizedPath)) {
    return true;
  }
  return KNOWN_INDEXABLE_DYNAMIC_PATTERNS.some((pattern) => pattern.test(normalizedPath));
}

function buildNotFoundSeoMetadata(canonicalUrl: string, entityLabel = 'Page'): RouteSeoMetadata {
  return {
    statusCode: 404,
    title: `${entityLabel} Not Found | NOVARA COMMERCE`,
    description: 'The requested page could not be found on NOVARA COMMERCE.',
    canonicalUrl,
    ogType: 'website',
    noindex: true,
    structuredData: null,
  };
}

const NOINDEX_PREFIXES = [
  '/admin',
  '/checkout',
  '/cart',
  '/account',
  '/login',
  '/signin',
  '/register',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/wishlist',
  '/auth/',
  '/order-success',
];

export function shouldNoindexRoute(pathname: string): boolean {
  const normalized = ((pathname || '/').split('?')[0] || '/').replace(/\/+$/, '').toLowerCase() || '/';
  if (
    NOINDEX_PREFIXES.some(
      (prefix) => normalized === prefix || normalized.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)
    )
  ) {
    return true;
  }
  return !isKnownStorefrontOrAdminRoute(normalized);
}

export function buildRobotsTxt(options: {
  customRobots?: string;
  sitemapEnabled?: boolean;
  appUrl: string;
}): string {
  const sitemapEnabled = options.sitemapEnabled !== false;
  const customRobots = (options.customRobots || '').trim();
  const base = options.appUrl.replace(/\/$/, '');

  if (customRobots) {
    const hasSitemapDirective = /^sitemap:/im.test(customRobots);
    return sitemapEnabled && !hasSitemapDirective
      ? `${customRobots}\nSitemap: ${base}/sitemap.xml`
      : customRobots;
  }

  const lines = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /checkout',
    'Disallow: /cart',
    'Disallow: /account',
    'Disallow: /login',
    'Disallow: /register',
    'Disallow: /signup',
    'Disallow: /order-success',
    'Disallow: /api',
  ];
  if (sitemapEnabled) {
    lines.push(`Sitemap: ${base}/sitemap.xml`);
  }
  return lines.join('\n');
}

export function buildSitemapXml(options: {
  baseUrl: string;
  entries: SitemapUrlEntry[];
  page?: number;
  pageSize?: number;
}): { xml: string; isIndex: boolean } {
  const base = options.baseUrl.replace(/\/$/, '');
  const pageSize = Math.max(1, Math.min(50000, options.pageSize ?? 5000));
  const totalPages = Math.max(1, Math.ceil(options.entries.length / pageSize));

  if (options.entries.length > pageSize && options.page === undefined) {
    const sitemaps = Array.from({ length: totalPages }, (_, idx) => {
      const loc = `${base}/sitemap.xml?page=${idx + 1}`;
      return `  <sitemap><loc>${escapeXml(loc)}</loc></sitemap>`;
    }).join('\n');
    return {
      isIndex: true,
      xml: `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemaps}\n</sitemapindex>`,
    };
  }

  const pageNum = Math.max(1, Math.min(totalPages, options.page ?? 1));
  const slice = options.entries.slice((pageNum - 1) * pageSize, pageNum * pageSize);

  const urlNodes = slice
    .map((entry) => {
      const parts: string[] = [`<loc>${escapeXml(entry.loc)}</loc>`];
      if (entry.lastmod) parts.push(`<lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
      if (entry.changefreq) parts.push(`<changefreq>${escapeXml(entry.changefreq)}</changefreq>`);
      if (entry.priority) parts.push(`<priority>${escapeXml(entry.priority)}</priority>`);
      if (entry.images && entry.images.length > 0) {
        for (const img of entry.images.slice(0, 5)) {
          const imgTitle = img.title ? `<image:title>${escapeXml(img.title)}</image:title>` : '';
          parts.push(`<image:image><image:loc>${escapeXml(img.url)}</image:loc>${imgTitle}</image:image>`);
        }
      }
      return `  <url>${parts.join('')}</url>`;
    })
    .join('\n');

  return {
    isIndex: false,
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urlNodes}\n</urlset>`,
  };
}

export function resolveAbsoluteAssetUrl(url: string | undefined | null, appUrl: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  const base = appUrl.replace(/\/$/, '');
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${base}${trimmed}`;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function serializeJsonLdSafe(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function injectRouteSeoIntoHtml(html: string, meta: RouteSeoMetadata): string {
  const safeTitle = escapeXml(meta.title || DEFAULT_TITLE);
  const safeCanonical = escapeXml(meta.canonicalUrl);
  const safeOgType = escapeXml(meta.ogType || 'website');

  let next = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);

  const upsertMetaTag = (
    input: string,
    attr: 'name' | 'property',
    key: string,
    content: string
  ): string => {
    const escaped = escapeXml(content);
    const regex = new RegExp(
      `<meta\\s+[^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*\\/?>`,
      'i'
    );
    const tag = `<meta ${attr}="${key}" content="${escaped}" />`;
    if (regex.test(input)) {
      return input.replace(regex, tag);
    }
    return input.replace(/<\/head>/i, `    ${tag}\n  </head>`);
  };

  next = upsertMetaTag(next, 'name', 'description', meta.description || DEFAULT_DESCRIPTION);
  next = upsertMetaTag(next, 'property', 'og:title', meta.title || DEFAULT_TITLE);
  next = upsertMetaTag(next, 'property', 'og:description', meta.description || DEFAULT_DESCRIPTION);
  next = upsertMetaTag(next, 'property', 'og:type', safeOgType);
  next = upsertMetaTag(next, 'property', 'og:url', meta.canonicalUrl);
  next = upsertMetaTag(next, 'name', 'twitter:title', meta.title || DEFAULT_TITLE);
  next = upsertMetaTag(next, 'name', 'twitter:description', meta.description || DEFAULT_DESCRIPTION);
  if (meta.ogImage) {
    next = upsertMetaTag(next, 'property', 'og:image', meta.ogImage);
    next = upsertMetaTag(next, 'name', 'twitter:image', meta.ogImage);
  }

  // Canonical link
  const canonicalTag = `<link rel="canonical" href="${safeCanonical}" />`;
  if (/<link\s+[^>]*rel=["']canonical["'][^>]*\/?>/i.test(next)) {
    next = next.replace(/<link\s+[^>]*rel=["']canonical["'][^>]*\/?>/i, canonicalTag);
  } else {
    next = next.replace(/<\/head>/i, `    ${canonicalTag}\n  </head>`);
  }

  // Robots meta tag
  const robotsRegex = /<meta\s+[^>]*name=["']robots["'][^>]*\/?>/i;
  if (meta.noindex) {
    next = upsertMetaTag(next, 'name', 'robots', 'noindex, nofollow');
  } else if (robotsRegex.test(next)) {
    next = next.replace(robotsRegex, '');
  }

  // JSON-LD Structured Data
  const ldRegex = /<script\s+id=["']novara-ssr-structured-data["'][^>]*>[\s\S]*?<\/script>/i;
  if (ldRegex.test(next)) {
    next = next.replace(ldRegex, '');
  }
  if (meta.structuredData) {
    const script = `<script id="novara-ssr-structured-data" type="application/ld+json">${serializeJsonLdSafe(
      meta.structuredData
    )}</script>`;
    next = next.replace(/<\/head>/i, `    ${script}\n  </head>`);
  }

  return next;
}

export async function resolveRouteSeoMetadata(
  pathname: string,
  appUrl: string,
  loaders?: {
    findProductBySlug?: (slug: string) => Promise<Record<string, unknown> | null>;
    findCategoryBySlug?: (slug: string) => Promise<Record<string, unknown> | null>;
    findBlogBySlug?: (slug: string) => Promise<Record<string, unknown> | null>;
    findPageBySlug?: (slug: string) => Promise<Record<string, unknown> | null>;
  }
): Promise<RouteSeoMetadata> {
  const base = appUrl.replace(/\/$/, '');
  const cleanPath = (pathname || '/').split('?')[0] || '/';
  const normalizedPath = cleanPath === '/' ? '/' : cleanPath.replace(/\/+$/, '');
  const canonicalUrl = `${base}${normalizedPath}`;

  if (!isKnownStorefrontOrAdminRoute(normalizedPath)) {
    return buildNotFoundSeoMetadata(canonicalUrl, 'Page');
  }

  const noindex = shouldNoindexRoute(normalizedPath);

  const fallback: RouteSeoMetadata = {
    statusCode: 200,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    canonicalUrl,
    ogType: 'website',
    noindex,
    structuredData:
      normalizedPath === '/'
        ? {
            '@context': 'https://schema.org',
            '@graph': [
              {
                '@type': 'Organization',
                name: 'NOVARA COMMERCE',
                url: base,
              },
              {
                '@type': 'WebSite',
                name: 'NOVARA COMMERCE',
                url: base,
                potentialAction: {
                  '@type': 'SearchAction',
                  target: `${base}/shop?q={search_term_string}`,
                  'query-input': 'required name=search_term_string',
                },
              },
            ],
          }
        : null,
  };

  if (noindex) {
    if (normalizedPath.startsWith('/admin')) {
      fallback.title = 'Admin Workspace | NOVARA COMMERCE';
    } else if (normalizedPath.startsWith('/checkout')) {
      fallback.title = 'Secure Checkout | NOVARA COMMERCE';
    } else if (normalizedPath.startsWith('/cart')) {
      fallback.title = 'Shopping Cart | NOVARA COMMERCE';
    } else if (normalizedPath.startsWith('/account')) {
      fallback.title = 'My Account | NOVARA COMMERCE';
    } else if (normalizedPath === '/wishlist') {
      fallback.title = 'My Wishlist | NOVARA COMMERCE';
    } else if (
      normalizedPath.startsWith('/login') ||
      normalizedPath.startsWith('/signin') ||
      normalizedPath.startsWith('/register') ||
      normalizedPath.startsWith('/signup')
    ) {
      fallback.title = 'Sign In | NOVARA COMMERCE';
    }
    return fallback;
  }

  const staticTitles: Record<string, { title: string; description: string }> = {
    '/shop': {
      title: 'Shop All Products | NOVARA COMMERCE',
      description: 'Browse verified electronics, fashion, lifestyle, and home essentials across Bangladesh.',
    },
    '/deals': {
      title: 'Flash Deals & Special Offers | NOVARA COMMERCE',
      description: 'Limited-time price drops and special deals delivered nationwide across Bangladesh.',
    },
    '/search': {
      title: 'Search Products | NOVARA COMMERCE',
      description: 'Search authentic products and categories on NOVARA COMMERCE Bangladesh.',
    },
    '/blog': {
      title: 'Journal & Buying Guides | NOVARA COMMERCE',
      description: 'Product buying guides, tech news, and shopping tips from NOVARA COMMERCE.',
    },
    '/faq': {
      title: 'Frequently Asked Questions | NOVARA COMMERCE',
      description: 'Answers about delivery across Bangladesh, Cash on Delivery, SSLCommerz payments, and returns.',
    },
    '/contact': {
      title: 'Contact Support | NOVARA COMMERCE',
      description: 'Get in touch with NOVARA COMMERCE customer support for order and product help.',
    },
    '/track-order': {
      title: 'Track Your Order | NOVARA COMMERCE',
      description: 'Check live delivery status for your NOVARA COMMERCE order using your order number and phone.',
    },
    '/about': {
      title: 'About NOVARA COMMERCE | Bangladesh Retail',
      description: 'Learn about NOVARA COMMERCE, nationwide Cash on Delivery, and verified warranty coverage.',
    },
    '/policies/about': {
      title: 'About NOVARA COMMERCE | Bangladesh Retail',
      description: 'Learn about NOVARA COMMERCE, nationwide Cash on Delivery, and verified warranty coverage.',
    },
    '/policies/return': {
      title: '7-Day Easy Return Policy | NOVARA COMMERCE',
      description: 'Read our straightforward 7-day return and replacement policy across Bangladesh.',
    },
    '/policies/shipping': {
      title: 'Shipping & Delivery Policy | NOVARA COMMERCE',
      description: 'Nationwide standard and express delivery timelines and shipping charges across Bangladesh.',
    },
    '/policies/privacy': {
      title: 'Privacy Policy | NOVARA COMMERCE',
      description: 'How NOVARA COMMERCE collects, protects, and handles customer information.',
    },
    '/policies/terms': {
      title: 'Terms & Conditions | NOVARA COMMERCE',
      description: 'Terms and conditions governing orders, payments, delivery, and returns at NOVARA COMMERCE.',
    },
  };

  if (staticTitles[normalizedPath]) {
    return {
      ...fallback,
      title: staticTitles[normalizedPath].title,
      description: staticTitles[normalizedPath].description,
    };
  }

  const dbConnected = Boolean(loaders) || mongoose.connection.readyState === 1;
  if (!dbConnected) {
    return fallback;
  }

  const productMatch = normalizedPath.match(/^\/product\/([^/]+)$/);
  if (productMatch && loaders?.findProductBySlug) {
    const slug = decodeURIComponent(productMatch[1]);
    const product = await loaders.findProductBySlug(slug);
    if (!product) {
      return buildNotFoundSeoMetadata(canonicalUrl, 'Product');
    }
    const seo = (product.seo || {}) as { metaTitle?: string; metaDescription?: string };
    const name = String(product.name || 'Product');
    const rawTitle = (product.seoTitle as string | undefined) || seo.metaTitle;
    const rawDesc = (product.seoDescription as string | undefined) || seo.metaDescription;
    const shortDesc = String(
      rawDesc?.trim() || product.shortDescription || product.description || DEFAULT_DESCRIPTION
    ).slice(0, 160);
    const images = Array.isArray(product.images) ? product.images : [];
    const firstImg = images[0] as { url?: string } | undefined;
    const ogImgObj = product.ogImage as { url?: string } | undefined;
    const ogImage = resolveAbsoluteAssetUrl(
      ogImgObj?.url || firstImg?.url || (product.imageUrl as string | undefined),
      base
    );
    const galleryUrls = images
      .map((img) => resolveAbsoluteAssetUrl((img as { url?: string } | undefined)?.url, base))
      .filter((u): u is string => Boolean(u));
    if (ogImage && !galleryUrls.includes(ogImage)) {
      galleryUrls.unshift(ogImage);
    }

    const pricing = resolveEffectiveUnitPrice({
      basePrice: Number(product.basePrice || 0),
      salePrice: product.salePrice !== undefined && product.salePrice !== null ? Number(product.salePrice) : null,
      flashSalePrice:
        product.flashSalePrice !== undefined && product.flashSalePrice !== null
          ? Number(product.flashSalePrice)
          : null,
      flashSaleStart: product.flashSaleStart as Date | string | null | undefined,
      flashSaleEnd: product.flashSaleEnd as Date | string | null | undefined,
    });

    const variants = Array.isArray(product.variants)
      ? (product.variants as Array<{ isActive?: boolean; stockOnHand?: number; reservedStock?: number }>)
      : [];
    const activeVariants = variants.filter((v) => v && v.isActive !== false);
    const computedStock =
      product.totalAvailableStock !== undefined && product.totalAvailableStock !== null
        ? Number(product.totalAvailableStock)
        : activeVariants.length > 0
        ? activeVariants.reduce(
            (sum, v) => sum + Math.max(0, Number(v.stockOnHand || 0) - Number(v.reservedStock || 0)),
            0
          )
        : Math.max(0, Number(product.stockOnHand || 0) - Number(product.reservedStock || 0));
    const available = Boolean(product.allowBackorders) || computedStock > 0;

    const resolvedCanonical =
      resolveAbsoluteAssetUrl(product.canonicalUrl as string | undefined, base) || canonicalUrl;
    const brandObj = product.brandId as { name?: string } | string | null | undefined;
    const brandName = typeof brandObj === 'object' && brandObj ? brandObj.name : undefined;
    const ratingCount = Number(product.ratingCount || 0);
    const ratingAverage = Number(product.ratingAverage || 0);

    const productLd: Record<string, unknown> = {
      '@type': 'Product',
      name,
      description: shortDesc,
      image: galleryUrls.length > 0 ? galleryUrls : undefined,
      sku: product.sku ? String(product.sku) : undefined,
      offers: {
        '@type': 'Offer',
        url: resolvedCanonical,
        priceCurrency: 'BDT',
        price: Number.isFinite(pricing.unitPrice) ? pricing.unitPrice : 0,
        availability:
          computedStock > 0
            ? 'https://schema.org/InStock'
            : product.allowBackorders
            ? 'https://schema.org/PreOrder'
            : 'https://schema.org/OutOfStock',
      },
    };
    if (brandName) {
      productLd.brand = { '@type': 'Brand', name: brandName };
    }
    if (ratingCount > 0 && ratingAverage > 0) {
      productLd.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: ratingAverage,
        reviewCount: ratingCount,
      };
    }
    if (!available && !product.allowBackorders) {
      (productLd.offers as Record<string, unknown>).availability = 'https://schema.org/OutOfStock';
    }

    return {
      statusCode: 200,
      title: rawTitle?.trim() || `${name} | NOVARA COMMERCE`,
      description: shortDesc,
      canonicalUrl: resolvedCanonical,
      ogType: 'product',
      ogImage,
      noindex: false,
      structuredData: {
        '@context': 'https://schema.org',
        '@graph': [
          productLd,
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: base },
              { '@type': 'ListItem', position: 2, name: 'Shop', item: `${base}/shop` },
              { '@type': 'ListItem', position: 3, name, item: resolvedCanonical },
            ],
          },
        ],
      },
    };
  }

  const categoryMatch = normalizedPath.match(/^\/category\/([^/]+)$/);
  if (categoryMatch && loaders?.findCategoryBySlug) {
    const slug = decodeURIComponent(categoryMatch[1]);
    const category = await loaders.findCategoryBySlug(slug);
    if (!category) {
      return buildNotFoundSeoMetadata(canonicalUrl, 'Category');
    }
    const seo = (category.seo || {}) as { metaTitle?: string; metaDescription?: string };
    const name = String(category.name || 'Category');
    const rawTitle = (category.seoTitle as string | undefined) || seo.metaTitle;
    const rawDesc = (category.seoDescription as string | undefined) || seo.metaDescription;
    const imgObj = category.image as { url?: string } | undefined;
    return {
      statusCode: 200,
      title: rawTitle?.trim() || `${name} | Shop Online | NOVARA COMMERCE`,
      description:
        rawDesc?.trim() ||
        String(category.description || `Explore ${name} products at NOVARA COMMERCE Bangladesh.`).slice(0, 160),
      canonicalUrl,
      ogType: 'website',
      ogImage: resolveAbsoluteAssetUrl(imgObj?.url, base),
      noindex: false,
      structuredData: {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: base },
          { '@type': 'ListItem', position: 2, name, item: canonicalUrl },
        ],
      },
    };
  }

  const blogMatch = normalizedPath.match(/^\/blog\/([^/]+)$/);
  if (blogMatch && loaders?.findBlogBySlug) {
    const slug = decodeURIComponent(blogMatch[1]);
    const post = await loaders.findBlogBySlug(slug);
    if (!post) {
      return buildNotFoundSeoMetadata(canonicalUrl, 'Article');
    }
    const seo = (post.seo || {}) as { metaTitle?: string; metaDescription?: string };
    const title = String(post.title || 'Article');
    const rawTitle = (post.seoTitle as string | undefined) || seo.metaTitle;
    const rawDesc = (post.seoDescription as string | undefined) || seo.metaDescription;
    const excerpt = String(rawDesc?.trim() || post.excerpt || DEFAULT_DESCRIPTION).slice(0, 160);
    const ogImage = resolveAbsoluteAssetUrl(
      (post.featuredImageUrl as string | undefined) || (post.coverImageUrl as string | undefined),
      base
    );
    const authorName = post.authorName ? String(post.authorName) : undefined;
    const datePublished = post.publishedAt
      ? new Date(String(post.publishedAt)).toISOString()
      : undefined;
    const dateModified = post.updatedAt
      ? new Date(String(post.updatedAt)).toISOString()
      : datePublished;
    return {
      statusCode: 200,
      title: rawTitle?.trim() || `${title} | NOVARA COMMERCE Journal`,
      description: excerpt,
      canonicalUrl,
      ogType: 'article',
      ogImage,
      noindex: false,
      structuredData: {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: title,
        description: excerpt,
        image: ogImage ? [ogImage] : undefined,
        author: authorName ? { '@type': 'Person', name: authorName } : undefined,
        datePublished,
        dateModified,
        mainEntityOfPage: canonicalUrl,
      },
    };
  }

  const pageMatch = normalizedPath.match(/^\/page\/([^/]+)$/);
  if (pageMatch && loaders?.findPageBySlug) {
    const slug = decodeURIComponent(pageMatch[1]);
    const page = await loaders.findPageBySlug(slug);
    if (!page) {
      return buildNotFoundSeoMetadata(canonicalUrl, 'Page');
    }
    const rawTitle = (page.seoTitle as string | undefined) || (page.metaTitle as string | undefined);
    const rawDesc =
      (page.seoDescription as string | undefined) || (page.metaDescription as string | undefined);
    return {
      statusCode: 200,
      title: rawTitle?.trim() || `${String(page.title || 'Information')} | NOVARA COMMERCE`,
      description: String(rawDesc?.trim() || DEFAULT_DESCRIPTION).slice(0, 160),
      canonicalUrl,
      ogType: 'website',
      noindex: false,
      structuredData: null,
    };
  }

  return fallback;
}
