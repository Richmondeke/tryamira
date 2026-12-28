'use client';

import { useCallback, useEffect, useState } from 'react';
import { getViewings, setViewingStatus } from '@/app/actions/realestate';
import { formatSlot } from '@/lib/realestate/slots';
import css from '../realestate.module.css';

type Loaded = Extract<Awaited<ReturnType<typeof getViewings>>, { success: true }>;

export default function ViewingsPage() {
  const [res, setRes] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await getViewings();
    if (r.success) setRes(r); else setError(r.error);
  }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  const booked = [...(res?.data ?? [])].filter(v => v.status === 'booked').reverse();
  const past = (res?.data ?? []).filter(v => v.status !== 'booked');
  const row = (v: Loaded['data'][number]) => (
    <div key={v.id} className={css.item}>
      <div>
        <div className={css.title}>{formatSlot(v.starts_at, res!.timezone)}</div>
        <p className={css.muted}>{v.listing?.title}, {v.listing?.area}<br />{v.lead?.name}{v.lead?.source === 'Test chat' ? ' (test)' : ` · ${v.lead?.phone}`}</p>
      </div>
      {v.status === 'booked' ? (
        <div className={css.row}>
          {(['done', 'cancelled'] as const).map(s => (
            <button key={s} className={css.btn} onClick={async () => { const r = await setViewingStatus(v.id, s); if (r.success) load(); else setError(r.error); }}>{s === 'done' ? 'Done' : 'Cancel'}</button>
          ))}
        </div>
      ) : <span className={css.tag}>{v.status}</span>}
    </div>
  );

  return (
    <div className={css.page}>
      <div className={css.head}><div><h1>Viewings</h1><p className={css.muted}>Booked by Amira. Cancelling here does not message the lead, so tell them in the inbox.</p></div></div>
      {error && <div className={css.error} role="alert">{error}</div>}
      <div className={css.card}>{!res ? <p className={css.muted}>{error ? 'Could not load viewings.' : 'Loading…'}</p> : booked.length ? booked.map(row) : <p className={css.muted}>No viewings booked yet.</p>}</div>
      {past.length > 0 && <div className={css.card}><h2>Earlier</h2>{past.map(row)}</div>}
    </div>
  );
}
