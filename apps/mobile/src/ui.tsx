// Small dark-theme UI kit matching the web app (slate + emerald), plus data hooks.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isLocationStale, statusLabel, statusTone } from '@swiftsend/shared';
import type { DeliveryStatus } from '@swiftsend/shared';
import { POLL_MS } from './config';

export const colors = {
  bg: '#020617', card: '#0f172a', border: '#1e293b', text: '#f1f5f9', muted: '#94a3b8', faint: '#64748b',
  emerald: '#10b981', amber: '#f59e0b', rose: '#f43f5e', sky: '#38bd8f',
};

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pad: { padding: 16, gap: 12 },
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 6 },
  h1: { color: colors.text, fontSize: 22, fontWeight: '800' },
  h2: { color: colors.text, fontSize: 15, fontWeight: '700' },
  text: { color: colors.text, fontSize: 13 },
  muted: { color: colors.muted, fontSize: 12 },
  mono: { color: colors.text, fontSize: 13, fontFamily: 'monospace' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  input: { backgroundColor: '#020617', borderColor: colors.border, borderWidth: 1, borderRadius: 10, color: colors.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
});

/** `header`: the screen shows the stack header (which already covers the status bar), so skip the top inset. */
export const Screen: React.FC<{ children: React.ReactNode; onRefresh?: () => Promise<unknown> | void; scroll?: boolean; header?: boolean }> = ({ children, onRefresh, scroll = true, header = false }) => {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => { setRefreshing(true); try { await onRefresh?.(); } finally { setRefreshing(false); } }, [onRefresh]);
  return (
    <SafeAreaView style={s.screen} edges={header ? [] : ['top']}>
      {scroll ? (
        <ScrollView contentContainerStyle={s.pad} refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.emerald} /> : undefined}>{children}</ScrollView>
      ) : children}
    </SafeAreaView>
  );
};

export const Card: React.FC<{ children: React.ReactNode; style?: ViewStyle }> = ({ children, style }) => <View style={[s.card, style]}>{children}</View>;

export const Button: React.FC<{ title: string; onPress: () => void; variant?: 'primary' | 'outline' | 'danger'; disabled?: boolean; busy?: boolean }> = ({ title, onPress, variant = 'primary', disabled, busy }) => {
  const bg = variant === 'primary' ? colors.emerald : variant === 'danger' ? colors.rose : 'transparent';
  const fg = variant === 'primary' ? '#022c22' : colors.text;
  return (
    <Pressable onPress={onPress} disabled={disabled || busy} style={({ pressed }) => [{ backgroundColor: bg, borderColor: variant === 'outline' ? colors.border : bg, borderWidth: 1, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', opacity: disabled || busy ? 0.5 : pressed ? 0.85 : 1 }]}>
      {busy ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontWeight: '700', fontSize: 14 }}>{title}</Text>}
    </Pressable>
  );
};

const TONE: Record<string, string> = { neutral: colors.faint, progress: '#38bdf8', success: colors.emerald, warning: colors.amber, danger: colors.rose };

/**
 * `rider`: worded for the rider doing the job ("Heading to drop-off").
 * `receiver`: worded for the person the package is going to ("On the way to you").
 * Neither: neutral, for the sender's own bookings ("Out for delivery").
 */
export const StatusPill: React.FC<{ status: DeliveryStatus; rider?: boolean; receiver?: boolean }> = ({ status, rider, receiver }) => (
  <View style={{ borderColor: TONE[statusTone(status)], borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' }}>
    <Text style={{ color: TONE[statusTone(status)], fontSize: 11, fontWeight: '700' }}>{statusLabel(status, rider ? 'rider' : receiver ? 'receiver' : 'customer')}</Text>
  </View>
);

/**
 * The arrival estimate beside "Live tracking". An ETA from a position the rider stopped reporting long ago is wrong,
 * so a stale position shows a warning instead. Pass `updatedAt` when the screen has it, or `stale` from the server.
 */
export const EtaText: React.FC<{ minutes: number; updatedAt?: string | null; stale?: boolean }> = ({ minutes, updatedAt, stale }) => {
  const old = stale ?? isLocationStale(updatedAt);
  return old
    ? <Text style={{ color: colors.amber, fontSize: 12, fontWeight: '700' }}>Location out of date</Text>
    : <Text style={{ color: colors.emerald, fontSize: 12, fontWeight: '700' }}>ETA ~{minutes} min</Text>;
};

export const Notice: React.FC<{ text: string; tone?: 'error' | 'ok' }> = ({ text, tone = 'error' }) => (
  <View style={{ borderRadius: 10, borderWidth: 1, padding: 10, borderColor: tone === 'error' ? '#7f1d1d' : '#064e3b', backgroundColor: tone === 'error' ? '#2a0a0a' : '#022c22' }}>
    <Text style={{ color: tone === 'error' ? '#fca5a5' : '#6ee7b7', fontSize: 12 }}>{text}</Text>
  </View>
);

/** Loads on mount and every POLL_MS while mounted (stops when the screen unmounts). */
export function usePoll<T>(load: () => Promise<T>, intervalMs = POLL_MS, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    try { const d = await loadRef.current(); if (alive.current) { setData(d); setError(null); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Failed to load'); }
    finally { if (alive.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true;
    reload();
    const t = intervalMs > 0 ? setInterval(reload, intervalMs) : null;
    return () => { alive.current = false; if (t) clearInterval(t); };
  }, [reload, intervalMs, ...deps]);
  return { data, error, loading, reload };
}

export const ngn = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
// Most timestamps are ISO strings, but delivery milestones arrive from the API already formatted for display ("16:57 WAT"): show those as given
// instead of "Invalid Date" (found on an Android emulator).
export const when = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** Seconds remaining until an ISO timestamp (server time is authoritative: the offer is also enforced server-side). */
export function useCountdown(iso: string | null | undefined): number {
  const [left, setLeft] = useState(() => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000)) : 0));
  useEffect(() => {
    if (!iso) { setLeft(0); return; }
    const tick = () => setLeft(Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [iso]);
  return left;
}

export const Field: React.FC<{ label: string; value: string; onChangeText: (v: string) => void; placeholder?: string; keyboardType?: 'default' | 'phone-pad' | 'numeric' | 'email-address'; multiline?: boolean; maxLength?: number }> = ({ label, ...rest }) => (
  <View style={{ gap: 4 }}>
    <Text style={s.muted}>{label}</Text>
    <TextInput style={[s.input, rest.multiline ? { minHeight: 64, textAlignVertical: 'top' } : null]} placeholderTextColor={colors.faint} {...rest} />
  </View>
);

export const Chip: React.FC<{ title: string; active?: boolean; onPress: () => void }> = ({ title, active, onPress }) => (
  <Pressable onPress={onPress} style={{ borderRadius: 999, borderWidth: 1, borderColor: active ? colors.emerald : colors.border, backgroundColor: active ? '#064e3b' : 'transparent', paddingHorizontal: 12, paddingVertical: 6 }}>
    <Text style={{ color: active ? '#6ee7b7' : colors.muted, fontSize: 12, fontWeight: '600' }}>{title}</Text>
  </Pressable>
);
