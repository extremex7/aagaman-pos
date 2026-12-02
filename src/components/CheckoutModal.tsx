import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { chargedLine, discountAmount } from '../lib/checkMath';
import { type TipChoice, cashSuggestions, equalShare, methodSummary, proportional, remainingDue, seatTotals, surchargeFor, tipAmount } from '../lib/checkout';
import { receiptDocket } from '../lib/dockets';
import { lineParts } from '../lib/lineText';
import { gstOf, money, round2 } from '../lib/money';
import { can } from '../lib/permissions';
import { useStore } from '../lib/store';
import { C } from '../theme';
import type { CartLine, Discount, Order, OrderItem, Payment, PaymentMethod, Ticket } from '../types';
import { ApprovalPrompt } from './ApprovalPrompt';
import { ReceiptPreview } from './ReceiptPreview';
import { Btn, Chip } from './ui';

type Split = 'full' | 'equal' | 'seat' | 'item' | 'custom';
type Disc = { kind: Discount['kind']; value: number; reason: string; by: string; approvedBy: string | null; auth: import('../lib/store').Auth };

const DISCOUNT_PRESETS: { label: string; kind: Discount['kind']; value: number }[] = [
  { label: '10%', kind: 'percent', value: 10 },
  { label: '15%', kind: 'percent', value: 15 },
  { label: '20%', kind: 'percent', value: 20 },
  { label: '$5', kind: 'amount', value: 5 },
  { label: '$10', kind: 'amount', value: 10 },
];
const DISCOUNT_REASONS = ['Regular / VIP', 'Staff', 'Complaint', 'Promotion', 'Manager special'];

const NO_LINES: CartLine[] = [];

const lineToItem = (l: CartLine): OrderItem => ({
  item_id: l.itemId,
  name: l.name,
  variant: l.variant ?? null,
  qty: l.qty,
  unit_price: l.unitPrice,
  note: l.note ?? null,
  seat: l.seat ?? null,
  course: l.course ?? null,
  spice: l.spice ?? null,
  mods: l.mods,
});

/**
 * Full-screen checkout (Square-style).
 * Pays a whole check: existing unpaid orders (e.g. a table) and/or dishes still in the cart.
 * Supports discount, tip, split equally / by seat / by item / custom amount, and card + cash + other in any mix.
 */
export function CheckoutModal({
  visible,
  title,
  orders: liveOrders,
  pendingLines: livePending = NO_LINES,
  ticket,
  onCancel,
  onDone,
}: {
  visible: boolean;
  title: string;
  orders: Order[];
  pendingLines?: CartLine[];
  ticket: Ticket;
  onCancel: () => void;
  onDone: (paid: Order[]) => void;
}) {
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const store = useStore();
  const { currentStaff, authorize, business, placeOrder, applyDiscount, completePayment, recordPartPayment, sendReceipt, printToCounter, setSheetOpen, showToast, live } = store;
  const sheetId = useRef(`checkout-${Math.random().toString(36).slice(2)}`).current;

  const [stage, setStage] = useState<'pay' | 'cash' | 'card' | 'done'>('pay');
  const [discount, setDiscount] = useState<Disc | null>(null);
  const [discOpen, setDiscOpen] = useState(false);
  const [draft, setDraft] = useState<{ kind: Discount['kind']; value: string; reason: string }>({ kind: 'percent', value: '', reason: '' });
  const [tip, setTip] = useState<TipChoice>({ kind: 'none' });
  const [tipCustom, setTipCustom] = useState('');
  const [split, setSplit] = useState<Split>('full');
  const [parts, setParts] = useState(2);
  const [seat, setSeat] = useState<number | null | undefined>(undefined);
  const [picked, setPicked] = useState<string[]>([]);
  const [paidKeys, setPaidKeys] = useState<string[]>([]); // seats/items already paid separately
  const [custom, setCustom] = useState('');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [paidOrders, setPaidOrders] = useState<Order[] | null>(null);
  const [receiptTo, setReceiptTo] = useState('');
  const [receiptMode, setReceiptMode] = useState<'email' | 'sms'>('email');
  const [optIn, setOptIn] = useState(false);
  const [receiptMsg, setReceiptMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<string | null>(null); // who the previewed receipt went to
  const [sentTo, setSentTo] = useState<string | null>(null);
  // Freeze the bill once money is taken, so it doesn't change (or empty out) while paying
  const [snap, setSnap] = useState<{ orders: Order[]; lines: CartLine[] } | null>(null);
  // Once the first part payment is taken, the cart is sent as an order and the discount applied,
  // so the part payment can be saved against it (and isn't lost if the app closes mid-way)
  const [committed, setCommitted] = useState<Order[] | null>(null);
  const orders = snap?.orders ?? liveOrders;
  const pendingLines = snap?.lines ?? livePending;

  // Reset whenever the checkout opens; register with the sheet stack so the manager PIN prompt shows on top
  useEffect(() => {
    if (!visible) return;
    setStage('pay');
    setDiscount(null);
    setDiscOpen(false);
    setTip({ kind: 'none' });
    setTipCustom('');
    setSplit('full');
    setParts(2);
    setSeat(undefined);
    setPicked([]);
    setPaidKeys([]);
    setCustom('');
    setPayments([]);
    setCash('');
    setPaidOrders(null);
    setReceiptTo(liveOrders.find((o) => o.customer_email)?.customer_email ?? '');
    setReceiptMode('email');
    setOptIn(false);
    setReceiptMsg(null);
    setSnap(null);
    setCommitted(null);
    // Part of this bill was already paid (e.g. split bill interrupted): carry on from there
    const first = [...liveOrders].sort((a, b) => a.order_no - b.order_no)[0];
    if (first && first.payment_status === 'unpaid' && first.payments?.length) {
      setPayments(first.payments);
      if (first.tip) setTip({ kind: 'amount', value: first.tip });
      if (!livePending.length) {
        setCommitted(liveOrders);
        setSnap({ orders: liveOrders, lines: [] });
      }
    }
    setPreview(null);
    setSentTo(null);
    setSheetOpen(sheetId, true);
    return () => setSheetOpen(sheetId, false);
  }, [visible]);

  // ---------- the bill ----------
  const items: OrderItem[] = useMemo(() => [...orders.flatMap((o) => o.items), ...pendingLines.map(lineToItem)], [orders, pendingLines]);
  const base = round2(items.reduce((t, i) => t + chargedLine(i), 0)); // before discount
  const existingDisc = round2(orders.reduce((t, o) => t + (o.discount?.amount ?? 0), 0));
  const discAmt = discount ? discountAmount(base, discount.kind, discount.value) : existingDisc;
  const food = round2(base - discAmt);
  const tipAmt = tipAmount(food, tip);
  const totalWithTip = round2(food + tipAmt);
  const paidSoFar = round2(payments.reduce((t, p) => t + p.amount, 0));
  const remaining = remainingDue(totalWithTip, payments);
  const surchargePct = business.cardSurchargePct ?? 0;
  const locked = payments.length > 0; // discount/tip fixed once money is taken

  const seats = useMemo(() => seatTotals(items), [items]);
  const itemKeys = items.map((i, idx) => `${idx}`);
  const shareOf = (foodPart: number) => {
    // a seat/item share of the bill, including its share of any discount and tip
    const afterDisc = proportional(foodPart, base, discAmt);
    return round2(afterDisc + (food > 0 ? (tipAmt * afterDisc) / food : 0));
  };

  const equalPaid = payments.filter((p) => p.label?.includes(' of ')).length;
  let thisAmount = remaining;
  let thisLabel: string | null = null;
  if (split === 'equal') {
    thisAmount = equalShare(remaining, Math.max(1, parts - equalPaid));
    thisLabel = `${Math.min(parts, equalPaid + 1)} of ${parts}`;
  } else if (split === 'seat' && seat !== undefined) {
    const amt = seats.find((x) => x.seat === seat)?.amount ?? 0;
    thisAmount = shareOf(amt);
    thisLabel = seat === null ? 'Shared dishes' : `Seat ${seat}`;
  } else if (split === 'item' && picked.length) {
    const amt = round2(picked.reduce((t, k) => t + chargedLine(items[Number(k)]), 0));
    thisAmount = shareOf(amt);
    thisLabel = `${picked.length} dish${picked.length === 1 ? '' : 'es'}`;
  } else if (split === 'custom') {
    thisAmount = Number(custom.replace(/[^0-9.]/g, '')) || 0;
    thisLabel = 'Part payment';
  }
  thisAmount = round2(Math.min(Math.max(0, thisAmount), remaining));
  // if this is the last bit (within a cent or two), take it all
  if (remaining - thisAmount > 0 && remaining - thisAmount < 0.05) thisAmount = remaining;
  const cardSurcharge = surchargeFor(thisAmount, surchargePct);
  const canPay = thisAmount > 0 && !busy && (split !== 'seat' || seat !== undefined) && (split !== 'item' || picked.length > 0);

  // ---------- payments ----------
  async function addPayment(method: PaymentMethod, extra: Partial<Payment> = {}) {
    if (!currentStaff || busy) return;
    const p: Payment = {
      method,
      amount: thisAmount,
      surcharge: method === 'Card' ? cardSurcharge : 0,
      label: remaining - thisAmount <= 0.001 && payments.length === 0 ? null : thisLabel,
      by: currentStaff.name,
      at: new Date().toISOString(),
      ...extra,
    };
    const next = [...payments, p];
    if (!snap) setSnap({ orders, lines: pendingLines });
    setPayments(next);
    if (split === 'seat' && seat !== undefined) setPaidKeys((k) => [...k, `seat:${seat}`]);
    if (split === 'item') {
      setPaidKeys((k) => [...k, ...picked.map((x) => `item:${x}`)]);
      setPicked([]);
    }
    setSeat(undefined);
    setCustom('');
    setCash('');
    if (remainingDue(totalWithTip, next) <= 0) await finish(next);
    else {
      setBusy(true);
      const list = await commit();
      if (list) await recordPartPayment(list, { payments: next, tip: tipAmt });
      setBusy(false);
      setStage('pay');
    }
  }

  /** Send the cart as an order and apply the discount (once), so payments can be saved against real orders. */
  async function commit(paymentMethod: string | null = null): Promise<Order[] | null> {
    if (committed) return committed;
    let list = [...orders];
    if (pendingLines.length) {
      const o = await placeOrder(pendingLines, { paymentMethod, ticket });
      if (!o) {
        showToast('Could not save the order');
        return null;
      }
      list.push(o);
    }
    if (discount) list = await applyDiscount(list, { kind: discount.kind, value: discount.value, reason: discount.reason }, discount.auth);
    setCommitted(list);
    setSnap({ orders: list, lines: [] });
    return list;
  }

  async function finish(all: Payment[]) {
    setBusy(true);
    const summary = methodSummary(all);
    const list = await commit(summary);
    if (!list) {
      setBusy(false);
      return;
    }
    const paid = await completePayment(list, { payments: all, tip: tipAmt, summary, closeTable: ticket.kind === 'table' });
    setPaidOrders(paid);
    setBusy(false);
    setStage('done');
  }

  async function payCard() {
    setStage('card');
    if (live) return; // live: staff confirm once the card terminal shows "Approved"
    setBusy(true);
    await new Promise((r) => setTimeout(r, 1200)); // demo: card terminal approves
    setBusy(false);
    await addPayment('Card');
  }

  async function applyDraft() {
    const v = Number(draft.value) || 0;
    if (!(v > 0) || !draft.reason) return;
    const auth = await authorize('discount', `give a ${draft.kind === 'percent' ? `${v}%` : money(v)} discount`);
    if (!auth) return;
    setDiscount({ kind: draft.kind, value: v, reason: draft.reason, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null, auth });
    setDiscOpen(false);
  }

  function tryClose() {
    if (stage === 'done' && paidOrders) return onDone(paidOrders);
    if (payments.length) return showToast('Finish taking payment first — part of the bill has been paid');
    onCancel();
  }

  // ---------- receipt ----------
  const changeDue = payments.filter((p) => p.method === 'Cash').reduce((t, p) => t + (p.change ?? 0), 0);
  const charged = round2(totalWithTip + payments.reduce((t, p) => t + p.surcharge, 0));

  async function sendReceiptNow() {
    if (!paidOrders) return;
    const v = receiptMode === 'sms' ? receiptTo.replace(/[\s()-]/g, '') : receiptTo.trim();
    const ok = receiptMode === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) : /^(\+?61|0)4\d{8}$/.test(v);
    if (!ok) return setReceiptMsg({ ok: false, text: receiptMode === 'email' ? 'Check the email address' : 'Enter an Australian mobile, e.g. 0412 345 678' });
    setBusy(true);
    const r = await sendReceipt(paidOrders, receiptMode === 'email' ? { email: v, marketingOptIn: optIn } : { phone: v, marketingOptIn: optIn });
    setBusy(false);
    setReceiptMsg(r.ok ? { ok: true, text: live ? `Receipt sent to ${v} ✓` : `Receipt ready for ${v} ✓ (demo mode — not actually sent)` } : { ok: false, text: r.error });
    if (r.ok) {
      setSentTo(v);
      if (!live) setPreview(v); // demo: show what the customer would get
    }
  }

  if (!visible) return null;

  // ---------- left: summary ----------
  const summary = (
    <View style={[s.summary, wide ? { width: 400 } : { maxHeight: '42%', borderRightWidth: 0, borderBottomWidth: 1 }]}>
      <Text style={s.sumTitle}>{title}</Text>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }}>
        {items.map((i, idx) =>
          i.voided ? null : (
            <View key={idx} style={[s.line, paidKeys.includes(`item:${idx}`) && { opacity: 0.4 }]}>
              <Text style={s.qty}>{i.qty}</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.lname}>
                  {i.name}
                  {i.comped ? <Text style={{ color: C.good }}> · comp</Text> : null}
                </Text>
                {lineParts(i).length ? <Text style={s.lsub}>{lineParts(i).map((p) => p.text).join(' · ')}</Text> : null}
              </View>
              <Text style={s.lprice}>{money(chargedLine(i))}</Text>
            </View>
          ),
        )}
      </ScrollView>
      <View style={s.totals}>
        <Row label="Subtotal" value={money(base)} />
        {discAmt ? <Row label={`Discount${discount ? ` (${discount.reason})` : ''}`} value={`−${money(discAmt)}`} color={C.good} /> : null}
        {tipAmt ? <Row label="Tip" value={money(tipAmt)} /> : null}
        {payments.some((p) => p.surcharge) ? <Row label={`Card surcharge (${surchargePct}%)`} value={money(payments.reduce((t, p) => t + p.surcharge, 0))} /> : null}
        <Row label="Total" value={money(totalWithTip)} big />
        <Row label="Includes GST" value={money(gstOf(food))} muted />
        {payments.map((p, i) => (
          <Row key={i} label={`${p.method}${p.label ? ` · ${p.label}` : ''}`} value={`−${money(p.amount)}`} color={C.good} />
        ))}
        {payments.length ? <Row label="Left to pay" value={money(remaining)} big /> : null}
      </View>
    </View>
  );

  // ---------- right: steps ----------
  const payPanel = (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={s.payWrap} keyboardShouldPersistTaps="handled">
      <Text style={s.dueLabel}>{payments.length ? 'Left to pay' : 'Amount due'}</Text>
      <Text style={s.due}>{money(remaining)}</Text>
      {paidSoFar ? <Text style={s.dueSub}>Paid so far {money(paidSoFar)}</Text> : null}

      {/* Discount */}
      <Section title="Discount" right={!can(currentStaff?.role, 'discount') ? '🔒 manager' : undefined}>
        {discount ? (
          <View style={s.discBox}>
            <Text style={{ flex: 1, color: C.good, fontWeight: '800' }}>
              {discount.kind === 'percent' ? `${discount.value}%` : money(discount.value)} off · {discount.reason}
              {discount.approvedBy ? ` (approved by ${discount.approvedBy})` : ''}
            </Text>
            {!locked ? <Btn small kind="ghost" label="Remove" onPress={() => setDiscount(null)} /> : null}
          </View>
        ) : discOpen ? (
          <View style={s.box}>
            <View style={s.wrap}>
              {DISCOUNT_PRESETS.map((p) => (
                <Chip key={p.label} label={p.label} active={draft.kind === p.kind && Number(draft.value) === p.value} onPress={() => setDraft((d) => ({ ...d, kind: p.kind, value: String(p.value) }))} />
              ))}
            </View>
            <View style={[s.wrap, { marginTop: 8 }]}>
              {DISCOUNT_REASONS.map((r) => (
                <Chip key={r} label={r} active={draft.reason === r} onPress={() => setDraft((d) => ({ ...d, reason: r }))} />
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <Btn small kind="secondary" label="Cancel" onPress={() => setDiscOpen(false)} style={{ flex: 1 }} />
              <Btn small label="Apply discount" disabled={!Number(draft.value) || !draft.reason} onPress={applyDraft} style={{ flex: 2 }} />
            </View>
          </View>
        ) : (
          <Btn small kind="secondary" label="+ Add discount" disabled={locked} onPress={() => setDiscOpen(true)} style={{ alignSelf: 'flex-start' }} />
        )}
      </Section>

      {/* Tip */}
      <Section title="Tip">
        <View style={s.wrap}>
          <Chip label="No tip" active={tip.kind === 'none'} onPress={() => !locked && setTip({ kind: 'none' })} />
          {[5, 10, 15].map((p) => (
            <Chip key={p} label={`${p}% · ${money(tipAmount(food, { kind: 'percent', value: p }))}`} active={tip.kind === 'percent' && tip.value === p} onPress={() => !locked && setTip({ kind: 'percent', value: p })} />
          ))}
          <TextInput
            value={tipCustom}
            editable={!locked}
            onChangeText={(v) => {
              const clean = v.replace(/[^0-9.]/g, '');
              setTipCustom(clean);
              setTip(Number(clean) > 0 ? { kind: 'amount', value: Number(clean) } : { kind: 'none' });
            }}
            placeholder="$ other"
            placeholderTextColor={C.muted}
            keyboardType="decimal-pad"
            style={[s.smallInput, tip.kind === 'amount' && { borderColor: C.brand }]}
          />
        </View>
      </Section>

      {/* Split */}
      <Section title="Split the bill">
        <View style={s.wrap}>
          <Chip label="Pay in full" active={split === 'full'} onPress={() => setSplit('full')} />
          <Chip label="Split equally" active={split === 'equal'} onPress={() => setSplit('equal')} />
          {seats.some((x) => x.seat !== null) ? <Chip label="By seat" active={split === 'seat'} onPress={() => setSplit('seat')} /> : null}
          <Chip label="By dish" active={split === 'item'} onPress={() => setSplit('item')} />
          <Chip label="Custom amount" active={split === 'custom'} onPress={() => setSplit('custom')} />
        </View>
        {split === 'equal' ? (
          <View style={s.stepRow}>
            <Text style={s.stepLabel}>Ways</Text>
            <Pressable onPress={() => setParts((p) => Math.max(Math.max(2, equalPaid + 1), p - 1))} style={s.stepBtn} accessibilityLabel="Fewer ways">
              <Ionicons name="remove" size={20} color={C.text} />
            </Pressable>
            <Text style={s.stepNum}>{parts}</Text>
            <Pressable onPress={() => setParts((p) => Math.min(20, p + 1))} style={s.stepBtn} accessibilityLabel="More ways">
              <Ionicons name="add" size={20} color={C.text} />
            </Pressable>
            <Text style={s.stepHint}>
              {equalPaid ? `${equalPaid} paid · ` : ''}
              {money(thisAmount)} each
            </Text>
          </View>
        ) : null}
        {split === 'seat' ? (
          <View style={[s.wrap, { marginTop: 10 }]}>
            {seats.map((x) => {
              const key = `seat:${x.seat}`;
              const done = paidKeys.includes(key);
              return (
                <Chip
                  key={key}
                  label={`${x.seat === null ? 'Shared' : `Seat ${x.seat}`} · ${money(shareOf(x.amount))}${done ? ' ✓' : ''}`}
                  active={seat === x.seat}
                  onPress={() => !done && setSeat(x.seat)}
                />
              );
            })}
          </View>
        ) : null}
        {split === 'item' ? (
          <View style={{ marginTop: 10 }}>
            {items.map((i, idx) => {
              if (i.voided) return null;
              const k = itemKeys[idx];
              const done = paidKeys.includes(`item:${k}`);
              const on = picked.includes(k);
              return (
                <Pressable
                  key={k}
                  disabled={done}
                  onPress={() => setPicked((p) => (on ? p.filter((x) => x !== k) : [...p, k]))}
                  style={[s.pickRow, on && { borderColor: C.brand, backgroundColor: '#F1F2F4' }, done && { opacity: 0.4 }]}
                >
                  <Ionicons name={done ? 'checkmark-done' : on ? 'checkbox' : 'square-outline'} size={22} color={on ? C.brand : C.muted} />
                  <Text style={{ flex: 1, color: C.text, fontWeight: '600' }}>
                    {i.qty}× {i.name}
                  </Text>
                  <Text style={{ fontWeight: '700' }}>{money(chargedLine(i))}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {split === 'custom' ? (
          <TextInput value={custom} onChangeText={setCustom} placeholder="Amount for this payment" placeholderTextColor={C.muted} keyboardType="decimal-pad" style={[s.input, { marginTop: 10 }]} />
        ) : null}
      </Section>

      {/* Pay */}
      <Section title={`This payment · ${money(thisAmount)}${thisLabel && split !== 'full' ? ` (${thisLabel})` : ''}`}>
        <View style={s.methods}>
          <Pressable disabled={!canPay} onPress={payCard} style={({ pressed }) => [s.method, s.methodPrimary, !canPay && s.disabled, pressed && { opacity: 0.85 }]}>
            <Ionicons name="card" size={28} color="#fff" />
            <Text style={[s.methodText, { color: '#fff' }]}>Card</Text>
            <Text style={[s.methodSub, { color: '#ffffffcc' }]}>
              {money(round2(thisAmount + cardSurcharge))}
              {cardSurcharge ? ` incl. ${surchargePct}% surcharge` : ''}
            </Text>
          </Pressable>
          <Pressable disabled={!canPay} onPress={() => setStage('cash')} style={({ pressed }) => [s.method, !canPay && s.disabled, pressed && { opacity: 0.85 }]}>
            <Ionicons name="cash" size={28} color={C.good} />
            <Text style={s.methodText}>Cash</Text>
            <Text style={s.methodSub}>{money(thisAmount)}</Text>
          </Pressable>
          <Pressable disabled={!canPay} onPress={() => addPayment('Other', { label: thisLabel ? `${thisLabel} · voucher/transfer` : 'Voucher / transfer' })} style={({ pressed }) => [s.method, !canPay && s.disabled, pressed && { opacity: 0.85 }]}>
            <Ionicons name="gift" size={28} color={C.text} />
            <Text style={s.methodText}>Other</Text>
            <Text style={s.methodSub}>Voucher / transfer</Text>
          </Pressable>
        </View>
      </Section>
    </ScrollView>
  );

  const tendered = Number(cash.replace(/[^0-9.]/g, '')) || 0;
  const change = round2(tendered - thisAmount);
  const cashPanel = (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={s.payWrap} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => setStage('pay')} style={s.back}>
        <Ionicons name="chevron-back" size={20} color={C.text} />
        <Text style={{ fontWeight: '700', color: C.text }}>Back</Text>
      </Pressable>
      <Text style={s.dueLabel}>Cash due</Text>
      <Text style={s.due}>{money(thisAmount)}</Text>
      <Text style={[s.dueSub, { marginBottom: 14 }]}>Cash handed over</Text>
      <View style={s.wrap}>
        {cashSuggestions(thisAmount).map((v) => (
          <Pressable key={v} onPress={() => setCash(v.toFixed(2))} style={[s.note, Number(cash) === v && { borderColor: C.brand, backgroundColor: '#F1F2F4' }]}>
            <Text style={s.noteText}>{v === thisAmount ? 'Exact' : money(v)}</Text>
            {v === thisAmount ? <Text style={s.methodSub}>{money(v)}</Text> : null}
          </Pressable>
        ))}
      </View>
      <TextInput value={cash} onChangeText={setCash} placeholder="Other amount" placeholderTextColor={C.muted} keyboardType="decimal-pad" style={[s.input, { marginTop: 12, fontSize: 22 }]} />
      {tendered > 0 ? (
        <Text style={[s.change, { color: change >= 0 ? C.good : C.danger }]}>{change >= 0 ? `Change: ${money(change)}` : `Short by ${money(-change)}`}</Text>
      ) : null}
      <Btn
        label={tendered > 0 && change >= 0 ? `Cash received · give ${money(change)} change` : 'Cash received'}
        kind="good"
        disabled={tendered <= 0 || change < 0 || busy}
        loading={busy}
        onPress={() => addPayment('Cash', { tendered: round2(tendered), change: round2(change) })}
        style={{ marginTop: 16 }}
      />
    </ScrollView>
  );

  const cardPanel = (
    <View style={[s.payWrap, { flex: 1, alignItems: 'center', justifyContent: 'center' }]}>
      <Ionicons name="phone-portrait-outline" size={72} color={C.text} />
      <Text style={[s.due, { fontSize: 40 }]}>{money(round2(thisAmount + cardSurcharge))}</Text>
      {live ? (
        <>
          <Text style={s.dueSub}>Key this amount into the card terminal and let the customer tap, insert or swipe.</Text>
          <Text style={[s.dueSub, { marginTop: 4, fontWeight: '800' }]}>Only tap Approved once the terminal says APPROVED.</Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 24, alignSelf: 'stretch' }}>
            <Btn label="Declined / cancel" kind="secondary" onPress={() => setStage('pay')} style={{ flex: 1 }} disabled={busy} />
            <Btn label="✓ Approved" kind="good" onPress={() => addPayment('Card')} style={{ flex: 2 }} loading={busy} />
          </View>
        </>
      ) : (
        <>
          <Text style={s.dueSub}>Tap, insert or swipe on the card terminal</Text>
          <ActivityIndicator color={C.brand} style={{ marginTop: 20 }} />
          <Text style={[s.dueSub, { marginTop: 8 }]}>Demo: approves automatically</Text>
        </>
      )}
    </View>
  );

  const donePanel = (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.payWrap, { alignItems: 'center' }]} keyboardShouldPersistTaps="handled">
      <View style={s.tick}>
        <Ionicons name="checkmark" size={56} color="#fff" />
      </View>
      <Text style={s.paidTitle}>Paid {money(charged)}</Text>
      <Text style={s.dueSub}>{methodSummary(payments)}</Text>
      {changeDue > 0 ? <Text style={s.changeBig}>Change {money(changeDue)}</Text> : null}

      <Text style={[s.secTitle, { alignSelf: 'stretch', marginTop: 24 }]}>Receipt</Text>
      <View style={{ flexDirection: 'row', gap: 8, alignSelf: 'stretch' }}>
        <Btn
          label="🖨 Print"
          kind="secondary"
          onPress={async () => {
            if (!paidOrders) return;
            const e = await printToCounter(receiptDocket(paidOrders, business, { server: currentStaff?.name }));
            setReceiptMsg(e?.status === 'failed' ? { ok: false, text: `Not printed: ${e.error}` } : { ok: true, text: e?.status === 'printed' ? 'Receipt printed ✓' : 'Receipt sent to print preview' });
          }}
          style={{ flex: 1 }}
        />
        <Btn label="✉ Email" kind={receiptMode === 'email' ? 'primary' : 'secondary'} onPress={() => { setReceiptMode('email'); setReceiptMsg(null); setSentTo(null); }} style={{ flex: 1 }} />
        <Btn label="💬 Text" kind={receiptMode === 'sms' ? 'primary' : 'secondary'} onPress={() => { setReceiptMode('sms'); setReceiptTo(''); setReceiptMsg(null); setSentTo(null); }} style={{ flex: 1 }} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, alignSelf: 'stretch', marginTop: 10 }}>
        <TextInput
          value={receiptTo}
          onChangeText={(v) => { setReceiptTo(v); setReceiptMsg(null); }}
          placeholder={receiptMode === 'email' ? 'customer@email.com' : '04xx xxx xxx'}
          placeholderTextColor={C.muted}
          keyboardType={receiptMode === 'email' ? 'email-address' : 'phone-pad'}
          autoCapitalize="none"
          autoCorrect={false}
          style={[s.input, { flex: 1 }]}
          accessibilityLabel={receiptMode === 'email' ? 'Receipt email' : 'Receipt mobile'}
        />
        <Btn label="Send" onPress={sendReceiptNow} disabled={!receiptTo.trim()} loading={busy} />
      </View>
      <Pressable onPress={() => setOptIn((v) => !v)} style={s.check} accessibilityRole="checkbox" accessibilityState={{ checked: optIn }}>
        <Ionicons name={optIn ? 'checkbox' : 'square-outline'} size={22} color={optIn ? C.brand : C.muted} />
        <Text style={{ flex: 1, color: C.text }}>Customer agrees to receive offers and news</Text>
      </Pressable>
      {receiptMsg ? <Text style={{ color: receiptMsg.ok ? C.good : C.danger, fontWeight: '700', marginTop: 8, alignSelf: 'stretch' }}>{receiptMsg.text}</Text> : null}
      {sentTo ? (
        <Pressable onPress={() => setPreview(sentTo)} style={{ alignSelf: 'stretch', marginTop: 6 }}>
          <Text style={{ color: C.brand, fontWeight: '700', textDecorationLine: 'underline' }}>See what the customer gets</Text>
        </Pressable>
      ) : null}

      <Btn label="Done" onPress={() => paidOrders && onDone(paidOrders)} style={{ alignSelf: 'stretch', marginTop: 24 }} />
    </ScrollView>
  );

  return (
    <Modal visible animationType="slide" onRequestClose={tryClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={s.screen}>
        <View style={s.top}>
          <Pressable onPress={tryClose} hitSlop={10} accessibilityLabel={stage === 'done' ? 'Done' : 'Close checkout'} style={s.close}>
            <Ionicons name={stage === 'done' ? 'checkmark' : 'close'} size={26} color={C.text} />
          </Pressable>
          <Text style={s.topTitle}>Checkout</Text>
          <Text style={s.topSub}>{currentStaff ? `Served by ${currentStaff.name}` : ''}</Text>
        </View>
        <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column' }}>
          {wide || stage === 'pay' ? summary : null}
          <View style={{ flex: 1 }}>
            {busy && stage === 'pay' ? <ActivityIndicator style={{ marginTop: 40 }} color={C.brand} /> : null}
            {stage === 'pay' ? payPanel : stage === 'cash' ? cashPanel : stage === 'card' ? cardPanel : donePanel}
          </View>
        </View>
      </View>
      {preview && paidOrders ? <ReceiptPreview orders={paidOrders} mode={receiptMode} to={preview} onClose={() => setPreview(null)} /> : null}
      <ApprovalPrompt hostId={sheetId} />
    </Modal>
  );
}

function Section({ title, right, children }: { title: string; right?: string; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 22, alignSelf: 'stretch' }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={s.secTitle}>{title}</Text>
        {right ? <Text style={[s.secTitle, { color: C.warn }]}>{right}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function Row({ label, value, big, muted, color }: { label: string; value: string; big?: boolean; muted?: boolean; color?: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: big ? 8 : 3 }}>
      <Text style={[{ color: muted ? C.muted : color ?? C.text, fontSize: big ? 20 : 15, fontWeight: big ? '800' : '500' }]}>{label}</Text>
      <Text style={[{ color: muted ? C.muted : color ?? C.text, fontSize: big ? 20 : 15, fontWeight: big ? '800' : '600' }]}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg, paddingTop: 20 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: C.card, borderBottomWidth: 1, borderColor: C.border },
  close: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' },
  topTitle: { fontSize: 20, fontWeight: '800', color: C.text },
  topSub: { marginLeft: 'auto', color: C.muted, fontWeight: '600' },
  summary: { backgroundColor: C.card, borderRightWidth: 1, borderColor: C.border, padding: 18, maxHeight: '100%' },
  sumTitle: { fontSize: 18, fontWeight: '800', color: C.text, marginBottom: 10 },
  line: { flexDirection: 'row', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderColor: C.border },
  qty: { width: 22, fontWeight: '800', color: C.text, fontSize: 15 },
  lname: { fontWeight: '700', color: C.text, fontSize: 15 },
  lsub: { color: C.muted, fontSize: 12, marginTop: 2 },
  lprice: { fontWeight: '700', color: C.text },
  totals: { borderTopWidth: 1, borderColor: C.border, paddingTop: 10 },
  payWrap: { padding: 24, maxWidth: 720, width: '100%', alignSelf: 'center' },
  dueLabel: { color: C.muted, fontWeight: '700', textTransform: 'uppercase', fontSize: 13 },
  due: { fontSize: 52, fontWeight: '800', color: C.text, marginTop: 2 },
  dueSub: { color: C.muted, fontSize: 15 },
  secTitle: { fontSize: 12, fontWeight: '800', color: C.muted, textTransform: 'uppercase', marginBottom: 8 },
  box: { backgroundColor: C.card, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: C.border },
  discBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#E7F4EC', borderRadius: 12, padding: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  smallInput: { minWidth: 100, backgroundColor: C.card, borderRadius: 999, borderWidth: 1, borderColor: C.border, paddingVertical: 8, paddingHorizontal: 14, fontSize: 14, color: C.text },
  input: { backgroundColor: C.card, borderRadius: 12, borderWidth: 1.5, borderColor: C.border, padding: 14, fontSize: 17, color: C.text },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  stepLabel: { fontWeight: '700', color: C.text, marginRight: 6 },
  stepBtn: { width: 40, height: 40, borderRadius: 10, backgroundColor: C.card, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },
  stepNum: { width: 36, textAlign: 'center', fontWeight: '800', fontSize: 20, color: C.text },
  stepHint: { color: C.muted, marginLeft: 10, fontWeight: '600' },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.card, marginBottom: 6 },
  methods: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  method: { flex: 1, minWidth: 150, alignItems: 'center', paddingVertical: 20, borderRadius: 16, backgroundColor: C.card, borderWidth: 1.5, borderColor: C.border, gap: 4 },
  methodPrimary: { backgroundColor: C.brand, borderColor: C.brand },
  methodText: { fontSize: 18, fontWeight: '800', color: C.text },
  methodSub: { color: C.muted, fontSize: 13, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 14 },
  note: { minWidth: 110, alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.card },
  noteText: { fontSize: 18, fontWeight: '800', color: C.text },
  change: { fontSize: 24, fontWeight: '800', marginTop: 12 },
  tick: { width: 96, height: 96, borderRadius: 48, backgroundColor: C.good, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  paidTitle: { fontSize: 36, fontWeight: '800', color: C.text, marginTop: 14 },
  changeBig: { fontSize: 28, fontWeight: '800', color: C.good, marginTop: 10 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, alignSelf: 'stretch' },
});
