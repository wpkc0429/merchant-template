import type { CartLine, Category, MemberStatus, Product, ShippingMethod, Site } from '../index';
export declare function makeHooks(React: { useSyncExternalStore: any; useEffect: any }, site: Site): {
  useCart(): { lines: CartLine[]; count: number; subtotal: number; isEmpty: boolean };
  useMember(): MemberStatus;
  useCatalog(): { status: 'loading' | 'ready' | 'error'; products: Product[]; categories: Category[]; shippingMethods: ShippingMethod[]; featuredSlugs: string[]; error: string; reload(): Promise<unknown> };
};
