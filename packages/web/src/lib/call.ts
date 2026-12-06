/** One protected call from the dashboard, using the signed-in session (the same endpoint an API key uses). */
import { GATEWAY } from './api';
import { getSession } from './session';

export type Simulate = 'outage' | 'bad-data' | 'late' | 'error';

export interface CallResult {
  status: number;
  outcome: 'paid' | 'refunded' | 'pending' | 'not-charged';
  charged: string;
  callId: string | null;
  receipt: string | null;
  message: string;
  body: unknown;
}

export async function callProtected(serviceId: string, query: string, simulate?: Simulate): Promise<CallResult> {
  const token = getSession();
  const res = await fetch(`${GATEWAY}/v1/protected/${encodeURIComponent(serviceId)}${query ? `?${query.replace(/^\?/, '')}` : ''}`, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(simulate ? { 'x-pennyhound-simulate': simulate } : {}) },
  }).catch(() => null);
  if (!res) return { status: 0, outcome: 'not-charged', charged: '0', callId: null, receipt: null, message: 'Cannot reach PennyHound right now.', body: null };
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  const outcome = (res.headers.get('x-pennyhound-outcome') as CallResult['outcome']) ?? (res.ok ? 'paid' : 'not-charged');
  const callId = res.headers.get('x-pennyhound-call-id');
  const message =
    outcome === 'paid'
      ? 'Delivered as promised. You paid for good data.'
      : body && typeof body === 'object' && 'error' in body
        ? String(body.error)
        : `HTTP ${res.status}`;
  return {
    status: res.status,
    outcome,
    charged: res.headers.get('x-pennyhound-charged') ?? '0',
    callId,
    receipt: callId ? `#/receipt/${callId}` : null,
    message,
    body,
  };
}
