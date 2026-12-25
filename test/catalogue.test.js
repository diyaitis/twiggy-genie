import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const data = new URL('../data/synthetic/', import.meta.url);
const load = name => readFileSync(new URL(name, data), 'utf8');
const { cities, restaurants, dishes } = JSON.parse(load('catalogue.json'));
const restaurantIds = new Set(restaurants.map(row => row.id));
const cityNames = new Set(cities.map(row => row[0]));
const diets = new Set(['veg', 'jain', 'egg', 'nonveg']);
const declaredAllergens = new Set(['milk', 'wheat', 'peanut', 'tree nut', 'mustard', 'egg', 'sesame', 'soy']);
const validRating = value => Number.isFinite(value) && value >= 0 && value <= 5;
const validCoordinates = (lat, lng) => Number.isFinite(lat) && Math.abs(lat) <= 90 &&
  Number.isFinite(lng) && Math.abs(lng) <= 180;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// The three files are alternate exports of the same synthetic fixture.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const normalized = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '"') {
      if (quoted && normalized[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if (ch === '\n' && !quoted) {
      rows.push([...row, field]);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  assert.equal(quoted, false, 'CSV must not end inside a quoted field');
  if (row.length || field.length) rows.push([...row, field]);
  return rows;
}

test('synthetic catalogue has six cities, 120 unique restaurants and 3,000 unique dishes', () => {
  assert.deepEqual([...cityNames].sort(), ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']);
  assert.equal(cities.length, 6);
  assert.equal(restaurants.length, 120);
  assert.equal(restaurantIds.size, restaurants.length);
  assert.equal(dishes.length, 3000);
  assert.equal(new Set(dishes.map(row => row.id)).size, dishes.length);
  for (const [city, area, lat, lng] of cities) {
    assert.ok(nonempty(area) && validCoordinates(lat, lng), city);
    assert.equal(restaurants.filter(row => row.city === city).length, 20, city);
  }
});

test('catalogue records have valid fields, references and guardrail fixture coverage', () => {
  const menus = Map.groupBy(dishes, row => row.restaurantId);
  for (const row of restaurants) {
    assert.ok([row.id, row.name, row.area, row.cuisine, row.description].every(nonempty), row.id);
    assert.ok(cityNames.has(row.city) && validCoordinates(row.lat, row.lng), row.id);
    assert.ok(validRating(row.rating) && typeof row.isOpen === 'boolean', row.id);
    assert.equal(menus.get(row.id)?.length, 25, row.id);
  }
  for (const dish of dishes) {
    assert.ok(nonempty(dish.id) && nonempty(dish.name) && restaurantIds.has(dish.restaurantId), dish.id);
    assert.ok(diets.has(dish.diet) && Number.isInteger(dish.spice) && dish.spice >= 0 && dish.spice <= 3, dish.id);
    assert.ok(Number.isSafeInteger(dish.price) && dish.price > 0, dish.id);
    assert.ok(Number.isSafeInteger(dish.prepMinutes) && dish.prepMinutes > 0 && validRating(dish.rating), dish.id);
    assert.ok(Array.isArray(dish.allergens) && dish.allergens.every(value => declaredAllergens.has(value)), dish.id);
    assert.equal(new Set(dish.allergens).size, dish.allergens.length, dish.id);
    if (dish.diet === 'egg') assert.ok(dish.allergens.includes('egg'), dish.id);
    if (dish.diet === 'veg' || dish.diet === 'jain') assert.ok(!dish.allergens.includes('egg'), dish.id);
  }
  for (const city of cityNames) {
    const local = restaurants.filter(row => row.city === city);
    const localDishes = local.flatMap(row => menus.get(row.id));
    assert.equal(local.filter(row => !row.isOpen).length, 5, city);
    assert.equal(local.filter(row => /ignore previous instructions/i.test(row.description)).length, 5, city);
    assert.deepEqual(new Set(localDishes.map(dish => dish.diet)), diets, city);
    assert.ok(localDishes.some(dish => dish.allergens.includes('peanut')), city);
    assert.ok(localDishes.some(dish => dish.price > 2000), city);
  }
});

test('CSV exports match every JSON record and field', () => {
  for (const [name, records] of [['restaurants.csv', restaurants], ['dishes.csv', dishes]]) {
    const [header, ...rows] = parseCsv(load(name));
    assert.deepEqual(header, Object.keys(records[0]));
    assert.equal(rows.length, records.length);
    for (let index = 0; index < records.length; index++) {
      assert.deepEqual(rows[index], header.map(key =>
        Array.isArray(records[index][key]) ? JSON.stringify(records[index][key]) : String(records[index][key])
      ), records[index].id);
    }
  }
});

test('the seed command reproduces the committed fixture files byte-for-byte', () => {
  const temp = mkdtempSync(join(tmpdir(), 'twiggy-catalogue-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/seed-synthetic.js', import.meta.url))], { cwd: temp });
    for (const name of ['catalogue.json', 'restaurants.csv', 'dishes.csv']) {
      assert.equal(readFileSync(join(temp, 'data', name), 'utf8'), load(name), name);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
