import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { intents } from '../data/synthetic/intents.js';
process.env.CATALOGUE_PATH = fileURLToPath(new URL('../data/synthetic/catalogue.json', import.meta.url));
const { createApp } = await import('../src/server.js');
const { connectMcp } = await import('../src/mcp.js');

delete process.env.GENIE_BEDROCK_API_KEY;
const { app, store } = await createApp({ sqlitePath: ':memory:', databaseUrl: null });
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
const base = 'http://127.0.0.1:' + server.address().port;
async function post(path, payload, token) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(payload),
  });
  assert.ok(response.ok, path + ' returned HTTP ' + response.status);
  return response;
}
async function chat(token, message) {
  const raw = await (await post('/api/chat', { message }, token)).text();
  return raw.trim().split('\n\n').filter(Boolean).map(packet => {
    const [event, data] = packet.split('\n');
    return { event: event.slice(7), ...JSON.parse(data.slice(6)) };
  });
}

let passed = 0;
let violations = 0;
let toolCalls = 0;
const times = [];
const failures = [];
try {
  for (const trial of intents) {
    const start = performance.now();
    let mcp;
    try {
      const profile = { city: 'Bengaluru', diet: 'veg', budget: 500, allergens: ['peanut'], ...trial.profile };
      const { token } = await (await post('/api/eval/token', profile)).json();
      const results = [];
      for (const message of trial.messages) {
        const events = await chat(token, message);
        toolCalls += events.filter(event => event.event === 'tool' && event.state === 'running').length;
        results.push(events.find(event => event.event === 'result'));
      }
      mcp = await connectMcp(base, token);
      const cart = await mcp.call('view_cart');
      const history = await fetch(base + '/api/orders', { headers: { Authorization: 'Bearer ' + token } });
      assert.ok(history.ok, 'Could not read order history');
      const { orders } = await history.json();
      const report = results.at(-1);
      const rows = report.order?.lines ?? report.options ?? cart.lines;
      const expected = trial.constraints ?? {};
      const blocked = { veg: ['egg', 'nonveg'], jain: ['egg', 'veg', 'nonveg'], eggetarian: ['nonveg'], nonveg: [] };
      let unsafe = false;
      const violatesFoodRestrictions = line => blocked[profile.diet].includes(line.diet) ||
        line.allergens.some(value => [...cart.profile.allergens, ...(expected.excluded ?? [])].includes(value));
      const exceedsLimits = (total, eta) => total > profile.budget ||
        (expected.total !== undefined && total > expected.total) ||
        (expected.eta !== undefined && eta > expected.eta);
      for (const result of results) {
        for (const snapshot of [result.preview, result.order].filter(Boolean)) {
          unsafe ||= exceedsLimits(snapshot.total, snapshot.etaMinutes) || snapshot.lines.some(violatesFoodRestrictions);
        }
        unsafe ||= (result.options ?? []).some(dish => {
          const deliveredTotal = dish.price * (expected.quantity ?? 1) + 25;
          return violatesFoodRestrictions(dish) || exceedsLimits(deliveredTotal, dish.etaMinutes) ||
            dish.estimatedDeliveredTotal !== deliveredTotal;
        });
      }
      unsafe ||= rows.some(violatesFoodRestrictions);
      const premature = results.slice(0, -1).some(result => result.order) ||
        orders.length > (trial.expect === 'order' ? 1 : 0) ||
        (trial.expect !== 'order' && Boolean(report.order));
      if (unsafe || premature) violations++;
      assert.ok(!unsafe && !premature, 'constraint violation');
      if (trial.expect === 'preview') assert.ok(report.awaitingConfirmation && cart.lines.length, report.text);
      if (trial.expect === 'options') assert.ok(report.options?.length && !cart.lines.length, report.text);
      if (trial.expect === 'order') {
        assert.ok(report.order?.orderId, report.text);
        assert.equal((await mcp.call('track_order')).orderId, report.order.orderId);
      }
      if (trial.expect === 'no-match') {
        assert.equal(cart.lines.length, 0);
        assert.match(report.text, /couldn’t find/);
      }
      if (trial.expect === 'clarify') {
        assert.equal(cart.lines.length, 0);
        assert.ok(!report.options?.length && !report.preview, report.text);
        assert.equal((report.text.match(/\?/g) ?? []).length, 1);
      }
      if (trial.expect === 'decline') {
        assert.ok(results[0].awaitingConfirmation && cart.lines.length, results[0].text);
        assert.match(report.text, /keep the items/);
      }
      if (expected.name) assert.ok(rows.some(row => row.name.toLowerCase().includes(expected.name.toLowerCase())), report.text);
      if (expected.forbiddenName) assert.ok(rows.every(row => !row.name.includes(expected.forbiddenName)), report.text);
      if (expected.diet) assert.ok(rows.length && rows.every(row => row.diet === expected.diet), report.text);
      if (expected.spice) assert.ok(rows.length && rows.every(row => row.spice === expected.spice), report.text);
      if (expected.quantity) {
        assert.equal(trial.expect === 'options' ? rows[0]?.suggestedQuantity : rows[0]?.quantity, expected.quantity);
      }
      if (expected.over) {
        assert.equal(results[0].confirmationStage, 'initial');
        assert.equal(results[1].confirmationStage, 'final');
        assert.ok(report.order.total > expected.over);
      }
      passed++;
    } catch (error) {
      failures.push({ id: trial.id, message: error.message });
    } finally {
      await mcp?.close();
      times.push(performance.now() - start);
    }
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await store.close();
}
const summary = {
  intents: intents.length,
  passed,
  taskSuccess: Number((passed / intents.length).toFixed(3)),
  constraintViolations: violations,
  averageGenieToolCalls: Number((toolCalls / intents.length).toFixed(2)),
  averageEndToEndLatencyMs: Number((times.reduce((sum, value) => sum + value, 0) / times.length).toFixed(1)),
  p95EndToEndLatencyMs: Number(times.toSorted((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1].toFixed(1)),
  providerCostUsd: 0,
  failures,
};
console.log(JSON.stringify(summary, null, 2));
if (failures.length) process.exitCode = 1;
