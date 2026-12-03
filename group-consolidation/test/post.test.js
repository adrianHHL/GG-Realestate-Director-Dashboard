// Posting journals to Xero, against a pretend Xero running on this computer. Nothing real is contacted.
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-post-'));
const seed = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./src/demo.js'); m.seedDemo();"], { cwd: root, env: { ...process.env, DATA_DIR: dir, DEMO: '1' } });
assert.equal(seed.status, 0, String(seed.stderr));

const received = [];
let failTenant = null;
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.method === 'PUT' && req.url === '/api.xro/2.0/ManualJournals') {
      const tenant = req.headers['xero-tenant-id'];
      received.push({ tenant, key: req.headers['idempotency-key'], auth: req.headers.authorization, body: JSON.parse(body) });
      res.setHeader('Content-Type', 'application/json');
      if (tenant === failTenant) { res.statusCode = 400; return res.end(JSON.stringify({ Elements: [{ ValidationErrors: [{ Message: 'The date is in a locked period.' }] }] })); }
      return res.end(JSON.stringify({ ManualJournals: [{ ManualJournalID: 'mj-' + received.length, Status: JSON.parse(body).ManualJournals[0].Status }] }));
    }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const xeroPort = fake.address().port;

const writeTokens = (scope) => fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ access_token: 'tok', refresh_token: 'r', expires_at: Date.now() + 3600000, scope }));
writeTokens('offline_access accounting.reports.trialbalance.read');
const port = 3700 + Math.floor(Math.random() * 200);
const server = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(port), XERO_API_BASE: `http://127.0.0.1:${xeroPort}`, XERO_CLIENT_ID: 'x', XERO_CLIENT_SECRET: 'y' }, stdio: 'pipe' });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
const base = `http://127.0.0.1:${port}`;
const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, json: await r.json() }; };
const done = (code) => { server.kill(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); };

try {
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/status'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const status = await (await fetch(base + '/api/status')).json();
  assert.equal(status.demo, false);
  assert.equal(status.canPost, false, 'no posting permission yet');
  const input = { payerId: 'demo-org-01', expenseAccountId: 'demo-0-461', total: 12345.67, basis: '12', topN: 8, step: 100, narration: 'Software licence', date: '2026-10-15', asOf: status.periods.at(-1), postStatus: 'POSTED' };

  let r = await post('/api/recharge/post', { ...input, confirm: true });
  assert.equal(r.status, 400, 'refused without the permission');
  assert.equal(received.length, 0);

  writeTokens('offline_access accounting.reports.trialbalance.read accounting.manualjournals');
  assert.equal((await (await fetch(base + '/api/status')).json()).canPost, true);
  r = await post('/api/recharge/post', input);
  assert.equal(r.status, 400, 'refused without confirmation');
  assert.equal(received.length, 0);

  r = await post('/api/recharge/post', { ...input, confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.results.length, 8);
  assert.ok(r.json.results.every((x) => x.ok));
  assert.equal(received.length, 8);
  for (const q of received) {
    const j = q.body.ManualJournals[0];
    assert.equal(j.Date, '2026-10-15', 'the date chosen is on every journal');
    assert.equal(j.Status, 'POSTED');
    assert.equal(j.Narration, 'Software licence');
    assert.ok(Math.abs(j.JournalLines.reduce((t, l) => t + l.LineAmount, 0)) < 0.005, 'balanced');
    assert.ok(j.JournalLines.every((l) => l.AccountCode));
    assert.ok(q.key && q.auth === 'Bearer tok' && q.tenant.startsWith('demo-org-'));
  }
  assert.equal(new Set(received.map((q) => q.key)).size, 8, 'one idempotency key per journal');

  // the same recharge again does not post anything twice
  r = await post('/api/recharge/post', { ...input, confirm: true });
  assert.ok(r.json.results.every((x) => x.ok && x.already));
  assert.equal(received.length, 8);

  // one company refuses: it is reported, the rest still go, and a retry sends only the failure
  failTenant = 'demo-org-10';
  const before = received.length;
  r = await post('/api/recharge/post', { ...input, total: 20000, confirm: true });
  const bad = r.json.results.filter((x) => !x.ok);
  assert.equal(bad.length, 1);
  assert.match(bad[0].error, /locked period/);
  assert.equal(received.length - before, 8);
  failTenant = null;
  const mid = received.length;
  r = await post('/api/recharge/post', { ...input, total: 20000, confirm: true });
  assert.ok(r.json.results.every((x) => x.ok));
  assert.equal(received.length - mid, 1, 'only the failed journal is sent again');

  const logged = await (await fetch(base + '/api/recharge/log')).json();
  assert.ok(logged.log.some((x) => !x.ok) && logged.log.filter((x) => x.ok).length === 16);

  // drafts can be created instead
  r = await post('/api/recharge/post', { ...input, total: 3000, postStatus: 'DRAFT', confirm: true });
  assert.ok(r.json.results.every((x) => x.ok && x.status === 'DRAFT'));
  assert.equal(received.at(-1).body.ManualJournals[0].Status, 'DRAFT');
  console.log('  ok  posting: dated, balanced, never twice, failures reported and retried alone, drafts possible\n\nposting test passed');
  done(0);
} catch (e) { console.error(e); console.error('--- server log ---\n' + log); done(1); }
