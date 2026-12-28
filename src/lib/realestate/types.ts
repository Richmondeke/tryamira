export type Purpose = 'sale' | 'rent' | 'shortlet';
export type Timeline = 'now' | '1-3 months' | '3-6 months' | '6+ months' | 'browsing';

export interface Qualification {
  purpose?: Purpose;
  property_type?: string;
  areas?: string[];
  bedrooms?: number;
  budget_max?: number;
  currency?: string;
  timeline?: Timeline;
  payment_method?: 'cash' | 'mortgage' | 'installments';
  /** Listings already sent to this lead, so they can book one later. */
  shown_listing_ids?: string[];
}

export interface Listing {
  id: string;
  title: string;
  purpose: Purpose;
  property_type: string | null;
  area: string;
  price: number;
  currency: string;
  bedrooms: number | null;
  description: string | null;
  url: string | null;
  status: string;
}

export interface AgencySettings {
  workspace_id: string;
  agency_name: string;
  agent_name: string;
  timezone: string;
  currency: string;
  viewing_days: number[];
  viewing_start: number;
  viewing_end: number;
  viewings_per_slot: number;
  notify_email: string | null;
  extra_instructions: string | null;
  ai_enabled: boolean;
}

export const DEFAULT_SETTINGS: Omit<AgencySettings, 'workspace_id'> = {
  agency_name: 'our agency',
  agent_name: 'Amira',
  timezone: 'Africa/Lagos',
  currency: 'NGN',
  viewing_days: [1, 2, 3, 4, 5, 6],
  viewing_start: 10,
  viewing_end: 17,
  viewings_per_slot: 1,
  notify_email: null,
  extra_instructions: null,
  ai_enabled: true,
};

export interface ChatTurn {
  role: 'lead' | 'ai' | 'human';
  text: string;
}
