'use client';

import { useEffect, useRef, useState } from 'react';
import { resetTestChat, testChat, getInbox, getMessages } from '@/app/actions/realestate';
import css from '../realestate.module.css';

type Line = { id: string; sender_type: string; content: string };
const NOTE: Record<string, string> = {
  handover: 'Amira passed this chat to an agent and stopped replying. Reset to start again.',
  booked: 'A viewing was booked. It is on your Viewings page.',
  skipped: 'Amira is not replying: an agent has this chat, or auto-replies are switched off. Reset to start again.',
  failed: 'Amira could not reply. Check that GEMINI_API_KEY is set on the server.',
  opted_out: 'This test lead opted out. Reset to start again.',
};

export default function TestChatPage() {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const show = async (id: string) => {
    const m = await getMessages(id);
    if (m.success) setLines(m.data);
  };
  useEffect(() => {
    getInbox().then(r => {
      const sim = r.success ? r.data.find(c => c.lead?.source === 'Test chat') : null;
      if (sim) show(sim.id);
    });
  }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [lines]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    setText(''); setBusy(true); setError(null); setNote(null);
    setLines(l => [...l, { id: `p${l.length}`, sender_type: 'lead', content: body }]);
    const res = await testChat(body);
    if (res.success) { await show(res.data.conversationId); setNote(NOTE[res.data.outcome] ?? null); }
    else setError(res.error);
    setBusy(false);
  };

  return (
    <div className={css.page}>
      <div className={css.head}>
        <div><h1>Test chat</h1><p className={css.muted}>Write as if you were a lead. Amira uses your real listings and viewing times. Nothing is sent to WhatsApp.</p></div>
        <button className={css.btn} disabled={busy} onClick={async () => { const r = await resetTestChat(); if (r.success) { setLines([]); setNote(null); setError(null); } else setError(r.error); }}>Reset</button>
      </div>
      <div className={css.card} style={{ padding: 0, overflow: 'hidden' }}>
        <div className={css.msgs} style={{ minHeight: 320, maxHeight: '55dvh' }}>
          {!lines.length && <p className={css.muted}>Try: “Hi, I need a 3 bedroom to buy in Lekki, budget 150m”</p>}
          {lines.map(l => <div key={l.id} className={`${css.msg} ${l.sender_type === 'ai' ? css.ai : l.sender_type === 'user' ? css.human : ''}`}>{l.content}</div>)}
          {busy && <p className={css.muted} role="status">Amira is typing…</p>}
          <div ref={endRef} />
        </div>
        <form className={css.composer} onSubmit={send}>
          <input aria-label="Message" value={text} onChange={e => setText(e.target.value)} placeholder="Write as a lead" />
          <button className={`${css.btn} ${css.primary}`} disabled={busy || !text.trim()}>Send</button>
        </form>
      </div>
      {note && <div className={css.ok} role="status">{note}</div>}
      {error && <div className={css.error} role="alert">{error}</div>}
    </div>
  );
}
