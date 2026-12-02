import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
import { OrderCard } from '../components/OrderCard';
import { OrderAdjustSheet } from '../components/OrderAdjustSheet';
import { CheckoutModal } from '../components/CheckoutModal';
import { ReceiptModal } from '../components/ReceiptModal';
import { Btn, Chip } from '../components/ui';
import { useStore } from '../lib/store';
import { C, SOURCE_STYLE } from '../theme';
import type { Order, OrderSource, OrderStatus } from '../types';

// Docket rail: open tickets grouped by where the food is going (no kitchen accept/ready steps)
const COLUMNS: { key: string; title: string; match: (o: Order) => boolean }[] = [
  { key: 'dine', title: 'Dine-in', match: (o) => !!o.table_no },
  { key: 'pickup', title: 'Takeaway & pickup', match: (o) => !o.table_no && o.source !== 'ubereats' && o.source !== 'doordash' },
  { key: 'delivery', title: 'Delivery', match: (o) => o.source === 'ubereats' || o.source === 'doordash' },
];

const SIM_SOURCES: Exclude<OrderSource, 'pos'>[] = ['ubereats', 'doordash', 'qr', 'website'];

export function OrdersScreen() {
  const { orders, updateStatus, payOrders, applyDiscount, simulate, authorize, logAudit, printKitchen, live } = useStore();
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const [filter, setFilter] = useState<OrderSource | 'all'>('all');
  const [auto, setAuto] = useState(false);
  const [receiptFor, setReceiptFor] = useState<Order[] | null>(null);
  const [payFor, setPayFor] = useState<Order | null>(null);
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [, tick] = useState(0);

  // Refresh "x min ago" labels
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // Demo helper: a new online/delivery order every ~40 seconds
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => simulate(SIM_SOURCES[Math.floor(Math.random() * SIM_SOURCES.length)]), 40000);
    return () => clearInterval(t);
  }, [auto, simulate]);

  const visible = useMemo(
    () => orders.filter((o) => (filter === 'all' || o.source === filter) && o.status !== 'completed' && o.status !== 'cancelled'),
    [orders, filter],
  );
  const done = orders.filter((o) => o.status === 'completed').length;

  const card = (o: Order) => (
    <OrderCard
      key={o.id}
      order={o}
      onAdvance={(to) => updateStatus(o, to)}
      onReceipt={() => setReceiptFor([o])}
      onPay={() => setPayFor(o)}
      onAdjust={() => setAdjustId(o.id)}
      onReprint={() => printKitchen(o, 'new', undefined, 'REPRINT')}
      onCancel={async () => {
        const auth = await authorize('cancelOrder', `reject order #${o.order_no}`);
        if (!auth) return;
        await updateStatus(o, 'cancelled');
        logAudit({ action: 'Reject order', detail: `${o.source} order rejected`, amount: o.total, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null, orderNo: o.order_no });
      }}
    />
  );

  return (
    <View style={{ flex: 1, padding: 12 }}>
      {live ? null : (
      <View style={s.sim}>
        <Text style={s.simTitle}>Demo: send a test order</Text>
        <View style={s.simRow}>
          {SIM_SOURCES.map((src) => (
            <Btn key={src} small label={`+ ${SOURCE_STYLE[src].label}`} onPress={() => simulate(src)} style={{ backgroundColor: SOURCE_STYLE[src].color, borderColor: SOURCE_STYLE[src].color }} />
          ))}
          <View style={s.auto}>
            <Switch value={auto} onValueChange={setAuto} trackColor={{ true: C.brand }} />
            <Text style={{ color: C.text, fontWeight: '600' }}>Auto every 40s</Text>
          </View>
        </View>
      </View>
      )}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginVertical: 10 }}>
        <Chip label="All" active={filter === 'all'} onPress={() => setFilter('all')} />
        {(Object.keys(SOURCE_STYLE) as OrderSource[]).map((k) => (
          <Chip key={k} label={SOURCE_STYLE[k].label} color={SOURCE_STYLE[k].color} active={filter === k} onPress={() => setFilter(k)} />
        ))}
      </ScrollView>

      {visible.length === 0 ? (
        <Text style={s.empty}>
          No open dockets. {done ? `${done} finished today.` : ''}
          {live ? '' : '\nUse the buttons above to send a test Uber Eats, DoorDash, QR or website order.'}
        </Text>
      ) : wide ? (
        <View style={{ flex: 1, flexDirection: 'row', gap: 12 }}>
          {COLUMNS.map((col) => {
            const list = visible.filter(col.match);
            return (
              <View key={col.key} style={s.col}>
                <Text style={s.colTitle}>
                  {col.title} <Text style={{ color: C.muted }}>({list.length})</Text>
                </Text>
                <ScrollView>{list.map(card)}</ScrollView>
              </View>
            );
          })}
        </View>
      ) : (
        <ScrollView>{visible.map(card)}</ScrollView>
      )}

      <ReceiptModal orders={receiptFor} onClose={() => setReceiptFor(null)} />
      <OrderAdjustSheet orderId={adjustId} onClose={() => setAdjustId(null)} />
      <CheckoutModal
        visible={!!payFor}
        title={payFor ? `Order #${payFor.order_no}${payFor.customer_name ? ` · ${payFor.customer_name}` : ''}` : ''}
        orders={payFor ? [payFor] : []}
        ticket={payFor?.table_no ? { kind: 'table', tableNo: payFor.table_no, guests: payFor.guests ?? 2 } : { kind: 'takeaway' }}
        onCancel={() => setPayFor(null)}
        onDone={() => setPayFor(null)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  sim: { backgroundColor: C.card, borderRadius: 14, borderWidth: 1, borderColor: C.border, padding: 12 },
  simTitle: { fontWeight: '800', color: C.muted, marginBottom: 8 },
  simRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  auto: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 8 },
  col: { flex: 1, backgroundColor: '#E9EBEF', borderRadius: 14, padding: 10 },
  colTitle: { fontSize: 18, fontWeight: '800', color: C.text, marginBottom: 10 },
  empty: { textAlign: 'center', color: C.muted, marginTop: 60, fontSize: 16, lineHeight: 24 },
});
