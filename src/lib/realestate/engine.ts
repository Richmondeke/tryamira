import type { SupabaseClient } from '@supabase/supabase-js';
import { analyse, compose, listingLine } from './ai';
import { formatPrice, hasInventedAmount, matchListings, mergeQualification, nextQuestion, scoreLead } from './qualify';
import { formatSlot, openSlots } from './slots';
import { sendText, type Channel } from './whatsapp';
import { DEFAULT_SETTINGS, type AgencySettings, type ChatTurn, type Listing, type Qualification } from './types';

const MAX_AI_REPLIES_PER_DAY = 40;

function must<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

export interface Inbound {
  waId: string;
  name?: string;
  externalId: string;
  text: string;
}

/** Saves an incoming message once. WhatsApp can deliver the same message several times. */
export async function saveInbound(db: SupabaseClient, channel: Channel, m: Inbound) {
  const lead = must(await db.from('leads').upsert({
    workspace_id: channel.workspace_id, wa_id: m.waId, phone: `+${m.waId}`,
    name: m.name?.trim().slice(0, 80) || `+${m.waId}`,
    source: channel.kind === 'simulator' ? 'Test chat' : 'WhatsApp',
  }, { onConflict: 'workspace_id,wa_id', ignoreDuplicates: true }).select('id').maybeSingle())
    ?? must(await db.from('leads').select('id').eq('workspace_id', channel.workspace_id).eq('wa_id', m.waId).single());

  const conv = must(await db.from('conversations').upsert({
    workspace_id: channel.workspace_id, channel_id: channel.id, lead_id: lead!.id, channel: 'WhatsApp', status: 'AI Active',
  }, { onConflict: 'channel_id,lead_id', ignoreDuplicates: true }).select('id,status').maybeSingle())
    ?? must(await db.from('conversations').select('id,status').eq('channel_id', channel.id).eq('lead_id', lead!.id).single());

  const saved = must(await db.from('messages').upsert({
    conversation_id: conv!.id, sender_type: 'lead', content: m.text.slice(0, 4096), external_id: m.externalId,
  }, { onConflict: 'external_id', ignoreDuplicates: true }).select('id').maybeSingle());
  if (!saved) return null;

  const now = new Date().toISOString();
  must(await db.from('conversations').update({
    last_message: m.text.slice(0, 200), last_message_at: now, last_inbound_at: now, unread: true,
    ...(conv!.status === 'Resolved' ? { status: 'AI Active', handover_reason: null } : {}),
  }).eq('id', conv!.id).select('id'));
  return { conversationId: conv!.id as string, messageId: saved.id as string };
}

export async function loadSettings(db: SupabaseClient, workspaceId: string): Promise<AgencySettings> {
  const row = must(await db.from('agency_settings').select('*').eq('workspace_id', workspaceId).maybeSingle());
  return { ...DEFAULT_SETTINGS, workspace_id: workspaceId, ...(row ?? {}) };
}

/** Sends a message and records it, including when WhatsApp refuses it. */
export async function deliver(db: SupabaseClient, channel: Channel, conversationId: string, to: string, text: string,
  sender: 'ai' | 'user', senderId?: string): Promise<{ ok: boolean; error?: string }> {
  let externalId: string | null = null;
  let error: string | undefined;
  try {
    externalId = await sendText(db, channel, to, text);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  must(await db.from('messages').insert({
    conversation_id: conversationId, sender_type: sender, sender_id: senderId ?? null, content: text,
    external_id: externalId, delivery_status: error ? 'failed' : 'sent', error: error ?? null,
  }).select('id'));
  must(await db.from('conversations').update({
    last_message: text.slice(0, 200), last_message_at: new Date().toISOString(),
  }).eq('id', conversationId).select('id'));
  return { ok: !error, error };
}

async function notify(db: SupabaseClient, s: AgencySettings, leadName: string, phone: string, title: string, body: string, conversationId: string) {
  await db.from('notifications').insert({
    workspace_id: s.workspace_id, type: 'lead_captured', title, body, metadata: { conversation_id: conversationId, url: '/dashboard/chat/inbox' }, read: false,
  });
  if (!s.notify_email || !process.env.RESEND_API_KEY) return;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'Amira <notifications@heyamira.com>', to: [s.notify_email], subject: title,
        text: `${body}\n\nLead: ${leadName} (${phone})\nOpen the chat: ${process.env.NEXT_PUBLIC_APP_URL || 'https://heyamira.com'}/dashboard/chat/inbox`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error('[realestate] notification email failed', res.status);
  } catch (e) {
    console.error('[realestate] notification email failed', e);
  }
}

export type Outcome = 'replied' | 'booked' | 'handover' | 'opted_out' | 'skipped' | 'superseded' | 'failed';

/** Reads the chat, updates the lead, books if asked, and replies. */
export async function respond(db: SupabaseClient, channel: Channel, conversationId: string, messageId: string, now = new Date()): Promise<Outcome> {
  const conv = must(await db.from('conversations').select('id,status,lead_id,workspace_id').eq('id', conversationId).single())!;
  if (conv.status !== 'AI Active') return 'skipped';
  const s = await loadSettings(db, conv.workspace_id);
  if (!s.ai_enabled) return 'skipped';
  const lead = must(await db.from('leads').select('*').eq('id', conv.lead_id).single())!;
  if (lead.opted_out) {
    must(await db.from('conversations').update({ status: 'Manual', handover_reason: 'Opted out earlier, then wrote again' }).eq('id', conversationId).select('id'));
    return 'skipped';
  }

  const recent = (must(await db.from('messages').select('id,sender_type,content,created_at').eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).limit(30)) ?? []).reverse();
  const isLatest = async () => {
    const top = must(await db.from('messages').select('id').eq('conversation_id', conversationId).eq('sender_type', 'lead')
      .order('created_at', { ascending: false }).limit(1));
    return top?.[0]?.id === messageId;
  };
  // Someone typing three quick messages should get one answer, to the last of them.
  if (!(await isLatest())) return 'superseded';

  const turns: ChatTurn[] = recent.map(m => ({ role: m.sender_type === 'lead' ? 'lead' : m.sender_type === 'ai' ? 'ai' : 'human', text: m.content }));
  const latest = [...turns].reverse().find(t => t.role === 'lead')?.text ?? '';
  const phone = lead.phone ?? '';

  const toHuman = async (reason: string, message: string | null): Promise<Outcome> => {
    // Only one worker may hand over, and never after an agent has taken the chat.
    const moved = must(await db.from('conversations').update({ status: 'Manual', handover_reason: reason })
      .eq('id', conversationId).eq('status', 'AI Active').select('id'));
    if (!moved?.length) return 'skipped';
    if (message) await deliver(db, channel, conversationId, lead.wa_id, message, 'ai');
    await notify(db, s, lead.name, phone, reason.startsWith('Agency prospect') ? `Agency prospect: ${lead.name}` : `${lead.name} needs an agent`, reason, conversationId);
    return 'handover';
  };

  if (/^\s*(stop|unsubscribe|opt[ -]?out)\W*$/i.test(latest)) {
    must(await db.from('leads').update({ opted_out: true }).eq('id', lead.id).select('id'));
    must(await db.from('conversations').update({ status: 'Resolved', handover_reason: 'Lead opted out' }).eq('id', conversationId).select('id'));
    await deliver(db, channel, conversationId, lead.wa_id, "Okay, we won't message you again.", 'ai');
    return 'opted_out';
  }

  const since = now.getTime() - 86_400_000;
  if (recent.length >= 30) {
    const { count } = await db.from('messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversationId)
      .eq('sender_type', 'ai').gte('created_at', new Date(since).toISOString());
    if ((count ?? 0) >= MAX_AI_REPLIES_PER_DAY) return toHuman('Long chat: daily AI limit reached', 'An agent will take it from here and reply shortly.');
  }

  try {
    const listings = (must(await db.from('listings').select('*').eq('workspace_id', s.workspace_id).eq('status', 'available').limit(1000)) ?? []) as Listing[];
    const upcoming = must(await db.from('viewings').select('starts_at,lead_id').eq('workspace_id', s.workspace_id).eq('status', 'booked')
      .gte('starts_at', now.toISOString())) ?? [];
    // Demo viewings are pretend, so they never fill a slot.
    const slots = openSlots(s, s.demo_mode ? [] : upcoming.map(v => v.starts_at), now);
    const known = (lead.qualification ?? {}) as Qualification;
    const shownBefore = (known.shown_listing_ids ?? []).map(id => listings.find(l => l.id === id)).filter((l): l is Listing => !!l);

    const a = await analyse(turns, known, shownBefore, slots, s, now);
    const q = mergeQualification(known, a.facts);
    const matches = matchListings(q, listings);

    let booked: { title: string; when: string } | null = null;
    const owner = a.intent === 'agency_owner';
    let slotGone = false;
    const listing = shownBefore.find(l => l.id === a.listing_id)
      ?? (a.intent === 'book_viewing' && shownBefore.length === 1 ? shownBefore[0] : undefined);
    if (!(await isLatest())) return 'superseded';
    if (a.intent === 'book_viewing' && listing && a.slot) {
      const id = must(await db.rpc('book_viewing', {
        p_workspace: s.workspace_id, p_lead: lead.id, p_listing: listing.id, p_starts: a.slot, p_capacity: s.demo_mode ? 100_000 : s.viewings_per_slot,
      }));
      if (id) booked = { title: listing.title, when: formatSlot(a.slot, s.timezone) };
      else slotGone = true;
    }

    const showing = a.intent === 'book_viewing' ? (listing ? [listing] : shownBefore.length ? shownBefore : matches) : matches;
    q.shown_listing_ids = [...new Set([...showing.map(l => l.id), ...(q.shown_listing_ids ?? [])])].slice(0, 10);
    const hasViewing = !!booked || upcoming.some(v => v.lead_id === lead.id);
    if (owner && a.company) q.company = a.company;
    const { score, temperature } = scoreLead(q, hasViewing);
    const autoName = lead.name === `+${lead.wa_id}`;
    must(await db.from('leads').update({
      qualification: q, score, temperature, ...(a.name && autoName ? { name: a.name } : {}),
      ...(booked ? { status: 'Viewing booked' } : {}),
      ...(owner ? { status: 'Agency prospect', score: 100, temperature: 'hot' } : {}),
    }).eq('id', lead.id).select('id'));
    const leadName = a.name && autoName ? a.name : lead.name;

    if (owner) {
      const who = s.demo_contact ? `${s.demo_contact} from the Amira team` : 'someone from the Amira team';
      return toHuman(`Agency prospect${a.company ? ` (${a.company})` : ''}: wants Amira for their own leads`,
        `Glad you tried it. What you just saw is how I'd answer your own leads, using your listings. I'm passing you to ${who}, who will reply here.\n\nWhile you wait: roughly how many WhatsApp enquiries do you get a month?`);
    }
    if (a.intent === 'human') {
      return toHuman('Asked for a person, a call, or something only an agent can answer', `Thanks${autoName ? '' : ` ${lead.name.split(' ')[0]}`}. I'm passing you to an agent at ${s.agency_name} now. They'll reply here.`);
    }

    // A booking is confirmed from the database, word for word, never by the AI.
    let reply: string;
    const firstReply = !turns.some(t => t.role === 'ai');
    if (booked) {
      reply = s.demo_mode
        ? `Your viewing is booked: ${booked.title}, ${booked.when}.\n\n(This is a demo with sample listings, so nobody will be there. Run a property agency? Tell me and I'll connect you with our team.)`
        : `Your viewing is booked: ${booked.title}, ${booked.when}. An agent from ${s.agency_name} will meet you there. If you need to change the time, just tell me here.`;
    } else {
      const ask = nextQuestion(q);
      const sample = slots.filter((_, i) => i % 3 === 0).slice(0, 4).map(x => formatSlot(x, s.timezone));
      const brief = [
        `Known about the lead: ${JSON.stringify({ ...q, shown_listing_ids: undefined })}`,
        showing.length ? `Matching properties:\n${showing.map(listingLine).join('\n')}` : 'Matching properties: none yet.',
        !showing.length && q.purpose && q.areas?.length ? 'We have nothing that fits. Say so honestly and ask if another area or budget could work.' : '',
        slotGone ? 'The time they chose was just taken. Apologise and offer another.' : '',
        a.intent === 'book_viewing' && showing.length
          ? `They want a viewing. ${showing.length > 1 && !listing ? 'Ask which property.' : 'Ask which day and time suits.'} Some open times: ${sample.join('; ') || 'none this week, an agent will arrange it'}`
          : ask ? `Next, ask ${ask}.` : showing.length ? `Offer a viewing. Some open times: ${sample.join('; ')}` : '',
        a.intent === 'not_property' ? 'This is not about property. Politely say what you can help with.' : '',
      ].filter(Boolean).join('\n');
      reply = await compose(turns, brief, s, firstReply);
      const allowed = [brief, ...turns.filter(t => t.role !== 'ai').map(t => t.text), String(q.budget_max ?? '')].join('\n');
      if (!reply || hasInventedAmount(reply, allowed)) {
        reply = [
          firstReply ? `Hi, I'm ${s.agent_name}, the AI assistant for ${s.agency_name}.` : 'Thanks.',
          ...(showing.length ? ['Here is what matches:', ...showing.map(l => `• ${l.title}, ${l.area}: ${formatPrice(l.price, l.currency)}${l.url ? ` ${l.url}` : ''}`), 'Would you like to view one?'] : ['Could you tell me the area, budget and number of bedrooms you want?']),
        ].join('\n');
      }
    }

    // While the AI was thinking, the lead may have written again or an agent may have stepped in.
    const still = must(await db.from('conversations').select('status').eq('id', conversationId).single());
    if (still?.status !== 'AI Active') return 'skipped';
    if (!booked && !(await isLatest())) return 'superseded';

    const sent = await deliver(db, channel, conversationId, lead.wa_id, reply, 'ai');
    if (!sent.ok) {
      await toHuman(`WhatsApp did not accept the reply: ${sent.error}`, null);
      return 'failed';
    }
    if (booked && s.demo_mode) return 'booked';
    if (booked) await notify(db, s, leadName, phone, `Viewing booked: ${leadName}`, `${booked.title}, ${booked.when}`, conversationId);
    else if (!s.demo_mode && temperature === 'hot' && lead.temperature !== 'hot') await notify(db, s, leadName, phone, `Hot lead: ${leadName}`, `Score ${score}. ${JSON.stringify({ ...q, shown_listing_ids: undefined })}`, conversationId);
    return booked ? 'booked' : 'replied';
  } catch (e) {
    console.error('[realestate] reply failed', e);
    await toHuman('The AI could not reply', 'Thanks for your message. An agent will reply here shortly.');
    return 'failed';
  }
}
