import type { ListingInput } from '@/app/actions/realestate';

const home = (title: string, purpose: string, area: string, price: number, bedrooms: number | '', property_type: string, description: string): ListingInput =>
  ({ title: `Sample: ${title}`, purpose, area, price, bedrooms, property_type, description, currency: 'NGN' });

/** Made-up homes for the demo number. Every title starts with "Sample". */
export const SAMPLE_LISTINGS: ListingInput[] = [
  home('3 bed terrace with BQ', 'sale', 'Lekki Phase 1', 180_000_000, 3, 'Terrace', 'Fitted kitchen, 24-hour security, parking for two cars.'),
  home('3 bed flat on the third floor', 'sale', 'Lekki', 120_000_000, 3, 'Flat', 'Lift, shared gym, steady estate power.'),
  home('4 bed semi-detached', 'sale', 'Ikate, Lekki', 230_000_000, 4, 'Semi-detached', 'All rooms en suite, one-room BQ.'),
  home('5 bed detached with pool', 'sale', 'Ikoyi', 950_000_000, 5, 'Detached', 'Private pool and garden.'),
  home('2 bed flat near Commercial Avenue', 'rent', 'Yaba', 3_500_000, 2, 'Flat', 'Prepaid meter, treated water, first floor.'),
  home('3 bed flat, yearly rent', 'rent', 'Lekki Phase 1', 9_000_000, 3, 'Flat', 'Serviced estate, parking for two cars.'),
  home('1 bed apartment', 'rent', 'Ikeja GRA', 4_000_000, 1, 'Flat', 'Quiet street, close to shops.'),
  home('2 bed shortlet, per night', 'shortlet', 'Victoria Island', 150_000, 2, 'Apartment', 'Wi-Fi, generator backup, daily cleaning.'),
];
