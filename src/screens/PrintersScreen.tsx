import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { DocketPreview } from '../components/DocketPreview';
import { Btn, Chip, Sheet } from '../components/ui';
import { type Docket, billDocket, kitchenDocket, receiptDocket } from '../lib/dockets';
import { type Station, isValidIp, routeItems, stationFor } from '../lib/printers';
import { useStore } from '../lib/store';
import { C } from '../theme';
import type { Order } from '../types';

type Tab = 'printers' | 'designs' | 'recent' | 'business';

/** A realistic sample order used to preview every docket type. */
function sampleOrder(): Order {
  return {
    id: 'sample',
    order_no: 1042,
    source: 'pos',
    table_no: 5,
    guests: 4,
    status: 'new',
    payment_status: 'paid',
    payment_method: 'Card',
    created_at: new Date().toISOString(),
    total: 108.4,
    discount: null,
    items: [
      { item_id: 'classic-momos-8-pcs', name: 'Classic Momos (8 pcs)', qty: 2, unit_price: 14.9, variant: 'Chicken', course: 'Entrée', seat: 2 },
      { item_id: 'malai-tikka-4-pcs', name: 'Malai Tikka (4 pcs)', qty: 1, unit_price: 22.9, course: 'Entrée' },
      { item_id: 'butter-chicken', name: 'Butter Chicken', qty: 1, unit_price: 31.4, course: 'Main', spice: 'Hot', mods: [{ name: 'NUT ALLERGY', price: 0, alert: true }, { name: 'Add raita', price: 5.5 }], note: 'Sauce on the side' },
      { item_id: 'garlic-naan', name: 'Garlic Naan', qty: 3, unit_price: 7, course: 'Main' },
    ],
  };
}

export function PrintersScreen() {
  const { stations, setStations, business, setBusiness, printOnlineHere, setPrintOnlineHere, billStationId, setBillStationId, printLog, printDocket, reprint, menu, authorize, showToast, live } = useStore();
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState<Tab>('printers');
  const [design, setDesign] = useState(0);
  const [editing, setEditing] = useState<Station | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);

  const categories = useMemo(() => Array.from(new Set([...menu.map((m) => m.category), 'Drinks'])), [menu]);

  const designs = useMemo(() => {
    const o = sampleOrder();
    const routes = routeItems(o.items, stations, menu);
    const kitchen = routes[0];
    const out: { label: string; docket: Docket }[] = routes.map((r) => ({
      label: `${r.station.name} docket`,
      docket: kitchenDocket(o, r.items, { station: r.station.name, server: 'Sita' }),
    }));
    if (kitchen) {
      out.push({ label: 'Add-on', docket: kitchenDocket({ ...o, order_no: 1046 }, [o.items[3]], { station: kitchen.station.name, kind: 'addon', server: 'Sita' }) });
      out.push({ label: 'Void', docket: kitchenDocket(o, [o.items[2]], { station: kitchen.station.name, kind: 'void', server: 'Sita', note: 'Reason: Customer changed mind' }) });
      out.push({ label: 'Moved table', docket: kitchenDocket({ ...o, table_no: 9 }, o.items.slice(0, 2), { station: kitchen.station.name, kind: 'move', note: 'From table 5 to table 9' }) });
    }
    out.push({
      label: 'Uber Eats',
      docket: kitchenDocket({ ...o, source: 'ubereats', table_no: null, guests: null, customer_name: 'Priya S.', order_no: 1050 }, o.items.slice(2), { station: kitchen?.station.name ?? 'Kitchen' }),
    });
    out.push({ label: 'Table bill', docket: billDocket([{ ...o, payment_status: 'unpaid' }], business, { server: 'Sita' }) });
    out.push({ label: 'Receipt (tax invoice)', docket: receiptDocket([{ ...o, discount: { kind: 'percent', value: 10, amount: 10.84, reason: 'Regular / VIP', by: 'Rupesh' }, total: 97.56 }], business, { server: 'Sita' }) });
    return out;
  }, [stations, menu, business]);

  async function edit(st: Station) {
    if (await authorize('settings', `change the ${st.name} printer`)) setEditing(st);
  }

  async function test(st: Station) {
    const docket: Docket = {
      title: 'Test print',
      station: st.name,
      lines: [
        { text: 'TEST PRINT', align: 'center', big: true, invert: true },
        { text: `${st.name} printer`, align: 'center', bold: true },
        { text: new Date().toLocaleString('en-AU'), align: 'center' },
        { text: '', rule: '-' },
        { text: 'If you can read this, Aagaman POS', align: 'center' },
        { text: 'can print here.', align: 'center' },
      ],
    };
    const r = await printDocket(st, docket);
    showToast(r.status === 'printed' ? `${st.name}: test printed ✓` : r.status === 'preview' ? `${st.name}: preview only (no printer set)` : `${st.name}: ${r.error}`);
  }

  const previewScale = width >= 900 ? 1.05 : 0.8;

  return (
    <View style={{ flex: 1 }}>
      <View style={s.tabs}>
        <Chip label="Docket profiles" active={tab === 'printers'} onPress={() => setTab('printers')} />
        <Chip label="Docket designs" active={tab === 'designs'} onPress={() => setTab('designs')} />
        <Chip label={`Recent dockets${printLog.length ? ` (${printLog.length})` : ''}`} active={tab === 'recent'} onPress={() => setTab('recent')} />
        <Chip label="Business details" active={tab === 'business'} onPress={async () => { if (await authorize('settings', 'change business details')) setTab('business'); }} />
      </View>

      {tab === 'printers' && (
        <ScrollView contentContainerStyle={s.page}>
          {stations.map((st) => (
            <View key={st.id} style={[s.card, !st.enabled && { opacity: 0.55 }]}>
              <View style={s.icon}>
                <Ionicons name={!st.kitchen ? 'receipt' : st.id === 'drinks' || /drink|bar/i.test(st.name) ? 'wine' : 'restaurant'} size={22} color={C.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.name}>{st.name}</Text>
                <Text style={s.sub}>
                  {st.driver === 'epson' ? `Epson network printer · ${st.ip || 'no IP'}` : 'Preview only (no printer connected)'} · {st.width} mm
                  {st.copies > 1 ? ` · ${st.copies} copies` : ''}
                </Text>
                <Text style={s.sub}>
                  {st.kitchen
                    ? `Prints ${menu.filter((m) => stationFor(m, stations)?.id === st.id).length} dishes${st.categories.length ? ` · ${st.categories.join(', ')}` : ' · everything not on another docket'}`
                    : 'Bills & receipts'}
                </Text>
              </View>
              <Btn small kind="secondary" label="Test" onPress={() => test(st)} />
              <Btn small kind="secondary" label="Edit" onPress={() => edit(st)} />
            </View>
          ))}

          <Btn
            kind="secondary"
            label="+ Add docket profile (e.g. Tandoor, Desserts)"
            onPress={async () => {
              if (!(await authorize('settings', 'add a docket profile'))) return;
              setEditing({ id: `p-${Date.now().toString(36)}`, name: '', categories: [], driver: 'preview', ip: '', width: 80, copies: 1, kitchen: true, enabled: true });
            }}
            style={{ marginBottom: 10 }}
          />
          <Text style={[s.sub, { marginBottom: 12 }]}>Choose which docket each dish prints on in ☰ → Menu items → Edit → Docket profile.</Text>

          <View style={[s.card, { alignItems: 'center' }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>This iPad prints online & delivery orders</Text>
              <Text style={s.sub}>Turn on for one iPad only, so QR, website, Uber Eats and DoorDash orders print once.</Text>
            </View>
            <Switch value={printOnlineHere} onValueChange={async (v) => { if (await authorize('settings', 'change online-order printing')) setPrintOnlineHere(v); }} trackColor={{ true: C.good }} />
          </View>

          <View style={[s.card, { flexDirection: 'column', alignItems: 'stretch' }]}>
            <Text style={s.name}>Bills & receipts from this iPad print on</Text>
            <Text style={s.sub}>Pick the printer nearest this iPad. Each iPad can choose its own.</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
              {stations.filter((x) => x.enabled).map((x) => {
                const current = billStationId ?? stations.find((y) => y.enabled && !y.kitchen)?.id;
                return (
                  <Chip
                    key={x.id}
                    label={`${x.name}${x.driver === 'epson' && x.ip ? ` (${x.ip})` : ''}`}
                    active={current === x.id}
                    onPress={async () => { if (await authorize('settings', 'change the bill printer')) setBillStationId(x.id); }}
                  />
                );
              })}
            </View>
          </View>

          <View style={s.howto}>
            <Text style={s.howTitle}>Bar + kitchen set-up (2 printers, 2 iPads)</Text>
            <Text style={s.howText}>
              • Food → Epson network printer → the kitchen printer's IP.{'\n'}
              • Drinks → Epson network printer → the bar printer's IP.{'\n'}
              • Counter (bills) → the bar printer's IP too, or pick a printer per iPad above.{'\n'}
              • Either iPad can take any order: food always prints in the kitchen and drinks at the bar.{'\n'}
              • Dockets go straight over the restaurant network, so they still print when the internet is down (the router and printers just need power). A docket that fails is retried automatically for a few minutes.{'\n'}
              {live ? '• Printer and business settings are shared: set them once and both iPads use them.' : '• In demo mode these settings stay on this iPad.'}
            </Text>
          </View>

          <View style={s.howto}>
            <Text style={s.howTitle}>Connecting an Epson printer</Text>
            <Text style={s.howText}>
              1. Plug the printer into the restaurant router (or join it to the Wi-Fi) — same network as the iPad.{'\n'}
              2. Hold the printer's feed button while switching it on to print its status sheet: note the IP address.{'\n'}
              3. Give the printer a fixed IP in the router (so it never changes), and make sure ePOS-Print is enabled.{'\n'}
              4. Edit the station → Epson network printer → enter the IP → Test.
            </Text>
          </View>
        </ScrollView>
      )}

      {tab === 'designs' && (
        <View style={{ flex: 1, flexDirection: width >= 900 ? 'row' : 'column' }}>
          <ScrollView horizontal={width < 900} style={width >= 900 ? s.designList : { flexGrow: 0 }} contentContainerStyle={{ padding: 12, gap: 6 }}>
            {designs.map((d, i) => (
              <Chip key={d.label} label={d.label} active={design === i} onPress={() => setDesign(i)} />
            ))}
          </ScrollView>
          <ScrollView contentContainerStyle={{ padding: 20, alignItems: 'center' }}>
            {designs[design] ? <DocketPreview docket={designs[design].docket} scale={previewScale} /> : null}
            <Text style={[s.sub, { marginTop: 14, textAlign: 'center', maxWidth: 520 }]}>
              Sample order for previewing. Big inverted header = order type; dishes grouped by course; allergies print white-on-black;
              each dish prints on its docket profile (Food or Drinks).
            </Text>
          </ScrollView>
        </View>
      )}

      {tab === 'recent' && (
        <ScrollView contentContainerStyle={s.page}>
          {printLog.length === 0 ? <Text style={s.sub}>No dockets yet. Send an order to the kitchen to see them here.</Text> : null}
          {printLog.map((e, i) => (
            <View key={e.id} style={s.card}>
              <Ionicons
                name={e.status === 'printed' ? 'checkmark-circle' : e.status === 'failed' ? 'alert-circle' : 'eye'}
                size={22}
                color={e.status === 'printed' ? C.good : e.status === 'failed' ? C.danger : C.muted}
              />
              <View style={{ flex: 1 }}>
                <Text style={s.name}>
                  {e.title} → {e.station}
                </Text>
                <Text style={s.sub}>
                  {new Date(e.at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} ·{' '}
                  {e.status === 'printed' ? 'Printed' : e.status === 'failed' ? `Failed — ${e.error}` : 'Preview only'}
                </Text>
              </View>
              <Btn small kind="secondary" label="View" onPress={() => setViewing(i)} />
              <Btn small kind="secondary" label="Reprint" onPress={() => reprint(e)} />
            </View>
          ))}
        </ScrollView>
      )}

      {tab === 'business' && <BusinessForm />}

      {viewing !== null && printLog[viewing] ? (
        <Sheet visible onClose={() => setViewing(null)} title={`${printLog[viewing].title} → ${printLog[viewing].station}`} width={520}>
          <DocketPreview docket={printLog[viewing].docket} width={printLog[viewing].width} scale={0.9} />
        </Sheet>
      ) : null}

      <StationEditor
        station={editing}
        categories={categories}
        onClose={() => setEditing(null)}
        onSave={(st) => {
          if (stations.some((x) => x.id === st.id)) setStations(stations.map((x) => (x.id === st.id ? st : x)));
          else {
            // new profile goes before the counter printer
            const i = stations.findIndex((x) => !x.kitchen);
            setStations(i < 0 ? [...stations, st] : [...stations.slice(0, i), st, ...stations.slice(i)]);
          }
          setEditing(null);
          showToast(`${st.name} saved`);
        }}
      />
    </View>
  );
}

function StationEditor({ station, categories, onClose, onSave }: { station: Station | null; categories: string[]; onClose: () => void; onSave: (s: Station) => void }) {
  const [draft, setDraft] = useState<Station | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (station && draft?.id !== station.id) {
    setDraft(station);
    setError(null);
  }
  if (!station || !draft) return null;
  const set = (p: Partial<Station>) => setDraft({ ...draft, ...p });

  return (
    <Sheet
      visible
      onClose={() => { setDraft(null); onClose(); }}
      title={station.name ? `${station.name} docket` : 'New docket profile'}
      width={560}
      footer={
        <Btn
          label="Save"
          onPress={() => {
            if (!draft.name.trim()) return setError('Give it a name, e.g. Tandoor');
            if (draft.driver === 'epson' && !isValidIp(draft.ip)) return setError('Enter the printer IP address, e.g. 192.168.1.50');
            onSave({ ...draft, name: draft.name.trim(), ip: draft.ip.trim() });
            setDraft(null);
          }}
        />
      }
    >
      <Text style={s.label}>Name</Text>
      <TextInput value={draft.name} onChangeText={(v) => set({ name: v.slice(0, 20) })} placeholder="e.g. Food, Drinks, Tandoor" placeholderTextColor={C.muted} style={s.input} />

      <Text style={s.label}>Printer</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Btn small kind={draft.driver === 'preview' ? 'primary' : 'secondary'} label="Preview only" onPress={() => set({ driver: 'preview' })} style={{ flex: 1 }} />
        <Btn small kind={draft.driver === 'epson' ? 'primary' : 'secondary'} label="Epson network printer" onPress={() => set({ driver: 'epson' })} style={{ flex: 1 }} />
      </View>
      {draft.driver === 'epson' ? (
        <>
          <Text style={s.label}>Printer IP address</Text>
          <TextInput value={draft.ip} onChangeText={(v) => set({ ip: v.replace(/[^0-9.]/g, '') })} placeholder="192.168.1.50" placeholderTextColor={C.muted} keyboardType="decimal-pad" style={s.input} />
        </>
      ) : null}

      <Text style={s.label}>Paper</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Btn small kind={draft.width === 80 ? 'primary' : 'secondary'} label="80 mm" onPress={() => set({ width: 80 })} style={{ flex: 1 }} />
        <Btn small kind={draft.width === 58 ? 'primary' : 'secondary'} label="58 mm" onPress={() => set({ width: 58 })} style={{ flex: 1 }} />
        <Btn small kind="secondary" label={`Copies: ${draft.copies}`} onPress={() => set({ copies: draft.copies >= 3 ? 1 : draft.copies + 1 })} style={{ flex: 1 }} />
      </View>

      {draft.kitchen ? (
        <>
          <Text style={s.label}>Which categories print here?</Text>
          <Text style={[s.sub, { marginBottom: 8 }]}>Whole categories that print here. Single dishes can also be set in Menu items → Docket profile. The first profile with no categories gets everything else.</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {categories.map((c) => (
              <Chip key={c} label={c} active={draft.categories.includes(c)} onPress={() => set({ categories: draft.categories.includes(c) ? draft.categories.filter((x) => x !== c) : [...draft.categories, c] })} />
            ))}
          </View>
        </>
      ) : null}

      <View style={[s.card, { marginTop: 16 }]}>
        <Text style={[s.name, { flex: 1 }]}>Station in use</Text>
        <Switch value={draft.enabled} onValueChange={(v) => set({ enabled: v })} trackColor={{ true: C.good }} />
      </View>
      {error ? <Text style={{ color: C.danger, fontWeight: '700', marginTop: 8 }}>{error}</Text> : null}
    </Sheet>
  );
}

function BusinessForm() {
  const { business, setBusiness, showToast } = useStore();
  const [b, setB] = useState(business);
  const field = (key: 'name' | 'address' | 'phone' | 'abn' | 'footer', label: string, placeholder: string) => (
    <>
      <Text style={s.label}>{label}</Text>
      <TextInput value={b[key]} onChangeText={(v) => setB({ ...b, [key]: v })} placeholder={placeholder} placeholderTextColor={C.muted} style={s.input} />
    </>
  );
  return (
    <ScrollView contentContainerStyle={s.page}>
      <Text style={s.sub}>Printed at the top of bills and receipts. A tax invoice needs your ABN.</Text>
      {field('name', 'Business name', 'Aagaman')}
      {field('address', 'Address', 'Street, suburb VIC postcode')}
      {field('phone', 'Phone', '03 …')}
      {field('abn', 'ABN', '11 digits')}
      {field('footer', 'Receipt footer', 'Thank you for dining with us!')}
      <Text style={s.label}>Card surcharge %</Text>
      <TextInput
        value={b.cardSurchargePct ? String(b.cardSurchargePct) : ''}
        onChangeText={(v) => setB({ ...b, cardSurchargePct: Math.min(10, Number(v.replace(/[^0-9.]/g, '')) || 0) })}
        placeholder="0 = no surcharge (e.g. 1.5)"
        placeholderTextColor={C.muted}
        keyboardType="decimal-pad"
        style={s.input}
      />
      <Text style={s.sub}>Added to card payments at checkout and shown on the receipt. Keep it at or below your actual card fees.</Text>
      <Btn
        label="Save details"
        onPress={() => {
          const digits = b.abn.replace(/\D/g, '');
          if (b.abn && digits.length !== 11) return showToast('ABN should be 11 digits');
          setBusiness({ ...b, abn: digits ? digits.replace(/(\d{2})(\d{3})(\d{3})(\d{3})/, '$1 $2 $3 $4') : '' });
          showToast('Business details saved');
        }}
        style={{ marginTop: 16 }}
      />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 16, paddingBottom: 4, maxWidth: 980, width: '100%', alignSelf: 'center' },
  page: { padding: 16, maxWidth: 980, width: '100%', alignSelf: 'center' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: C.border },
  icon: { width: 42, height: 42, borderRadius: 12, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' },
  name: { fontWeight: '800', fontSize: 16, color: C.text },
  sub: { color: C.muted, fontSize: 13, marginTop: 2 },
  howto: { backgroundColor: C.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: C.border, marginTop: 6 },
  howTitle: { fontWeight: '800', color: C.text, marginBottom: 6 },
  howText: { color: C.muted, lineHeight: 21 },
  designList: { width: 230, flexGrow: 0, borderRightWidth: 1, borderColor: C.border, backgroundColor: C.card },
  label: { fontSize: 12, fontWeight: '800', color: C.muted, textTransform: 'uppercase', marginTop: 16, marginBottom: 6 },
  input: { backgroundColor: C.card, borderRadius: 12, borderWidth: 1.5, borderColor: C.border, padding: 12, fontSize: 16, color: C.text },
});
