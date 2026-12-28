'use server';

import { createClient } from '@/utils/supabase/server';
import { adminClient } from '@/lib/realestate/admin';
import { encrypt } from '@/lib/realestate/crypto';
import { deliver, loadSettings, respond, saveInbound, type Outcome } from '@/lib/realestate/engine';
import { verifyAndSubscribe, type Channel } from '@/lib/realestate/whatsapp';
import { SAMPLE_LISTINGS } from '@/lib/realestate/samples';
import type { AgencySettings, Purpose } from '@/lib/realestate/types';

type Result<T = undefined> = { success: true; data: T } | { success: false; error: string };
const fail = (e: unknown): { success: false; error: string } => ({ success: false, error: e instanceof Error ? e.message : String(e) });

async function session() {
  const db = await createClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) throw new Error('Please log in again.');
  const { data, error } = await db.from('workspace_members').select('workspace_id').eq('user_id', user.id)
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Your account has no workspace yet.');
  return { db, userId: user.id, workspaceId: data.workspace_id as string };
}

// ── Inbox ───────────────────────────────────────────────────────────────────
export async function getInbox() {
  try {
    const { db, workspaceId } = await session();
    const { data: conversations, error } = await db.from('conversations')
      .select('id,status,channel,lead_id,last_message,last_message_at,last_inbound_at,handover_reason,unread')
      .eq('workspace_id', workspaceId).order('last_message_at', { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    const ids = [...new Set((conversations ?? []).map(c => c.lead_id).filter(Boolean))];
    const { data: leads } = ids.length
      ? await db.from('leads').select('id,name,phone,source,qualification,score,temperature').in('id', ids)
      : { data: [] };
    const byId = new Map((leads ?? []).map(l => [l.id, l]));
    return { success: true as const, data: (conversations ?? []).map(c => ({ ...c, lead: byId.get(c.lead_id) ?? null })) };
  } catch (e) { return fail(e); }
}

export async function getMessages(conversationId: string) {
  try {
    const { db, workspaceId } = await session();
    const { data: own } = await db.from('conversations').select('id').eq('id', conversationId).eq('workspace_id', workspaceId).maybeSingle();
    if (!own) throw new Error('Conversation not found.');
    const { data, error } = await db.from('messages').select('id,sender_type,content,created_at,delivery_status,error')
      .eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    await db.from('conversations').update({ unread: false }).eq('id', conversationId).eq('unread', true);
    return { success: true as const, data: (data ?? []).reverse() };
  } catch (e) { return fail(e); }
}

export async function setConversationStatus(conversationId: string, status: 'AI Active' | 'Manual' | 'Resolved'): Promise<Result> {
  try {
    if (!['AI Active', 'Manual', 'Resolved'].includes(status)) throw new Error('Unknown status.');
    const { db, workspaceId } = await session();
    const { data, error } = await db.from('conversations')
      .update({ status, handover_reason: null }).eq('id', conversationId).eq('workspace_id', workspaceId).select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error('Conversation not found.');
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

export async function sendReply(conversationId: string, text: string): Promise<Result> {
  try {
    const body = text.trim();
    if (!body) throw new Error('Write a message first.');
    const { db, userId, workspaceId } = await session();
    const { data: conv } = await db.from('conversations').select('id,status,lead_id,channel_id,last_inbound_at')
      .eq('id', conversationId).eq('workspace_id', workspaceId).maybeSingle();
    if (!conv) throw new Error('Conversation not found.');
    if (conv.status === 'AI Active') throw new Error('Take over the chat before replying.');
    if (!conv.channel_id) throw new Error('This chat is not connected to WhatsApp.');
    const { data: channel } = await db.from('whatsapp_channels').select('id,workspace_id,kind,phone_number_id').eq('id', conv.channel_id).maybeSingle();
    const { data: lead } = await db.from('leads').select('wa_id,opted_out').eq('id', conv.lead_id).maybeSingle();
    if (!channel || !lead?.wa_id) throw new Error('This chat is not connected to WhatsApp.');
    if (lead.opted_out) throw new Error('This lead asked not to be messaged.');
    if (channel.kind === 'whatsapp' && Date.now() - +new Date(conv.last_inbound_at ?? 0) > 24 * 3600_000) {
      throw new Error('WhatsApp only allows free replies within 24 hours of the lead’s last message. Call them, or wait for them to write.');
    }
    const sent = await deliver(adminClient(), channel as Channel, conv.id, lead.wa_id, body.slice(0, 4096), 'user', userId);
    if (!sent.ok) throw new Error(`WhatsApp did not accept it: ${sent.error}`);
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

// ── Listings ────────────────────────────────────────────────────────────────
export interface ListingInput {
  title: string; purpose: string; property_type?: string; area: string; price: number | string; currency?: string;
  bedrooms?: number | string; description?: string; url?: string;
}

function cleanListing(l: ListingInput, workspaceId: string) {
  const price = Number(String(l.price ?? '').replace(/[^\d.]/g, ''));
  const purpose = ({ sale: 'sale', buy: 'sale', 'for sale': 'sale', rent: 'rent', 'for rent': 'rent', shortlet: 'shortlet', 'short let': 'shortlet' } as Record<string, Purpose>)[String(l.purpose ?? '').trim().toLowerCase()];
  if (!l.title?.trim()) throw new Error('Title is missing.');
  if (!l.area?.trim()) throw new Error(`Area is missing for "${l.title}".`);
  if (!purpose) throw new Error(`"${l.title}" needs to be sale, rent or shortlet.`);
  if (!(price > 0)) throw new Error(`Price is missing for "${l.title}".`);
  const currency = (l.currency || 'NGN').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`Currency should be 3 letters, like NGN, for "${l.title}".`);
  const url = l.url?.trim();
  if (url && !/^https?:\/\//i.test(url)) throw new Error(`The link for "${l.title}" should start with https://`);
  const beds = String(l.bedrooms ?? '').trim();
  if (beds && !/^\d{1,2}$/.test(beds)) throw new Error(`Bedrooms should be a number for "${l.title}".`);
  return {
    workspace_id: workspaceId, title: l.title.trim().slice(0, 160), purpose, property_type: l.property_type?.trim() || null,
    area: l.area.trim().slice(0, 120), price, currency, bedrooms: beds ? Number(beds) : null,
    description: l.description?.trim().slice(0, 2000) || null, url: url || null,
  };
}

export async function getListings() {
  try {
    const { db, workspaceId } = await session();
    const { data, error } = await db.from('listings').select('*').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(1000);
    if (error) throw new Error(error.message);
    return { success: true as const, data: data ?? [] };
  } catch (e) { return fail(e); }
}

/** Saves all rows or none, so a bad line in an import never leaves half a list. */
export async function addListings(rows: ListingInput[]): Promise<Result<number>> {
  try {
    if (!rows.length) throw new Error('No listings found.');
    if (rows.length > 500) throw new Error('Import up to 500 listings at a time.');
    const { db, workspaceId } = await session();
    const { error } = await db.from('listings').insert(rows.map(r => cleanListing(r, workspaceId)));
    if (error) throw new Error(error.message);
    return { success: true, data: rows.length };
  } catch (e) { return fail(e); }
}

/** Only for a demo number, so made-up homes can never reach a real buyer. */
export async function addSampleListings(): Promise<Result<number>> {
  try {
    const { db, workspaceId } = await session();
    if (!(await loadSettings(db, workspaceId)).demo_mode) throw new Error('Turn on demo mode first. Sample listings are not real homes.');
    const { data: have } = await db.from('listings').select('title').eq('workspace_id', workspaceId);
    const missing = SAMPLE_LISTINGS.filter(l => !have?.some(h => h.title === l.title));
    if (!missing.length) throw new Error('The sample listings are already here.');
    return addListings(missing);
  } catch (e) { return fail(e); }
}

export async function setListingStatus(id: string, status: 'available' | 'unavailable'): Promise<Result> {
  try {
    const { db, workspaceId } = await session();
    const { error } = await db.from('listings').update({ status }).eq('id', id).eq('workspace_id', workspaceId);
    if (error) throw new Error(error.message);
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

// ── Viewings ────────────────────────────────────────────────────────────────
export async function getViewings() {
  try {
    const { db, workspaceId } = await session();
    const [v, s] = await Promise.all([
      db.from('viewings').select('*').eq('workspace_id', workspaceId).order('starts_at', { ascending: false }).limit(200),
      loadSettings(db, workspaceId),
    ]);
    if (v.error) throw new Error(v.error.message);
    const rows = v.data ?? [];
    const [leads, listings] = rows.length ? await Promise.all([
      db.from('leads').select('id,name,phone,source').in('id', [...new Set(rows.map(r => r.lead_id))]),
      db.from('listings').select('id,title,area').in('id', [...new Set(rows.map(r => r.listing_id))]),
    ]) : [{ data: [] }, { data: [] }];
    return {
      success: true as const, timezone: s.timezone,
      data: rows.map(r => ({ ...r, lead: leads.data?.find(l => l.id === r.lead_id) ?? null, listing: listings.data?.find(l => l.id === r.listing_id) ?? null })),
    };
  } catch (e) { return fail(e); }
}

export async function setViewingStatus(id: string, status: 'done' | 'cancelled'): Promise<Result> {
  try {
    const { db, workspaceId } = await session();
    const { error } = await db.from('viewings').update({ status }).eq('id', id).eq('workspace_id', workspaceId);
    if (error) throw new Error(error.message);
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

// ── Setup ───────────────────────────────────────────────────────────────────
export async function getSetup() {
  try {
    const { db, workspaceId } = await session();
    const [settings, ch] = await Promise.all([
      loadSettings(db, workspaceId),
      db.from('whatsapp_channels').select('id,display_number,verified_name').eq('workspace_id', workspaceId).eq('kind', 'whatsapp').limit(1).maybeSingle(),
    ]);
    return { success: true as const, data: { settings, channel: ch.data ?? null, webhookUrl: `${process.env.NEXT_PUBLIC_APP_URL || 'https://heyamira.com'}/api/webhooks/whatsapp` } };
  } catch (e) { return fail(e); }
}

export async function saveSettings(s: Omit<AgencySettings, 'workspace_id'>): Promise<Result> {
  try {
    const { db, workspaceId } = await session();
    if (!s.agency_name.trim()) throw new Error('Add your agency name.');
    if (!(s.viewing_end > s.viewing_start)) throw new Error('Viewings must end after they start.');
    if (!s.viewing_days.length) throw new Error('Pick at least one viewing day.');
    if (s.notify_email && !/^\S+@\S+\.\S+$/.test(s.notify_email)) throw new Error('Check the alert email address.');
    try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { throw new Error('Unknown time zone.'); }
    if (!s.demo_mode) {
      // Leaving demo mode: take the samples off the market so no real buyer is offered one.
      const off = await db.from('listings').update({ status: 'unavailable' }).eq('workspace_id', workspaceId).like('title', 'Sample: %');
      if (off.error) throw new Error(off.error.message);
    }
    const { error } = await db.from('agency_settings').upsert({
      workspace_id: workspaceId, agency_name: s.agency_name.trim().slice(0, 80), agent_name: s.agent_name.trim().slice(0, 40) || 'Amira',
      timezone: s.timezone, currency: s.currency.trim().toUpperCase().slice(0, 3) || 'NGN', viewing_days: s.viewing_days,
      viewing_start: s.viewing_start, viewing_end: s.viewing_end, viewings_per_slot: s.viewings_per_slot,
      notify_email: s.notify_email || null, extra_instructions: s.extra_instructions?.slice(0, 2000) || null,
      ai_enabled: s.ai_enabled, demo_mode: s.demo_mode, demo_contact: s.demo_contact?.trim().slice(0, 60) || null, updated_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

export async function connectWhatsApp(phoneNumberId: string, wabaId: string, token: string): Promise<Result<string>> {
  try {
    const { workspaceId } = await session();
    const [phone, waba, tok] = [phoneNumberId.trim(), wabaId.trim(), token.trim()];
    if (!/^\d{5,25}$/.test(phone) || !/^\d{5,25}$/.test(waba)) throw new Error('Both IDs should be numbers only.');
    if (!tok) throw new Error('Paste the access token.');
    const secret = encrypt(tok);
    const info = await verifyAndSubscribe(phone, waba, tok);
    const admin = adminClient();
    const { data: taken } = await admin.from('whatsapp_channels').select('id,workspace_id').eq('phone_number_id', phone).maybeSingle();
    if (taken && taken.workspace_id !== workspaceId) throw new Error('This number is already connected to another Amira account.');
    const { data: ch, error } = await admin.from('whatsapp_channels').upsert({
      workspace_id: workspaceId, kind: 'whatsapp', phone_number_id: phone, waba_id: waba, ...info,
    }, { onConflict: 'phone_number_id' }).select('id').single();
    if (error) throw new Error(error.message);
    const saved = await admin.from('whatsapp_channel_secrets').upsert({ channel_id: ch.id, token_encrypted: secret });
    if (saved.error) throw new Error(saved.error.message);
    return { success: true, data: info.display_number };
  } catch (e) { return fail(e); }
}

export async function disconnectWhatsApp(): Promise<Result> {
  try {
    const { workspaceId } = await session();
    const { error } = await adminClient().from('whatsapp_channels').delete().eq('workspace_id', workspaceId).eq('kind', 'whatsapp');
    if (error) throw new Error(error.message);
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}

// ── Test chat: the real engine, without WhatsApp ────────────────────────────
export async function testChat(text: string): Promise<Result<{ conversationId: string; outcome: Outcome }>> {
  try {
    const body = text.trim();
    if (!body) throw new Error('Write a message first.');
    const { workspaceId } = await session();
    const admin = adminClient();
    const { data: channel, error } = await admin.from('whatsapp_channels').upsert({
      workspace_id: workspaceId, kind: 'simulator', phone_number_id: `sim-${workspaceId}`,
    }, { onConflict: 'phone_number_id' }).select('id,workspace_id,kind,phone_number_id').single();
    if (error) throw new Error(error.message);
    const saved = await saveInbound(admin, channel as Channel, { waId: '2340000000000', externalId: `sim-${crypto.randomUUID()}`, text: body.slice(0, 1000) });
    if (!saved) throw new Error('Could not save the message.');
    const outcome = await respond(admin, channel as Channel, saved.conversationId, saved.messageId);
    return { success: true, data: { conversationId: saved.conversationId, outcome } };
  } catch (e) { return fail(e); }
}

export async function resetTestChat(): Promise<Result> {
  try {
    const { workspaceId } = await session();
    const admin = adminClient();
    const { data: ch } = await admin.from('whatsapp_channels').select('id').eq('workspace_id', workspaceId).eq('kind', 'simulator').maybeSingle();
    if (ch) {
      await admin.from('conversations').delete().eq('channel_id', ch.id).eq('workspace_id', workspaceId);
      await admin.from('leads').delete().eq('workspace_id', workspaceId).eq('source', 'Test chat').eq('wa_id', '2340000000000');
    }
    return { success: true, data: undefined };
  } catch (e) { return fail(e); }
}
