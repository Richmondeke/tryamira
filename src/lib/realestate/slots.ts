import type { AgencySettings } from './types';

function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

function localToUtc(y: number, m: number, d: number, h: number, timeZone: string): Date {
  const guess = Date.UTC(y, m, d, h);
  const first = new Date(guess - offsetMs(new Date(guess), timeZone));
  return new Date(guess - offsetMs(first, timeZone));
}

type SlotSettings = Pick<AgencySettings, 'timezone' | 'viewing_days' | 'viewing_start' | 'viewing_end' | 'viewings_per_slot'>;

/** Hourly viewing slots for the next 7 days, at least 2 hours away, minus full ones. */
export function openSlots(s: SlotSettings, booked: string[], now = new Date()): string[] {
  const taken = new Map<number, number>();
  for (const b of booked) taken.set(+new Date(b), (taken.get(+new Date(b)) ?? 0) + 1);
  const local = new Date(now.getTime() + offsetMs(now, s.timezone));
  const out: string[] = [];
  for (let day = 0; day < 8; day++) {
    const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + day));
    if (!s.viewing_days.includes(d.getUTCDay())) continue;
    for (let h = s.viewing_start; h < s.viewing_end; h++) {
      const at = localToUtc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, s.timezone);
      if (at.getTime() < now.getTime() + 2 * 3600_000) continue;
      if ((taken.get(at.getTime()) ?? 0) >= s.viewings_per_slot) continue;
      out.push(at.toISOString());
    }
  }
  return out;
}

export function formatSlot(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(iso));
}
