import crypto from 'crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { cleanAnalysis } from '@/lib/realestate/ai';
import { decrypt, encrypt, validMetaSignature } from '@/lib/realestate/crypto';
import { listingsFromCsv } from '@/lib/realestate/csv';
import { hasInventedAmount, matchListings, mergeQualification, nextQuestion, scoreLead } from '@/lib/realestate/qualify';
import { openSlots } from '@/lib/realestate/slots';
import type { Listing } from '@/lib/realestate/types';

const listing = (o: Partial<Listing>): Listing => ({
  id: 'l1', title: 'Terrace', purpose: 'sale', property_type: 'terrace', area: 'Lekki Phase 1', price: 150_000_000,
  currency: 'NGN', bedrooms: 3, description: null, url: null, status: 'available', ...o,
});
const want = { purpose: 'sale' as const, areas: ['lekki'], bedrooms: 3, budget_max: 150_000_000, currency: 'NGN' };

describe('matching listings', () => {
  it('returns only what fits', () => {
    const all = [listing({}), listing({ id: 'dear', price: 400_000_000 }), listing({ id: 'rent', purpose: 'rent' }),
      listing({ id: 'taken', status: 'unavailable' }), listing({ id: 'small', bedrooms: 2 }), listing({ id: 'far', area: 'Ikeja' }),
      listing({ id: 'usd', currency: 'USD' })];
    expect(matchListings(want, all).map(l => l.id)).toEqual(['l1']);
  });
  it('offers nothing before the area and purpose are known', () => {
    expect(matchListings({ budget_max: 1e9 }, [listing({})])).toEqual([]);
  });
});

describe('qualification', () => {
  it('never wipes a known fact with an empty one', () => {
    expect(mergeQualification(want, { areas: [], budget_max: undefined, timeline: 'now' })).toEqual({ ...want, timeline: 'now' });
  });
  it('asks one missing thing at a time', () => {
    expect(nextQuestion({})).toMatch(/buy, rent/);
    expect(nextQuestion({ ...want, timeline: 'now', payment_method: 'cash' })).toBeNull();
  });
  it('scores a ready buyer as hot', () => {
    expect(scoreLead({ ...want, timeline: 'now' }, false).temperature).toBe('hot');
    expect(scoreLead({}, false).temperature).toBe('new');
  });
});

describe('guarding AI output', () => {
  it('catches prices that are not ours', () => {
    expect(hasInventedAmount('Only ₦90,000,000!', 'Terrace ₦150,000,000')).toBe(true);
    expect(hasInventedAmount('It is ₦150m', 'Terrace ₦150,000,000')).toBe(false);
  });
  it('drops ids and times that were never offered', () => {
    const a = cleanAnalysis({ intent: 'book_viewing', listing_id: 'fake', slot: '2030-01-01T00:00:00Z', bedrooms: -2, purpose: 'steal' }, [listing({})], ['2027-01-04T09:00:00.000Z'], 'NGN');
    expect(a).toMatchObject({ intent: 'book_viewing', listing_id: undefined, slot: undefined });
    expect(a.facts.bedrooms).toBeUndefined();
    expect(a.facts.purpose).toBeUndefined();
  });
});

describe('viewing slots', () => {
  const s = { timezone: 'Africa/Lagos', viewing_days: [1, 2, 3, 4, 5], viewing_start: 10, viewing_end: 12, viewings_per_slot: 1 };
  const now = new Date('2026-12-28T04:43:00Z'); // Monday 05:43 in Lagos
  it('uses local hours, skips closed days and full slots', () => {
    const slots = openSlots(s, ['2026-12-28T09:00:00Z'], now);
    expect(slots[0]).toBe('2026-12-28T10:00:00.000Z');
    expect(slots.some(x => [0, 6].includes(new Date(x).getUTCDay()))).toBe(false);
  });
  it('gives two hours of notice', () => {
    expect(openSlots(s, [], new Date('2026-12-28T08:30:00Z'))[0]).toBe('2026-12-29T09:00:00.000Z');
  });
  it('handles daylight saving time', () => {
    const uk = openSlots({ ...s, timezone: 'Europe/London', viewing_days: [1] }, [], new Date('2026-03-28T12:00:00Z'));
    expect(uk[0]).toBe('2026-03-30T09:00:00.000Z');
  });
});

describe('secrets and signatures', () => {
  beforeAll(() => { process.env.AMIRA_ENCRYPTION_KEY = 'k'.repeat(32); });
  it('round-trips an encrypted token', () => {
    expect(encrypt('token')).not.toContain('token');
    expect(decrypt(encrypt('token'))).toBe('token');
  });
  it('accepts only a correct Meta signature', () => {
    const good = 'sha256=' + crypto.createHmac('sha256', 's').update('body').digest('hex');
    expect(validMetaSignature('body', good, 's')).toBe(true);
    expect(validMetaSignature('body2', good, 's')).toBe(false);
    expect(validMetaSignature('body', good, undefined)).toBe(false);
    expect(validMetaSignature('body', null, 's')).toBe(false);
  });
});

describe('CSV import', () => {
  it('reads quoted commas and header names agents use', () => {
    expect(listingsFromCsv('Name,For,Location,Price,Beds\r\n"Terrace, BQ",sale,Lekki,"150,000,000",3\r\n')).toEqual([
      { title: 'Terrace, BQ', purpose: 'sale', area: 'Lekki', price: '150,000,000', bedrooms: '3' },
    ]);
  });
  it('says which column is missing', () => {
    expect(() => listingsFromCsv('title,area\nx,y')).toThrow('"purpose"');
  });
});

describe('sample listings', () => {
  it('are clearly labelled and cover the ad: a 3-bed in Lekki', async () => {
    const { SAMPLE_LISTINGS } = await import('@/lib/realestate/samples');
    expect(SAMPLE_LISTINGS.every(l => l.title.startsWith('Sample: '))).toBe(true);
    expect(SAMPLE_LISTINGS.filter(l => l.purpose === 'sale' && l.area.includes('Lekki') && l.bedrooms === 3).length).toBeGreaterThan(1);
  });
});
