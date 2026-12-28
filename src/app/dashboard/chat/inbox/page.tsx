'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/utils/supabase/client';
import { getInbox, getMessages, sendReply, setConversationStatus } from '@/app/actions/realestate';
import { formatPrice } from '@/lib/realestate/qualify';
import type { Qualification } from '@/lib/realestate/types';
import css from '../../realestate.module.css';

type Conv = Extract<Awaited<ReturnType<typeof getInbox>>, { success: true }>['data'][number];
type Msg = Extract<Awaited<ReturnType<typeof getMessages>>, { success: true }>['data'][number];
const LABEL: Record<string, string> = { 'AI Active': 'Amira is replying', Manual: 'With an agent', Resolved: 'Closed' };

function ago(iso: string) {
  const m = Math.round((Date.now() - +new Date(iso)) / 60000);
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

export default function InboxPage() {
  const [convs, setConvs] = useState<Conv[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeRef = useRef<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await getInbox();
    if (res.success) setConvs(res.data);
    else { setError(res.error); setConvs(c => c ?? []); }
    const id = activeRef.current;
    if (!id) return;
    const m = await getMessages(id);
    if (m.success && activeRef.current === id) setMsgs(m.data);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    // Live updates, with a slow poll in case the live connection drops.
    const timer = setInterval(load, 10_000);
    const supabase = createClient();
    const live = supabase.channel('inbox')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, () => { load(); })
      .subscribe();
    return () => { clearTimeout(first); clearInterval(timer); supabase.removeChannel(live); };
  }, [load]);

  const count = msgs.length;
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [count, activeId]);

  const open = (id: string | null) => {
    activeRef.current = id;
    setActiveId(id); setMsgs([]); setError(null); setText('');
    if (id) load();
  };
  const run = async (job: () => Promise<{ success: boolean; error?: string }>) => {
    setBusy(true); setError(null);
    const res = await job();
    if (!res.success) setError(res.error ?? 'Something went wrong.');
    await load();
    setBusy(false);
    return res.success;
  };

  const active = convs?.find(c => c.id === activeId) ?? null;
  const q = (active?.lead?.qualification ?? {}) as Qualification;
  const facts: [string, string | undefined][] = [
    ['Phone', active?.lead?.phone],
    ['Agency', q.company],
    ['Wants to', q.purpose && { sale: 'Buy', rent: 'Rent', shortlet: 'Book a shortlet' }[q.purpose]],
    ['Property', [q.bedrooms && `${q.bedrooms} bedroom`, q.property_type].filter(Boolean).join(' ')],
    ['Area', q.areas?.join(', ')],
    ['Budget', q.budget_max ? formatPrice(q.budget_max, q.currency ?? 'NGN') : undefined],
    ['When', q.timeline], ['Paying by', q.payment_method],
  ];

  if (convs === null) return <p className={css.muted}>Loading chats…</p>;
  if (!convs.length) return (
    <div className={`${css.page} ${css.card} ${css.empty}`}>
      {error && <div className={css.error} role="alert">{error}</div>}
      <h2>No chats yet</h2>
      <p className={css.muted}>New WhatsApp leads will show up here. Try Amira yourself first, then connect your number.</p>
      <div className={css.row} style={{ justifyContent: 'center', marginTop: 16 }}>
        <Link href="/dashboard/test-chat"><button className={`${css.btn} ${css.primary}`}>Try the test chat</button></Link>
        <Link href="/dashboard/whatsapp-setup"><button className={css.btn}>Connect WhatsApp</button></Link>
      </div>
    </div>
  );

  return (
    <div className={`${css.inbox} ${activeId ? css.open : ''}`}>
      <nav className={css.list} aria-label="Chats">
        {convs.map(c => (
          <button key={c.id} className={css.conv} aria-current={c.id === activeId} onClick={() => open(c.id)}>
            <span className={css.convTop}><strong>{c.lead?.name ?? 'Unknown'}</strong><span className={css.muted}>{ago(c.last_message_at)}</span></span>
            <div className={`${css.preview} ${c.unread ? css.unread : ''}`}>{c.last_message}</div>
            <span className={css.row}>
              {c.lead && c.lead.temperature !== 'new' && <span className={`${css.tag} ${css[c.lead.temperature]}`}>{c.lead.temperature}</span>}
              <span className={css.tag}>{LABEL[c.status] ?? c.status}</span>
              {c.lead?.source === 'Test chat' && <span className={css.tag}>Test</span>}
            </span>
          </button>
        ))}
      </nav>

      <section className={css.chat}>
        {!active ? <p className={`${css.muted} ${css.empty}`}>Pick a chat to read it.</p> : <>
          <header className={css.chatHead}>
            <div className={css.row}>
              <button className={`${css.btn} ${css.back}`} onClick={() => open(null)}>Back</button>
              <div><strong>{active.lead?.name}</strong><p className={css.muted}>{active.handover_reason ?? LABEL[active.status]}</p></div>
            </div>
            <div className={css.row}>
              {active.status === 'AI Active'
                ? <button className={css.btn} disabled={busy} onClick={() => run(() => setConversationStatus(active.id, 'Manual'))}>Take over</button>
                : <button className={css.btn} disabled={busy} onClick={() => run(() => setConversationStatus(active.id, 'AI Active'))}>Give back to Amira</button>}
              {active.status !== 'Resolved' && <button className={css.btn} disabled={busy} onClick={() => run(() => setConversationStatus(active.id, 'Resolved'))}>Close</button>}
            </div>
          </header>
          <div className={css.msgs}>
            {msgs.map(m => (
              <div key={m.id} className={`${css.msg} ${m.sender_type === 'ai' ? css.ai : m.sender_type === 'user' ? css.human : ''}`}>
                {m.content}
                <div className={css.meta}>
                  {m.sender_type === 'ai' ? 'Amira' : m.sender_type === 'user' ? 'Agent' : active.lead?.name} · {new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                  {m.delivery_status === 'failed' ? ` · Not delivered${m.error ? `: ${m.error}` : ''}` : m.delivery_status === 'read' ? ' · Read' : ''}
                </div>
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {error && <div className={css.error} role="alert" style={{ margin: 10 }}>{error}</div>}
          <form className={css.composer} onSubmit={async e => { e.preventDefault(); if (await run(() => sendReply(active.id, text))) setText(''); }}>
            <input aria-label="Reply" value={text} onChange={e => setText(e.target.value)} disabled={active.status === 'AI Active'}
              placeholder={active.status === 'AI Active' ? 'Take over to reply yourself' : 'Write a reply'} />
            <button className={`${css.btn} ${css.primary}`} disabled={busy || active.status === 'AI Active' || !text.trim()}>Send</button>
          </form>
        </>}
      </section>

      <aside className={css.facts} aria-label="Lead details">
        {active?.lead && <>
          <strong>Lead score {active.lead.score}</strong>
          <dl>{facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        </>}
      </aside>
    </div>
  );
}
