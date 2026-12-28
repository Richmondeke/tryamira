import { after, NextRequest, NextResponse } from 'next/server';
import { adminClient } from '@/lib/realestate/admin';
import { transcribe } from '@/lib/realestate/ai';
import { validMetaSignature } from '@/lib/realestate/crypto';
import { respond, saveInbound } from '@/lib/realestate/engine';
import { downloadMedia, type Channel } from '@/lib/realestate/whatsapp';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Meta calls this once, when the webhook address is saved. */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && p.get('hub.mode') === 'subscribe' && p.get('hub.verify_token') === token) {
    return new NextResponse(p.get('hub.challenge') ?? '', { headers: { 'Content-Type': 'text/plain' } });
  }
  return new NextResponse('Forbidden', { status: 403 });
}

interface WaMessage {
  id: string; from: string; type: string;
  text?: { body: string }; button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  image?: { caption?: string }; video?: { caption?: string }; document?: { caption?: string };
  audio?: { id: string }; location?: { name?: string; address?: string };
}

function readText(m: WaMessage): string {
  const caption = m.image?.caption ?? m.video?.caption ?? m.document?.caption;
  switch (m.type) {
    case 'text': return m.text?.body ?? '';
    case 'button': return m.button?.text ?? '';
    case 'interactive': return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '';
    case 'location': return `[Location: ${[m.location?.name, m.location?.address].filter(Boolean).join(', ') || 'shared a pin'}]`;
    case 'audio': return '[Voice note]';
    default: return `[Sent a ${m.type}, which the assistant cannot open]${caption ? ` ${caption}` : ''}`;
  }
}

const RANK: Record<string, string[]> = { delivered: ['sent'], read: ['sent', 'delivered'], failed: ['sent'] };

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!validMetaSignature(raw, req.headers.get('x-hub-signature-256'), process.env.META_APP_SECRET)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  const body = JSON.parse(raw);
  const db = adminClient();
  const work: { channel: Channel; conversationId: string; messageId: string; audioId?: string }[] = [];

  try {
    for (const entry of body.entry ?? []) for (const change of entry.changes ?? []) {
      if (change.field !== 'messages') continue;
      const v = change.value ?? {};
      const { data: channel, error } = await db.from('whatsapp_channels').select('id,workspace_id,kind,phone_number_id')
        .eq('phone_number_id', String(v.metadata?.phone_number_id ?? '')).eq('kind', 'whatsapp').maybeSingle();
      if (error) throw new Error(error.message);
      if (!channel) continue;

      for (const st of v.statuses ?? []) {
        if (!RANK[st.status]) continue;
        await db.from('messages').update({ delivery_status: st.status, error: st.errors?.[0]?.title ?? null })
          .eq('external_id', st.id).in('delivery_status', RANK[st.status]);
      }
      for (const m of (v.messages ?? []) as WaMessage[]) {
        if (['reaction', 'system', 'unsupported'].includes(m.type)) continue;
        const text = readText(m).trim();
        if (!text) continue;
        const contact = (v.contacts ?? []).find((c: { wa_id: string }) => c.wa_id === m.from);
        const saved = await saveInbound(db, channel as Channel, { waId: m.from, name: contact?.profile?.name, externalId: m.id, text });
        if (saved) work.push({ channel: channel as Channel, ...saved, audioId: m.type === 'audio' ? m.audio?.id : undefined });
      }
    }
  } catch (e) {
    // A 500 makes Meta deliver again. Saved messages are skipped the second time.
    console.error('[whatsapp] could not save message', e);
    return NextResponse.json({ error: 'Try again' }, { status: 500 });
  }

  if (work.length) after(async () => {
    await Promise.all(work.map(async w => {
      try {
        if (w.audioId) {
          try {
            const media = await downloadMedia(db, w.channel, w.audioId);
            const words = await transcribe(media.mime, media.base64);
            await db.from('messages').update({ content: `[Voice note] ${words}`.slice(0, 4096) }).eq('id', w.messageId);
          } catch (e) {
            console.error('[whatsapp] voice note failed', e);
            await db.from('messages').update({ content: '[Voice note that could not be transcribed. Ask them to type it.]' }).eq('id', w.messageId);
          }
        } else {
          await new Promise(r => setTimeout(r, Number(process.env.WHATSAPP_DEBOUNCE_MS ?? 2500)));
        }
        await respond(db, w.channel, w.conversationId, w.messageId);
      } catch (e) {
        console.error('[whatsapp] processing failed', e);
      }
    }));
  });
  return NextResponse.json({ ok: true });
}
