/**
 * Day summary (end-of-day report) and order history helpers.
 * Prices include GST, so GST = net sales / 11.
 */
import type { MenuItem, Order, Payment } from '../types';
import { chargedLine } from './checkMath';
import { type Business, type Docket, type DocketLine, type PaperWidth, SOURCE_LABEL, colsFor, pad } from './dockets';
import { gstOf, money, round2 } from './money';

/** Local-time start and end of a calendar day. */
export function dayRange(d: Date): { start: Date; end: Date } {
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  return { start, end };
}

export const inRange = (o: Order, r: { start: Date; end: Date }) => {
  const t = new Date(o.created_at).getTime();
  return t >= r.start.getTime() && t < r.end.getTime();
};

export type Tally = { label: string; count: number; amount: number };

export type DaySummary = {
  orders: number; // not cancelled
  gross: number; // everything rung up (incl. comps), before discounts
  comps: number;
  discounts: number;
  net: number; // what the food & drinks sold for
  gst: number;
  tips: number;
  surcharges: number;
  collected: number; // money actually taken (payments + tips + surcharges)
  cash: number;
  average: number;
  voids: { count: number; amount: number }; // dishes removed after being sent
  cancelled: { count: number; amount: number };
  open: { count: number; amount: number }; // still unpaid
  byPayment: Tally[];
  bySource: Tally[];
  byCategory: Tally[];
  topItems: Tally[];
  byHour: Tally[];
  byStaff: Tally[]; // payments taken by each person
};

const add = (m: Map<string, Tally>, label: string, amount: number, count = 1) => {
  const t = m.get(label) ?? { label, count: 0, amount: 0 };
  t.count += count;
  t.amount = round2(t.amount + amount);
  m.set(label, t);
};
const sorted = (m: Map<string, Tally>) => [...m.values()].sort((a, b) => b.amount - a.amount || b.count - a.count);

/**
 * Payments recorded on an order.
 *  - `payments` with entries: the full breakdown for the whole check (sits on the check's first order)
 *  - `payments: []`: this order was paid as part of another order's check (already counted there)
 *  - no `payments` (older orders): paid in one go — count the order's own total under its method
 */
export function paymentsOf(o: Order): Pick<Payment, 'method' | 'amount' | 'surcharge' | 'by'>[] {
  if (Array.isArray(o.payments)) return o.payments;
  if (o.payment_status !== 'paid') return [];
  const method = /^(Card|Cash|Other)$/.test(o.payment_method ?? '') ? (o.payment_method as Payment['method']) : 'Other';
  return [{ method, amount: round2(o.total + (o.tip ?? 0)), surcharge: o.surcharge ?? 0, by: '' }];
}

export function daySummary(orders: Order[], menu: MenuItem[]): DaySummary {
  const cat = new Map(menu.map((m) => [m.id, m.category]));
  const live = orders.filter((o) => o.status !== 'cancelled');
  const cancelled = orders.filter((o) => o.status === 'cancelled');
  const pay = new Map<string, Tally>();
  const src = new Map<string, Tally>();
  const cats = new Map<string, Tally>();
  const items = new Map<string, Tally>();
  const hours = new Map<string, Tally>();
  const staff = new Map<string, Tally>();
  let gross = 0, comps = 0, discounts = 0, net = 0, tips = 0, surcharges = 0, paid = 0;
  const voids = { count: 0, amount: 0 };
  const open = { count: 0, amount: 0 };

  for (const o of live) {
    for (const i of o.items) {
      const full = round2(i.qty * i.unit_price);
      if (i.voided) {
        voids.count += i.qty;
        voids.amount = round2(voids.amount + full);
        continue;
      }
      gross += full;
      if (i.comped) comps += full;
      const charged = chargedLine(i);
      add(cats, cat.get(i.item_id) ?? 'Other', charged, i.qty);
      add(items, i.variant ? `${i.name} (${i.variant})` : i.name, charged, i.qty);
    }
    discounts += o.discount?.amount ?? 0;
    net += o.total;
    tips += o.tip ?? 0;
    surcharges += o.surcharge ?? 0;
    add(src, o.source === 'pos' ? (o.table_no ? 'Dine-in' : 'Takeaway') : SOURCE_LABEL[o.source] ?? o.source, o.total);
    const h = new Date(o.created_at).getHours();
    add(hours, `${String(h).padStart(2, '0')}:00`, o.total);
    if (o.payment_status !== 'paid') {
      open.count++;
      open.amount = round2(open.amount + o.total);
    }
    for (const p of paymentsOf(o)) {
      const amt = round2(p.amount + p.surcharge);
      paid += amt;
      add(pay, p.method, amt);
      if (p.by) add(staff, p.by, amt);
    }
  }
  for (const o of cancelled) {
    // money taken on an order that was later cancelled still came in
    for (const p of paymentsOf(o)) {
      const amt = round2(p.amount + p.surcharge);
      paid += amt;
      add(pay, p.method, amt);
    }
  }

  return {
    orders: live.length,
    gross: round2(gross),
    comps: round2(comps),
    discounts: round2(discounts),
    net: round2(net),
    gst: gstOf(net),
    tips: round2(tips),
    surcharges: round2(surcharges),
    collected: round2(paid),
    cash: pay.get('Cash')?.amount ?? 0,
    average: live.length ? round2(net / live.length) : 0,
    voids,
    cancelled: { count: cancelled.length, amount: round2(cancelled.reduce((t, o) => t + o.total, 0)) },
    open,
    byPayment: sorted(pay),
    bySource: sorted(src),
    byCategory: sorted(cats),
    topItems: sorted(items).sort((a, b) => b.count - a.count || b.amount - a.amount).slice(0, 10),
    byHour: [...hours.values()].sort((a, b) => a.label.localeCompare(b.label)),
    byStaff: sorted(staff),
  };
}

/** Order history search: order number, table, customer, phone/email, or a dish name. */
export function searchOrders(orders: Order[], q: string): Order[] {
  const s = q.trim().toLowerCase().replace(/^#/, '');
  const list = [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!s) return list;
  const tableQ = s.match(/^t(?:able)?\s*(\d+)$/)?.[1];
  return list.filter((o) => {
    if (tableQ) return String(o.table_no ?? '') === tableQ;
    if (String(o.order_no) === s || String(o.order_no).startsWith(s)) return true;
    if (String(o.table_no ?? '') === s) return true;
    const hay = [o.customer_name, o.customer_email, o.customer_phone, o.payment_method, ...o.items.map((i) => i.name)].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(s);
  });
}

/** The day summary as a printable docket (Z report). */
export function summaryDocket(s: DaySummary, day: Date, b: Business, opts: { width?: PaperWidth; by?: string; now?: Date } = {}): Docket {
  const width = opts.width ?? 80;
  const cols = colsFor(width);
  const row = (l: string, r: string, bold = false): DocketLine => ({ text: pad(l, r, cols), bold });
  const head = (t: string): DocketLine[] => [{ feed: true, text: '' }, { text: t.toUpperCase(), bold: true }, { rule: '-', text: '' }];
  const tally = (list: Tally[], showCount = true) => list.map((t) => row(showCount ? `${t.label} (${t.count})` : t.label, money(t.amount)));
  const dayLabel = day.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const printed = (opts.now ?? new Date()).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  const lines: DocketLine[] = [
    { text: b.name, align: 'center', big: true },
    { text: 'DAY SUMMARY', align: 'center', bold: true, invert: true },
    { text: dayLabel, align: 'center' },
    { text: `Printed ${printed}${opts.by ? ` by ${opts.by}` : ''}`, align: 'center' },
    { rule: '=', text: '' },
    row('Gross sales', money(s.gross)),
    row('Comps', `-${money(s.comps)}`),
    row('Discounts', `-${money(s.discounts)}`),
    row('NET SALES', money(s.net), true),
    row('Includes GST', money(s.gst)),
    row('Tips', money(s.tips)),
    row('Card surcharges', money(s.surcharges)),
    row('TOTAL COLLECTED', money(s.collected), true),
    row('Orders', String(s.orders)),
    row('Average order', money(s.average)),
    ...head('Payments'),
    ...tally(s.byPayment),
    row('Cash in drawer (expected)', money(s.cash), true),
    ...head('Sales by type'),
    ...tally(s.bySource),
    ...head('Sales by category'),
    ...tally(s.byCategory),
    ...head('Top items'),
    ...s.topItems.map((t) => row(`${t.count}x ${t.label}`, money(t.amount))),
    ...head('Exceptions'),
    row(`Voided items (${s.voids.count})`, money(s.voids.amount)),
    row(`Cancelled orders (${s.cancelled.count})`, money(s.cancelled.amount)),
    row(`Still unpaid (${s.open.count})`, money(s.open.amount), s.open.count > 0),
  ];
  if (s.byStaff.length) lines.push(...head('Payments taken by'), ...tally(s.byStaff));
  if (s.byHour.length) lines.push(...head('Sales by hour'), ...tally(s.byHour));
  lines.push({ rule: '=', text: '' }, { text: 'End of summary', align: 'center' });
  return { title: `Day summary ${day.toLocaleDateString('en-AU')}`, station: 'Counter', lines };
}
