import type { Listing, Qualification } from './types';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** New facts win, but an empty answer never wipes something the lead already told us. */
export function mergeQualification(old: Qualification, next: Qualification): Qualification {
  const out: Record<string, unknown> = { ...old };
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    out[k] = v;
  }
  return out as Qualification;
}

export function matchListings(q: Qualification, listings: Listing[], limit = 3): Listing[] {
  if (!q.purpose || !q.areas?.length) return [];
  const areas = q.areas.map(norm).filter(Boolean);
  return listings
    .filter(l => {
      if (l.status !== 'available' || l.purpose !== q.purpose) return false;
      const a = norm(l.area);
      if (!areas.some(x => a.includes(x) || x.includes(a))) return false;
      if (q.bedrooms && l.bedrooms != null && l.bedrooms < q.bedrooms) return false;
      if (q.budget_max) {
        if (q.currency && l.currency !== q.currency) return false;
        if (Number(l.price) > q.budget_max * 1.1) return false;
      }
      if (q.property_type && l.property_type) {
        const want = norm(q.property_type), have = norm(l.property_type);
        const isLand = (x: string) => /land|plot/.test(x);
        if (isLand(want) !== isLand(have)) return false;
      }
      return true;
    })
    .sort((a, b) =>
      Math.abs((a.bedrooms ?? 0) - (q.bedrooms ?? 0)) - Math.abs((b.bedrooms ?? 0) - (q.bedrooms ?? 0)) ||
      Number(b.price) - Number(a.price))
    .slice(0, limit);
}

/** The next thing to ask, one question at a time. */
export function nextQuestion(q: Qualification): string | null {
  if (!q.purpose) return 'whether they want to buy, rent or book a shortlet';
  if (!q.areas?.length) return 'which area they prefer';
  if (!q.budget_max) return 'their budget';
  if (!q.bedrooms && !/land|plot|office|shop/i.test(q.property_type ?? '')) return 'how many bedrooms they need';
  if (!q.timeline) return 'when they want to move or buy';
  if (!q.payment_method && q.purpose === 'sale') return 'whether they are paying cash, by mortgage or in installments';
  return null;
}

export function scoreLead(q: Qualification, hasViewing: boolean): { score: number; temperature: 'new' | 'cold' | 'warm' | 'hot' } {
  let score = 0;
  if (q.purpose) score += 10;
  if (q.areas?.length) score += 15;
  if (q.budget_max) score += 20;
  if (q.payment_method) score += 10;
  if (q.timeline === 'now') score += 25;
  else if (q.timeline === '1-3 months') score += 15;
  else if (q.timeline === '3-6 months') score += 5;
  if (hasViewing) score += 40;
  score = Math.min(100, score);
  const temperature = score === 0 ? 'new' : score >= 65 ? 'hot' : score >= 35 ? 'warm' : 'cold';
  return { score, temperature };
}

export function formatPrice(price: number, currency: string): string {
  const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number(price));
  return currency === 'NGN' ? `₦${n}` : `${currency} ${n}`;
}

function amounts(text: string): number[] {
  const out: number[] = [];
  const re = /(\d[\d,]*(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?\b/gi;
  for (const m of text.matchAll(re)) {
    const unit = (m[2] ?? '').toLowerCase()[0];
    const n = Number(m[1].replace(/,/g, '')) * (unit === 'k' || unit === 't' ? 1e3 : unit === 'm' ? 1e6 : unit === 'b' ? 1e9 : 1);
    if (n >= 10_000) out.push(n);
  }
  return out;
}

/** True when a reply quotes a large amount that is not in our listings or the lead's own words. */
export function hasInventedAmount(reply: string, allowedText: string): boolean {
  const ok = new Set(amounts(allowedText));
  const withoutLinks = reply.replace(/https?:\/\/\S+/g, '');
  return amounts(withoutLinks).some(n => !ok.has(n));
}
