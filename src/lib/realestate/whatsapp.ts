import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from './crypto';

export const graphBase = () => process.env.WHATSAPP_GRAPH_BASE || 'https://graph.facebook.com/v25.0';

export interface Channel {
  id: string;
  workspace_id: string;
  kind: 'whatsapp' | 'simulator';
  phone_number_id: string;
}

async function graph(path: string, token: string, init: RequestInit = {}) {
  const res = await fetch(`${graphBase()}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `WhatsApp error ${res.status}`);
  return data;
}

async function tokenFor(db: SupabaseClient, channelId: string): Promise<string> {
  const { data } = await db.from('whatsapp_channel_secrets').select('token_encrypted').eq('channel_id', channelId).maybeSingle();
  if (!data) throw new Error('WhatsApp is not connected.');
  return decrypt(data.token_encrypted);
}

/** Sends a text and returns WhatsApp's message id. Simulator chats go nowhere. */
export async function sendText(db: SupabaseClient, channel: Channel, to: string, text: string): Promise<string | null> {
  if (channel.kind === 'simulator') return null;
  const token = await tokenFor(db, channel.id);
  const data = await graph(`${channel.phone_number_id}/messages`, token, {
    method: 'POST',
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text.slice(0, 4096), preview_url: true } }),
  });
  return data?.messages?.[0]?.id ?? null;
}

export async function downloadMedia(db: SupabaseClient, channel: Channel, mediaId: string): Promise<{ mime: string; base64: string }> {
  const token = await tokenFor(db, channel.id);
  const meta = await graph(encodeURIComponent(mediaId), token);
  if (Number(meta.file_size) > 10_000_000) throw new Error('Voice note is too large.');
  const res = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Could not download the voice note (${res.status}).`);
  return { mime: String(meta.mime_type || 'audio/ogg').split(';')[0], base64: Buffer.from(await res.arrayBuffer()).toString('base64') };
}

/** Confirms the token really controls this number, then subscribes it to our webhook. */
export async function verifyAndSubscribe(phoneNumberId: string, wabaId: string, token: string) {
  const numbers = await graph(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`, token);
  const found = (numbers.data ?? []).find((n: { id: string }) => n.id === phoneNumberId);
  if (!found) throw new Error('That phone number ID is not in this WhatsApp Business account.');
  await graph(`${wabaId}/subscribed_apps`, token, { method: 'POST' });
  return { display_number: found.display_phone_number as string, verified_name: found.verified_name as string };
}
