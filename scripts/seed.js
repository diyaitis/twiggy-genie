import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

// The original organizer files remain untouched. This adapter changes field names,
// not IDs, prices, dietary flags, allergens, ratings, or availability.
const source = resolve(process.argv[2] ?? 'data/official');
const target = resolve(process.argv[3] ?? 'data/catalogue.json');
const load = name => JSON.parse(readFileSync(resolve(source, name), 'utf8'));
const restaurants = load('restaurants.json');
const dishes = load('dishes.json');
const cityCenters = [
  ['Bengaluru', 'Indiranagar', 12.9784, 77.6408],
  ['Mumbai', 'Bandra West', 19.0596, 72.8295],
  ['Delhi', 'Connaught Place', 28.6304, 77.2177],
  ['Hyderabad', 'Jubilee Hills', 17.4326, 78.4071],
  ['Pune', 'Koregaon Park', 18.5362, 73.8953],
  ['Chennai', 'Adyar', 13.0012, 80.2565],
];
const area = new Map(cityCenters.map(([city, neighborhood]) => [city, neighborhood]));
const ids = new Set(restaurants.map(r => r.id));
assert.equal(restaurants.length, 120);
assert.equal(ids.size, 120);
assert.equal(dishes.length, 3000);
assert.equal(new Set(dishes.map(d => d.id)).size, 3000);
assert.ok(restaurants.every(r => area.has(r.city)));
assert.ok(dishes.every(d => ids.has(d.restaurant_id) && [0,1,2,3,4,5].includes(d.spice_level) &&
  ['veg','egg','nonveg'].includes(d.veg_type) && (!d.jain_friendly || d.veg_type === 'veg')));
const catalogue = {
  version: 'twiggy-genie-v1',
  cities: cityCenters,
  restaurants: restaurants.map(r => ({
    id: r.id, name: r.name, city: r.city, area: r.city, cuisine: r.cuisine,
    description: r.description, lat: r.lat, lng: r.lng, rating: r.rating,
    isOpen: r.is_open, openHours: r.open_hours, priceBand: r.price_band,
  })),
  dishes: dishes.map(d => ({
    id: d.id, restaurantId: d.restaurant_id, name: d.name,
    diet: d.jain_friendly ? 'jain' : d.veg_type,
    spice: [0,1,2,2,3,3][d.spice_level], spiceLevel: d.spice_level,
    allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
  })),
};
mkdirSync(resolve(target, '..'), { recursive: true });
writeFileSync(target, JSON.stringify(catalogue) + '\n');
console.log('Imported', restaurants.length, 'official restaurants and', dishes.length, 'official dishes; IDs preserved.');
