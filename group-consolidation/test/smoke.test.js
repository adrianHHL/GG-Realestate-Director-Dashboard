// Starts the real server on demo data and calls every API and page. Run with: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-smoke-'));
const port = 3300 + Math.floor(Math.random() * 400);
const server = spawn(process.execPath, ['server.js', '--demo'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(port) }, stdio: 'pipe' });
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });

const base = `http://127.0.0.1:${port}`;
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; };
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
const fail = (e) => { console.error(e); console.error('--- server log ---\n' + log); server.kill(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); };

try {
  for (let i = 0; i < 50; i++) { try { await get('/api/status'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const status = JSON.parse((await get('/api/status')).text);
  assert.equal(status.demo, true);
  assert.equal(status.entityCount, 18);
  const asOf = status.periods.at(-1);

  for (const p of ['/api/consolidated?asOf=' + asOf, '/api/trend', '/api/pl-period?months=3&asOf=' + asOf, '/api/pl-monthly?count=6&asOf=' + asOf, '/api/groups', '/api/mapping?asOf=' + asOf]) {
    const r = await get(p);
    assert.equal(r.status, 200, `${p} -> ${r.status} ${r.text.slice(0, 120)}`);
    assert.ok(!JSON.parse(r.text).error, p);
  }
  for (const p of ['/', '/entities.html', '/pnl.html', '/balance.html', '/matrix.html', '/recharge.html', '/rentfees.html', '/transactions.html', '/mapping.html', '/connect.html', '/app.js', '/app.css', '/manifest.webmanifest']) {
    assert.equal((await get(p)).status, 200, p);
  }
  assert.equal((await get('/nope')).status, 404);
  assert.equal((await get('/../server.js')).status, 404);

  const map = JSON.parse((await get('/api/mapping?asOf=' + asOf)).text);
  const ic = map.accounts.find((a) => a.counterparty);
  assert.ok(ic && map.companies.length === 18, 'mapping returns counterparties and companies');

  // set a counterparty by hand and see it reflected
  const other = map.companies.find((c) => c.id !== ic.entityId);
  assert.equal((await post('/api/mapping/counterparty', { entityId: ic.entityId, accountId: ic.accountId, counterpartyId: other.id })).json.ok, true);
  const after = JSON.parse((await get('/api/mapping?asOf=' + asOf)).text).accounts.find((a) => a.accountId === ic.accountId && a.entityId === ic.entityId);
  assert.equal(after.counterparty.id, other.id);
  assert.equal((await post('/api/entities/' + encodeURIComponent(ic.entityId), { ownership: '0.5' })).json.ok, true);
  assert.equal((await post('/api/mapping/override', { entityId: ic.entityId, accountId: 'x', group: 'NOPE' })).status, 400);
  const cons = JSON.parse((await get('/api/consolidated?asOf=' + asOf)).text);
  // drill into the transactions behind a figure
  const one = cons.entities.find((e) => e.included && e.hasData);
  let dr1 = (await post('/api/drill', { companies: [one.id], accounts: ['Sales'], asOf, months: 3 })).json;
  assert.ok(dr1.total >= 3 && dr1.rows.every((t) => t.tenantId === one.id && t.lines.every((l) => l.account === 'Sales')), 'rent transactions for one company');
  const drAll = (await post('/api/drill', { companies: [], accounts: ['Sales'], asOf, months: 1 })).json;
  assert.ok(drAll.total > dr1.total / 3, 'all companies when none is named');
  assert.equal((await post('/api/drill', { companies: [one.id], accounts: ['No such account'], asOf, months: 1 })).json.total, 0);
  assert.ok(cons.matrix && cons.entities.find((e) => e.id === ic.entityId).ownership === 0.5);
  // the recharge draft is kept until cleared
  assert.equal((await post('/api/recharge/draft', { payerId: 'x', total: '123', selected: ['a'], overrides: { k: 'v' } })).json.ok, true);
  const dr = JSON.parse((await get('/api/recharge/draft')).text).draft;
  assert.ok(dr.total === '123' && dr.selected[0] === 'a' && dr.overrides.k === 'v');
  await post('/api/recharge/draft', { clear: true });
  assert.equal(JSON.parse((await get('/api/recharge/draft')).text).draft, null);
  console.log('  ok  server: every page and API responds, and edits are saved\n\nsmoke test passed');
  server.kill(); fs.rmSync(dir, { recursive: true, force: true });
} catch (e) { fail(e); }
