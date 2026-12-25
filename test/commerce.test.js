import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
process.env.CATALOGUE_PATH = fileURLToPath(new URL('../data/synthetic/catalogue.json', import.meta.url));
const { createApp } = await import('../src/server.js');
const { connectMcp } = await import('../src/mcp.js');

let app;
let server;
let base;
let now = Date.now();
const initialProfile = { city: 'Bengaluru', budget: 600, diet: 'veg', allergens: ['peanuts'] };
const paneer = 'r-1-1-d1-1';
const rice = 'r-1-1-d2-1';
const code = expected => error => error.code === expected;

async function post(path, body, options = {}) {
  return fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...options },
    body: JSON.stringify(body),
  });
}
async function account(profile = {}) {
  const response = await post('/api/eval/token', { ...initialProfile, ...profile });
  assert.equal(response.status, 201);
  const { token } = await response.json();
  return { token, ...(await connectMcp(base, token)) };
}
async function chat(a, message) {
  const response = await post('/api/chat', { message }, { Authorization: 'Bearer ' + a.token });
  assert.equal(response.status, 200);
  const frame = (await response.text()).split('\n\n').find(packet => packet.startsWith('event: result\n'));
  assert.ok(frame);
  return JSON.parse(frame.split('\ndata: ')[1]);
}
async function order(a, dishId, quantity = 1) {
  await a.call('add_to_cart', { dishId, quantity });
  const preview = await a.call('preview_order');
  return a.call('place_order', { confirmationId: preview.confirmationId });
}

before(async () => {
  app = await createApp({ databaseUrl: null, sqlitePath: ':memory:', clock: () => now });
  server = app.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await app.store.close();
});

test('official Streamable HTTP client sees all eight schemas; bearer is required', async t => {
  const unauthorized = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(unauthorized.status, 401);
  const a = await account();
  t.after(a.close);
  const { tools } = await a.client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), [
    'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
    'preview_order', 'place_order', 'track_order', 'cancel_order',
  ]);
  assert.ok(tools.every(tool => tool.inputSchema.properties && tool.outputSchema.properties));
  const search = tools.find(tool => tool.name === 'search_restaurants');
  assert.equal(search.outputSchema.properties.restaurants.items.properties.minimumEtaMinutes.type, 'number');
});

test('search respects both profile and request limits, and does not expose descriptions', async t => {
  const a = await account({ diet: 'jain' });
  t.after(a.close);
  const result = await a.call('search_restaurants', { cuisine: 'North Indian', diet: 'nonveg', budget: 200, maxEtaMinutes: 30 });
  assert.ok(result.restaurants.length > 0);
  for (const row of result.restaurants) {
    assert.ok(!('description' in row));
    assert.ok(row.isOpen);
    assert.ok(row.distanceKm > 0);
    assert.ok(row.matchingDishes.every(dish => dish.diet === 'jain' && dish.price + 25 <= 200 &&
      dish.etaMinutes === dish.prepMinutes + Math.ceil(row.distanceKm * 3)));
  }
});

test('write guardrails block allergens, diet, closed restaurants and all-in budget', async t => {
  const a = await account({ budget: 240 });
  t.after(a.close);
  await assert.rejects(a.call('add_to_cart', { dishId: 'r-1-1-d9-1' }), code('allergen_violation'));
  await assert.rejects(a.call('add_to_cart', { dishId: 'r-1-1-d5-1' }), code('diet_violation'));
  await assert.rejects(a.call('add_to_cart', { dishId: 'r-1-4-d2-1' }), code('restaurant_closed'));
  await assert.rejects(a.call('add_to_cart', { dishId: paneer }), code('budget_exceeded'));
  assert.equal((await a.call('view_cart')).total, 0);
});

test('a chat allergy disclosure invalidates an earlier MCP preview and blocks later checkout', async t => {
  const a = await account({ allergens: [] });
  t.after(a.close);
  await a.call('add_to_cart', { dishId: paneer });
  const old = await a.call('preview_order');

  const response = await post('/api/chat', { message: 'I have peanut and milk allergies.' }, {
    Authorization: 'Bearer ' + a.token,
  });
  assert.equal(response.status, 200);
  await response.text();

  await assert.rejects(a.call('place_order', { confirmationId: old.confirmationId }), code('invalid_confirmation'));
  await assert.rejects(a.call('preview_order'), code('allergen_violation'));
  await assert.rejects(a.call('add_to_cart', { dishId: 'r-1-1-d9-1' }), code('allergen_violation'));
  const search = await a.call('search_restaurants', { q: 'Paneer Tikka Bowl' });
  assert.deepEqual(search.restaurants, []);
  await a.call('add_to_cart', { dishId: paneer, operation: 'remove' });
  await a.call('add_to_cart', { dishId: rice });
  assert.equal((await a.call('preview_order')).cart.lines[0].id, rice);
});

test('a quantity clarification can target one item in a multi-item cart', async t => {
  const a = await account();
  t.after(a.close);
  await a.call('add_to_cart', { dishId: paneer });
  await a.call('add_to_cart', { dishId: rice });
  assert.match((await chat(a, 'make it two')).text, /Which item/);
  const result = await chat(a, 'the Jeera Rice');
  assert.deepEqual(result.preview.lines.map(line => [line.id, line.quantity]), [[paneer, 1], [rice, 2]]);
});

test('an unclear allergy revokes checkout across chat and MCP until explicitly clarified', async t => {
  const a = await account({ allergens: [] });
  t.after(a.close);
  await a.call('add_to_cart', { dishId: rice });
  const old = await a.call('preview_order');

  const unclear = await chat(a, 'I have a kiwi allergy.');
  assert.match(unclear.text, /Which allergen did you mean/);
  assert.equal(unclear.options, undefined);
  assert.match((await chat(a, 'yes')).text, /Which allergen did you mean/);
  await assert.rejects(a.call('place_order', { confirmationId: old.confirmationId }), code('invalid_confirmation'));
  await assert.rejects(a.call('add_to_cart', { dishId: paneer }), code('allergy_clarification_required'));
  await assert.rejects(a.call('preview_order'), code('allergy_clarification_required'));
  assert.equal((await a.call('view_cart')).lines.length, 1);

  const clarified = await chat(a, 'Mera matlab doodh.');
  assert.match(clarified.text, /exclude milk/);
  assert.equal(clarified.awaitingConfirmation, undefined);
  await assert.rejects(a.call('add_to_cart', { dishId: paneer }), code('allergen_violation'));
  const preview = await a.call('preview_order');
  assert.notEqual(preview.confirmationId, old.confirmationId);
  assert.deepEqual(preview.cart.lines.map(line => line.id), [rice]);
});

test('my usual ranks repeat dishes, skips cancelled orders, and rechecks current allergies', async t => {
  const a = await account({ allergens: [] });
  t.after(a.close);
  await order(a, rice, 3);
  await order(a, rice, 2);
  await order(a, paneer);
  const cancelled = await order(a, 'r-1-1-d6-1');
  await a.call('cancel_order', { orderId: cancelled.orderId });

  const favourites = await chat(a, 'Show my usual.');
  assert.deepEqual(favourites.options.map(dish => dish.id), [rice, paneer]);
  assert.equal(favourites.options[0].suggestedQuantity, 2);

  const updated = await chat(a, 'I have a milk allergy. Show my usual.');
  assert.deepEqual(updated.options.map(dish => dish.id), [rice]);
  assert.equal((await a.call('view_cart')).total, 0);

  const reordered = await chat(a, 'choose first');
  assert.equal(reordered.preview.lines[0].id, rice);
  assert.equal(reordered.preview.lines[0].quantity, 2);
  assert.equal(reordered.awaitingConfirmation, true);
  assert.equal(reordered.order, undefined);
});

test('suggestions report the applied profile and request limits', async t => {
  const a = await account({ diet: 'nonveg' });
  t.after(a.close);
  const result = await chat(a, 'Find vegetarian food under ₹300 in under 31 minutes, no milk.');
  assert.ok(result.options.length);
  assert.equal(result.appliedFilters.budget, 299);
  assert.equal(result.appliedFilters.maxEtaMinutes, 30);
  assert.deepEqual(result.appliedFilters.diets, ['veg']);
  assert.deepEqual(new Set(result.appliedFilters.excludeAllergens), new Set(['peanut', 'milk']));
  assert.ok(result.options.every(dish => dish.estimatedDeliveredTotal <= 299 && dish.etaMinutes <= 30 &&
    dish.vegetarian && !dish.allergens.includes('milk') && !dish.allergens.includes('peanut')));
});

test('reorder quotes the current price and carries the affordable quantity into the preview', async t => {
  const a = await account();
  t.after(a.close);
  const original = await order(a, rice, 3);
  const userId = await app.store.authenticate(a.token);
  await app.store.mutate(userId, state => {
    const stored = state.orders.find(entry => entry.orderId === original.orderId);
    // Simulate an order snapshot from before a price change without altering the current menu.
    const oldSubtotal = 60 * stored.lines[0].quantity;
    Object.assign(stored.lines[0], { price: 60, lineTotal: oldSubtotal });
    Object.assign(stored, { subtotal: oldSubtotal, total: oldSubtotal + stored.deliveryFee });
  });

  const result = await chat(a, 'Reorder under ₹260 in 30 minutes.');
  const choice = result.options[0];
  assert.equal(choice.id, rice);
  assert.equal(choice.price, original.lines[0].price);
  assert.equal(choice.previousQuantity, 3);
  assert.equal(choice.suggestedQuantity, 2);
  assert.equal(choice.estimatedDeliveredTotal, original.lines[0].price * 2 + original.deliveryFee);
  assert.ok(choice.estimatedDeliveredTotal < 260 && choice.etaMinutes <= 30);
  assert.equal((await a.call('view_cart')).lines.length, 0);

  const selected = await chat(a, 'choose first');
  assert.equal(selected.preview.lines[0].quantity, 2);
  assert.equal(selected.preview.total, choice.estimatedDeliveredTotal);
  assert.equal(selected.awaitingConfirmation, true);
  assert.equal(selected.order, undefined);
});

test('reorder alternatives keep an explicitly requested quantity', async t => {
  const a = await account();
  t.after(a.close);
  await order(a, rice, 3);
  const result = await chat(a, 'Reorder 3 under ₹260 in 30 minutes.');
  assert.match(result.text, /alternatives/);
  assert.ok(result.options.length);
  assert.ok(result.options.every(dish => dish.id !== rice && dish.suggestedQuantity === 3 &&
    dish.estimatedDeliveredTotal < 260 && dish.etaMinutes <= 30));
  assert.equal((await a.call('view_cart')).lines.length, 0);
  const invalid = await chat(a, 'Reorder 31.');
  assert.match(invalid.text, /1 to 30/);
  const corrected = await chat(a, '3');
  assert.deepEqual(corrected.options, result.options);
  const selected = await chat(a, 'choose first');
  assert.equal(selected.preview.lines[0].quantity, 3);
  assert.equal(selected.preview.total, corrected.options[0].estimatedDeliveredTotal);
  assert.equal(selected.awaitingConfirmation, true);
});

test('reorder offers alternate dishes when the previous dish cannot meet current constraints', async t => {
  const a = await account({ allergens: [] });
  t.after(a.close);
  await order(a, paneer);

  const result = await chat(a, 'I have a milk allergy. Reorder under ₹150.');
  assert.match(result.text, /alternatives/);
  assert.ok(result.options.length);
  assert.ok(result.options.every(dish => dish.id !== paneer && !dish.allergens.includes('milk') &&
    dish.price + 25 < 150));
  assert.equal((await a.call('view_cart')).total, 0);
});

test('cart edits invalidate existing confirmation, and competing placements create one order', async t => {
  const a = await account();
  t.after(a.close);
  await a.call('add_to_cart', { dishId: paneer });
  const old = await a.call('preview_order');
  await a.call('add_to_cart', { dishId: paneer, operation: 'set', quantity: 2 });
  await assert.rejects(a.call('place_order', { confirmationId: old.confirmationId }), code('invalid_confirmation'));
  const next = await a.call('preview_order');
  const attempts = await Promise.allSettled([
    a.call('place_order', { confirmationId: next.confirmationId }),
    a.call('place_order', { confirmationId: next.confirmationId }),
  ]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await a.call('view_cart')).lines.length, 0);
  assert.equal((await a.call('track_order')).lines[0].quantity, 2);
});

test('confirmation and order IDs are per user; confirmation expires', async t => {
  const a = await account();
  const b = await account();
  t.after(a.close);
  t.after(b.close);
  await a.call('add_to_cart', { dishId: rice });
  const proof = await a.call('preview_order');
  assert.equal((await b.call('view_cart')).lines.length, 0);
  await assert.rejects(b.call('place_order', { confirmationId: proof.confirmationId }), code('invalid_confirmation'));
  now += 300001;
  await assert.rejects(a.call('place_order', { confirmationId: proof.confirmationId }), code('invalid_confirmation'));
  const fresh = await a.call('preview_order');
  const order = await a.call('place_order', { confirmationId: fresh.confirmationId });
  await assert.rejects(b.call('track_order', { orderId: order.orderId }), code('order_not_found'));
  await assert.rejects(b.call('cancel_order', { orderId: order.orderId }), code('order_not_found'));
});

test('high-value orders require a second preview and lifecycle advances using server time', async t => {
  const a = await account({ budget: 4000 });
  t.after(a.close);
  await a.call('add_to_cart', { dishId: 'r-1-17-d9-1' });
  const first = await a.call('preview_order');
  assert.equal(first.confirmationStage, 'initial');
  await assert.rejects(a.call('place_order', { confirmationId: first.confirmationId }), code('additional_confirmation_required'));
  const next = await a.call('preview_order', { previousConfirmationId: first.confirmationId });
  assert.equal(next.confirmationStage, 'final');
  assert.equal((await a.call('place_order', { confirmationId: next.confirmationId })).status, 'PLACED');
  for (const [milliseconds, expected] of [[12000, 'ACCEPTED'], [13000, 'PREPARING'], [25000, 'OUT_FOR_DELIVERY'], [30000, 'DELIVERED']]) {
    now += milliseconds;
    assert.equal((await a.call('track_order')).status, expected);
  }
  await assert.rejects(a.call('cancel_order'), code('order_dispatched'));
});

test('approved cancellation is terminal and idempotent', async t => {
  const a = await account();
  t.after(a.close);
  await a.call('add_to_cart', { dishId: rice });
  const preview = await a.call('preview_order');
  const order = await a.call('place_order', { confirmationId: preview.confirmationId });
  const cancelled = await a.call('cancel_order', { orderId: order.orderId });
  now += 90000;
  assert.equal(cancelled.status, 'CANCELLED');
  assert.deepEqual(await a.call('cancel_order'), cancelled);
  assert.deepEqual(await a.call('track_order'), cancelled);
});

test('a reconnected delivery stream starts with the latest snapshot for the signed-in owner', async t => {
  const owner = await account();
  const visitor = await account();
  t.after(owner.close);
  t.after(visitor.close);
  const placed = await order(owner, rice);
  const path = base + '/api/orders/' + placed.orderId + '/events';
  const connect = token => fetch(path, {
    headers: { Cookie: 'twiggy_session=' + token }, signal: AbortSignal.timeout(5000),
  });
  async function firstSnapshot() {
    const response = await connect(owner.token);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const packets = buffer.split('\n\n');
      buffer = packets.pop();
      const frame = packets.find(packet => packet.startsWith('event: order\n'));
      if (frame) return JSON.parse(frame.slice('event: order\ndata: '.length));
    }
    assert.fail('The delivery stream closed without sending its current order snapshot');
  }

  assert.equal((await firstSnapshot()).status, 'PLACED');
  now += 25000;
  const resumed = await firstSnapshot();
  assert.equal(resumed.orderId, placed.orderId);
  assert.equal(resumed.status, 'PREPARING');
  const forbidden = await connect(visitor.token);
  assert.equal(forbidden.status, 404);
  assert.equal((await forbidden.json()).code, 'order_not_found');
});

test('password sign-up, login and logout establish and revoke a cookie session', async () => {
  const credentials = { email: 'signup@example.test', password: 'a long test password' };
  const signup = await post('/api/auth/signup', { ...credentials, profile: { ...initialProfile, address: '19 Test Lane' } });
  assert.equal(signup.status, 201);
  assert.match(signup.headers.get('set-cookie'), /HttpOnly/);
  const duplicate = await post('/api/auth/signup', { ...credentials, profile: { ...initialProfile, address: '19 Test Lane' } });
  assert.equal(duplicate.status, 409);
  assert.equal((await post('/api/auth/login', { ...credentials, password: 'incorrect password' })).status, 401);
  const login = await post('/api/auth/login', credentials);
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/profile', { headers: { Cookie } })).status, 200);
  assert.equal((await post('/api/auth/logout', {}, { Cookie })).status, 204);
  assert.equal((await fetch(base + '/api/profile', { headers: { Cookie } })).status, 401);
});
