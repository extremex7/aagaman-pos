import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { Session } from '@supabase/supabase-js';
import type { Payment, AuditEntry, CartLine, Discount, FloorTable, Landmark, MenuItem, Order, OrderSource, OrderStatus, Permission, Seating, StaffMember, Ticket } from '../types';
import { applyStock } from './stock';
import { type Business, type Docket, type PaperWidth, kitchenDocket } from './dockets';
import { DEFAULT_STATIONS, type Station, routeItems, sendToEpson } from './printers';
import { type TransferPick, splitForTransfer } from './transfer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { distributeDiscount, recalc } from './checkMath';
import { can } from './permissions';
import { LOCKOUT_MS, MAX_ATTEMPTS, checkPin, loadStaff, saveStaff } from './staff';
import { IS_LIVE } from './config';
import { DEFAULT_LAYOUT, DEFAULT_ZONES, loadLayout, loadZones, saveLayout, saveZones } from './floor';
import { LOCAL_MENU } from './menu';
import { round2 } from './money';
import { buildFakeOrder } from './simulator';
import { buildDemoService } from './demoService';
import { supabase } from './supabase';
import { type Op, type OpBody, type RunResult, POOL_REFILL_BELOW, POOL_TARGET, classify, flushOps, isDuplicate, isNetworkError, makeOp, pendingInsertIds, takeOrderNo, withPending } from './sync';
import { dayRange, inRange } from './reports';

const MENU_KEY = 'aagaman.menu.v1';
const PRINT_KEY = 'aagaman.printing.v1';
// Copies kept on this iPad so it can start and keep working without the internet
const LIVE_MENU_KEY = 'aagaman.menu.live.v1';
const ORDERS_KEY = 'aagaman.orders.v1';
const SEAT_KEY = 'aagaman.seatings.v1';
const AUDIT_KEY = 'aagaman.audit.v1';
const OPTS_KEY = 'aagaman.options.v1';
const OUTBOX_KEY = 'aagaman.outbox.v1';
const FAILED_KEY = 'aagaman.outbox.failed.v1';
const POOL_KEY = 'aagaman.ordernos.v1';
const SIGNED_IN_KEY = 'aagaman.signedin.v1';

/** Settings every iPad shares (stored in the app_settings table). "Print online orders here" stays per iPad. */
type SharedKey = 'stations' | 'business' | 'layout' | 'zones' | 'askOptions';
const SHARED_KEYS: SharedKey[] = ['stations', 'business', 'layout', 'zones', 'askOptions'];

/** Failed dockets are retried automatically (printer asleep, Wi-Fi blip): after 10s, 20s, 40s, then every minute. */
const PRINT_RETRY_DELAYS = [10, 20, 40, 60, 60, 60];

export type PrintLogEntry = {
  id: string;
  at: string;
  station: string;
  title: string;
  status: 'printed' | 'preview' | 'failed';
  error?: string;
  docket: Docket;
  width: PaperWidth;
};

export const DEFAULT_BUSINESS: Business = {
  name: 'Aagaman',
  address: 'Indian Nepalese Restaurant · Melbourne VIC',
  phone: '',
  abn: '',
  footer: 'Thank you for dining with us! Dhanyabad.',
};

type ReceiptRequest = { email?: string; phone?: string; marketingOptIn: boolean };
type Result = { ok: true } | { ok: false; error: string };

/** Who is doing an action, and which manager approved it (if a staff member asked). */
export type Auth = { by: StaffMember; approvedBy: StaffMember | null };

type PendingApproval = { perm: Permission; action: string; resolve: (a: Auth | null) => void };

type Store = {
  live: boolean;
  session: Session | null;
  /** Signed in to the database (or was, and the internet is down right now). */
  signedIn: boolean;
  ready: boolean;
  /** Can reach the database right now (always true in demo mode). */
  online: boolean;
  /** Changes made on this iPad that haven't reached the database yet. */
  syncPending: number;
  /** Changes the database refused (shown to a manager so nothing disappears silently). */
  syncFailed: Op[];
  syncNow: () => Promise<void>;
  clearSyncFailed: () => void;
  menu: MenuItem[];
  orders: Order[];
  incoming: Order | null;
  dismissIncoming: () => void;
  toast: string | null;
  showToast: (msg: string) => void;

  // current ticket on the register
  ticket: Ticket;
  setTicket: (t: Ticket) => void;
  cart: CartLine[];
  setCart: React.Dispatch<React.SetStateAction<CartLine[]>>;

  // floor plan
  layout: FloorTable[];
  setLayout: (l: FloorTable[]) => void;
  zones: Landmark[];
  setZones: (z: Landmark[]) => void;
  floorEdit: boolean;
  setFloorEdit: (v: boolean) => void;
  seatings: Record<number, Seating>;
  seatTable: (tableNo: number, guests: number) => void;
  clearTable: (tableNo: number) => void;

  // settings
  askOptions: boolean;
  setAskOptions: (v: boolean) => void;

  // staff & permissions
  staff: StaffMember[];
  setStaffList: (list: StaffMember[]) => void;
  currentStaff: StaffMember | null;
  signInStaff: (id: string, pin: string) => Promise<Result>;
  lockScreen: () => void;
  authorize: (perm: Permission, action: string) => Promise<Auth | null>;
  pendingApproval: PendingApproval | null;
  approveWithPin: (pin: string) => Promise<Result>;
  cancelApproval: () => void;
  sheetStack: string[];
  setSheetOpen: (id: string, open: boolean) => void;
  audit: AuditEntry[];
  logAudit: (e: Omit<AuditEntry, 'id' | 'at'>) => void;
  adjustItem: (order: Order, index: number, kind: 'void' | 'comp' | 'undo', reason: string, auth: Auth) => Promise<Order>;
  voidOrder: (order: Order, reason: string, auth: Auth) => Promise<void>;
  applyDiscount: (orders: Order[], d: Omit<Discount, 'amount' | 'by' | 'approvedBy'>, auth: Auth) => Promise<Order[]>;

  transferItems: (fromTable: number, toTable: number, picks: TransferPick[], auth: Auth) => Promise<void>;
  moveTable: (fromTable: number, toTable: number, auth: Auth) => Promise<void>;

  // printing
  stations: Station[];
  setStations: (s: Station[]) => void;
  business: Business;
  setBusiness: (b: Business) => void;
  printOnlineHere: boolean;
  setPrintOnlineHere: (v: boolean) => void;
  /** Which docket profile's printer this iPad uses for bills & receipts (null = the Counter profile). */
  billStationId: string | null;
  setBillStationId: (id: string | null) => void;
  printLog: PrintLogEntry[];
  printDocket: (station: Station, docket: Docket) => Promise<PrintLogEntry>;
  printToCounter: (docket: Docket) => Promise<PrintLogEntry | null>;
  reprint: (entry: PrintLogEntry) => Promise<void>;
  printKitchen: (order: Order, kind: 'new' | 'addon' | 'void' | 'move', items?: Order['items'], note?: string) => Promise<void>;

  // menu manager
  saveMenuItem: (item: MenuItem, auth: Auth) => Promise<Result>;
  removeMenuItem: (id: string, auth: Auth) => Promise<Result>;
  setSoldOut: (id: string, soldOut: boolean) => Promise<void>;
  setStock: (id: string, stock: number | null) => Promise<void>;

  signIn: (email: string, password: string) => Promise<Result>;
  signOut: () => Promise<void>;
  placeOrder: (lines: CartLine[], opts: { paymentMethod: string | null; ticket: Ticket }) => Promise<Order | null>;
  updateStatus: (order: Order, status: OrderStatus) => Promise<void>;
  payOrders: (orders: Order[], method: string) => Promise<Order[]>;
  completePayment: (orders: Order[], p: { payments: Payment[]; tip: number; summary: string; closeTable?: boolean }) => Promise<Order[]>;
  /** Save a part payment straight away (split bills), so it isn't lost if the app closes mid-way. */
  recordPartPayment: (orders: Order[], p: { payments: Payment[]; tip: number }) => Promise<void>;
  /** Every order from one day: database + anything on this iPad not synced yet. */
  fetchOrdersForDay: (day: Date) => Promise<{ orders: Order[]; offline: boolean }>;
  simulate: (source: Exclude<OrderSource, 'pos'>) => Promise<void>;
  loadDemoService: () => void;
  clearDemoData: () => void;
  sendReceipt: (orders: Order[], req: ReceiptRequest) => Promise<Result>;
};

const Ctx = createContext<Store | null>(null);

export const useStore = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore must be used inside <StoreProvider>');
  return s;
};

function upsert(list: Order[], o: Order): Order[] {
  const i = list.findIndex((x) => x.id === o.id);
  if (i === -1) return [o, ...list];
  const next = list.slice();
  next[i] = o;
  return next;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecked, setAuthChecked] = useState(!IS_LIVE);
  const [offlineAuthed, setOfflineAuthed] = useState(false); // signed in before, internet down now
  const [hydrated, setHydrated] = useState(false); // this iPad's saved copy is loaded
  const ready = authChecked && hydrated;
  const [online, setOnline] = useState(true);
  const [syncPending, setSyncPending] = useState(0);
  const [syncFailed, setSyncFailed] = useState<Op[]>([]);
  const [menu, setMenu] = useState<MenuItem[]>(LOCAL_MENU);
  const [orders, setOrders] = useState<Order[]>([]);
  const [incoming, setIncoming] = useState<Order | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [ticket, setTicket] = useState<Ticket>({ kind: 'takeaway' });
  const [cart, setCart] = useState<CartLine[]>([]);
  const [layout, setLayoutState] = useState<FloorTable[]>(DEFAULT_LAYOUT);
  const [seatings, setSeatings] = useState<Record<number, Seating>>({});
  const [zones, setZonesState] = useState<Landmark[]>(DEFAULT_ZONES);
  const [floorEdit, setFloorEdit] = useState(false);
  const [stations, setStationsState] = useState<Station[]>(DEFAULT_STATIONS);
  const [business, setBusinessState] = useState<Business>(DEFAULT_BUSINESS);
  const [printOnlineHere, setPrintOnlineHereState] = useState(true);
  const [billStationId, setBillStationIdState] = useState<string | null>(null);
  const [printLog, setPrintLog] = useState<PrintLogEntry[]>([]);
  const [askOptions, setAskOptionsState] = useState(true);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [currentStaff, setCurrentStaff] = useState<StaffMember | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [sheetStack, setSheetStack] = useState<string[]>([]);
  const setSheetOpen = useCallback((id: string, open: boolean) => {
    setSheetStack((st) => (open ? [...st.filter((x) => x !== id), id] : st.filter((x) => x !== id)));
  }, []);
  const attempts = useRef<Record<string, { count: number; until: number }>>({});
  const staffListRef = useRef<StaffMember[]>([]);
  staffListRef.current = staff;
  const nextDemoNo = useRef(1001);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const announce = useCallback((o: Order) => {
    if (o.source === 'pos') return;
    setIncoming(o);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, []);

  // ---------- start-up: load this iPad's saved copy (works with no internet) ----------
  const outbox = useRef<Op[]>([]);
  const pool = useRef<number[]>([]);
  const fallbackNo = useRef(1);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    const read = async <T,>(key: string): Promise<T | null> => {
      try {
        const raw = await AsyncStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        return null;
      }
    };
    (async () => {
      const [lay, zon, p, st, savedMenu, liveMenu, savedOrders, savedSeats, savedAudit, opts, box, failed, nos] = await Promise.all([
        loadLayout(),
        loadZones(),
        read<{ stations?: Station[]; business?: Business; printOnlineHere?: boolean; billStationId?: string | null }>(PRINT_KEY),
        loadStaff(),
        IS_LIVE ? null : read<MenuItem[]>(MENU_KEY),
        IS_LIVE ? read<MenuItem[]>(LIVE_MENU_KEY) : null,
        read<Order[]>(ORDERS_KEY),
        read<Record<number, Seating>>(SEAT_KEY),
        read<AuditEntry[]>(AUDIT_KEY),
        read<{ askOptions?: boolean }>(OPTS_KEY),
        read<Op[]>(OUTBOX_KEY),
        read<Op[]>(FAILED_KEY),
        read<{ pool?: number[]; fallback?: number }>(POOL_KEY),
      ]);
      setLayoutState(lay);
      setZonesState(zon);
      if (Array.isArray(p?.stations) && p.stations.length) {
        // Older versions had Kitchen/Tandoor/Bar; if none of those were connected to a real printer, switch to Food/Drinks
        const oldDefaults = p.stations.some((x: Station) => x.id === 'tandoor') && p.stations.every((x: Station) => x.driver === 'preview');
        if (!oldDefaults) {
          setStationsState(p.stations);
          printSettings.current.stations = p.stations;
        }
      }
      if (p?.business?.name) {
        setBusinessState({ ...DEFAULT_BUSINESS, ...p.business });
        printSettings.current.business = { ...DEFAULT_BUSINESS, ...p.business };
      }
      if (typeof p?.billStationId === 'string') {
        setBillStationIdState(p.billStationId);
        printSettings.current.billStationId = p.billStationId;
      }
      if (typeof p?.printOnlineHere === 'boolean') {
        setPrintOnlineHereState(p.printOnlineHere);
        printSettings.current.printOnlineHere = p.printOnlineHere;
      }
      setStaff(st);
      if (Array.isArray(savedMenu) && savedMenu.length && savedMenu.every((m) => m?.id && m?.name && m?.category)) {
        // Demo mode: keep this iPad's edits, but bring in whole categories added in an app update (e.g. Drinks)
        const cats = new Set(savedMenu.map((m: MenuItem) => m.category));
        setMenu([...savedMenu, ...LOCAL_MENU.filter((m) => !cats.has(m.category))]);
      }
      if (Array.isArray(liveMenu) && liveMenu.length) setMenu(liveMenu);
      if (Array.isArray(savedOrders)) {
        setOrders(savedOrders);
        nextDemoNo.current = Math.max(1001, ...savedOrders.filter((o) => o.order_no < 90000).map((o) => o.order_no + 1));
      }
      if (savedSeats && typeof savedSeats === 'object') setSeatings(savedSeats);
      if (Array.isArray(savedAudit)) setAudit(savedAudit);
      if (typeof opts?.askOptions === 'boolean') setAskOptionsState(opts.askOptions);
      if (Array.isArray(box)) {
        outbox.current = box;
        setSyncPending(box.length);
      }
      if (Array.isArray(failed)) setSyncFailed(failed);
      if (Array.isArray(nos?.pool)) pool.current = nos.pool.filter((n) => Number.isFinite(n));
      if (typeof nos?.fallback === 'number') fallbackNo.current = nos.fallback;
      setHydrated(true);
    })();
  }, []);

  // Keep the saved copy up to date (orders that are still open, plus the last day and a half)
  useEffect(() => {
    if (!hydrated) return;
    const t = setTimeout(() => {
      const cutoff = Date.now() - 36 * 3600_000;
      const keep = orders
        .filter((o) => (o.payment_status === 'unpaid' && o.status !== 'cancelled') || new Date(o.created_at).getTime() > cutoff)
        .slice(0, 800);
      AsyncStorage.setItem(ORDERS_KEY, JSON.stringify(keep)).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [orders, hydrated]);
  useEffect(() => {
    if (hydrated) AsyncStorage.setItem(SEAT_KEY, JSON.stringify(seatings)).catch(() => {});
  }, [seatings, hydrated]);
  useEffect(() => {
    if (hydrated) AsyncStorage.setItem(AUDIT_KEY, JSON.stringify(audit.slice(0, 300))).catch(() => {});
  }, [audit, hydrated]);
  useEffect(() => {
    if (hydrated && IS_LIVE) AsyncStorage.setItem(LIVE_MENU_KEY, JSON.stringify(menu)).catch(() => {});
  }, [menu, hydrated]);

  // ---------- outbox: changes waiting to reach the database ----------
  const flushing = useRef(false);
  const saveOutbox = useCallback(() => {
    AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox.current)).catch(() => {});
    setSyncPending(outbox.current.length);
  }, []);

  const runOp = useCallback(async (op: Op): Promise<RunResult> => {
    const sb = supabase!;
    switch (op.kind) {
      case 'insert': {
        let { error, status } = await sb.from(op.table).insert(op.row);
        // Database not upgraded yet (order numbers can't be chosen by the iPad): let it pick the number
        if (error?.code === '428C9' && 'order_no' in op.row) {
          const { order_no: _no, ...rest } = op.row;
          ({ error, status } = await sb.from(op.table).insert(rest));
        }
        if (isDuplicate(error)) return { ok: true }; // it got there before the connection dropped
        return classify(error, status);
      }
      case 'update': {
        const { error, status } = await sb.from(op.table).update(op.changes).eq(op.key, op.value);
        return classify(error, status);
      }
      case 'upsert': {
        const { error, status } = await sb.from(op.table).upsert(op.row, op.onConflict ? { onConflict: op.onConflict } : undefined);
        return classify(error, status);
      }
      case 'delete': {
        const { error, status } = await sb.from(op.table).delete().eq(op.key, op.value);
        return classify(error, status);
      }
      case 'rpc': {
        const { error, status } = await sb.rpc(op.fn, op.args);
        return classify(error, status);
      }
    }
  }, []);

  const flush = useCallback(async () => {
    if (!supabase || !sessionRef.current || flushing.current || !outbox.current.length) return;
    flushing.current = true;
    try {
      const snapshot = outbox.current;
      const r = await flushOps(snapshot, runOp);
      // changes made while we were sending were added to the end
      outbox.current = [...r.remaining, ...outbox.current.slice(snapshot.length)];
      saveOutbox();
      setOnline(!r.offline);
      if (r.failed.length) {
        setSyncFailed((f) => {
          const next = [...f, ...r.failed].slice(-100);
          AsyncStorage.setItem(FAILED_KEY, JSON.stringify(next)).catch(() => {});
          return next;
        });
        showToast(`⚠ ${r.failed.length} change${r.failed.length === 1 ? '' : 's'} couldn't be saved — see ☰ → Sync`);
      }
    } finally {
      flushing.current = false;
    }
  }, [runOp, saveOutbox, showToast]);

  /** Queue a change for the database (does nothing in demo mode). */
  const enqueue = useCallback(
    (body: OpBody) => {
      if (!supabase) return;
      outbox.current = [...outbox.current, makeOp(body)];
      saveOutbox();
      void flush();
    },
    [saveOutbox, flush],
  );

  const clearSyncFailed = useCallback(() => {
    setSyncFailed([]);
    AsyncStorage.removeItem(FAILED_KEY).catch(() => {});
  }, []);

  // ---------- order numbers (taken in advance so offline orders get real numbers) ----------
  const savePool = () => AsyncStorage.setItem(POOL_KEY, JSON.stringify({ pool: pool.current, fallback: fallbackNo.current })).catch(() => {});
  const refilling = useRef(false);
  const refillPool = useCallback(async () => {
    if (!supabase || !sessionRef.current || refilling.current || pool.current.length >= POOL_REFILL_BELOW) return;
    refilling.current = true;
    try {
      const { data, error } = await supabase.rpc('reserve_order_numbers', { p_count: POOL_TARGET - pool.current.length });
      if (!error && Array.isArray(data)) {
        const fresh = data.map((x: unknown) => Number(typeof x === 'object' && x ? Object.values(x)[0] : x)).filter((n) => Number.isFinite(n) && n > 0);
        pool.current = [...pool.current, ...fresh];
        savePool();
      }
    } finally {
      refilling.current = false;
    }
  }, []);
  const newOrderNo = useCallback(() => {
    if (!supabase) return nextDemoNo.current++;
    const r = takeOrderNo(pool.current, fallbackNo.current);
    pool.current = r.pool;
    fallbackNo.current = r.fallbackCounter;
    savePool();
    void refillPool();
    return r.no;
  }, [refillPool]);

  const shareSetting = useCallback((key: SharedKey, value: unknown) => enqueue({ kind: 'upsert', table: 'app_settings', row: { key, value, updated_at: new Date().toISOString() }, onConflict: 'key' }), [enqueue]);

  const setAskOptions = useCallback(
    (v: boolean) => {
      setAskOptionsState(v);
      AsyncStorage.setItem(OPTS_KEY, JSON.stringify({ askOptions: v })).catch(() => {});
      shareSetting('askOptions', v);
    },
    [shareSetting],
  );

  const staffRow = (m: StaffMember, i: number) => ({ id: m.id, name: m.name, role: m.role, pin_hash: m.pinHash, salt: m.salt, active: m.active, sort: i, updated_at: new Date().toISOString() });

  const setStaffList = useCallback(
    (list: StaffMember[]) => {
      const before = staffListRef.current;
      setStaff(list);
      saveStaff(list);
      setCurrentStaff((cur) => (cur ? list.find((m) => m.id === cur.id && m.active) ?? null : cur));
      list.forEach((m, i) => {
        const old = before.find((x) => x.id === m.id);
        const same = old && before.indexOf(old) === i && old.name === m.name && old.role === m.role && old.pinHash === m.pinHash && old.active === m.active;
        if (!same) enqueue({ kind: 'upsert', table: 'staff', row: staffRow(m, i), onConflict: 'id' });
      });
      for (const old of before) if (!list.some((m) => m.id === old.id)) enqueue({ kind: 'delete', table: 'staff', key: 'id', value: old.id });
    },
    [enqueue],
  );

  /** PIN check with a 30-second lockout after 5 wrong tries (per person). */
  const tryPin = useCallback(async (member: StaffMember, pin: string): Promise<Result> => {
    const a = attempts.current[member.id] ?? { count: 0, until: 0 };
    if (Date.now() < a.until) return { ok: false, error: `Too many wrong PINs. Try again in ${Math.ceil((a.until - Date.now()) / 1000)}s.` };
    if (await checkPin(member, pin)) {
      attempts.current[member.id] = { count: 0, until: 0 };
      return { ok: true };
    }
    const count = a.count + 1;
    attempts.current[member.id] = count >= MAX_ATTEMPTS ? { count: 0, until: Date.now() + LOCKOUT_MS } : { count, until: 0 };
    return { ok: false, error: count >= MAX_ATTEMPTS ? 'Too many wrong PINs. Locked for 30 seconds.' : `Wrong PIN (${MAX_ATTEMPTS - count} tries left)` };
  }, []);

  const signInStaff = useCallback(
    async (id: string, pin: string): Promise<Result> => {
      const m = staff.find((x) => x.id === id && x.active);
      if (!m) return { ok: false, error: 'Unknown staff member' };
      const r = await tryPin(m, pin);
      if (r.ok) setCurrentStaff(m);
      return r;
    },
    [staff, tryPin],
  );

  const lockScreen = useCallback(() => {
    setCurrentStaff(null);
    setCart([]);
  }, []);

  const logAudit = useCallback((e: Omit<AuditEntry, 'id' | 'at'>) => {
    const entry: AuditEntry = { ...e, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: new Date().toISOString() };
    setAudit((list) => [entry, ...list].slice(0, 500));
    enqueue({
      kind: 'insert',
      table: 'audit_log',
      row: {
        at: entry.at, action: entry.action, detail: entry.detail, amount: entry.amount ?? null,
        staff_name: entry.by, approved_by: entry.approvedBy ?? null, order_no: entry.orderNo ?? null,
      },
    });
  }, [enqueue]);

  /** Resolves with who did it (and who approved). Staff without the permission get a manager-PIN prompt. */
  const authorize = useCallback(
    (perm: Permission, action: string): Promise<Auth | null> => {
      if (!currentStaff) return Promise.resolve(null);
      if (can(currentStaff.role, perm)) return Promise.resolve({ by: currentStaff, approvedBy: null });
      return new Promise((resolve) => setPendingApproval({ perm, action, resolve }));
    },
    [currentStaff],
  );

  const approveWithPin = useCallback(
    async (pin: string): Promise<Result> => {
      if (!pendingApproval || !currentStaff) return { ok: false, error: 'Nothing to approve' };
      const managers = staff.filter((m) => m.active && can(m.role, pendingApproval.perm));
      for (const m of managers) {
        if (await checkPin(m, pin)) {
          pendingApproval.resolve({ by: currentStaff, approvedBy: m });
          setPendingApproval(null);
          return { ok: true };
        }
      }
      return { ok: false, error: 'That PIN is not a manager PIN' };
    },
    [pendingApproval, currentStaff, staff],
  );

  const cancelApproval = useCallback(() => {
    pendingApproval?.resolve(null);
    setPendingApproval(null);
  }, [pendingApproval]);

  const setLayout = useCallback((l: FloorTable[]) => {
    setLayoutState(l);
    saveLayout(l);
    shareSetting('layout', l);
  }, [shareSetting]);

  const setZones = useCallback((z: Landmark[]) => {
    setZonesState(z);
    saveZones(z);
    shareSetting('zones', z);
  }, [shareSetting]);

  const staffRef = useRef<StaffMember | null>(null);
  staffRef.current = currentStaff;
  const ordersRef = useRef<Order[]>([]);
  ordersRef.current = orders;

  // Latest menu for callbacks that shouldn't re-create on every menu change
  const menuRef = useRef(menu);
  menuRef.current = menu;

  /** Live mode: reload the menu (names, prices, sold out, item counts) from the database. */
  const refreshMenu = useCallback(async () => {
    if (!supabase) return;
    const { data: m } = await supabase.from('menu_items').select('*').order('sort');
    if (m?.length) setMenu(m.map(menuFromRow));
  }, []);

  /** Take sold dishes off the item counts (sign -1 puts them back, e.g. after a void). */
  const consumeStock = useCallback(
    async (items: { item_id: string; qty: number; voided?: unknown }[], sign: 1 | -1 = 1) => {
      const lines = items.filter((i) => !i.voided).map((i) => ({ item_id: i.item_id, qty: i.qty }));
      if (!lines.length) return;
      // the database keeps the real count; queue it there and update this iPad straight away
      enqueue({ kind: 'rpc', fn: 'use_stock', args: { p_items: lines, p_sign: sign } });
      const r = applyStock(menuRef.current, lines, sign);
      if (r.menu === menuRef.current) return;
      menuRef.current = r.menu;
      setMenu(r.menu);
      if (!supabase) AsyncStorage.setItem(MENU_KEY, JSON.stringify(r.menu)).catch(() => {});
      if (r.soldOut.length) showToast(`${r.soldOut.join(', ')} now sold out`);
    },
    [enqueue, showToast],
  );

  // ---------- printing ----------
  const printSettings = useRef<{ stations: Station[]; business: Business; printOnlineHere: boolean; billStationId: string | null }>({ stations, business, printOnlineHere, billStationId });
  printSettings.current = { stations, business, printOnlineHere, billStationId };
  const savePrinting = (patchObj: Partial<{ stations: Station[]; business: Business; printOnlineHere: boolean; billStationId: string | null }>) => {
    const next = { ...printSettings.current, ...patchObj };
    printSettings.current = next;
    AsyncStorage.setItem(PRINT_KEY, JSON.stringify(next)).catch(() => {});
  };
  const setStations = useCallback((st: Station[]) => {
    setStationsState(st);
    savePrinting({ stations: st });
    shareSetting('stations', st);
  }, [shareSetting]);
  const setBusiness = useCallback((b: Business) => {
    setBusinessState(b);
    savePrinting({ business: b });
    shareSetting('business', b);
  }, [shareSetting]);
  const setPrintOnlineHere = useCallback((v: boolean) => {
    setPrintOnlineHereState(v);
    savePrinting({ printOnlineHere: v });
  }, []);
  const setBillStationId = useCallback((id: string | null) => {
    setBillStationIdState(id);
    savePrinting({ billStationId: id });
  }, []);

  /** Send one docket to one station's printer (or the preview log), and record it. */
  const printDocket = useCallback(
    async (station: Station, docket: Docket): Promise<PrintLogEntry> => {
      let status: PrintLogEntry['status'] = 'preview';
      let error: string | undefined;
      if (station.driver === 'epson') {
        const r = await sendToEpson(station.ip, docket, station.width, station.copies);
        status = r.ok ? 'printed' : 'failed';
        if (!r.ok) error = r.error;
      }
      const entry: PrintLogEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        at: new Date().toISOString(),
        station: station.name,
        title: docket.title,
        status,
        error,
        docket,
        width: station.width,
      };
      setPrintLog((l) => [entry, ...l].slice(0, 150));
      if (status === 'failed') {
        showToast(`⚠ ${station.name} printer: ${error} — will keep trying`);
        printRetries.current.push({ entryId: entry.id, stationId: station.id, docket, tries: 0, next: Date.now() + PRINT_RETRY_DELAYS[0] * 1000 });
      }
      return entry;
    },
    [showToast],
  );

  // Retry failed dockets in the background so a printer that was asleep or off the Wi-Fi still gets them
  const printRetries = useRef<{ entryId: string; stationId: string; docket: Docket; tries: number; next: number }[]>([]);
  useEffect(() => {
    let busy = false;
    const t = setInterval(async () => {
      if (busy || !printRetries.current.length) return;
      busy = true;
      try {
        for (const job of [...printRetries.current]) {
          if (job.next > Date.now()) continue;
          const st = printSettings.current.stations.find((x) => x.id === job.stationId);
          const drop = () => (printRetries.current = printRetries.current.filter((j) => j !== job));
          if (!st || st.driver !== 'epson') {
            drop();
            continue;
          }
          const r = await sendToEpson(st.ip, job.docket, st.width, st.copies);
          if (r.ok) {
            drop();
            setPrintLog((l) => l.map((e) => (e.id === job.entryId ? { ...e, status: 'printed', error: undefined } : e)));
            showToast(`✓ ${st.name} printer is back — "${job.docket.title}" printed`);
          } else if (job.tries + 1 >= PRINT_RETRY_DELAYS.length) {
            drop();
            showToast(`⚠ ${st.name}: gave up on "${job.docket.title}" — reprint it from Printers → Recent dockets`);
          } else {
            job.tries++;
            job.next = Date.now() + PRINT_RETRY_DELAYS[job.tries] * 1000;
          }
        }
      } finally {
        busy = false;
      }
    }, 4000);
    return () => clearInterval(t);
  }, [showToast]);

  const printToCounter = useCallback(
    async (docket: Docket) => {
      const { stations: st, billStationId: chosen } = printSettings.current;
      const counter = (chosen ? st.find((x) => x.id === chosen && x.enabled) : undefined) ?? st.find((x) => x.enabled && !x.kitchen) ?? st.find((x) => x.enabled);
      return counter ? printDocket(counter, docket) : null;
    },
    [printDocket],
  );

  const reprint = useCallback(
    async (entry: PrintLogEntry) => {
      const st = printSettings.current.stations.find((x) => x.name === entry.station);
      if (!st) return;
      printRetries.current = printRetries.current.filter((j) => j.entryId !== entry.id); // a manual reprint replaces the automatic retry
      await printDocket(st, entry.docket);
    },
    [printDocket],
  );

  /** Route an order's dishes to the right kitchen printers (Kitchen, Tandoor, Bar…). */
  const printKitchen = useCallback(
    async (order: Order, kind: 'new' | 'addon' | 'void' | 'move', items?: Order['items'], note?: string) => {
      const list = items ?? order.items;
      const routes = routeItems(list, printSettings.current.stations, menuRef.current);
      for (const r of routes) {
        await printDocket(
          r.station,
          kitchenDocket(order, r.items, { station: r.station.name, kind, server: order.source === 'pos' ? staffRef.current?.name : undefined, note, width: r.station.width }),
        );
      }
      if (routes.length && kind !== 'void') showToast(`Docket → ${routes.map((r) => r.station.name).join(', ')}`);
    },
    [printDocket, showToast],
  );

  // ---------- shared data: patch, settings, staff, seatings ----------
  /** Change an order: on this iPad at once, then queued for the database. */
  const patch = useCallback(
    async (order: Order, changes: Partial<Order>) => {
      setOrders((list) => upsert(list, { ...(list.find((x) => x.id === order.id) ?? order), ...changes }));
      enqueue({ kind: 'update', table: 'orders', key: 'id', value: order.id, changes: changes as Record<string, unknown> });
    },
    [enqueue],
  );

  /** Online / delivery orders print on the one iPad set to "print online orders here" — once, even after a reconnect. */
  const printedOnline = useRef(new Set<string>());
  const printOnlineOrder = useCallback(
    (o: Order) => {
      if (o.source === 'pos' || !printSettings.current.printOnlineHere) return;
      if (o.printed_at || printedOnline.current.has(o.id) || o.status === 'cancelled' || o.status === 'completed') return;
      if (Date.now() - new Date(o.created_at).getTime() > 2 * 3600_000) return; // older ones were dealt with by hand
      printedOnline.current.add(o.id);
      printKitchen(o, 'new');
      patch(o, { printed_at: new Date().toISOString() });
    },
    [printKitchen, patch],
  );

  const applySetting = useCallback((key: string, value: unknown) => {
    if (key === 'stations' && Array.isArray(value) && value.length) {
      setStationsState(value as Station[]);
      savePrinting({ stations: value as Station[] });
    } else if (key === 'business' && value && typeof value === 'object') {
      const b = { ...DEFAULT_BUSINESS, ...(value as Business) };
      setBusinessState(b);
      savePrinting({ business: b });
    } else if (key === 'layout' && Array.isArray(value) && value.length) {
      setLayoutState(value as FloorTable[]);
      saveLayout(value as FloorTable[]);
    } else if (key === 'zones' && Array.isArray(value)) {
      setZonesState(value as Landmark[]);
      saveZones(value as Landmark[]);
    } else if (key === 'askOptions' && typeof value === 'boolean') {
      setAskOptionsState(value);
      AsyncStorage.setItem(OPTS_KEY, JSON.stringify({ askOptions: value })).catch(() => {});
    }
  }, []);

  const localSetting = (key: SharedKey): unknown =>
    key === 'stations' ? printSettings.current.stations : key === 'business' ? printSettings.current.business : key === 'layout' ? layoutRef.current : key === 'zones' ? zonesRef.current : askOptionsRef.current;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const zonesRef = useRef(zones);
  zonesRef.current = zones;
  const askOptionsRef = useRef(askOptions);
  askOptionsRef.current = askOptions;

  const applyStaffRows = useCallback((rows: StaffRow[]) => {
    const list = rows.map(staffFromRow);
    setStaff(list);
    saveStaff(list);
    setCurrentStaff((cur) => (cur ? list.find((m) => m.id === cur.id && m.active) ?? null : cur));
  }, []);

  /** Load everything from the database (start-up, and after the internet comes back). */
  const reloading = useRef(false);
  const reloadAll = useCallback(async () => {
    const sb = supabase;
    if (!sb || !sessionRef.current || reloading.current) return;
    reloading.current = true;
    try {
      await flush(); // send our own changes first so the reload doesn't show stale data
      const since = new Date();
      since.setHours(0, 0, 0, 0);
      const [m, o, st, sf, se, au] = await Promise.all([
        sb.from('menu_items').select('*').order('sort'),
        sb
          .from('orders')
          .select('*')
          .or(`created_at.gte."${since.toISOString()}",and(payment_status.eq.unpaid,status.neq.cancelled)`)
          .order('created_at', { ascending: false })
          .limit(1000),
        sb.from('app_settings').select('*'),
        sb.from('staff').select('*').order('sort'),
        sb.from('seatings').select('*'),
        sb.from('audit_log').select('*').order('at', { ascending: false }).limit(300),
      ]);
      if (o.error) {
        if (isNetworkError(o.error, o.status)) setOnline(false);
        return;
      }
      setOnline(true);
      if (m.data?.length) setMenu(m.data.map(menuFromRow));

      // orders: database copy + this iPad's unsent changes
      const pending = outbox.current;
      const notSent = pendingInsertIds(pending, 'orders');
      const remote = (o.data ?? []).map((r) => normalise(withPending(r as Record<string, unknown>, 'orders', 'id', pending) as unknown as Order));
      const remoteIds = new Set(remote.map((x) => x.id));
      const localOnly = ordersRef.current.filter((x) => notSent.has(x.id) && !remoteIds.has(x.id));
      const merged = [...localOnly, ...remote].sort((a, b) => b.created_at.localeCompare(a.created_at));
      setOrders(merged);
      merged.forEach(printOnlineOrder);

      // settings: the database wins; the first iPad to connect uploads its own settings
      if (!st.error) {
        const have = new Set((st.data ?? []).map((r) => r.key as string));
        for (const r of st.data ?? []) applySetting(r.key, r.value);
        for (const k of SHARED_KEYS) if (!have.has(k)) shareSetting(k, localSetting(k));
      }
      if (!sf.error) {
        if (sf.data?.length) applyStaffRows(sf.data as StaffRow[]);
        else staffListRef.current.forEach((x, i) => enqueue({ kind: 'upsert', table: 'staff', row: staffRow(x, i), onConflict: 'id' }));
      }
      if (!se.error && se.data) {
        const next: Record<number, Seating> = {};
        for (const r of se.data) next[r.table_no] = { tableNo: r.table_no, guests: r.guests, openedAt: r.opened_at };
        setSeatings(next);
      }
      if (!au.error && au.data) {
        setAudit(
          au.data.map((r) => ({
            id: String(r.id), at: r.at, action: r.action, detail: r.detail ?? '', amount: r.amount == null ? null : Number(r.amount),
            by: r.staff_name, approvedBy: r.approved_by, orderNo: r.order_no == null ? null : Number(r.order_no),
          })),
        );
      }
      void refillPool();
    } finally {
      reloading.current = false;
    }
  }, [flush, printOnlineOrder, applySetting, shareSetting, applyStaffRows, enqueue, refillPool]);

  // Live mode: auth session
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(async ({ data, error }) => {
      setSession(data.session);
      // Signed in before but can't refresh the sign-in (no internet): keep working from this iPad's copy
      if (!data.session && error && (await AsyncStorage.getItem(SIGNED_IN_KEY))) setOfflineAuthed(true);
      setAuthChecked(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      if (s) {
        setOfflineAuthed(false);
        AsyncStorage.setItem(SIGNED_IN_KEY, '1').catch(() => {});
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // Live mode: load everything, then subscribe to changes from the other iPads and the website
  useEffect(() => {
    if (!supabase || !session || !hydrated) return;
    const sb = supabase;
    void reloadAll();

    let menuTimer: ReturnType<typeof setTimeout> | null = null;
    let staffTimer: ReturnType<typeof setTimeout> | null = null;
    let wasDown = false;
    const channel = sb
      .channel('pos-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (payload) => {
        if (payload.eventType === 'DELETE') return;
        const o = normalise(withPending(payload.new as Record<string, unknown>, 'orders', 'id', outbox.current) as unknown as Order);
        setOrders((list) => upsert(list, o));
        if (payload.eventType === 'INSERT') {
          announce(o);
          printOnlineOrder(o);
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, () => {
        if (menuTimer) clearTimeout(menuTimer);
        menuTimer = setTimeout(refreshMenu, 500); // item counts change with every order
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, (payload) => {
        const r = payload.new as { key?: string; value?: unknown };
        if (r?.key) applySetting(r.key, r.value);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staff' }, () => {
        if (staffTimer) clearTimeout(staffTimer);
        staffTimer = setTimeout(async () => {
          const { data } = await sb.from('staff').select('*').order('sort');
          if (data?.length) applyStaffRows(data as StaffRow[]);
        }, 500);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'seatings' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          const no = (payload.old as { table_no?: number })?.table_no;
          if (no != null)
            setSeatings((st) => {
              const next = { ...st };
              delete next[no];
              return next;
            });
          return;
        }
        const r = payload.new as { table_no: number; guests: number; opened_at: string };
        setSeatings((st) => ({ ...st, [r.table_no]: { tableNo: r.table_no, guests: r.guests, openedAt: r.opened_at } }));
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          if (wasDown) void reloadAll(); // catch up on anything missed while disconnected
          wasDown = false;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          wasDown = true;
          setOnline(false);
        }
      });

    return () => {
      if (menuTimer) clearTimeout(menuTimer);
      if (staffTimer) clearTimeout(staffTimer);
      sb.removeChannel(channel);
    };
  }, [session, hydrated, announce, refreshMenu, printOnlineOrder, applySetting, applyStaffRows, reloadAll]);

  // Keep checking the connection: send waiting changes, and reload once the internet is back
  const onlineRef = useRef(online);
  onlineRef.current = online;
  useEffect(() => {
    if (!supabase || !session || !hydrated) return;
    const sb = supabase;
    const tick = async () => {
      if (outbox.current.length) {
        await flush();
        if (onlineRef.current && !outbox.current.length) return;
      }
      if (!onlineRef.current) {
        const { error, status } = await sb.from('app_settings').select('key').limit(1);
        if (!error || !isNetworkError(error, status)) {
          setOnline(true);
          void reloadAll();
        }
      }
    };
    const t = setInterval(tick, 10_000);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void reloadAll(); // iPad woke up: catch up
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [session, hydrated, flush, reloadAll]);

  const syncNow = useCallback(async () => {
    await flush();
    await reloadAll();
  }, [flush, reloadAll]);

  const signIn = useCallback(async (email: string, password: string): Promise<Result> => {
    if (!supabase) return { ok: true };
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    return error ? { ok: false, error: error.message } : { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    await flush(); // don't leave changes behind
    await AsyncStorage.removeItem(SIGNED_IN_KEY).catch(() => {});
    setOfflineAuthed(false);
    await supabase?.auth.signOut();
  }, [flush]);

  const seatingsRef = useRef(seatings);
  seatingsRef.current = seatings;

  const seatTable = useCallback(
    (tableNo: number, guests: number) => {
      const openedAt = seatingsRef.current[tableNo]?.openedAt ?? new Date().toISOString();
      setSeatings((s) => ({ ...s, [tableNo]: { tableNo, guests, openedAt } }));
      enqueue({ kind: 'upsert', table: 'seatings', row: { table_no: tableNo, guests: Math.max(1, Math.min(50, guests)), opened_at: openedAt }, onConflict: 'table_no' });
    },
    [enqueue],
  );

  const clearTable = useCallback(
    (tableNo: number) => {
      setSeatings((s) => {
        const next = { ...s };
        delete next[tableNo];
        return next;
      });
      enqueue({ kind: 'delete', table: 'seatings', key: 'table_no', value: tableNo });
    },
    [enqueue],
  );

  /** Save a new order (database in live mode, memory in demo mode). */
  /** Save a new order on this iPad straight away (number, id and time made here), then queue it for the database. */
  const insertOrder = useCallback(
    async (base: Omit<Order, 'id' | 'order_no' | 'created_at'>): Promise<Order | null> => {
      const saved: Order = { ...base, id: Crypto.randomUUID(), order_no: newOrderNo(), created_at: new Date().toISOString() };
      ordersRef.current = upsert(ordersRef.current, saved);
      setOrders((list) => upsert(list, saved));
      enqueue({ kind: 'insert', table: 'orders', row: saved as unknown as Record<string, unknown> });
      return saved;
    },
    [newOrderNo, enqueue],
  );

  const placeOrder = useCallback(
    async (lines: CartLine[], opts: { paymentMethod: string | null; ticket: Ticket }): Promise<Order | null> => {
      const items = lines.map((l) => ({
        item_id: l.itemId,
        name: l.name,
        variant: l.variant ?? null,
        qty: l.qty,
        unit_price: l.unitPrice,
        note: l.note?.trim() || null,
        seat: l.seat ?? null,
        course: l.course ?? null,
        spice: l.spice ?? null,
        mods: l.mods,
      }));
      const total = round2(items.reduce((s, i) => s + i.qty * i.unit_price, 0));
      const t = opts.ticket;
      const isAddon =
        t.kind === 'table' &&
        ordersRef.current.some((o) => o.table_no === t.tableNo && o.status !== 'cancelled' && (o.payment_status === 'unpaid' || o.status !== 'completed'));
      const base = {
        source: 'pos' as const,
        table_no: t.kind === 'table' ? t.tableNo : null,
        guests: t.kind === 'table' ? t.guests : null,
        status: 'new' as const,
        items,
        total,
        payment_status: opts.paymentMethod ? ('paid' as const) : ('unpaid' as const),
        payment_method: opts.paymentMethod,
      };

      // Saved on this iPad first, so the docket prints over the local network even with no internet
      const saved = await insertOrder(base);
      if (!saved) return null;
      consumeStock(items);
      printKitchen(saved, isAddon ? 'addon' : 'new');
      return saved;
    },
    [insertOrder, consumeStock, printKitchen],
  );

  const updateStatus = useCallback((order: Order, status: OrderStatus) => patch(order, { status }), [patch]);

  const payOrders = useCallback(
    async (list: Order[], method: string): Promise<Order[]> => {
      const unpaid = list.filter((o) => o.payment_status === 'unpaid');
      await Promise.all(unpaid.map((o) => patch(o, { payment_status: 'paid', payment_method: method })));
      return list.map((o) => (o.payment_status === 'unpaid' ? { ...o, payment_status: 'paid' as const, payment_method: method } : o));
    },
    [patch],
  );

  /** Close a check: every order paid; tip, card surcharge and the payment breakdown sit on the first order. */
  const completePayment = useCallback(
    async (list: Order[], p: { payments: Payment[]; tip: number; summary: string; closeTable?: boolean }): Promise<Order[]> => {
      const sorted = [...list].sort((a, b) => a.order_no - b.order_no);
      const surcharge = round2(p.payments.reduce((t, x) => t + x.surcharge, 0));
      const out: Order[] = [];
      for (const [i, o] of sorted.entries()) {
        // payments: [] marks "paid as part of the first order's check", so reports don't count it twice
        const changes: Partial<Order> =
          i === 0
            ? { payment_status: 'paid', payment_method: p.summary, tip: round2(p.tip), surcharge, payments: p.payments }
            : { payment_status: 'paid', payment_method: p.summary, payments: [] };
        // Dine-in: paying the bill means the guests are leaving, so the table's orders are finished
        if (p.closeTable && o.table_no && o.status !== 'cancelled') changes.status = 'completed';
        await patch(o, changes);
        out.push({ ...o, ...changes });
      }
      const by = staffRef.current?.name;
      if (by && (p.tip || surcharge)) logAudit({ action: 'Payment', detail: `${p.summary}${p.tip ? ` · tip $${p.tip.toFixed(2)}` : ''}${surcharge ? ` · surcharge $${surcharge.toFixed(2)}` : ''}`, amount: round2(sorted.reduce((t, o) => t + o.total, 0) + p.tip + surcharge), by, orderNo: sorted[0]?.order_no ?? null });
      return out;
    },
    [patch, logAudit],
  );

  const recordPartPayment = useCallback(
    async (list: Order[], p: { payments: Payment[]; tip: number }) => {
      const first = [...list].sort((a, b) => a.order_no - b.order_no)[0];
      if (!first) return;
      const surcharge = round2(p.payments.reduce((t, x) => t + x.surcharge, 0));
      await patch(first, { payments: p.payments, tip: round2(p.tip), surcharge });
    },
    [patch],
  );

  const fetchOrdersForDay = useCallback(async (day: Date): Promise<{ orders: Order[]; offline: boolean }> => {
    const r = dayRange(day);
    const local = ordersRef.current.filter((o) => inRange(o, r));
    if (!supabase || !sessionRef.current) return { orders: local, offline: !!supabase };
    const remote: Order[] = [];
    for (let page = 0; page < 20; page++) {
      const { data, error, status } = await supabase
        .from('orders')
        .select('*')
        .gte('created_at', r.start.toISOString())
        .lt('created_at', r.end.toISOString())
        .order('created_at')
        .range(page * 1000, page * 1000 + 999);
      if (error) return { orders: local, offline: isNetworkError(error, status) };
      remote.push(...(data ?? []).map((x) => normalise(withPending(x as Record<string, unknown>, 'orders', 'id', outbox.current) as unknown as Order)));
      if (!data || data.length < 1000) break;
    }
    // this iPad's copy is the freshest (it includes changes not sent yet)
    const byId = new Map(remote.map((o) => [o.id, o]));
    for (const o of local) byId.set(o.id, o);
    return { orders: [...byId.values()], offline: false };
  }, []);

  const adjustItem = useCallback(
    async (order: Order, index: number, kind: 'void' | 'comp' | 'undo', reason: string, auth: Auth): Promise<Order> => {
      const stamp = { by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null, reason, at: new Date().toISOString() };
      const items = order.items.map((it, i) =>
        i !== index ? it : kind === 'void' ? { ...it, voided: stamp, comped: null } : kind === 'comp' ? { ...it, comped: stamp, voided: null } : { ...it, voided: null, comped: null },
      );
      const next = recalc({ ...order, items });
      await patch(order, { items: next.items, total: next.total, discount: next.discount });
      const it = order.items[index];
      if (kind === 'void' && !it.voided) {
        consumeStock([{ item_id: it.item_id, qty: it.qty }], -1);
        if (order.status === 'new' || order.status === 'preparing') printKitchen(order, 'void', [it], reason ? `Reason: ${reason}` : undefined);
      }
      if (kind === 'undo' && it.voided) consumeStock([{ item_id: it.item_id, qty: it.qty }], 1);
      logAudit({
        action: kind === 'void' ? 'Void item' : kind === 'comp' ? 'Comp item' : 'Undo void/comp',
        detail: `${it.qty}× ${it.name}${reason ? ` — ${reason}` : ''}`,
        amount: round2(it.qty * it.unit_price),
        by: auth.by.name,
        approvedBy: auth.approvedBy?.name ?? null,
        orderNo: order.order_no,
      });
      return next;
    },
    [patch, logAudit, consumeStock, printKitchen],
  );

  const voidOrder = useCallback(
    async (order: Order, reason: string, auth: Auth) => {
      await patch(order, { status: 'cancelled', void_reason: reason });
      consumeStock(order.items, -1);
      if (order.status === 'new' || order.status === 'preparing') printKitchen(order, 'void', order.items.filter((i) => !i.voided), `Reason: ${reason}`);
      logAudit({ action: 'Void order', detail: reason, amount: order.total, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null, orderNo: order.order_no });
    },
    [patch, logAudit, consumeStock, printKitchen],
  );

  const applyDiscount = useCallback(
    async (list: Order[], d: Omit<Discount, 'amount' | 'by' | 'approvedBy'>, auth: Auth): Promise<Order[]> => {
      const full = { ...d, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null };
      const updated = distributeDiscount(list, full);
      await Promise.all(updated.map((o, i) => (o === list[i] ? null : patch(list[i], { discount: o.discount, total: o.total }))));
      const taken = round2(updated.reduce((s, o) => s + (o.discount?.amount ?? 0), 0));
      logAudit({
        action: 'Discount',
        detail: `${d.kind === 'percent' ? `${d.value}%` : `$${d.value.toFixed(2)}`} off — ${d.reason}`,
        amount: taken,
        by: auth.by.name,
        approvedBy: auth.approvedBy?.name ?? null,
        orderNo: list[0]?.order_no ?? null,
      });
      return updated;
    },
    [patch, logAudit],
  );

  const transferItems = useCallback(
    async (fromTable: number, toTable: number, picks: TransferPick[], auth: Auth) => {
      const fromOrders = orders.filter((o) => o.table_no === fromTable);
      const { sources, moved } = splitForTransfer(fromOrders, picks);
      for (const src of sources) {
        await patch(
          src.before,
          src.emptied
            ? { items: src.after.items, total: src.after.total, discount: src.after.discount, status: 'cancelled', void_reason: `Moved to table ${toTable}` }
            : { items: src.after.items, total: src.after.total, discount: src.after.discount },
        );
      }
      const guests = seatings[toTable]?.guests ?? seatings[fromTable]?.guests ?? null;
      for (const m of moved) {
        const items = m.items;
        const created = await insertOrder({
          source: 'pos',
          table_no: toTable,
          guests,
          status: m.from.status === 'cancelled' ? 'new' : m.from.status,
          items,
          total: round2(items.reduce((t, i) => t + (i.comped ? 0 : i.qty * i.unit_price), 0)),
          payment_status: 'unpaid',
          payment_method: null,
        });
        if (created && (m.from.status === 'new' || m.from.status === 'preparing' || m.from.status === 'ready'))
          printKitchen(created, 'move', items, `From table ${fromTable} to table ${toTable}`);
      }
      if (!seatings[toTable]) seatTable(toTable, guests ?? 1);
      const count = moved.reduce((n, m) => n + m.items.reduce((k, i) => k + i.qty, 0), 0);
      logAudit({
        action: 'Transfer items',
        detail: `${count} item${count === 1 ? '' : 's'} from table ${fromTable} to table ${toTable}: ${moved.flatMap((m) => m.items.map((i) => `${i.qty}× ${i.name}`)).join(', ')}`,
        by: auth.by.name,
        approvedBy: auth.approvedBy?.name ?? null,
        orderNo: moved[0]?.from.order_no ?? null,
      });
    },
    [orders, patch, insertOrder, seatings, seatTable, logAudit, printKitchen],
  );

  const moveTable = useCallback(
    async (fromTable: number, toTable: number, auth: Auth) => {
      const active = orders.filter(
        (o) => o.table_no === fromTable && o.status !== 'cancelled' && (o.payment_status === 'unpaid' || o.status !== 'completed'),
      );
      await Promise.all(active.map((o) => patch(o, { table_no: toTable })));
      const cooking = active.filter((o) => o.status === 'new' || o.status === 'preparing' || o.status === 'ready');
      if (cooking.length)
        printKitchen({ ...cooking[0], table_no: toTable }, 'move', cooking.flatMap((o) => o.items), `Table ${fromTable} moved to table ${toTable}`);
      const from = seatingsRef.current[fromTable];
      setSeatings((st) => {
        const next = { ...st };
        if (st[fromTable]) next[toTable] = { ...st[fromTable], tableNo: toTable };
        delete next[fromTable];
        return next;
      });
      enqueue({ kind: 'delete', table: 'seatings', key: 'table_no', value: fromTable });
      if (from) enqueue({ kind: 'upsert', table: 'seatings', row: { table_no: toTable, guests: from.guests, opened_at: from.openedAt }, onConflict: 'table_no' });
      logAudit({ action: 'Move table', detail: `Table ${fromTable} → table ${toTable} (${active.length} order${active.length === 1 ? '' : 's'})`, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null });
    },
    [orders, patch, logAudit, printKitchen, enqueue],
  );

  const persistMenu = useCallback((next: MenuItem[]) => {
    setMenu(next);
    if (!supabase) AsyncStorage.setItem(MENU_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const saveMenuItem = useCallback(
    async (item: MenuItem, auth: Auth): Promise<Result> => {
      const exists = menu.some((m) => m.id === item.id);
      let next: MenuItem[];
      if (exists) next = menu.map((m) => (m.id === item.id ? item : m));
      else {
        // add after the last dish of the same category (or at the end for a new category)
        const lastIdx = menu.map((m) => m.category).lastIndexOf(item.category);
        next = lastIdx === -1 ? [...menu, item] : [...menu.slice(0, lastIdx + 1), item, ...menu.slice(lastIdx + 1)];
      }
      if (supabase) {
        const rows = next.map((m, i) => ({
          id: m.id, category: m.category, name: m.name, description: m.description,
          price: m.variants?.length ? null : m.price ?? 0, variants: m.variants?.length ? m.variants : null,
          unit: m.unit ?? null, tags: m.tags, sort: i, available: m.available, stock: m.stock ?? null, docket: m.docket ?? null,
        }));
        const { error } = await supabase.from('menu_items').upsert(rows);
        if (error) return { ok: false, error: error.message };
      }
      persistMenu(next);
      logAudit({ action: exists ? 'Edit dish' : 'Add dish', detail: `${item.name} (${item.category})`, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null });
      return { ok: true };
    },
    [menu, persistMenu, logAudit],
  );

  const removeMenuItem = useCallback(
    async (id: string, auth: Auth): Promise<Result> => {
      const item = menu.find((m) => m.id === id);
      if (!item) return { ok: false, error: 'Dish not found' };
      if (supabase) {
        const { error } = await supabase.from('menu_items').delete().eq('id', id);
        if (error) return { ok: false, error: error.message };
      }
      persistMenu(menu.filter((m) => m.id !== id));
      logAudit({ action: 'Remove dish', detail: `${item.name} (${item.category})`, by: auth.by.name, approvedBy: auth.approvedBy?.name ?? null });
      return { ok: true };
    },
    [menu, persistMenu, logAudit],
  );

  /** "86" a dish — staff can do this during service. */
  const setSoldOut = useCallback(
    async (id: string, soldOut: boolean) => {
      // switching a counted-out dish back on clears its count (unlimited again)
      persistMenu(menu.map((m) => (m.id === id ? { ...m, available: !soldOut, stock: !soldOut && m.stock === 0 ? null : m.stock } : m)));
      const cleared = !soldOut && menu.find((m) => m.id === id)?.stock === 0;
      enqueue({ kind: 'update', table: 'menu_items', key: 'id', value: id, changes: { available: !soldOut, ...(cleared ? { stock: null } : {}) } });
      const item = menu.find((m) => m.id === id);
      if (item && currentStaff) logAudit({ action: soldOut ? 'Sold out' : 'Back on menu', detail: item.name, by: currentStaff.name });
    },
    [menu, persistMenu, currentStaff, logAudit, enqueue],
  );

  /** Set (or clear with null) a dish's item count. Any staff member can do this during service. */
  const setStock = useCallback(
    async (id: string, stock: number | null) => {
      const clean = stock === null ? null : Math.max(0, Math.min(999, Math.floor(stock)));
      persistMenu(menuRef.current.map((m) => (m.id === id ? { ...m, stock: clean, available: clean === null ? m.available : clean > 0 } : m)));
      enqueue({ kind: 'update', table: 'menu_items', key: 'id', value: id, changes: { stock: clean, ...(clean === null ? {} : { available: clean > 0 }) } });
    },
    [persistMenu, enqueue],
  );

  const simulate = useCallback(
    async (source: Exclude<OrderSource, 'pos'>) => {
      const fake = buildFakeOrder(source, menu, nextDemoNo.current++);
      if (supabase) {
        const { id: _id, order_no: _no, created_at: _c, ...row } = fake;
        await supabase.from('orders').insert(row); // arrives back through the live subscription
        consumeStock(fake.items);
        return;
      }
      setOrders((list) => [fake, ...list]);
      announce(fake);
      consumeStock(fake.items);
      if (printSettings.current.printOnlineHere) printKitchen(fake, 'new');
    },
    [menu, announce, consumeStock, printKitchen],
  );

  /** Demo mode only: fill the floor with a busy service, or wipe it clean before a showcase. */
  const loadDemoService = useCallback(() => {
    if (supabase) return;
    const d = buildDemoService(menu, nextDemoNo.current);
    nextDemoNo.current = d.nextNo;
    setOrders(d.orders);
    setSeatings(d.seatings);
  }, [menu]);
  const clearDemoData = useCallback(() => {
    if (supabase) return;
    setOrders([]);
    setSeatings({});
  }, []);

  const sendReceipt = useCallback(async (list: Order[], req: ReceiptRequest): Promise<Result> => {
    if (!list.length) return { ok: false, error: 'Nothing to send' };
    if (!supabase) {
      await new Promise((r) => setTimeout(r, 600));
      setOrders((all) =>
        list.reduce(
          (acc, o) =>
            upsert(acc, {
              ...o,
              customer_email: req.email ?? o.customer_email,
              customer_phone: req.phone ?? o.customer_phone,
              marketing_opt_in: req.marketingOptIn,
            }),
          all,
        ),
      );
      return { ok: true };
    }
    const { data, error } = await supabase.functions.invoke('send-receipt', {
      body: { order_ids: list.map((o) => o.id), email: req.email, phone: req.phone, marketing_opt_in: req.marketingOptIn, business: { name: business.name, address: business.address, phone: business.phone, abn: business.abn, footer: business.footer } },
    });
    if (error) {
      let msg = error.message;
      try {
        const ctx = (error as { context?: Response }).context;
        if (ctx) msg = (await ctx.json()).error ?? msg;
      } catch {
        // keep generic message
      }
      return { ok: false, error: msg };
    }
    return data?.ok ? { ok: true } : { ok: false, error: data?.error ?? 'Could not send receipt' };
  }, [business]);

  const value = useMemo<Store>(
    () => ({
      live: IS_LIVE,
      session,
      signedIn: !!session || offlineAuthed,
      ready,
      online: IS_LIVE ? online : true,
      syncPending,
      syncFailed,
      syncNow,
      clearSyncFailed,
      menu,
      orders,
      incoming,
      dismissIncoming: () => setIncoming(null),
      toast,
      showToast,
      ticket,
      setTicket,
      cart,
      setCart,
      layout,
      setLayout,
      zones,
      setZones,
      floorEdit,
      setFloorEdit,
      seatings,
      seatTable,
      clearTable,
      askOptions,
      setAskOptions,
      staff,
      setStaffList,
      currentStaff,
      signInStaff,
      lockScreen,
      authorize,
      pendingApproval,
      approveWithPin,
      cancelApproval,
      sheetStack,
      setSheetOpen,
      audit,
      logAudit,
      adjustItem,
      voidOrder,
      applyDiscount,
      transferItems,
      moveTable,
      stations,
      setStations,
      business,
      setBusiness,
      printOnlineHere,
      setPrintOnlineHere,
      billStationId,
      setBillStationId,
      printLog,
      printDocket,
      printToCounter,
      reprint,
      printKitchen,
      saveMenuItem,
      removeMenuItem,
      setSoldOut,
      setStock,
      signIn,
      signOut,
      placeOrder,
      updateStatus,
      payOrders,
      completePayment,
      recordPartPayment,
      fetchOrdersForDay,
      simulate,
      loadDemoService,
      clearDemoData,
      sendReceipt,
    }),
    [session, offlineAuthed, online, syncPending, syncFailed, syncNow, clearSyncFailed, recordPartPayment, fetchOrdersForDay, ready, menu, orders, incoming, toast, showToast, ticket, cart, layout, setLayout, zones, setZones, floorEdit, seatings, seatTable, clearTable, askOptions, staff, setStaffList, currentStaff, signInStaff, lockScreen, authorize, pendingApproval, approveWithPin, cancelApproval, sheetStack, setSheetOpen, audit, logAudit, adjustItem, voidOrder, applyDiscount, transferItems, moveTable, stations, setStations, business, setBusiness, printOnlineHere, setPrintOnlineHere, billStationId, setBillStationId, printLog, printDocket, printToCounter, reprint, printKitchen, saveMenuItem, removeMenuItem, setSoldOut, setStock, signIn, signOut, placeOrder, updateStatus, payOrders, completePayment, simulate, sendReceipt, loadDemoService, clearDemoData],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

type StaffRow = { id: string; name: string; role: StaffMember['role']; pin_hash: string; salt: string; active: boolean; sort?: number };
const staffFromRow = (r: StaffRow): StaffMember => ({ id: r.id, name: r.name, role: r.role, pinHash: r.pin_hash, salt: r.salt, active: r.active });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function menuFromRow(r: any): MenuItem {
  return {
    id: r.id,
    category: r.category,
    name: r.name,
    description: r.description,
    price: r.price == null ? undefined : Number(r.price),
    variants: r.variants ?? undefined,
    unit: r.unit ?? undefined,
    tags: r.tags ?? [],
    available: r.available,
    stock: r.stock ?? null,
    docket: r.docket ?? null,
  };
}

/** Postgres numeric comes back as a string — convert to numbers. */
function normalise(o: Order): Order {
  return {
    ...o,
    total: Number(o.total),
    tip: o.tip == null ? null : Number(o.tip),
    surcharge: o.surcharge == null ? null : Number(o.surcharge),
    items: (o.items ?? []).map((i) => ({ ...i, qty: Number(i.qty), unit_price: Number(i.unit_price) })),
  };
}

export { combineOrders } from './checkMath';
