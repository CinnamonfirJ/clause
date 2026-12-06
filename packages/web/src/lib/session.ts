/** Dashboard session: a cs_… token from sign-up / sign-in, kept in this browser. */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, GATEWAY } from './api';
import { load, remove, save } from './storage';

export interface Account {
  id: string;
  name: string;
  keyPrefix: string;
  wallet: string;
  ownerAddress: string | null;
  maxPrice: string;
  createdAt: number;
}

export interface Me {
  account: Account;
  balance: string;
  available: string;
  token: { address: string; symbol: string; decimals: number };
  testCredits: boolean;
  network: { chainId: number; name: string; escrow: string; rpcUrl: string | null };
  totals: { calls: number; paid: number; refunded: number; pending: number; spent: string; refundedAmount: string };
}

const KEY = 'clause.session';
const listeners = new Set<() => void>();

export function getSession(): string | null {
  return load(KEY);
}

export function setSession(token: string) {
  save(KEY, token);
  listeners.forEach((l) => l());
}

export function clearSession() {
  const t = getSession();
  if (t) void fetchAuthed('/v1/auth/signout', { method: 'POST' }).catch(() => {});
  remove(KEY);
  listeners.forEach((l) => l());
}

/** The gateway API with the session attached. */
export async function fetchAuthed<T>(path: string, init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const token = getSession();
  const res = await fetch(GATEWAY + path, {
    method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  }).catch(() => {
    throw new ApiError(0, 'Cannot reach PennyHound right now. Check your connection and try again.');
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (res.status === 401 && token) {
    remove(KEY);
    listeners.forEach((l) => l());
  }
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `Something went wrong (HTTP ${res.status}).`, body);
  return body as T;
}

export function useSignedIn(): boolean {
  const [on, setOn] = useState(() => !!getSession());
  useEffect(() => {
    const l = () => setOn(!!getSession());
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return on;
}

/** The signed-in account with balance and totals; refreshes on demand and every `pollMs`. */
export function useMe(pollMs = 0) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    if (!getSession()) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const m = await fetchAuthed<Me>('/v1/me');
        if (!stop) {
          setMe(m);
          setError(null);
        }
      } catch (e: any) {
        if (!stop) setError(e instanceof ApiError ? e : new ApiError(0, String(e?.message ?? e)));
      }
      if (!stop && pollMs) t = setTimeout(run, pollMs);
    };
    void run();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [nonce, pollMs]);
  return { me, error, reload };
}

/** Sign up: name → account + API key (shown once) + session. */
export async function signUp(name: string) {
  const r = await api<{ account: Account; apiKey: string; session: string; welcomeCredit: { amount: string } | null }>('/v1/accounts', { json: { name } });
  setSession(r.session);
  return r;
}

export async function signInWithKey(apiKey: string) {
  const r = await api<{ account: Account; session: string }>('/v1/auth/signin', { json: { apiKey } });
  setSession(r.session);
  return r;
}
