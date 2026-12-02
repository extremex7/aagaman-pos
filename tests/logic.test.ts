import assert from 'node:assert/strict';
import { LOCAL_MENU, basePrice, slugify } from '../src/lib/menu';
import { searchMenu } from '../src/lib/search';
import { pushRecent } from '../src/lib/recentList';
import { buildFakeOrder } from '../src/lib/simulator';
import { gstOf, money } from '../src/lib/money';
import { tableUrl } from '../src/lib/urls';
import { STAFF_INFO } from '../src/data/staffInfo';

const names = (q: string) => searchMenu(LOCAL_MENU, q).map((m) => m.name);

assert.equal(LOCAL_MENU.length, 66); // 60 from the website + 6 sample drinks
assert.equal(names('butter chicken')[0], 'Butter Chicken');
assert.ok(names('buter chicken').includes('Butter Chicken'), 'typo tolerated');
assert.ok(names('momo').length >= 4, 'momo finds all momos');
assert.ok(names('momos')[0].includes('Momos'));
assert.ok(names('naan').includes('Garlic Naan'));
assert.ok(names('lamb').includes('Rogan Josh'), 'variant match (lamb)');
assert.ok(names('dumpling').some((n) => n.includes('Momos')), 'description match');
assert.equal(names('pizza').length, 0);
assert.equal(names('').length, 0);
assert.ok(names('GARLIC').includes('Garlic Naan'), 'case-insensitive');

let r: string[] = [];
r = pushRecent(r, 'momo'); r = pushRecent(r, 'naan'); r = pushRecent(r, 'Momo');
assert.deepEqual(r, ['Momo', 'naan']);
for (let i = 0; i < 20; i++) r = pushRecent(r, 'q' + i);
assert.equal(r.length, 8);
assert.deepEqual(pushRecent(['a'], '   '), ['a']);

let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (const src of ['ubereats', 'doordash', 'qr', 'website'] as const) {
  const o = buildFakeOrder(src, LOCAL_MENU, 1001, rand);
  assert.ok(o.items.length >= 1);
  const sum = Math.round(o.items.reduce((s, i) => s + i.qty * i.unit_price, 0) * 100) / 100;
  assert.equal(o.total, sum);
  assert.ok(o.items.every((i) => i.unit_price > 0));
  if (src === 'qr') assert.ok(o.table_no! >= 1 && o.table_no! <= 12);
  else assert.equal(o.table_no, null);
}

assert.equal(money(25.9), '$25.90');
assert.equal(gstOf(110), 10);
assert.equal(basePrice(LOCAL_MENU.find((m) => m.id === 'rogan-josh')!), 24.9);
assert.equal(slugify("King's Platter (8 pcs)"), 'king-s-platter-8-pcs');
assert.equal(tableUrl('https://x.com/order/', 5), 'https://x.com/order/?table=5');
assert.equal(tableUrl(''), '');
assert.ok(LOCAL_MENU.every((m) => STAFF_INFO[m.id]), 'every dish has staff info');
console.log('All logic tests passed');

// ---------- floor plan + item options ----------
import { DEFAULT_LAYOUT, snapPosition, tableStatus, nextTableNo, activeTableOrders } from '../src/lib/floor';
import { lineKey, addOnsFor, defaultCourse, showsSpice } from '../src/data/modifiers';
import { lineParts } from '../src/lib/lineText';
import type { Order } from '../src/types';

const mk = (p: Partial<Order>): Order => ({
  id: Math.random().toString(), order_no: 1, source: 'pos', status: 'new', items: [], total: 10,
  payment_status: 'unpaid', created_at: new Date().toISOString(), ...p,
});
assert.equal(tableStatus([], 5), 'free');
assert.equal(tableStatus([], 5, { tableNo: 5, guests: 2, openedAt: '' }), 'seated');
assert.equal(tableStatus([mk({ table_no: 5 })], 5), 'ordered');
assert.equal(tableStatus([mk({ table_no: 5, status: 'completed' }), mk({ table_no: 5 })], 5), 'ordered', 'new add-on after the bill → ordered again');
assert.equal(tableStatus([mk({ table_no: 5, status: 'completed' })], 5), 'bill');
assert.equal(tableStatus([mk({ table_no: 5, status: 'completed', payment_status: 'paid' })], 5), 'free');
assert.equal(tableStatus([mk({ table_no: 5, status: 'cancelled' })], 5), 'free');
assert.equal(tableStatus([mk({ table_no: 6 })], 5), 'free', 'other table does not count');
assert.equal(activeTableOrders([mk({ table_no: 5, status: 'preparing', payment_status: 'paid' })], 5).length, 1, 'paid but still cooking stays active');

const t1 = DEFAULT_LAYOUT[0];
assert.deepEqual(snapPosition(t1, -50, 9999), { x: 0, y: 640 - 86 });
assert.deepEqual(snapPosition(t1, 123, 47), { x: 120, y: 50 });
assert.equal(nextTableNo(DEFAULT_LAYOUT), 13);
assert.equal(new Set(DEFAULT_LAYOUT.map((t) => t.no)).size, DEFAULT_LAYOUT.length, 'unique table numbers');

const a = lineKey({ itemId: 'x', mods: [{ name: 'B', price: 0 }, { name: 'A', price: 0 }] });
const b = lineKey({ itemId: 'x', mods: [{ name: 'A', price: 0 }, { name: 'B', price: 0 }] });
assert.equal(a, b, 'modifier order does not matter');
assert.notEqual(lineKey({ itemId: 'x', mods: [], seat: 1 }), lineKey({ itemId: 'x', mods: [], seat: 2 }));
const bc = LOCAL_MENU.find((m) => m.id === 'butter-chicken')!;
assert.ok(addOnsFor(bc).some((m) => m.name === 'Add garlic naan' && m.price === 7));
assert.equal(defaultCourse(bc), 'Main');
assert.equal(defaultCourse(LOCAL_MENU.find((m) => m.id === 'pani-puri')!), 'Entrée');
assert.equal(showsSpice(LOCAL_MENU.find((m) => m.id === 'pista-kulfi')!), false);
assert.deepEqual(
  lineParts({ variant: 'Lamb', seat: 2, spice: 'Hot', mods: [{ name: 'NUT ALLERGY', price: 0, alert: true }, { name: 'Add raita', price: 5.5 }], note: 'side' }).map((p) => p.text),
  ['Lamb', 'Seat 2', 'Hot', 'NUT ALLERGY', '+ raita', '“side”'],
);
console.log('Floor plan + options tests passed');

// ---------- voids, comps, discounts, permissions ----------
import { chargedLine, discountAmount, distributeDiscount, recalc, subtotalOf } from '../src/lib/checkMath';
import { can } from '../src/lib/permissions';
import { combineOrders } from '../src/lib/checkMath';

const adj = { by: 'Sita', reason: 'x', at: '' };
const items = [
  { item_id: 'a', name: 'A', qty: 2, unit_price: 10 },
  { item_id: 'b', name: 'B', qty: 1, unit_price: 5, voided: adj },
  { item_id: 'c', name: 'C', qty: 1, unit_price: 8, comped: adj },
];
assert.equal(subtotalOf(items), 20, 'voided and comped not charged');
assert.equal(chargedLine(items[0]), 20);
assert.equal(discountAmount(50, 'percent', 10), 5);
assert.equal(discountAmount(50, 'amount', 80), 50, 'discount never more than the bill');
assert.equal(discountAmount(50, 'percent', 150), 50);
assert.equal(discountAmount(50, 'amount', -5), 0);
const o1 = mk({ id: 'o1', order_no: 1, items: [{ item_id: 'a', name: 'A', qty: 1, unit_price: 30 }], total: 30 });
const o2 = mk({ id: 'o2', order_no: 2, items: [{ item_id: 'b', name: 'B', qty: 1, unit_price: 20 }], total: 20 });
assert.equal(recalc({ ...o1, items: [{ ...o1.items[0], voided: adj }] }).total, 0);
const pct = distributeDiscount([o1, o2], { kind: 'percent', value: 10, reason: 'VIP', by: 'R' });
assert.equal(pct[0].total + pct[1].total, 45);
const dol = distributeDiscount([o1, o2], { kind: 'amount', value: 25, reason: 'VIP', by: 'R' });
assert.deepEqual(dol.map((o) => o.total), [25, 0], '$ discount fills newest order first');
assert.equal(dol.reduce((s, o) => s + (o.discount?.amount ?? 0), 0), 25);
assert.equal(combineOrders(dol)!.total, 25);
assert.equal(combineOrders(dol)!.discount!.amount, 25);
assert.equal(can('staff', 'void'), false);
assert.equal(can('staff', 'discount'), false);
assert.equal(can('manager', 'void'), true);
assert.equal(can(null, 'void'), false);
console.log('Void/comp/discount/permission tests passed');
import { elapsed } from '../src/lib/floor';
const old = new Date(Date.now() - 31 * 60000).toISOString();
assert.equal(tableStatus([mk({ table_no: 5, created_at: old })], 5), 'ordered', 'docket system: no kitchen timer states');
assert.equal(elapsed(new Date(Date.now() - 65 * 60000).toISOString()), '1:05');
assert.equal(elapsed(new Date().toISOString()), '0:00');
console.log('Floor timer tests passed');

// ---------- transfers ----------
import { splitForTransfer, transferable } from '../src/lib/transfer';
const src = mk({ id: 's1', order_no: 50, table_no: 6, items: [
  { item_id: 'butter-chicken', name: 'Butter Chicken', qty: 3, unit_price: 25.9, seat: 2 },
  { item_id: 'garlic-naan', name: 'Garlic Naan', qty: 1, unit_price: 7 },
  { item_id: 'raita', name: 'Raita', qty: 1, unit_price: 5.5, voided: adj },
], total: 84.7 });
assert.equal(transferable([src]).length, 2, 'voided lines cannot move');
assert.equal(transferable([{ ...src, payment_status: 'paid' }]).length, 0, 'paid orders cannot move');
const sp = splitForTransfer([src], [{ orderId: 's1', index: 0, qty: 1 }]);
assert.equal(sp.sources[0].after.items[0].qty, 2, '2 butter chicken stay');
assert.equal(sp.moved[0].items[0].qty, 1, '1 butter chicken moves');
assert.equal(sp.moved[0].items[0].seat, null, 'seat number cleared on move');
assert.equal(sp.sources[0].after.total, 58.8);
assert.equal(sp.sources[0].emptied, false);
const all = splitForTransfer([src], [{ orderId: 's1', index: 0, qty: 9 }, { orderId: 's1', index: 1, qty: 1 }]);
assert.equal(all.moved[0].items[0].qty, 3, 'qty capped at what is there');
assert.equal(all.sources[0].emptied, true, 'only the voided line is left');
assert.equal(splitForTransfer([src], []).moved.length, 0);
console.log('Transfer tests passed');

// ---------- item counts ----------
import { applyStock, remaining } from '../src/lib/stock';
const counted = LOCAL_MENU.map((m) => (m.id === 'chocolate-samosa' ? { ...m, stock: 3 } : m));
const cs1 = counted.find((m) => m.id === 'chocolate-samosa')!;
assert.equal(remaining(cs1, 1), 2);
assert.equal(remaining(LOCAL_MENU[0], 99), Infinity, 'uncounted dishes are unlimited');
const r1 = applyStock(counted, [{ item_id: 'chocolate-samosa', qty: 2 }, { item_id: 'butter-chicken', qty: 4 }]);
assert.equal(r1.menu.find((m) => m.id === 'chocolate-samosa')!.stock, 1);
assert.equal(r1.menu.find((m) => m.id === 'butter-chicken')!.stock, undefined, 'uncounted dish untouched');
const r2 = applyStock(r1.menu, [{ item_id: 'chocolate-samosa', qty: 1 }]);
assert.equal(r2.menu.find((m) => m.id === 'chocolate-samosa')!.available, false, 'auto sold out at 0');
assert.deepEqual(r2.soldOut, ['Chocolate Samosa']);
const r3 = applyStock(r2.menu, [{ item_id: 'chocolate-samosa', qty: 1 }], -1);
assert.equal(r3.menu.find((m) => m.id === 'chocolate-samosa')!.stock, 1, 'void puts it back');
assert.equal(r3.menu.find((m) => m.id === 'chocolate-samosa')!.available, true);
assert.equal(applyStock(counted, [{ item_id: 'chocolate-samosa', qty: 2, voided: {} as never }]).menu, counted, 'voided lines ignored');
assert.equal(applyStock(counted, [{ item_id: 'chocolate-samosa', qty: 9 }]).menu.find((m) => m.id === 'chocolate-samosa')!.stock, 0, 'never below 0');
console.log('Item count tests passed');

// ---------- dockets & printers ----------
import { kitchenDocket, receiptDocket, billDocket, toText, wrap, pad } from '../src/lib/dockets';
import { routeItems, DEFAULT_STATIONS, toEposXml, isValidIp, printable } from '../src/lib/printers';
const dOrder = mk({ order_no: 77, table_no: 5, guests: 2, items: [
  { item_id: 'butter-chicken', name: 'Butter Chicken', qty: 1, unit_price: 25.9, course: 'Main', mods: [{ name: 'NUT ALLERGY', price: 0, alert: true }] },
  { item_id: 'garlic-naan', name: 'Garlic Naan', qty: 2, unit_price: 7, course: 'Main' },
  { item_id: 'pani-puri', name: 'Pani Puri', qty: 1, unit_price: 12.9, course: 'Entrée', voided: adj },
], total: 39.9 });
const routes = routeItems(dOrder.items, DEFAULT_STATIONS, LOCAL_MENU);
assert.deepEqual(routes.map((r) => r.station.name), ['Food'], 'all dishes on the Food docket');
const lassi = LOCAL_MENU.find((m) => m.name === 'Mango Lassi')!;
const withDrink = [...dOrder.items, { item_id: lassi.id, name: lassi.name, qty: 2, unit_price: 7.5 } as any];
const routesDrink = routeItems(withDrink, DEFAULT_STATIONS, LOCAL_MENU);
assert.deepEqual(routesDrink.map((r) => [r.station.name, r.items.length]), [['Food', dOrder.items.length], ['Drinks', 1]], 'drinks go to the Drinks docket');
// a single dish can be moved to another profile, overriding its category
const menuOverride = LOCAL_MENU.map((m) => (m.name === 'Garlic Naan' ? { ...m, docket: 'drinks' } : m));
const naanIdx = dOrder.items.findIndex((i: any) => i.name === 'Garlic Naan');
if (naanIdx >= 0) assert.ok(routeItems(dOrder.items, DEFAULT_STATIONS, menuOverride).find((r) => r.station.id === 'drinks')?.items.some((i) => i.name === 'Garlic Naan'), 'per-dish docket wins');
// a profile that no longer exists falls back to the category / Food
assert.equal(routeItems(withDrink, DEFAULT_STATIONS, LOCAL_MENU.map((m) => ({ ...m, docket: 'gone' }))).length, 2);
assert.equal(routeItems(withDrink, DEFAULT_STATIONS.map((s) => (s.id === 'drinks' ? { ...s, enabled: false } : s)), LOCAL_MENU).length, 1, 'disabled Drinks falls back to Food');
const kd = toText(kitchenDocket(dOrder, routes[0].items, { station: 'Food', server: 'Sita' }));
assert.ok(kd.some((l) => l.includes('TABLE 5')));
assert.ok(kd.some((l) => l.includes('!! NUT ALLERGY !!')));
assert.ok(!kd.some((l) => l.includes('PANI PURI')), 'voided dishes not on a new docket');
assert.ok(kd.every((l) => l.length <= 48), 'fits 80mm paper');
assert.ok(toText(kitchenDocket(dOrder, dOrder.items, { station: 'Kitchen', width: 58 }), 58).every((l) => l.length <= 32), 'fits 58mm paper');
const vd = toText(kitchenDocket(dOrder, [dOrder.items[0]], { station: 'Kitchen', kind: 'void' }));
assert.ok(vd[0].includes('VOID') && vd.some((l) => l.includes('DO NOT MAKE')));
const biz = { name: 'Aagaman', address: 'Melbourne', phone: '', abn: '12 345 678 901', footer: 'Thanks' };
const rc = toText(receiptDocket([{ ...dOrder, payment_method: 'Card' }], biz));
assert.ok(rc.some((l) => l.includes('TAX INVOICE')) && rc.some((l) => l.includes('ABN 12 345 678 901')));
assert.ok(rc.some((l) => l.includes('$39.90')), 'total excludes voided dish');
assert.ok(rc.some((l) => l.includes('GST included') && l.includes('$3.63')));
assert.ok(toText(billDocket([dOrder], biz)).some((l) => l.includes('not a tax invoice')));
assert.equal(pad('A', 'B', 5), 'A   B');
assert.ok(wrap('one two three four five six', 10).every((l) => l.length <= 10));
const xml = toEposXml(kitchenDocket(dOrder, routes[0].items, { station: 'Kitchen' }));
assert.ok(xml.startsWith('<epos-print') && xml.includes('<cut type="feed"/>') && xml.includes('reverse="true"'));
assert.ok(!/[^\x20-\x7E]/.test(xml.replace(/&#10;/g, '')), 'printer XML is plain ASCII');
assert.equal(printable('Entrée 🙏'), 'Entree ');
assert.ok(isValidIp('192.168.1.50') && !isValidIp('192.168.1') && !isValidIp('300.1.1.1'));
console.log('Docket & printer tests passed');

// ---------- checkout ----------
import { tipAmount, surchargeFor, remainingDue, equalShare, cashSuggestions, seatTotals, methodSummary, checkTotals } from '../src/lib/checkout';
assert.equal(tipAmount(80, { kind: 'percent', value: 10 }), 8);
assert.equal(tipAmount(80, { kind: 'amount', value: 5 }), 5);
assert.equal(tipAmount(80, { kind: 'none' }), 0);
assert.equal(surchargeFor(100, 1.5), 1.5);
assert.equal(surchargeFor(100, 50), 10, 'surcharge capped at 10%');
assert.equal(surchargeFor(100, 0), 0);
assert.equal(remainingDue(88, [{ amount: 40 }, { amount: 48 }]), 0);
assert.equal(remainingDue(88, [{ amount: 40 }]), 48);
assert.equal(equalShare(100, 3), 33.33);
assert.equal(equalShare(0.01, 1), 0.01);
const cs = cashSuggestions(37.4);
assert.equal(cs[0], 37.4);
assert.ok(cs.includes(40) && cs.includes(50) && cs.every((v, i) => i === 0 || v > cs[i - 1]));
const st = seatTotals([
  { item_id: 'a', name: 'A', qty: 1, unit_price: 20, seat: 1 },
  { item_id: 'b', name: 'B', qty: 2, unit_price: 5, seat: 2 },
  { item_id: 'c', name: 'C', qty: 1, unit_price: 9, seat: null },
  { item_id: 'd', name: 'D', qty: 1, unit_price: 50, seat: 1, voided: { by: 'x', reason: 'y', at: '' } } as any,
]);
assert.deepEqual(st.map((x) => [x.seat, x.amount]), [[1, 20], [2, 10], [null, 9]]);
const pays = [
  { method: 'Card' as const, amount: 40, surcharge: 0.6, by: 'Sita', at: '' },
  { method: 'Cash' as const, amount: 20, surcharge: 0, tendered: 50, change: 30, by: 'Sita', at: '' },
];
assert.equal(methodSummary(pays), 'Card $40.60 + Cash $20.00');
assert.equal(methodSummary([pays[0]]), 'Card');
const paidOrder = { ...dOrder, payment_method: methodSummary(pays), tip: 5, surcharge: 0.6, payments: pays, total: 54.4 } as any;
const ct = checkTotals([paidOrder]);
assert.equal(ct.charged, 60);
const rt = toText(receiptDocket([paidOrder], biz));
assert.ok(rt.some((l) => l.includes('Tip') && l.includes('$5.00')), 'tip on receipt');
assert.ok(rt.some((l) => l.includes('surcharge') && l.includes('$0.60')), 'surcharge on receipt');
assert.ok(rt.some((l) => l.includes('Change') && l.includes('$30.00')), 'cash change on receipt');
console.log('Checkout tests passed');

// ---------- email + SMS receipts ----------
import { buildReceipt, receiptEmailHtml, receiptEmailText, receiptSms, receiptSubject } from '../supabase/functions/_shared/receiptTemplate';
const rcpt = buildReceipt([paidOrder] as any, { name: 'Aagaman', address: 'Port Melbourne', abn: '12 345 678 901', footer: 'Dhanyabad!' });
assert.equal(rcpt.total, 60, 'total = food + surcharge + tip');
assert.ok(rcpt.lines.every((l) => l.name !== dOrder.items.find((i: any) => i.voided)?.name), 'voided dish left off');
const html = receiptEmailHtml(rcpt);
assert.ok(html.includes('$60.00') && html.includes('ABN 12 345 678 901') && html.includes('Dhanyabad!') && html.includes('Tip'));
assert.ok(html.includes('Change') && html.includes('$30.00'), 'cash change in email');
assert.ok(!receiptEmailHtml({ ...rcpt, name: '<script>x</script>' }).includes('<script>x'), 'email escapes text');
assert.ok(receiptEmailText(rcpt).includes('Total: $60.00'));
assert.ok(receiptSubject(rcpt).includes('#' + dOrder.order_no));
for (const r of [rcpt, { ...rcpt, name: 'Aagaman Indian Nepalese Restaurant 🙏', orderNo: '101, #102, #103', tableNo: 12, paidBy: 'Card $100.00 + Cash $200.00 + Other $50.00' }]) {
  const sms = receiptSms(r);
  assert.ok(sms.length <= 160, `SMS is one message (${sms.length})`);
  assert.ok(/^[\x20-\x7E]+$/.test(sms), 'SMS is plain characters only');
  assert.ok(sms.includes('$60.00'));
}
console.log('Receipt email/SMS tests passed');

// ---------- Offline sync (outbox) ----------
import { classify, flushOps, isNetworkError, makeOp, pendingInsertIds, takeOrderNo, withPending, MAX_TRIES, type Op, type RunResult } from '../src/lib/sync';
{
  assert.ok(isNetworkError({ message: 'TypeError: Network request failed' }));
  assert.ok(isNetworkError({ message: 'x' }, 0));
  assert.ok(!isNetworkError({ message: 'duplicate key value', code: '23505' }, 409));
  assert.deepEqual(classify(null), { ok: true });
  assert.equal((classify({ message: 'JWT expired', code: 'PGRST301' }, 401) as { retry: boolean }).retry, true, 'expired sign-in keeps the change');
  assert.equal((classify({ message: 'violates check constraint' }, 400) as { retry: boolean }).retry, false);

  const a = makeOp({ kind: 'insert', table: 'orders', row: { id: 'o1', total: 10 } });
  const b = makeOp({ kind: 'update', table: 'orders', key: 'id', value: 'o1', changes: { payment_status: 'paid' } });
  const c = makeOp({ kind: 'update', table: 'orders', key: 'id', value: 'o2', changes: { status: 'ready' } });
  assert.notEqual(a.id, b.id);
  assert.deepEqual([...pendingInsertIds([a, b, c], 'orders')], ['o1']);
  assert.deepEqual(withPending({ id: 'o1', payment_status: 'unpaid', total: 10 }, 'orders', 'id', [a, b, c]), { id: 'o1', payment_status: 'paid', total: 10 }, 'unsent change re-applied over a live update');
  assert.deepEqual(withPending({ id: 'o3', status: 'new' }, 'orders', 'id', [b, c]), { id: 'o3', status: 'new' });

  (async () => {
    // offline: nothing sent, order kept
    const sentIds: string[] = [];
    let offline = await flushOps([a, b, c], async (op) => {
      if (op.id === b.id) return { ok: false, retry: true, error: 'Network request failed' };
      sentIds.push(op.id);
      return { ok: true };
    });
    assert.equal(offline.offline, true);
    assert.equal(offline.sent, 1);
    assert.deepEqual(offline.remaining.map((o) => o.id), [b.id, c.id], 'stops at the first connection problem, keeps order');
    assert.deepEqual(sentIds, [a.id]);

    // a thrown fetch error counts as offline too
    offline = await flushOps([a], async () => { throw new Error('Failed to fetch'); });
    assert.equal(offline.offline, true);
    assert.equal(offline.remaining.length, 1);

    // server keeps refusing: tried MAX_TRIES times, then set aside so it doesn't block everything else
    let ops: Op[] = [a, c];
    let failed: Op[] = [];
    const refuse = async (op: Op): Promise<RunResult> => (op.id === a.id ? { ok: false, retry: false, error: 'bad row' } : { ok: true });
    for (let i = 0; i < MAX_TRIES; i++) {
      const r = await flushOps(ops, refuse);
      ops = r.remaining;
      failed = [...failed, ...r.failed];
    }
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, a.id);
    assert.equal(failed[0].error, 'bad row');
    assert.deepEqual(ops, [], 'the rest went through after the bad one was set aside');

    // order numbers: pool first, then a local fallback
    let p = takeOrderNo([1050, 1051], 1);
    assert.deepEqual([p.no, p.pool], [1050, [1051]]);
    p = takeOrderNo([], 3);
    assert.deepEqual([p.no, p.fallbackCounter], [90003, 4]);
    console.log('Offline sync tests passed');
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

// ---------- Day summary & order history ----------
import { daySummary, dayRange, inRange, paymentsOf, searchOrders, summaryDocket } from '../src/lib/reports';
{
  const mk = (o: Partial<Order>): Order => ({
    id: Math.random().toString(36), order_no: 1, source: 'pos', status: 'completed', items: [], total: 0,
    payment_status: 'paid', created_at: new Date(2026, 11, 2, 19, 5).toISOString(), ...o,
  });
  const curry = { item_id: 'butter-chicken', name: 'Butter Chicken', qty: 2, unit_price: 25 };
  const naan = { item_id: 'garlic-naan', name: 'Garlic Naan', qty: 1, unit_price: 6 };
  // Table 5: two kitchen orders, one check paid card + cash, $5 tip, 10% discount on the first
  const t5a = mk({ order_no: 1001, table_no: 5, items: [curry], total: 45, discount: { kind: 'percent', value: 10, amount: 5, reason: 'VIP', by: 'R' }, tip: 5, surcharge: 0.5,
    payments: [{ method: 'Card', amount: 30, surcharge: 0.5, by: 'Sita', at: '' }, { method: 'Cash', amount: 26, surcharge: 0, by: 'Sita', at: '' }] });
  const t5b = mk({ order_no: 1002, table_no: 5, items: [naan, { ...naan, comped: { by: 'R', reason: 'x', at: '' } }], total: 6, payments: [], payment_method: 'Card $30.50 + Cash $26.00' });
  // Older paid takeaway with no payment breakdown
  const take = mk({ order_no: 1003, items: [{ ...curry, qty: 1 }], total: 25, payment_method: 'Card', created_at: new Date(2026, 11, 2, 20, 30).toISOString() });
  // QR order still unpaid, with a voided dish
  const qr = mk({ order_no: 1004, source: 'qr', table_no: 2, status: 'new', payment_status: 'unpaid', items: [naan, { ...curry, qty: 1, voided: { by: 'S', reason: 'x', at: '' } }], total: 6 });
  const cancelled = mk({ order_no: 1005, status: 'cancelled', payment_status: 'unpaid', items: [naan], total: 6 });
  const all = [t5a, t5b, take, qr, cancelled];

  assert.equal(paymentsOf(t5b).length, 0, 'part of another check: not counted twice');
  assert.deepEqual(paymentsOf(take).map((p) => [p.method, p.amount]), [['Card', 25]]);
  assert.equal(paymentsOf(qr).length, 0);

  const sum = daySummary(all, LOCAL_MENU);
  assert.equal(sum.orders, 4);
  assert.equal(sum.gross, 50 + 12 + 25 + 6, 'gross includes comps, excludes voids');
  assert.equal(sum.comps, 6);
  assert.equal(sum.discounts, 5);
  assert.equal(sum.net, 45 + 6 + 25 + 6);
  assert.equal(sum.net, sum.gross - sum.comps - sum.discounts);
  assert.equal(sum.gst, gstOf(82));
  assert.equal(sum.tips, 5);
  assert.equal(sum.collected, 30.5 + 26 + 25);
  assert.equal(sum.cash, 26);
  assert.deepEqual(sum.byPayment.map((t) => [t.label, t.amount]), [['Card', 55.5], ['Cash', 26]]);
  assert.deepEqual(sum.voids, { count: 1, amount: 25 });
  assert.deepEqual(sum.cancelled, { count: 1, amount: 6 });
  assert.deepEqual(sum.open, { count: 1, amount: 6 });
  assert.deepEqual(sum.bySource.map((t) => t.label).sort(), ['Dine-in', 'QR TABLE', 'Takeaway']);
  assert.equal(sum.topItems[0].label, 'Butter Chicken');
  assert.equal(sum.topItems[0].count, 3);
  assert.deepEqual(sum.byHour.map((h) => h.label), ['19:00', '20:00']);
  assert.deepEqual(sum.byStaff.map((t) => [t.label, t.amount]), [['Sita', 56.5]]);
  assert.equal(daySummary([], LOCAL_MENU).average, 0);

  const r = dayRange(new Date(2026, 11, 2, 15));
  assert.ok(inRange(t5a, r));
  assert.ok(!inRange(mk({ created_at: new Date(2026, 11, 3, 0, 1).toISOString() }), r));

  assert.deepEqual(searchOrders(all, '#1003').map((o) => o.order_no), [1003]);
  assert.deepEqual(searchOrders(all, 't5').map((o) => o.order_no).sort(), [1001, 1002]);
  assert.ok(searchOrders(all, 'naan').length >= 3);
  assert.equal(searchOrders(all, '').length, 5);

  const doc = summaryDocket(sum, new Date(2026, 11, 2), { name: 'Aagaman', address: '', phone: '', abn: '', footer: '' }, { by: 'Rupesh', now: new Date(2026, 11, 2, 23) });
  const text = toText(doc, 80).join('\n');
  assert.ok(text.includes('DAY SUMMARY'));
  assert.ok(/NET SALES\s+\$82\.00/.test(text));
  assert.ok(/Cash in drawer \(expected\)\s+\$26\.00/.test(text));
  assert.ok(toText(doc, 80).every((l) => l.length <= 48), 'fits 80 mm paper');
  assert.ok(toEposXml(doc, 80).includes('<cut'));
  console.log('Day summary & history tests passed');
}
