// Types of the public surface. Amounts are whole numbers in the smallest unit of the currency (TWD: 3400 = NT$3,400), never divide them by 100.
export type Unsubscribe = () => void;
export interface Sku { id: number; sku_code: string; options: Record<string, string | number | boolean>; price_amount: number; currency: string; stock_qty: number; is_active: boolean }
export interface Category { id: number; slug: string; name: string; parent_id?: number | null; position?: number; children?: Category[] }
export interface Product { id: number; slug: string; title: string; subtitle?: string; description?: string; images: { id?: number; alt?: string; urls: { thumb: string; large: string } }[]; categories: Category[]; skus: Sku[]; [more: string]: unknown }
export interface ShippingMethod { id: number; name: string; flat_rate: number; [more: string]: unknown }
export interface CartLine { key: string; skuId: number; productId: number; slug: string; name: string; img: string | null; variant: string; options?: Record<string, string>; unitPrice: number; qty: number; msg: string; max: number | null }
export type PaymentStep = { kind: 'form'; form: { method: string; action: string; fields: Record<string, string> } } | { kind: 'url'; url: string };
export type PaymentResult = PaymentStep | { kind: 'failed'; status?: number; code?: string; reason?: string };
/** An order as the platform gives it: see Order in openapi.yaml. */
export interface Order { id: number; status: number; payment_status: number; subtotal_amount: number; shipping_fee: number; total_amount: number; can_cancel?: boolean; [more: string]: unknown }
export type Ok<T> = ({ ok: true } & T) | { ok: false; reason: string; error?: string };
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface SiteOptions {
  /** Address of the platform API, https. */
  apiBase: string;
  /** pk_...: says which site this is. Not a secret, gives no rights. */
  publishableKey: string;
  /** Needed where there is no web page (apps): open the payment page yourself, a form goes into a web view as a POST. */
  onPayment?: (step: PaymentStep) => void;
  /** true on a page that takes the links out of e-mails (#/verify-email/<token>, ?content_preview=). */
  handleLinks?: boolean;
  featuredCategory?: string; imageOrigin?: string; promoCodes?: boolean;
  storage?: StorageLike; sessionStorage?: StorageLike; fetch?: typeof fetch;
}
export interface AsyncStorageLike { getAllKeys(): Promise<readonly string[]>; getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<unknown>; removeItem(k: string): Promise<unknown> }
export interface MemberStatus { signedIn: boolean; email: string; needsVerification?: boolean }

export interface Cart {
  lines(): CartLine[]; count(): number; subtotal(): number; isEmpty(): boolean;
  add(product: Product, sku: Sku, label: string, qty: number, message?: string, image?: string | null): { ok: true } | { ok: false; reason: 'sold_out' | 'stock_limit' | 'no_sku' };
  inc(key: string): void; dec(key: string): void; remove(key: string): void; clear(): void;
  setNote(key: string, text: string): { ok: true; key: string } | { ok: false; reason: 'not_found' | 'stock_limit' };
  /** Call it with the goods of loadCatalog(): drops what is gone, takes over today's prices, and says what it changed. */
  reconcile(products: Product[]): { removed: number; soldOut: number; changes: { key: string; name: string; variant: string; removed: '' | 'gone' | 'sold_out'; qty: { from: number; to: number } | null; price: { from: number; to: number } | null }[] };
  addFromOrder(order: Order, products: Product[]): { added: number; skipped: { title: string; label: string; reason: string }[]; priceChanged: { title: string; from: number; to: number }[] };
  /** After every change, made here or in another tab. */
  onChange(fn: () => void): Unsubscribe;
}
export type PlaceOrderResult =
  | { kind: 'created'; order: { id: number; subtotal: number; shipFee: number; total: number; [more: string]: unknown }; token: string }
  | { kind: 'error'; status: number; code: string; message: string; details: { pointer: string; message: string }[]; unknown: boolean; open: boolean; madeElsewhere: boolean };
export interface Checkout {
  /** Ask for the key when the order form opens and again before sending: the same key makes the same order only once. */
  attempt(key?: string): { key: string; busy: boolean; maybe: boolean };
  newKey(): string; onMadeElsewhere(fn: () => void): Unsubscribe; promoEnabled(): boolean;
  placeOrder(o: { key: string; form: { name: string; email: string; phone: string; addr: string; date?: string }; shipId?: number | null; promoCode?: string }): Promise<PlaceOrderResult>;
  startPayment(token: string): Promise<PaymentResult>; redirectToPayment(step: PaymentResult): void;
  getOrderToken(): string; loadOrderStatus(): Promise<Ok<{ order: Order; token: string }>>;
  cancelOrder(o?: { reasonCode?: string; reason?: string }): Promise<any>;
  /** Opens a dialog of the page; only in a browser. */
  confirmCancel(id: number | string, o?: { guest?: boolean }): Promise<any>;
}
export interface Member {
  ready(): Promise<MemberStatus>; status(): MemberStatus; onChange(fn: (s: MemberStatus) => void): Unsubscribe;
  register(o: { email: string; password: string; remember?: boolean }): Promise<Ok<{}>>;
  login(o: { email: string; password: string; remember?: boolean }): Promise<Ok<{}>>;
  logout(): Promise<{ ok: true }>;
  requestPasswordReset(email: string): Promise<Ok<{}>>; completePasswordReset(o: { token: string; password: string }): Promise<Ok<{ signedIn: boolean }>>;
  confirmEmail(o?: { peek?: boolean; password?: string }): Promise<Ok<{}>>; resendVerification(email?: string): Promise<Ok<{}>>;
  loadProfile(o?: { again?: boolean }): Promise<Ok<{ profile: any }>>; loadPointHistory(o?: { page?: number }): Promise<Ok<any>>;
  listOrders(o?: { page?: number }): Promise<Ok<{ orders: Order[]; page: number; pageSize: number; total: number }>>;
  loadOrder(id: number | string): Promise<Ok<{ order: Order }>>; loadOrderShipments(id: number | string): Promise<Ok<{ shipments: any[] }>>;
  cancelOrder(id: number | string, o?: { reasonCode?: string; reason?: string }): Promise<any>; startPayment(id: number | string): Promise<PaymentResult>;
  listAddresses(): Promise<Ok<{ addresses: any[] }>>; saveAddress(a: Record<string, unknown>): Promise<any>; deleteAddress(id: number | string): Promise<any>;
}
export interface Site {
  readonly version: string;
  loadCatalog(): Promise<{ ok: true; products: Product[]; shippingMethods: ShippingMethod[]; categories: Category[]; featuredSlugs: string[] } | { ok: false; error: string }>;
  searchProducts(o: { q?: string; category?: string; sort?: 'default' | 'newest' | 'price_asc' | 'price_desc'; inStock?: boolean; minPrice?: number; maxPrice?: number; options?: Record<string, string>; page?: number; pageSize?: number }): Promise<Ok<{ products: Product[]; total: number; page: number; pageSize: number }>>;
  money(amount: number): string; isSkuSellable(sku: Sku): boolean; describeApiError(r: { status: number }): string;
  readonly cart: Cart; readonly checkout: Checkout; readonly member: Member;
  readonly variants: { axes(p: Product): any[]; resolve(p: Product, selection: Record<string, string>): any; defaultSelection(p: Product): any; label(options: Record<string, unknown>): string; priceRange(p: Product): any };
  /** Appointments; every answer is { ok: true, ... } or { ok: false, reason }. See the head of public/commerce/booking.js. */
  readonly booking: Record<string, (...a: any[]) => any>;
  /** The texts the owner writes in the admin. richText() needs a web page. */
  readonly content: Record<string, (...a: any[]) => any>;
  /** Takes the listeners off the page. */
  destroy(): void;
}
export declare function createSite(o: SiteOptions): Site;
export declare function createSiteAsync(o: Omit<SiteOptions, 'storage'> & { asyncStorage: AsyncStorageLike }): Promise<Site & { flushed(): Promise<void> }>;
