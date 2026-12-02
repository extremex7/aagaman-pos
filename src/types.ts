export type Variant = { name: string; price: number };

export type MenuItem = {
  id: string;
  category: string;
  name: string;
  description: string;
  price?: number; // single-price items
  variants?: Variant[]; // items with choices (veg/chicken, chicken/beef/lamb)
  unit?: string; // e.g. "per person"
  tags: string[];
  available: boolean;
  stock?: number | null; // item count: how many are left tonight (null = unlimited)
  docket?: string | null; // docket profile (printer station id, e.g. 'food' / 'drinks'); empty = decided by category
};

export type Modifier = { name: string; price: number; alert?: boolean };

export type CartLine = {
  key: string; // item id + chosen options, so different set-ups stay on separate lines
  itemId: string;
  name: string;
  variant?: string;
  unitPrice: number; // includes add-ons
  qty: number;
  seat?: number | null; // which guest (dine-in)
  course?: string;
  spice?: string;
  mods: Modifier[];
  note?: string;
};

export type OrderSource = 'pos' | 'website' | 'qr' | 'ubereats' | 'doordash';
export type OrderStatus = 'new' | 'preparing' | 'ready' | 'completed' | 'cancelled';

export type OrderItem = {
  item_id: string;
  name: string;
  variant?: string | null;
  qty: number;
  unit_price: number;
  note?: string | null;
  seat?: number | null;
  course?: string | null;
  spice?: string | null;
  mods?: Modifier[];
  voided?: Adjustment | null; // removed after being sent — not charged
  comped?: Adjustment | null; // given free — not charged
};

export type PaymentMethod = 'Card' | 'Cash' | 'Other';

/** One payment towards a check: a check can be paid in several parts (split bill / split tender). */
export type Payment = {
  method: PaymentMethod;
  amount: number; // goes towards food + tip (excludes surcharge)
  surcharge: number; // card surcharge on top
  tendered?: number | null; // cash handed over
  change?: number | null;
  label?: string | null; // e.g. "Seat 2", "1 of 3", "Gift voucher"
  by: string;
  at: string;
};

/** Who did a manager-level change, who approved it, and why. */
export type Adjustment = { by: string; approvedBy?: string | null; reason: string; at: string };

export type Discount = {
  kind: 'percent' | 'amount';
  value: number; // 10 = 10% or $10
  amount: number; // dollars actually taken off this order
  reason: string;
  by: string;
  approvedBy?: string | null;
};

export type Order = {
  id: string;
  order_no: number;
  source: OrderSource;
  table_no?: number | null;
  customer_name?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  status: OrderStatus;
  items: OrderItem[];
  total: number;
  payment_status: 'unpaid' | 'paid';
  payment_method?: string | null;
  marketing_opt_in?: boolean;
  guests?: number | null;
  discount?: Discount | null;
  void_reason?: string | null;
  tip?: number | null; // on the check's first order
  surcharge?: number | null; // card surcharge, on the check's first order
  payments?: Payment[] | null; // how the check was paid (split tender); [] = paid as part of another order's check
  printed_at?: string | null; // online/delivery order: when its kitchen docket printed (so it prints once)

  created_at: string;
};

// ---------- Floor plan ----------
export type TableShape = 'round' | 'square' | 'rect';

export type FloorTable = {
  no: number;
  seats: number;
  shape: TableShape;
  x: number; // position on the 1000 × 640 floor canvas (top-left corner)
  y: number;
};

export type Seating = { tableNo: number; guests: number; openedAt: string };

/** Labels drawn on the floor plan (Kitchen, Bar, Entrance…). */
export type Landmark = { id: string; label: string; x: number; y: number; w: number; h: number; solid?: boolean };

/** free → seated → ordered (kitchen) → late (waiting too long) → ready → bill (served, unpaid) */
export type TableStatus = 'free' | 'seated' | 'ordered' | 'late' | 'ready' | 'bill';

/** What the register is currently ringing up. */
export type Ticket = { kind: 'takeaway' } | { kind: 'table'; tableNo: number; guests: number };

// ---------- Staff & permissions ----------
export type Role = 'staff' | 'manager';

export type StaffMember = {
  id: string;
  name: string;
  role: Role;
  pinHash: string; // SHA-256 of salt + PIN — the PIN itself is never stored
  salt: string;
  active: boolean;
};

export type Permission =
  | 'void'
  | 'comp'
  | 'discount'
  | 'cancelOrder'
  | 'editFloor'
  | 'editMenu'
  | 'manageStaff'
  | 'settings'
  | 'viewActivity'
  | 'viewReports';

export type AuditEntry = {
  id: string;
  at: string;
  action: string; // e.g. "Void", "Comp", "Discount"
  detail: string;
  amount?: number | null;
  by: string;
  approvedBy?: string | null;
  orderNo?: number | null;
};
