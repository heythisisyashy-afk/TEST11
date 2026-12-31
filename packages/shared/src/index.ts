/**
 * RestroOS shared domain types and pure helpers.
 * All money values crossing the API are integer minor units (paise/cents).
 */

export const ROLES = {
  SUPER_ADMIN: 'super_admin',
  OWNER: 'owner',
  MANAGER: 'manager',
  CASHIER: 'cashier',
  WAITER: 'waiter',
  CHEF: 'chef',
  INVENTORY: 'inventory',
  CUSTOMER: 'customer',
} as const;
export type Role = (typeof ROLES)[keyof typeof ROLES];

export const PERMISSIONS = {
  PLATFORM_ADMIN: 'platform.admin',
  RESTAURANT_CREATE: 'restaurant.create',
  RESTAURANT_MANAGE: 'restaurant.manage',
  BRANCH_MANAGE: 'branch.manage',
  MENU_MANAGE: 'menu.manage',
  TABLE_MANAGE: 'table.manage',
  ORDER_CREATE: 'order.create',
  ORDER_VIEW: 'order.view',
  ORDER_MODIFY: 'order.modify',
  POS_ACCESS: 'pos.access',
  PRICE_OVERRIDE: 'price.override',
  DISCOUNT_APPLY: 'discount.apply',
  PAYMENT_PROCESS: 'payment.process',
  REFUND_APPROVE: 'refund.approve',
  BILL_GENERATE: 'bill.generate',
  BILLING_VIEW: 'billing.view',
  KDS_ACCESS: 'kds.access',
  KDS_MODIFY: 'kds.modify',
  KITCHEN_STATION_MANAGE: 'kitchen.station.manage',
  WAITER_ACCESS: 'waiter.access',
  INVENTORY_MANAGE: 'inventory.manage',
  CRM_MANAGE: 'crm.manage',
  REPORT_VIEW: 'report.view',
  AI_CONFIGURE: 'ai.configure',
  SETTINGS_MANAGE: 'settings.manage',
  NOTIFICATION_MANAGE: 'notification.manage',
  GEO_MANAGE: 'geo.manage',
  STAFF_MANAGE: 'staff.manage',
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  super_admin: [PERMISSIONS.PLATFORM_ADMIN],
  owner: Object.values(PERMISSIONS).filter((p) => p !== PERMISSIONS.PLATFORM_ADMIN),
  manager: [
    PERMISSIONS.RESTAURANT_MANAGE, PERMISSIONS.BRANCH_MANAGE, PERMISSIONS.MENU_MANAGE,
    PERMISSIONS.TABLE_MANAGE, PERMISSIONS.ORDER_CREATE, PERMISSIONS.ORDER_VIEW,
    PERMISSIONS.ORDER_MODIFY, PERMISSIONS.POS_ACCESS, PERMISSIONS.PRICE_OVERRIDE,
    PERMISSIONS.DISCOUNT_APPLY, PERMISSIONS.PAYMENT_PROCESS, PERMISSIONS.REFUND_APPROVE,
    PERMISSIONS.BILL_GENERATE, PERMISSIONS.KDS_ACCESS, PERMISSIONS.KDS_MODIFY,
    PERMISSIONS.KITCHEN_STATION_MANAGE, PERMISSIONS.WAITER_ACCESS, PERMISSIONS.INVENTORY_MANAGE,
    PERMISSIONS.CRM_MANAGE, PERMISSIONS.REPORT_VIEW, PERMISSIONS.AI_CONFIGURE,
    PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.NOTIFICATION_MANAGE, PERMISSIONS.GEO_MANAGE,
    PERMISSIONS.STAFF_MANAGE, PERMISSIONS.BILLING_VIEW,
  ],
  cashier: [
    PERMISSIONS.ORDER_CREATE, PERMISSIONS.ORDER_VIEW, PERMISSIONS.POS_ACCESS,
    PERMISSIONS.DISCOUNT_APPLY, PERMISSIONS.PAYMENT_PROCESS, PERMISSIONS.BILL_GENERATE,
    PERMISSIONS.TABLE_MANAGE,
  ],
  waiter: [PERMISSIONS.ORDER_CREATE, PERMISSIONS.ORDER_VIEW, PERMISSIONS.TABLE_MANAGE, PERMISSIONS.WAITER_ACCESS],
  chef: [PERMISSIONS.ORDER_VIEW, PERMISSIONS.KDS_ACCESS, PERMISSIONS.KDS_MODIFY],
  inventory: [PERMISSIONS.INVENTORY_MANAGE, PERMISSIONS.ORDER_VIEW, PERMISSIONS.REPORT_VIEW],
  customer: [],
};

export type ServiceType = 'dine_in' | 'takeaway' | 'delivery';
export type OrderSource = 'qr' | 'pos' | 'kiosk' | 'waiter' | 'online';
export type OrderStatus = 'new' | 'accepted' | 'preparing' | 'ready' | 'served' | 'completed' | 'cancelled';
export const ORDER_STATUSES: OrderStatus[] = ['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
export type DishStatus = 'new' | 'preparing' | 'ready' | 'served' | 'cancelled';
export type PaymentStatus = 'pending' | 'authorized' | 'paid' | 'partial' | 'refunded' | 'failed';
export type PaymentMethod = 'cash' | 'upi' | 'card' | 'online' | 'store_credit' | 'other';
export type DietaryTag = 'veg' | 'nonveg' | 'vegan' | 'jain' | 'gluten_free' | 'no_onion' | 'no_garlic' | 'no_dairy' | 'less_spicy' | 'spicy';
export type NotificationChannel = 'in_app' | 'whatsapp' | 'email' | 'browser' | 'sms';

export interface MoneyBreakdown {
  subtotal: number;
  discount: number;
  taxable: number;
  tax: number;
  serviceCharge: number;
  rounding: number;
  total: number;
}

export interface AuthUser {
  id: string;
  email: string | null;
  phone: string | null;
  name: string;
  roles: Role[];
  permissions: Permission[];
  restaurantId: string | null;
  branchIds: string[];
  isPlatform: boolean;
}

export interface QrSession {
  restaurantId: string;
  branchId: string;
  tableId: string;
  tableCode: string;
  sessionId: string;
  guestId: string;
}

export interface MenuItemOptionChoice {
  id: string;
  name: string;
  priceDelta: number;
  available: boolean;
  dietary?: DietaryTag[];
}

export interface MenuItemOptionGroup {
  id: string;
  name: string;
  required: boolean;
  min: number;
  max: number;
  type: 'single' | 'multiple';
  choices: MenuItemOptionChoice[];
}

export interface MenuItemView {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  price: number;
  available: boolean;
  dietary: DietaryTag[];
  allergens: string[];
  prepMinutes: number;
  spiciness: number;
  badges: string[];
  optionGroups: MenuItemOptionGroup[];
  variants: { id: string; name: string; priceDelta: number; available: boolean }[];
  translations: Record<string, { name: string; description?: string }>;
}

export interface CartLine {
  clientId: string;
  menuItemId: string;
  variantId: string | null;
  quantity: number;
  optionChoiceIds: string[];
  instructions: string | null;
  unitPrice: number;
  lineTotal: number;
  dietary: DietaryTag[];
}

export interface Recommendation {
  type: 'complementary' | 'combo' | 'popular' | 'personalized' | 'time_based';
  title: string;
  reason: string;
  items: { menuItemId: string; name: string; price: number; imageUrl: string | null }[];
  comboPrice?: number;
  savings?: number;
  confidence: number;
}

export interface OrderLineInput {
  menuItemId: string;
  variantId?: string | null;
  quantity: number;
  optionChoiceIds?: string[];
  instructions?: string | null;
  guestId?: string | null;
}

export interface CreateOrderInput {
  serviceType: ServiceType;
  tableId?: string | null;
  lines: OrderLineInput[];
  couponCode?: string | null;
  discountAmount?: number;
  customerId?: string | null;
  customerPhone?: string | null;
  customerName?: string | null;
  paymentMethod?: PaymentMethod;
  payAtCounter?: boolean;
  notes?: string | null;
  idempotencyKey: string;
}

export interface OrderView {
  id: string;
  publicId: string;
  orderNo: string;
  restaurantId: string;
  branchId: string;
  tableId: string | null;
  tableCode: string | null;
  serviceType: ServiceType;
  source: OrderSource;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  guestId: string | null;
  customerId: string | null;
  customerName: string | null;
  totals: MoneyBreakdown;
  lines: {
    id: string;
    menuItemId: string;
    name: string;
    variantName: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    instructions: string | null;
    dietary: DietaryTag[];
    status: DishStatus;
    stationId: string | null;
    prepMinutes: number;
    options?: { name: string; priceDelta: number }[];
  }[];
  createdAt: string;
  acceptedAt: string | null;
  readyAt: string | null;
  completedAt: string | null;
  estimateMinutes: number;
}

export interface RealtimeEvent {
  channel: string;
  event: string;
  payload: unknown;
  at: string;
}

/** Convert major currency units to integer minor units without float drift. */
export function toMinor(amount: number | string): number {
  const n = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(n)) throw new Error('Invalid money amount');
  return Math.round((n + Number.EPSILON) * 100);
}

export function fromMinor(amount: number): number {
  return (amount || 0) / 100;
}

export function formatMoney(minor: number, currency = 'INR', locale = 'en-IN'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(fromMinor(minor));
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

export function initials(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
}

export function isValidPhone(phone: string): boolean {
  return /^[+]?[0-9]{10,15}$/.test(phone.replace(/[\s-]/g, ''));
}

export const DEFAULT_CURRENCY = 'INR';
export const SUPPORTED_LOCALES = ['en', 'hi', 'mr'] as const;
