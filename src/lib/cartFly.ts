export const NAVBAR_CART_TARGET_SELECTOR = '[data-cart-target="navbar-cart-icon"]';
export const CART_FLY_ARRIVED_EVENT = 'novara:cart-fly-arrived';

export interface FlyRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CartFlyTransform {
  deltaX: number;
  deltaY: number;
  targetScale: number;
}

export function computeCartFlyTransform(
  sourceRect: FlyRect,
  targetRect: FlyRect
): CartFlyTransform {
  const sourceCenterX = sourceRect.left + sourceRect.width / 2;
  const sourceCenterY = sourceRect.top + sourceRect.height / 2;
  const targetCenterX = targetRect.left + targetRect.width / 2;
  const targetCenterY = targetRect.top + targetRect.height / 2;

  const maxSourceDim = Math.max(sourceRect.width, sourceRect.height, 1);
  const targetScale = Math.max(0.14, Math.min(0.28, 22 / maxSourceDim));

  return {
    deltaX: targetCenterX - sourceCenterX,
    deltaY: targetCenterY - sourceCenterY,
    targetScale,
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function findVisibleCartTargetElement(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = document.querySelectorAll<HTMLElement>(NAVBAR_CART_TARGET_SELECTOR);
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return el;
    }
  }
  return null;
}

function isUsableFlyImage(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  if (!img) return false;
  const src = img.currentSrc || img.src;
  if (!src) return false;
  const rect = img.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function resolveFlySourceImage(
  sourceElement?: HTMLElement | null,
  sourceImageSelector?: string
): HTMLImageElement | null {
  if (typeof document === 'undefined') return null;

  const isImageElement = (el: unknown): el is HTMLImageElement =>
    typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement;

  if (isImageElement(sourceElement) && isUsableFlyImage(sourceElement)) {
    return sourceElement;
  }

  if (sourceElement) {
    const directImg = sourceElement.querySelector<HTMLImageElement>('img');
    if (isUsableFlyImage(directImg)) return directImg;

    const container =
      sourceElement.closest<HTMLElement>('[data-product-fly-container]') ||
      sourceElement.closest<HTMLElement>('article');
    if (container) {
      const markedImg = container.querySelector<HTMLImageElement>(
        '[data-product-fly-image] img, img[data-product-fly-image]'
      );
      if (isUsableFlyImage(markedImg)) return markedImg;

      const firstCardImg = container.querySelector<HTMLImageElement>('img');
      if (isUsableFlyImage(firstCardImg)) return firstCardImg;
    }
  }

  if (sourceImageSelector) {
    const matched = document.querySelector<HTMLElement>(sourceImageSelector);
    if (isImageElement(matched) && isUsableFlyImage(matched)) {
      return matched;
    }
    const nestedImg = matched?.querySelector<HTMLImageElement>('img');
    if (isUsableFlyImage(nestedImg)) return nestedImg;
  }

  return null;
}

export function emitCartFlyArrived(): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CART_FLY_ARRIVED_EVENT));
}

export interface TriggerCartFlyOptions {
  sourceElement?: HTMLElement | null;
  sourceImageSelector?: string;
  imageUrl?: string;
  sourceRect?: FlyRect | null;
  durationMs?: number;
}

export function triggerProductCartFly(options: TriggerCartFlyOptions = {}): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  const targetEl = findVisibleCartTargetElement();
  if (!targetEl) {
    return false;
  }

  if (prefersReducedMotion()) {
    emitCartFlyArrived();
    return false;
  }

  const resolvedImg = resolveFlySourceImage(options.sourceElement, options.sourceImageSelector);
  const sourceRect: FlyRect | null =
    options.sourceRect || (resolvedImg ? resolvedImg.getBoundingClientRect() : null);
  const src = options.imageUrl || resolvedImg?.currentSrc || resolvedImg?.src || '';

  if (!sourceRect || sourceRect.width <= 0 || sourceRect.height <= 0 || !src) {
    emitCartFlyArrived();
    return false;
  }

  const targetRect = targetEl.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    return false;
  }

  const { deltaX, deltaY, targetScale } = computeCartFlyTransform(sourceRect, targetRect);
  const durationMs = Math.max(450, Math.min(750, options.durationMs ?? 560));

  const clone = document.createElement('img');
  clone.src = src;
  clone.alt = '';
  clone.setAttribute('aria-hidden', 'true');
  clone.referrerPolicy = 'no-referrer';

  Object.assign(clone.style, {
    position: 'fixed',
    left: `${sourceRect.left}px`,
    top: `${sourceRect.top}px`,
    width: `${sourceRect.width}px`,
    height: `${sourceRect.height}px`,
    margin: '0',
    padding: '4px',
    objectFit: 'contain',
    borderRadius: '14px',
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    boxShadow: '0 14px 32px rgba(15, 23, 42, 0.18)',
    pointerEvents: 'none',
    zIndex: '9999',
    willChange: 'transform, opacity',
    transformOrigin: 'center center',
  });

  document.body.appendChild(clone);

  let cleaned = false;
  let arrivalNotified = false;

  const notifyArrival = () => {
    if (arrivalNotified) return;
    arrivalNotified = true;
    emitCartFlyArrived();
  };

  const safetyTimer = window.setTimeout(() => {
    notifyArrival();
    cleanup();
  }, durationMs + 180);

  const arrivalTimer = window.setTimeout(() => {
    notifyArrival();
  }, Math.round(durationMs * 0.85));

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.clearTimeout(safetyTimer);
    window.clearTimeout(arrivalTimer);
    clone.remove();
  };

  if (typeof clone.animate === 'function') {
    const midScale = Math.max(0.35, targetScale * 1.45);
    const animation = clone.animate(
      [
        {
          transform: 'translate3d(0px, 0px, 0px) scale(1)',
          opacity: 0.96,
        },
        {
          transform: `translate3d(${deltaX * 0.72}px, ${deltaY * 0.72 - 18}px, 0px) scale(${midScale})`,
          opacity: 0.88,
          offset: 0.65,
        },
        {
          transform: `translate3d(${deltaX}px, ${deltaY}px, 0px) scale(${targetScale})`,
          opacity: 0.1,
        },
      ],
      {
        duration: durationMs,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );

    animation.onfinish = () => {
      notifyArrival();
      cleanup();
    };
    animation.oncancel = () => {
      cleanup();
    };
  } else {
    clone.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${durationMs}ms ease-out`;
    window.requestAnimationFrame(() => {
      clone.style.transform = `translate3d(${deltaX}px, ${deltaY}px, 0px) scale(${targetScale})`;
      clone.style.opacity = '0.1';
    });
  }

  return true;
}
