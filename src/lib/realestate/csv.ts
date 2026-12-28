import type { ListingInput } from '@/app/actions/realestate';

/** Reads CSV text, including quoted commas and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

const ALIAS: Record<string, keyof ListingInput> = {
  title: 'title', name: 'title', purpose: 'purpose', for: 'purpose', type: 'property_type', 'property type': 'property_type',
  area: 'area', location: 'area', price: 'price', currency: 'currency', bedrooms: 'bedrooms', beds: 'bedrooms',
  description: 'description', url: 'url', link: 'url',
};

export function listingsFromCsv(text: string): ListingInput[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) throw new Error('The file is empty.');
  const keys = head.map(h => ALIAS[h.trim().toLowerCase().replace(/_/g, ' ')]);
  for (const need of ['title', 'purpose', 'area', 'price'] as const) {
    if (!keys.includes(need)) throw new Error(`The file needs a "${need}" column.`);
  }
  return rows.map(r => Object.fromEntries(keys.flatMap((k, i) => (k ? [[k, r[i]?.trim() ?? '']] : []))) as unknown as ListingInput);
}
