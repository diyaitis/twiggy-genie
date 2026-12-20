import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { DomainError } from './store.js';

export const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const spiceSchema = z.enum(['mild', 'medium', 'spicy']);
export const spices = ['mild', 'mild', 'medium', 'spicy'];
export const deliveryFee = 25;
const catalogue = JSON.parse(readFileSync(process.env.CATALOGUE_PATH || new URL('../data/catalogue.json', import.meta.url), 'utf8'));
export const cities = catalogue.cities.map(([name, area, lat, lng]) => ({ name, area, lat, lng }));
const cityAliases = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai', poona: 'Pune' };
export const cuisines = [...new Set(catalogue.restaurants.map(row => row.cuisine))];
const aliases = {
  peanuts: 'peanut', 'peanut oil': 'peanut', groundnut: 'peanut', groundnuts: 'peanut',
  'groundnut oil': 'peanut', moongfali: 'peanut', arachis: 'peanut',
  dairy: 'milk', gluten: 'wheat', eggs: 'egg', soya: 'soy', nuts: 'nuts', 'tree nuts': 'tree nut',
  cashew: 'tree nut', cashews: 'tree nut', almond: 'tree nut', almonds: 'tree nut', pistachio: 'tree nut',
  'cross contact peanut': 'peanut', 'may contain peanuts': 'peanut',
};
export const normalize = value => value.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
export const allergen = value => aliases[normalize(value)] || normalize(value);
export const allergensSchema = z.array(z.string().trim().min(1).max(50)).max(30).transform(values =>
  [...new Set(values.map(allergen))]);
export const restaurants = new Map(catalogue.restaurants.map(row => [row.id, row]));
export const dishes = new Map(catalogue.dishes.map(row => [row.id, row]));
export const menus = Map.groupBy(catalogue.dishes, row => row.restaurantId);
const restaurantsByCity = Map.groupBy(catalogue.restaurants, row => row.city);

export const profileSchema = z.object({
  diet: dietSchema, allergens: allergensSchema, city: z.string().trim().min(1).max(50),
  budget: z.number().int().min(1).max(50000),
  address: z.string().trim().min(4).max(240).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
}).refine(profile => (profile.latitude === undefined) === (profile.longitude === undefined),
  'Provide both delivery coordinates.');

export function profileFor(input, temporary = false) {
  const normalizedCity = normalize(input.city);
  const city = cities.find(row => normalize(row.name) === normalizedCity || row.name === cityAliases[normalizedCity]);
  if (!city) throw new DomainError('unsupported_city', 'Choose one of the six supported cities.');
  if (!temporary && !input.address) throw new DomainError('missing_address', 'Enter a delivery address.');
  return {
    diet: input.diet, allergens: input.allergens, city: city.name, budget: input.budget,
    address: input.address ?? city.area + ' · Demo address',
    latitude: input.latitude ?? city.lat, longitude: input.longitude ?? city.lng,
  };
}

export function distanceKm(profile, restaurant) {
  const rad = number => number * Math.PI / 180;
  const halfLat = rad(restaurant.lat - profile.latitude) / 2;
  const halfLng = rad(restaurant.lng - profile.longitude) / 2;
  const a = Math.sin(halfLat) ** 2 +
    Math.cos(rad(profile.latitude)) * Math.cos(rad(restaurant.lat)) * Math.sin(halfLng) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export const eta = (profile, restaurant, dish) => dish.prepMinutes + 7 + Math.ceil(distanceKm(profile, restaurant) * 3);

const permitted = {
  jain: ['jain'], veg: ['jain', 'veg'], eggetarian: ['jain', 'veg', 'egg'], nonveg: ['jain', 'veg', 'egg', 'nonveg'],
};

export function constraintIssue(dish, profile, filters = {}) {
  if (!permitted[profile.diet].includes(dish.diet) ||
      (filters.diet && !permitted[filters.diet].includes(dish.diet))) return 'diet_violation';
  const excluded = [...profile.allergens, ...(filters.excludeAllergens ?? [])];
  if (dish.allergens.map(allergen).some(item => excluded.includes(item) ||
      (excluded.includes('nuts') && ['peanut', 'tree nut'].includes(item)))) return 'allergen_violation';
  return null;
}

export function viewDish(dish, restaurant, profile) {
  return {
    id: dish.id, restaurantId: restaurant.id, name: dish.name, diet: dish.diet,
    vegetarian: ['jain', 'veg'].includes(dish.diet), jainFriendly: dish.diet === 'jain',
    allergens: dish.allergens, spice: spices[dish.spice], price: dish.price, prepMinutes: dish.prepMinutes,
    rating: dish.rating, etaMinutes: eta(profile, restaurant, dish),
  };
}

export function viewRestaurant(restaurant, profile) {
  return {
    id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, city: restaurant.city,
    area: restaurant.area, rating: restaurant.rating, isOpen: restaurant.isOpen,
    distanceKm: Number(distanceKm(profile, restaurant).toFixed(2)),
  };
}

export function findRestaurant(profile, id) {
  const restaurant = restaurants.get(id);
  if (!restaurant || restaurant.city !== profile.city) {
    throw new DomainError('restaurant_not_found', 'This restaurant is unavailable at your address.', 404);
  }
  return restaurant;
}

export function filteredMenu(restaurant, profile, filters) {
  const { q, maxPrice, budget, maxEtaMinutes, spice, quantity = 1 } = filters;
  const cap = Math.min(profile.budget, budget ?? Infinity);
  const terms = normalize(q ?? '').split(/\s+/).filter(Boolean);
  return (menus.get(restaurant.id) ?? [])
    .filter(dish => !constraintIssue(dish, profile, filters))
    .map(dish => viewDish(dish, restaurant, profile))
    .filter(dish =>
      (maxPrice === undefined || dish.price <= maxPrice) &&
      dish.price * quantity + deliveryFee <= cap &&
      (maxEtaMinutes === undefined || dish.etaMinutes <= maxEtaMinutes) &&
      (!spice || dish.spice === spice) &&
      terms.every(term => normalize(dish.name + ' ' + restaurant.name + ' ' + restaurant.cuisine).includes(term)))
    .sort((a, b) => {
      if (filters.sort === 'price') return a.price - b.price || b.rating - a.rating;
      if (filters.sort === 'eta') return a.etaMinutes - b.etaMinutes || b.rating - a.rating;
      return b.rating - a.rating || Number(a.name.includes(' · ')) - Number(b.name.includes(' · ')) || a.price - b.price;
    });
}

export function search(profile, filters) {
  if (filters.city && normalize(filters.city) !== normalize(profile.city) &&
      cityAliases[normalize(filters.city)] !== profile.city) return [];
  return (restaurantsByCity.get(profile.city) ?? [])
    .filter(row => (filters.includeClosed || row.isOpen) &&
      (!filters.cuisine || normalize(row.cuisine) === normalize(filters.cuisine)) &&
      row.rating >= (filters.minRating ?? 0))
    .map(row => {
      const matchingDishes = filteredMenu(row, profile, filters);
      return {
        ...viewRestaurant(row, profile), matchingCount: matchingDishes.length,
        minimumEtaMinutes: matchingDishes.length ? Math.min(...matchingDishes.map(dish => dish.etaMinutes)) : null,
        matchingDishes: matchingDishes.slice(0, 6),
      };
    })
    .filter(row => row.matchingCount > 0)
    .sort((a, b) => {
      if (filters.sort === 'eta') return a.minimumEtaMinutes - b.minimumEtaMinutes || b.rating - a.rating;
      if (filters.sort === 'price') return a.matchingDishes[0].price - b.matchingDishes[0].price || b.rating - a.rating;
      return b.rating - a.rating || a.minimumEtaMinutes - b.minimumEtaMinutes;
    })
    .slice(0, filters.limit ?? 8);
}
