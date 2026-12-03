// Reading transactions from a pretend Xero running on this computer: first read, then an incremental read.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-tx-'));
const calls = [];
let invoiceCount = 150; // more than one page
let refuse = null;
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('Content-Type', 'application/json');
  calls.push({ path: u.pathname, page: u.searchParams.get('page'), where: u.searchParams.get('where'), since: req.headers['if-modified-since'] || null, tenant: req.headers['xero-tenant-id'] });
  if (u.pathname === '/connections') return res.end(JSON.stringify([{ tenantId: 't1', tenantName: 'Test Co', tenantType: 'ORGANISATION' }]));
  if (u.pathname === refuse) { res.statusCode = 403; return res.end(JSON.stringify({ Detail: 'AuthorizationUnsuccessful' })); }
  const page = Number(u.searchParams.get('page') || 1);
  if (u.pathname === '/api.xro/2.0/Invoices') {
    const all = Array.from({ length: invoiceCount }, (_, i) => ({ InvoiceID: 'i' + i, Type: i % 2 ? 'ACCPAY' : 'ACCREC', InvoiceNumber: 'N' + i, Contact: { Name: 'C' + i }, DateString: '2026-10-01T00:00:00', Status: 'AUTHORISED', Total: 120, AmountPaid: 0, LineItems: [{ Description: 'Rent', Quantity: 1, UnitAmount: 100, LineAmount: 100, TaxAmount: 20, AccountCode: '200' }] }));
    return res.end(JSON.stringify({ Invoices: all.slice((page - 1) * 100, page * 100) }));
  }
  if (u.pathname === '/api.xro/2.0/BankTransactions') return res.end(JSON.stringify({ BankTransactions: page > 1 ? [] : [{ BankTransactionID: 'b1', Type: 'SPEND', Contact: { Name: 'Roofer' }, DateString: '2026-10-05T00:00:00', Status: 'AUTHORISED', Total: 300, BankAccount: { Name: 'Main' }, LineItems: [{ Description: 'Repair', LineAmount: 300, AccountCode: '319' }] }] }));
  if (u.pathname === '/api.xro/2.0/ManualJournals') return res.end(JSON.stringify({ ManualJournals: page > 1 ? [] : [{ ManualJournalID: 'm1', Date: '/Date(1790000000000+0000)/', Narration: 'Recharge', Status: 'POSTED', JournalLines: [{ LineAmount: 50, AccountCode: '461' }, { LineAmount: -50, AccountCode: '840' }] }] }));
  return res.end(JSON.stringify({ [u.pathname.split('/').pop()]: [] }));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const tok = (scope) => fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ access_token: 'tok', refresh_token: 'r', expires_at: Date.now() + 3600000, scope }));
tok('offline_access accounting.reports.trialbalance.read');
const port = 3900 + Math.floor(Math.random() * 90);
const server = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(port), XERO_API_BASE: `http://127.0.0.1:${fake.address().port}`, XERO_CLIENT_ID: 'x', XERO_CLIENT_SECRET: 'y' }, stdio: 'pipe' });
const base = `http://127.0.0.1:${port}`;
const done = (code) => { server.kill(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); };
const waitSync = async () => { for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); const s = await (await fetch(base + '/api/status')).json(); if (!s.tx.progress.running && s.tx.last) return s; } throw new Error('sync did not finish'); };
try {
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/status'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  let r = await fetch(base + '/api/transactions/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 400, 'refused without the permission');
  tok('offline_access accounting.invoices.read accounting.banktransactions.read accounting.payments.read accounting.manualjournals');
  r = await fetch(base + '/api/transactions/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 200);
  await waitSync();
  let d = await (await fetch(base + '/api/transactions?limit=500')).json();
  assert.equal(d.total, 150 + 1 + 1, 'two pages of invoices, a bank payment and a journal');
  assert.ok(calls.some((c) => c.path === '/api.xro/2.0/Invoices' && c.page === '2'), 'paged through');
  assert.ok(/^Date>=DateTime\(\d{4},\d+,1\)$/.test(calls.find((c) => c.where).where), calls.find((c) => c.where).where);
  const bill = d.rows.find((t) => t.kind === 'Bill'), sale = d.rows.find((t) => t.kind === 'Sales invoice'), spend = d.rows.find((t) => t.kind === 'Bank payment');
  assert.equal(bill.amount, -120); assert.equal(sale.amount, 120); assert.equal(spend.amount, -300);
  assert.equal(bill.lines[0].net, -100, 'bill lines are money out');
  assert.equal(d.rows.find((t) => t.kind === 'Manual journal').lines.length, 2);
  // filters
  d = await (await fetch(base + '/api/transactions?kind=Bank%20payment')).json(); assert.equal(d.total, 1);
  d = await (await fetch(base + '/api/transactions?account=319')).json(); assert.equal(d.total, 1);
  d = await (await fetch(base + '/api/transactions?q=roofer')).json(); assert.equal(d.total, 1);
  assert.ok((await (await fetch(base + '/api/transactions.csv')).text()).split('\n').length > 150);

  // a second read asks only for what changed, and one refused kind does not stop the rest
  calls.length = 0; invoiceCount = 151; refuse = '/api.xro/2.0/BankTransactions';
  await fetch(base + '/api/transactions/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const s2 = await waitSync();
  assert.ok(calls.filter((c) => c.path.includes('/Invoices')).every((c) => c.since), 'incremental read sends If-Modified-Since');
  assert.ok(s2.tx.last.errors.some((e) => e.includes('BankTransactions')), 'the refusal is reported');
  d = await (await fetch(base + '/api/transactions?limit=500')).json();
  assert.equal(d.total, 151 + 1 + 1, 'new invoice added, earlier history kept');
  console.log('transactions test passed');
  done(0);
} catch (e) { console.error(e); console.error('server log:', ''); done(1); }
