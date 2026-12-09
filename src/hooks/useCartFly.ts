import { useCallback } from 'react';
import { triggerProductCartFly, type TriggerCartFlyOptions } from '../lib/cartFly.ts';

export function useCartFly() {
  const flyToCart = useCallback((options: TriggerCartFlyOptions = {}) => {
    return triggerProductCartFly(options);
  }, []);

  return { flyToCart };
}
