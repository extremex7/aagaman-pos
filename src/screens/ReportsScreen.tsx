import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { ReceiptModal } from '../components/ReceiptModal';
import { Badge, Btn, Chip } from '../components/ui';
import { money } from '../lib/money';
import { can } from '../lib/permissions';
import { type Tally, daySummary, searchOrders, summaryDocket } from '../lib/reports';
import { useStore } from '../lib/store';
import { C, SOURCE_STYLE } from '../theme';
import type { Order } from '../types';

type Tab = 'summary' | 'history';
type Filter = 'all' | 'paid' | 'unpaid' | 'cancelled';

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const shift = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });

/** Day summary (sales, payments, tips, GST — printable) and order history with receipt reprints. */
export function ReportsScreen() {
  const { fetchOrdersForDay, orders: liveOrders, menu, business, currentStaff, authorize, printToCounter, printKitchen, showToast, live } = useStore();
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const [tab, setTab] = useState<Tab>(can(currentStaff?.role, 'viewReports') ? 'summary' : 'history');
  const [day, setDay] = useState(() => new Date());
  const [list, setList] = useState<Order[]>([]);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [receiptFor, setReceiptFor] = useState<Order[] | null>(null);
  const [printing, setPrinting] = useState(false);
  const isToday = sameDay(day, new Date());

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetchOrdersForDay(day);
    setList(r.orders);
    setOffline(r.offline);
    setLoading(false);
  }, [day, fetchOrdersForDay]);

  useEffect(() => {
    load();
  }, [load]);

  // Today's numbers follow new orders and payments as they happen
  useEffect(() => {
    if (!isToday) return;
    setList((prev) => {
      const byId = new Map(prev.map((o) => [o.id, o]));
      const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
      for (const o of liveOrders) if (new Date(o.created_at).getTime() >= start) byId.set(o.id, o);
      return [...byId.values()];
    });
  }, [liveOrders, isToday, day]);

  const summary = useMemo(() => daySummary(list, menu), [list, menu]);
  const shown = useMemo(
    () =>
      searchOrders(list, query).filter((o) =>
        filter === 'all' ? true : filter === 'cancelled' ? o.status === 'cancelled' : filter === 'paid' ? o.payment_status === 'paid' && o.status !== 'cancelled' : o.payment_status === 'unpaid' && o.status !== 'cancelled',
      ),
    [list, query, filter],
  );

  async function openSummary() {
    if (await authorize('viewReports', 'see the day summary')) setTab('summary');
  }

  async function printSummary() {
    setPrinting(true);
    const e = await printToCounter(summaryDocket(summary, day, business, { by: currentStaff?.name }));
    setPrinting(false);
    if (!e) showToast('No printer set up for bills — see Printers & dockets');
    else showToast(e.status === 'failed' ? `Not printed: ${e.error}` : e.status === 'printed' ? 'Day summary printed ✓' : 'Day summary sent to print preview (no printer connected)');
  }

  const dayLabel = isToday ? 'Today' : sameDay(day, shift(new Date(), -1)) ? 'Yesterday' : day.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <View style={{ flex: 1 }}>
      <View style={s.bar}>
        <View style={s.tabs}>
          <Chip label="Day summary" active={tab === 'summary'} onPress={tab === 'summary' ? undefined : openSummary} />
          <Chip label="Order history" active={tab === 'history'} onPress={() => setTab('history')} />
        </View>
        <View style={s.dayNav}>
          <Pressable onPress={() => setDay((d) => shift(d, -1))} hitSlop={8} accessibilityLabel="Previous day">
            <Ionicons name="chevron-back" size={26} color={C.brand} />
          </Pressable>
          <Text style={s.day}>{dayLabel}</Text>
          <Pressable onPress={() => !isToday && setDay((d) => shift(d, 1))} hitSlop={8} accessibilityLabel="Next day" style={{ opacity: isToday ? 0.3 : 1 }}>
            <Ionicons name="chevron-forward" size={26} color={C.brand} />
          </Pressable>
          {!isToday ? <Btn small kind="secondary" label="Today" onPress={() => setDay(new Date())} /> : null}
          <Pressable onPress={load} hitSlop={8} accessibilityLabel="Refresh">
            <Ionicons name="refresh" size={22} color={C.muted} />
          </Pressable>
        </View>
      </View>
      {offline ? (
        <Text style={s.offline}>No internet — showing only the orders saved on this iPad{live ? '. Orders from the other iPad appear once the connection is back.' : '.'}</Text>
      ) : null}

      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={C.brand} size="large" />
      ) : tab === 'summary' ? (
        <ScrollView contentContainerStyle={s.wrap}>
          <View style={s.tiles}>
            <Tile label="Net sales" value={money(summary.net)} big />
            <Tile label="Total collected" value={money(summary.collected)} big />
            <Tile label="Orders" value={String(summary.orders)} />
            <Tile label="Average order" value={money(summary.average)} />
            <Tile label="Tips" value={money(summary.tips)} />
            <Tile label="GST (included)" value={money(summary.gst)} />
            <Tile label="Cash expected in drawer" value={money(summary.cash)} />
            <Tile label="Still unpaid" value={`${summary.open.count} · ${money(summary.open.amount)}`} warn={summary.open.count > 0} />
          </View>
          <Btn label="Print day summary" onPress={printSummary} loading={printing} style={{ alignSelf: 'flex-start', marginTop: 4 }} />

          <View style={[s.cols, !wide && { flexDirection: 'column' }]}>
            <View style={{ flex: 1, gap: 14 }}>
              <Card title="Sales">
                <Line l="Gross sales" r={money(summary.gross)} />
                <Line l="Comps" r={`−${money(summary.comps)}`} />
                <Line l="Discounts" r={`−${money(summary.discounts)}`} />
                <Line l="Net sales" r={money(summary.net)} bold />
                <Line l="Tips" r={money(summary.tips)} />
                <Line l="Card surcharges" r={money(summary.surcharges)} />
              </Card>
              <TallyCard title="Payments" list={summary.byPayment} />
              <TallyCard title="Sales by type" list={summary.bySource} />
              <Card title="Exceptions">
                <Line l={`Voided items (${summary.voids.count})`} r={money(summary.voids.amount)} />
                <Line l={`Cancelled orders (${summary.cancelled.count})`} r={money(summary.cancelled.amount)} />
                <Line l={`Still unpaid (${summary.open.count})`} r={money(summary.open.amount)} bold={summary.open.count > 0} />
              </Card>
              <TallyCard title="Payments taken by" list={summary.byStaff} />
            </View>
            <View style={{ flex: 1, gap: 14 }}>
              <TallyCard title="Sales by category" list={summary.byCategory} />
              <Card title="Top items">
                {summary.topItems.length ? summary.topItems.map((t) => <Line key={t.label} l={`${t.count}× ${t.label}`} r={money(t.amount)} />) : <Text style={s.none}>No sales yet</Text>}
              </Card>
              <HourCard list={summary.byHour} />
            </View>
          </View>
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: 12 }}>
          <View style={s.searchRow}>
            <Ionicons name="search" size={18} color={C.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Order #, table (t5), name, phone or dish"
              placeholderTextColor={C.muted}
              style={s.search}
              autoCorrect={false}
              clearButtonMode="while-editing"
            />
          </View>
          <View style={[s.tabs, { marginVertical: 8 }]}>
            {(['all', 'paid', 'unpaid', 'cancelled'] as Filter[]).map((f) => (
              <Chip key={f} label={f === 'all' ? `All (${list.length})` : f[0].toUpperCase() + f.slice(1)} active={filter === f} onPress={() => setFilter(f)} />
            ))}
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
            {shown.length === 0 ? <Text style={s.none}>No orders{query ? ' match that search' : ' on this day'}.</Text> : null}
            {shown.map((o) => (
              <Pressable key={o.id} onPress={() => setReceiptFor([o])} style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}>
                <View style={{ width: 70 }}>
                  <Text style={s.no}>#{o.order_no}</Text>
                  <Text style={s.sub}>{timeOf(o.created_at)}</Text>
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    <Badge label={o.source === 'pos' ? (o.table_no ? `Table ${o.table_no}` : 'Takeaway') : SOURCE_STYLE[o.source].label} color={SOURCE_STYLE[o.source].color} />
                    {o.status === 'cancelled' ? (
                      <Badge label="Cancelled" color={C.danger} />
                    ) : o.payment_status === 'paid' ? (
                      <Badge label={`Paid · ${o.payment_method ?? ''}`} color={C.good} />
                    ) : (
                      <Badge label="Unpaid" color={C.warn} />
                    )}
                  </View>
                  <Text style={s.sub} numberOfLines={1}>
                    {o.customer_name ? `${o.customer_name} · ` : ''}
                    {o.items.filter((i) => !i.voided).map((i) => `${i.qty}× ${i.name}`).join(', ')}
                  </Text>
                </View>
                <Text style={s.total}>{money(o.total + (o.tip ?? 0) + (o.surcharge ?? 0))}</Text>
                <Pressable onPress={() => printKitchen(o, 'new', undefined, 'REPRINT')} hitSlop={6} accessibilityLabel={`Reprint kitchen docket for order ${o.order_no}`} style={s.iconBtn}>
                  <Ionicons name="restaurant-outline" size={20} color={C.brand} />
                </Pressable>
                <Ionicons name="receipt-outline" size={20} color={C.brand} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      <ReceiptModal orders={receiptFor} onClose={() => setReceiptFor(null)} />
    </View>
  );
}

function Tile({ label, value, big, warn }: { label: string; value: string; big?: boolean; warn?: boolean }) {
  return (
    <View style={[s.tile, big && { minWidth: 220 }]}>
      <Text style={s.tileLabel}>{label}</Text>
      <Text style={[s.tileValue, big && { fontSize: 28 }, warn && { color: C.warn }]}>{value}</Text>
    </View>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={s.card}>
      <Text style={s.cardTitle}>{title}</Text>
      {children}
    </View>
  );
}

function Line({ l, r, bold }: { l: string; r: string; bold?: boolean }) {
  return (
    <View style={s.line}>
      <Text style={[s.lineText, bold && { fontWeight: '800' }]} numberOfLines={1}>
        {l}
      </Text>
      <Text style={[s.lineText, { fontWeight: bold ? '800' : '600' }]}>{r}</Text>
    </View>
  );
}

function TallyCard({ title, list }: { title: string; list: Tally[] }) {
  return (
    <Card title={title}>
      {list.length ? list.map((t) => <Line key={t.label} l={`${t.label} (${t.count})`} r={money(t.amount)} />) : <Text style={s.none}>Nothing yet</Text>}
    </Card>
  );
}

function HourCard({ list }: { list: Tally[] }) {
  const max = Math.max(1, ...list.map((t) => t.amount));
  return (
    <Card title="Sales by hour">
      {list.length ? (
        list.map((t) => (
          <View key={t.label} style={s.hour}>
            <Text style={[s.sub, { width: 48 }]}>{t.label}</Text>
            <View style={{ flex: 1, height: 14, backgroundColor: C.bg, borderRadius: 4 }}>
              <View style={{ width: `${(t.amount / max) * 100}%`, height: 14, backgroundColor: C.brand, borderRadius: 4 }} />
            </View>
            <Text style={[s.sub, { width: 80, textAlign: 'right' }]}>{money(t.amount)}</Text>
          </View>
        ))
      ) : (
        <Text style={s.none}>No sales yet</Text>
      )}
    </Card>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, padding: 12 },
  tabs: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  dayNav: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  day: { fontSize: 18, fontWeight: '800', color: C.text, minWidth: 110, textAlign: 'center' },
  offline: { backgroundColor: '#FDECEC', color: C.danger, fontWeight: '700', paddingHorizontal: 12, paddingVertical: 8 },
  wrap: { padding: 12, gap: 14, paddingBottom: 40 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { backgroundColor: C.card, borderRadius: 14, borderWidth: 1, borderColor: C.border, padding: 14, minWidth: 160, flexGrow: 1 },
  tileLabel: { color: C.muted, fontWeight: '700', fontSize: 13 },
  tileValue: { color: C.text, fontWeight: '800', fontSize: 22, marginTop: 4 },
  cols: { flexDirection: 'row', gap: 14 },
  card: { backgroundColor: C.card, borderRadius: 14, borderWidth: 1, borderColor: C.border, padding: 14 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: C.muted, textTransform: 'uppercase', marginBottom: 8 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, paddingVertical: 3 },
  lineText: { color: C.text, fontSize: 15, flexShrink: 1 },
  none: { color: C.muted, textAlign: 'center', paddingVertical: 10 },
  hour: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.card, borderWidth: 1, borderColor: C.border, borderRadius: 12, paddingHorizontal: 12 },
  search: { flex: 1, paddingVertical: 12, fontSize: 16, color: C.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 12, marginBottom: 8 },
  no: { fontSize: 17, fontWeight: '800', color: C.text },
  sub: { color: C.muted, fontSize: 13 },
  total: { fontSize: 17, fontWeight: '800', color: C.text, minWidth: 80, textAlign: 'right' },
  iconBtn: { padding: 6, borderRadius: 8, backgroundColor: C.bg },
});
