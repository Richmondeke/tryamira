import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ user: null as null | { id: string; email?: string }, role: 'user', ownAssistant: 'mine' }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('@/utils/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: db.user } }) },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'limit', 'order']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: table === 'profiles' ? { role: db.role, vapi_assistant_id: db.ownAssistant } : table === 'workspace_members' ? { workspace_id: 'w1' } : null });
      return q;
    },
  })),
}));

import { GET as listCalls, POST as placeCall } from '@/app/api/v1/calls/route';
import { DELETE as deleteAssistant } from '@/app/api/v1/assistants/[id]/route';
import { POST as broadcast } from '@/app/api/notifications/broadcast/route';
import { POST as vapiTool } from '@/app/api/vapi/tool/route';
import { POST as vapiWebhook } from '@/app/api/vapi/webhook/route';
import { POST as sourceLeads } from '@/app/api/admin/leads/source/route';
import { POST as korapay } from '@/app/api/webhooks/korapay/route';
import { POST as flutterwave } from '@/app/api/webhooks/flutterwave/route';
import { GET as cron } from '@/app/api/cron/keep-active/route';
import { buyPhoneNumber, getVapiCalls, triggerOutboundCall, updateInboundAgent } from '@/app/actions/vapi';
import { executeComposioAction } from '@/app/actions/integrations';

const req = (path: string, headers: Record<string, string> = {}, body: unknown = {}) =>
  new NextRequest(`https://heyamira.com${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const outside = vi.fn();

beforeEach(() => {
  Object.assign(db, { user: null, role: 'user', ownAssistant: 'mine' });
  Object.assign(process.env, {
    VAPI_PRIVATE_API_KEY: 'k', COMPOSIO_API_KEY: 'k', CRON_SECRET: 'cron', KORAPAY_SECRET_KEY: 'kora', FLUTTERWAVE_SECRET_HASH: 'flw',
  });
  outside.mockReset().mockResolvedValue({ ok: true, json: async () => [] });
  global.fetch = outside as unknown as typeof fetch;
});

describe('a stranger on the internet', () => {
  it.each(['aaaaaaaaaaaaaaaaaaaaaaaa', 'amira_live_sec_anything', 'test_anything', 'mock_x', ''])('cannot use API key "%s"', async key => {
    const headers = { authorization: `Bearer ${key}` };
    expect((await listCalls(new NextRequest('https://heyamira.com/api/v1/calls', { headers }))).status).toBe(401);
    expect((await placeCall(req('/api/v1/calls', headers, { assistantId: 'a', customerNumber: '+1' }))).status).toBe(401);
    expect((await deleteAssistant(req('/api/v1/assistants/a', headers), { params: Promise.resolve({ id: 'a' }) })).status).toBe(401);
    expect(outside).not.toHaveBeenCalled();
  });
  it('is refused when the server secret was never set', async () => {
    const saved = process.env.AMIRA_API_SECRET_KEY;
    process.env.AMIRA_API_SECRET_KEY = '';
    expect((await listCalls(new NextRequest('https://heyamira.com/api/v1/calls', { headers: { authorization: 'Bearer ' } }))).status).toBe(401);
    process.env.AMIRA_API_SECRET_KEY = saved;
  });
  it('cannot send email, fake calls, broadcast or scrape leads', async () => {
    expect((await vapiTool(req('/api/vapi/tool'))).status).toBe(401);
    expect((await vapiWebhook(req('/api/vapi/webhook'))).status).toBe(401);
    expect((await broadcast(req('/api/notifications/broadcast', {}, { title: 'x' }))).status).toBe(403);
    expect((await sourceLeads(req('/api/admin/leads/source'))).status).toBe(403);
  });
  it('cannot fake a payment by leaving the signature out', async () => {
    const paid = { event: 'charge.success', data: { reference: 'plan_team_u_1' } };
    expect((await korapay(req('/k', {}, paid))).status).toBe(401);
    expect((await korapay(req('/k', { 'x-korapay-signature': 'bad' }, paid))).status).toBe(401);
    expect((await flutterwave(req('/f', {}, paid))).status).toBe(401);
  });
  it('cannot run the daily briefing with a made-up secret', async () => {
    expect((await cron(new NextRequest('https://heyamira.com/api/cron/keep-active?secret=guess'))).status).toBe(401);
  });
  it('cannot use server actions', async () => {
    expect((await executeComposioAction('GMAIL_FETCH_EMAILS')).success).toBe(false);
    expect(await getVapiCalls('any')).toEqual([]);
    expect((await triggerOutboundCall('a', 'p', '+1', 'x')).success).toBe(false);
    expect((await buyPhoneNumber('+1')).success).toBe(false);
    expect(outside).not.toHaveBeenCalled();
  });
});

describe('a normal customer', () => {
  beforeEach(() => { db.user = { id: 'u1', email: 'guavaearth@evil.com' }; });
  it('does not become admin because of their email address', async () => {
    expect((await sourceLeads(req('/api/admin/leads/source'))).status).toBe(403);
  });
  it("cannot read or change another customer's agent", async () => {
    expect(await getVapiCalls('theirs')).toEqual([]);
    expect((await updateInboundAgent('theirs', 'v', 'p', 'f', 'en')).success).toBe(false);
    expect(outside).not.toHaveBeenCalled();
  });
  it('can still use their own agent', async () => {
    outside.mockResolvedValue({ ok: true, json: async () => [{ id: 'c1', assistantId: 'mine' }] });
    expect(await getVapiCalls('mine')).toHaveLength(1);
  });
});

it('accepts a Korapay webhook signed over its data object', async () => {
  const body = { event: 'charge.failed', data: { reference: 'r1', amount: 5 } };
  const signature = crypto.createHmac('sha256', 'kora').update(JSON.stringify(body.data)).digest('hex');
  expect((await korapay(req('/k', { 'x-korapay-signature': signature }, body))).status).toBe(200);
});
