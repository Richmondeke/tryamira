'use client';

import { useCallback, useEffect, useState } from 'react';
import { connectWhatsApp, disconnectWhatsApp, getSetup, saveSettings } from '@/app/actions/realestate';
import type { AgencySettings } from '@/lib/realestate/types';
import css from '../realestate.module.css';

type Setup = Extract<Awaited<ReturnType<typeof getSetup>>, { success: true }>['data'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ZONES = ['Africa/Lagos', 'Africa/Accra', 'Africa/Nairobi', 'Africa/Johannesburg', 'Asia/Dubai', 'Europe/London'];
const hour = (h: number) => `${h % 12 || 12}${h < 12 || h === 24 ? 'am' : 'pm'}`;

export default function SetupPage() {
  const [data, setData] = useState<Setup | null>(null);
  const [s, setS] = useState<AgencySettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await getSetup();
    if (r.success) { setData(r.data); setS(r.data.settings); } else setMsg({ ok: false, text: r.error });
  }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  const run = async (job: () => Promise<{ success: boolean; error?: string }>, done: string) => {
    setBusy(true); setMsg(null);
    const r = await job();
    setMsg(r.success ? { ok: true, text: done } : { ok: false, text: r.error ?? 'Something went wrong.' });
    if (r.success) await load();
    setBusy(false);
    return r.success;
  };
  const note = msg && <div className={msg.ok ? css.ok : css.error} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>;
  if (!s || !data) return <div className={css.page}>{note ?? <p className={css.muted}>Loading…</p>}</div>;
  const set = <K extends keyof AgencySettings>(k: K, v: AgencySettings[K]) => setS({ ...s, [k]: v });

  return (
    <div className={css.page}>
      <div className={css.head}><div><h1>Agency & WhatsApp</h1><p className={css.muted}>What Amira says she works for, when viewings can happen, and which number she answers.</p></div></div>
      {note}

      <form className={css.card} onSubmit={e => { e.preventDefault(); run(() => saveSettings(s), 'Saved.'); }}>
        <h2>Your agency</h2>
        <div className={css.grid}>
          <label className={css.field}>Agency name<input value={s.agency_name} onChange={e => set('agency_name', e.target.value)} required /></label>
          <label className={css.field}>Assistant name<input value={s.agent_name} onChange={e => set('agent_name', e.target.value)} /></label>
          <label className={css.field}>Email for hot leads<input type="email" value={s.notify_email ?? ''} onChange={e => set('notify_email', e.target.value)} /></label>
          <label className={css.field}>Currency<input value={s.currency} maxLength={3} onChange={e => set('currency', e.target.value)} /></label>
          <label className={css.field}>Time zone<select value={s.timezone} onChange={e => set('timezone', e.target.value)}>{[...new Set([s.timezone, ...ZONES])].map(z => <option key={z}>{z}</option>)}</select></label>
          <label className={css.field}>Viewings start<select value={s.viewing_start} onChange={e => set('viewing_start', +e.target.value)}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hour(h)}</option>)}</select></label>
          <label className={css.field}>Viewings end<select value={s.viewing_end} onChange={e => set('viewing_end', +e.target.value)}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h + 1}>{hour(h + 1)}</option>)}</select></label>
          <label className={css.field}>Viewings at the same time<input type="number" min={1} max={50} value={s.viewings_per_slot} onChange={e => set('viewings_per_slot', +e.target.value)} /></label>
          <div className={`${css.field} ${css.wide}`}>Viewing days
            <div className={css.days}>{DAYS.map((d, i) => (
              <button type="button" key={d} className={css.day} aria-pressed={s.viewing_days.includes(i)}
                onClick={() => set('viewing_days', s.viewing_days.includes(i) ? s.viewing_days.filter(x => x !== i) : [...s.viewing_days, i].sort())}>{d}</button>
            ))}</div>
          </div>
          <label className={`${css.field} ${css.wide}`}>Anything else Amira should know<textarea rows={3} value={s.extra_instructions ?? ''} onChange={e => set('extra_instructions', e.target.value)} placeholder="For example: inspection fee is ₦5,000. We do not handle land in Ibeju." /></label>
          <label className={`${css.row} ${css.wide}`}><input type="checkbox" checked={s.ai_enabled} onChange={e => set('ai_enabled', e.target.checked)} /> Amira replies automatically</label>
          <label className={`${css.row} ${css.wide}`}><input type="checkbox" checked={s.demo_mode} onChange={e => set('demo_mode', e.target.checked)} /> This is a demo number for selling Amira to agencies</label>
          {s.demo_mode && <label className={`${css.field} ${css.wide}`}>Who talks to interested agencies<input value={s.demo_contact ?? ''} onChange={e => set('demo_contact', e.target.value)} placeholder="Richmond" /></label>}
        </div>
        <div className={css.actions}><button className={`${css.btn} ${css.primary}`} disabled={busy}>Save</button></div>
      </form>

      <div className={css.card}>
        <h2>WhatsApp</h2>
        {data.channel ? (
          <div className={css.item}>
            <div><div className={css.title}>{data.channel.display_number}</div><p className={css.muted}>Connected{data.channel.verified_name ? ` as ${data.channel.verified_name}` : ''}</p></div>
            <button className={css.btn} disabled={busy} onClick={() => { if (confirm('Disconnect this number? Amira will stop replying on it.')) run(disconnectWhatsApp, 'Disconnected.'); }}>Disconnect</button>
          </div>
        ) : (
          <form onSubmit={e => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run(() => connectWhatsApp(String(f.get('phone')), String(f.get('waba')), String(f.get('token'))), 'WhatsApp is connected.');
          }}>
            <p className={css.muted}>In Meta for Developers, open your app, then WhatsApp, then API Setup. Set the app’s webhook address to <span className={css.code}>{data.webhookUrl}</span> and subscribe to “messages”.</p>
            <div className={css.grid}>
              <label className={css.field}>Phone number ID<input name="phone" required inputMode="numeric" /></label>
              <label className={css.field}>WhatsApp Business account ID<input name="waba" required inputMode="numeric" /></label>
              <label className={`${css.field} ${css.wide}`}>Permanent access token<input name="token" type="password" required autoComplete="off" /></label>
            </div>
            <div className={css.actions}><button className={`${css.btn} ${css.primary}`} disabled={busy}>Connect WhatsApp</button></div>
          </form>
        )}
      </div>
    </div>
  );
}
