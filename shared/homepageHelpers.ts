export interface PublicReviewSource {
  _id: unknown;
  userName?: string;
  userAvatar?: string;
  userId?: unknown;
  rating: number;
  title?: string;
  comment: string;
  images?: Array<{ publicId?: string; url?: string; alt?: string }>;
  verifiedPurchase?: boolean;
  status?: string;
  productId?: unknown;
  createdAt?: Date | string;
}

export interface SafePublicReview {
  _id: string;
  userName: string;
  userAvatar?: string;
  rating: number;
  title?: string;
  comment: string;
  imageUrl?: string;
  verifiedPurchase: boolean;
  productId: { _id: string; name: string; slug: string; imageUrl?: string } | null;
  createdAt: string;
}

export function selectLatestApprovedReviews(
  reviews: PublicReviewSource[],
  limit = 4
): SafePublicReview[] {
  const safeLimit = Math.max(1, Math.min(12, Math.floor(limit)));
  const seenIds = new Set<string>();

  return reviews
    .filter((r) => {
      if (r.status !== 'approved') return false;
      const id = String(r._id || '').trim();
      if (!id || seenIds.has(id)) return false;

      if (r.productId && typeof r.productId === 'object') {
        const prod = r.productId as { name?: string; slug?: string; status?: string };
        if (!prod.name || !prod.slug) return false;
        if (typeof prod.status === 'string' && prod.status !== 'published') return false;
      }

      seenIds.add(id);
      return true;
    })
    .sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (timeB !== timeA) return timeB - timeA;
      return String(b._id || '').localeCompare(String(a._id || ''));
    })
    .slice(0, safeLimit)
    .map((r) => {
      const populatedUser =
        r.userId && typeof r.userId === 'object'
          ? (r.userId as { name?: string; avatarUrl?: string })
          : null;
      const populatedProduct =
        r.productId && typeof r.productId === 'object'
          ? (r.productId as {
              _id?: unknown;
              name?: string;
              slug?: string;
              imageUrl?: string;
              images?: Array<{ url?: string }>;
            })
          : null;
      const productImageUrl =
        populatedProduct?.imageUrl || populatedProduct?.images?.[0]?.url || undefined;
      const firstReviewPhoto =
        Array.isArray(r.images) && r.images[0]?.url ? String(r.images[0].url) : undefined;

      return {
        _id: String(r._id),
        userName: String(populatedUser?.name || r.userName || 'Verified Customer'),
        userAvatar: populatedUser?.avatarUrl || r.userAvatar || undefined,
        rating: Math.min(5, Math.max(1, Number(r.rating || 5))),
        title: r.title ? String(r.title) : undefined,
        comment: String(r.comment || ''),
        ...(firstReviewPhoto ? { imageUrl: firstReviewPhoto } : {}),
        verifiedPurchase: Boolean(r.verifiedPurchase),
        productId:
          populatedProduct && populatedProduct.name && populatedProduct.slug
            ? {
                _id: String(populatedProduct._id || ''),
                name: String(populatedProduct.name),
                slug: String(populatedProduct.slug),
                ...(productImageUrl ? { imageUrl: String(productImageUrl) } : {}),
              }
            : null,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date(0).toISOString(),
      };
    });
}

export interface HomepageSectionLike {
  id: string;
  label: string;
  enabled: boolean;
  order: number;
  title?: string;
  subtitle?: string;
  collectionType?: string;
  productLimit?: number;
  categorySlug?: string;
  ctaText?: string;
  ctaLink?: string;
}

export function sortHomepageSections<T extends HomepageSectionLike>(
  configured: T[] | undefined | null,
  defaults: T[]
): T[] {
  const source = configured && configured.length > 0 ? configured : defaults;
  return [...source].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function isActiveOnSaleProduct(
  product: {
    basePrice: number;
    salePrice?: number | null;
    flashSalePrice?: number | null;
    flashSaleStart?: Date | string | null;
    flashSaleEnd?: Date | string | null;
  },
  now: Date = new Date()
): boolean {
  const base = Number(product.basePrice || 0);
  if (base <= 0) return false;

  const hasValidSale =
    product.salePrice !== null &&
    product.salePrice !== undefined &&
    product.salePrice > 0 &&
    product.salePrice < base;

  const flashStart = product.flashSaleStart ? new Date(product.flashSaleStart) : null;
  const flashEnd = product.flashSaleEnd ? new Date(product.flashSaleEnd) : null;
  const hasValidFlash =
    product.flashSalePrice !== null &&
    product.flashSalePrice !== undefined &&
    product.flashSalePrice > 0 &&
    product.flashSalePrice < base &&
    (!flashStart || now >= flashStart) &&
    (!flashEnd || now <= flashEnd);

  return hasValidSale || hasValidFlash;
}

export function sortActivePromoPlacements<
  T extends {
    placementSlot: string;
    isEnabled: boolean;
    status: string;
    displayOrder?: number;
    startsAt?: Date | string | null;
    endsAt?: Date | string | null;
  },
>(promos: T[], slot: string, now: Date = new Date()): T[] {
  return promos
    .filter((p) => {
      if (p.placementSlot !== slot) return false;
      if (!p.isEnabled || p.status !== 'published') return false;
      if (p.startsAt && now < new Date(p.startsAt)) return false;
      if (p.endsAt && now > new Date(p.endsAt)) return false;
      return true;
    })
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}
