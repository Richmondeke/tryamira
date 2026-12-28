'use client';

import { useCallback, useEffect, useState } from 'react';
import { addListings, addSampleListings, getListings, getSetup, setListingStatus } from '@/app/actions/realestate';
import { listingsFromCsv } from '@/lib/realestate/csv';
import { formatPrice } from '@/lib/realestate/qualify';
import type { Listing } from '@/lib/realestate/types';
import css from '../realestate.module.css';

const FOR: Record<string, string> = { sale: 'For sale', rent: 'For rent', shortlet: 'Shortlet' };

export default function ListingsPage() {
  const [rows, setRows] = useState<Listing[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);

  const load = useCallback(async () => {
    const r = await getListings();
    if (r.success) setRows(r.data as Listing[]); else { setError(r.error); setRows([]); }
  }, []);
  useEffect(() => { getSetup().then(r => { if (r.success) setDemo(r.data.settings.demo_mode); }); }, []);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);

  const save = async (job: () => ReturnType<typeof addListings>) => {
    setBusy(true); setError(null); setOk(null);
    let done = false;
    try {
      const r = await job();
      if (r.success) { done = true; setOk(`${r.data} listing${r.data === 1 ? '' : 's'} added.`); await load(); } else setError(r.error);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read that file.'); }
    setBusy(false);
    return done;
  };

  return (
    <div className={css.page}>
      <div className={css.head}>
        <div><h1>Listings</h1><p className={css.muted}>Amira only offers properties that are on this page and marked available.</p></div>
        <div className={css.row}>
        {demo && <button className={css.btn} disabled={busy} onClick={() => save(addSampleListings)}>Add sample listings</button>}
        <label className={css.btn} style={{ display: 'inline-flex', alignItems: 'center' }}>
          Import CSV
          <input type="file" accept=".csv,text/csv" hidden disabled={busy} onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = '';
            if (f) { const t = await f.text(); await save(async () => addListings(listingsFromCsv(t))); }
          }} />
        </label>
        </div>
      </div>
      <p className={css.muted}>CSV columns: title, purpose (sale, rent or shortlet), area, price. Optional: currency, type, bedrooms, description, url.</p>
      {error && <div className={css.error} role="alert">{error}</div>}
      {ok && <div className={css.ok} role="status">{ok}</div>}

      <form className={css.card} style={{ marginTop: 14 }} onSubmit={async e => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
        if (await save(() => addListings([f as unknown as Parameters<typeof addListings>[0][number]]))) form.reset();
      }}>
        <h2>Add a listing</h2>
        <div className={css.grid}>
          <label className={`${css.field} ${css.wide}`}>Title<input name="title" required placeholder="3 bed terrace with BQ" /></label>
          <label className={css.field}>For<select name="purpose"><option value="sale">Sale</option><option value="rent">Rent</option><option value="shortlet">Shortlet</option></select></label>
          <label className={css.field}>Area<input name="area" required placeholder="Lekki Phase 1" /></label>
          <label className={css.field}>Price<input name="price" required inputMode="numeric" placeholder="150,000,000" /></label>
          <label className={css.field}>Currency<input name="currency" defaultValue="NGN" maxLength={3} /></label>
          <label className={css.field}>Bedrooms<input name="bedrooms" inputMode="numeric" /></label>
          <label className={css.field}>Type<input name="property_type" placeholder="Terrace, flat, land" /></label>
          <label className={`${css.field} ${css.wide}`}>Description<textarea name="description" rows={2} /></label>
          <label className={`${css.field} ${css.wide}`}>Link to photos<input name="url" type="url" placeholder="https://" /></label>
        </div>
        <div className={css.actions}><button className={`${css.btn} ${css.primary}`} disabled={busy}>Add listing</button></div>
      </form>

      <div className={css.card}>
        {rows === null ? <p className={css.muted}>Loading…</p> : !rows.length ? <p className={css.muted}>No listings yet.</p> : rows.map(l => (
          <div key={l.id} className={css.item}>
            <div>
              <div className={css.title}>{l.title}</div>
              <p className={css.muted}>{FOR[l.purpose]} · {l.area}{l.bedrooms != null ? ` · ${l.bedrooms} bed` : ''} · {formatPrice(l.price, l.currency)}</p>
            </div>
            <button className={css.btn} onClick={async () => {
              const r = await setListingStatus(l.id, l.status === 'available' ? 'unavailable' : 'available');
              if (r.success) load(); else setError(r.error);
            }}>{l.status === 'available' ? 'Mark taken' : 'Make available'}</button>
          </div>
        ))}
      </div>
    </div>
  );
}
