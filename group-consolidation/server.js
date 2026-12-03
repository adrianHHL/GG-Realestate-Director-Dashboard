import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DEMO, getConfig, saveConfig, getMapping, saveMapping, listSnapshots, clearSnapshots, dataPath, getRechargeDraft, saveRechargeDraft, clearRechargeDraft, getPostLog, addPostLog, getRentFees, RENT_FEES_START, saveRentFees, getRentContactMap, getCashflowMap, saveCashflowMap, getPortfolio, savePortfolio } from './src/store.js';
import { parsePortfolioFile, comparePortfolio } from './src/portfolio.js';
import { listTx, queryTx, toCsv } from './src/transactions.js';
import { ask as askClaude, hasKey as aiHasKey, saveKey as aiSaveKey, MODEL as AI_MODEL } from './src/ask.js';
import { fyStart, consolidate, trend, plPeriod, plMonthly, plYoy, rentFees, rechargePlan, orderedSnapshots, roleResolver, entityLabel, entitySummaries, findCounterparty } from './src/consolidate.js';
import { GROUPS, resolveGroup } from './src/groups.js';
import { cashflow, cashflowNominals, SECTIONS as CF_SECTIONS } from './src/cashflow.js';
const IC_GROUPS = ['IC_REC', 'IC_PAY', 'IC_REV', 'IC_EXP'];
import { seedDemo, seedDemoTransactions } from './src/demo.js';
import * as xero from './src/xero.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Optional .env loader (no dependency)
const envFile = path.join(here, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const VERSION = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;

if (DEMO) { seedDemo(); seedDemoTransactions(); }


// ---- tiny router (no dependencies) ----
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/gi, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};
const app = {
  get: (p, h) => route('GET', p, h),
  post: (p, h) => route('POST', p, h),
};
const wrapRes = (res) => {
  res.statusCode = 200;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(o)); };
  res.redirect = (u) => { res.statusCode = 302; res.setHeader('Location', u); res.end(); };
  res.send = (t) => res.end(t);
  return res;
};
const readBody = (req) => new Promise((resolve) => {
  let b = '';
  req.on('data', (c) => { b += c; if (b.length > 2e6) req.destroy(); });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } });
});
const readRaw = (req, max = 25e6) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('That file is too big.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC = path.join(here, 'public');
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404; res.setHeader('Content-Type', 'text/plain'); return res.end('Not found');
  }
  res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(file).pipe(res);
}

function authorised(req) {
  if (!process.env.APP_PASSWORD) return true;
  const h = req.headers.authorization || '';
  const pass = Buffer.from(h.replace(/^Basic /, ''), 'base64').toString().split(':').slice(1).join(':');
  return pass === process.env.APP_PASSWORD;
}

const periods = () => {
  const snaps = listSnapshots();
  return [...new Set(snaps.flatMap((s) => Object.keys(s.months || {})))].sort();
};
const pickPeriod = (q) => {
  const p = periods();
  return q && p.includes(q) ? q : p[p.length - 1];
};

// ---------- data ----------
app.get('/api/status', async (req, res) => {
  const snaps = listSnapshots();
  const cfg = getConfig();
  res.json({
    version: VERSION,
    demo: DEMO,
    groupName: cfg.groupName,
    fyEndMonth: cfg.fyEndMonth,
    marketValue: cfg.marketValue,
    marketValueDate: cfg.marketValueDate,
    configured: xero.isConfigured(),
    connected: xero.hasTokens(),
    canPost: !DEMO && xero.hasTokens() && xero.hasPostingScope(),
    entityCount: snaps.length,
    periods: periods(),
    sync: xero.getProgress(),
    tx: { canRead: DEMO || xero.hasTxScope(), progress: xero.getTxProgress(), last: xero.lastTxSync(), companies: listTx().length },
    lastSync: xero.lastSync(),
  });
});

app.get('/api/consolidated', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ empty: true });
  res.json(consolidate(listSnapshots(), getConfig(), getMapping(), asOf));
});

app.get('/api/pl-period', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ empty: true });
  res.json(plPeriod(listSnapshots(), getConfig(), getMapping(), asOf, Number(req.query.months) || 1));
});

app.get('/api/pl-yoy', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ empty: true });
  res.json(plYoy(listSnapshots(), getConfig(), getMapping(), asOf, req.query.months || 'ytd'));
});

// Westchester's sales invoices and credit notes for the month, read from its transactions
function westchesterInvoices(asOf) {
  const rec = listTx().find((r) => /westchester/i.test(r.name));
  if (!rec) return null;
  const from = asOf.slice(0, 8) + '01';
  const invoices = Object.values(rec.items || {}).filter((t) => /^Sales (invoice|credit note)$/.test(t.kind) && !/^(DRAFT|DELETED|VOIDED)$/.test(t.status) && t.date >= from && t.date <= asOf)
    .map((t) => ({ ...t, tenantId: rec.tenantId, company: rec.name }));
  return { company: rec.name, invoices };
}
// Rent collected: payments received in the month against each company's rent invoices (what was actually paid, not what was invoiced).
// A rent invoice is a sales invoice with lines on revenue accounts; if it also has other lines the payment is split in proportion.
function rentPaidAll(asOf) {
  const from = asOf.slice(0, 8) + '01', names = accountNames(), snaps = listSnapshots(), out = {};
  const r2 = (n) => Math.round(n * 100) / 100;
  const live = (t) => !/^(DRAFT|SUBMITTED|DELETED|VOIDED)$/i.test(t.status || '');
  for (const rec of listTx()) {
    const snap = snaps.find((x) => x.tenantId === rec.tenantId);
    const revenue = new Set(Object.values(snap?.accounts || {}).filter((a) => a.cls === 'REVENUE' && a.type !== 'OTHERINCOME').map((a) => a.code));
    if (!revenue.size) continue;
    const all = queryTx([rec], names, { tenantId: rec.tenantId });
    const invoices = new Map(all.filter((t) => t.kind === 'Sales invoice' && live(t) && t.number).map((t) => [t.number, t]));
    const items = [];
    for (const p of all) {
      if (p.date < from || p.date > asOf || !live(p)) continue;
      if (p.kind === 'Payment received') {
        const inv = invoices.get(p.number);
        if (!inv) continue;
        const gross = (l) => l.net + l.tax, total = inv.lines.reduce((a, l) => a + gross(l), 0), rent = inv.lines.filter((l) => revenue.has(l.code)).reduce((a, l) => a + gross(l), 0);
        if (!rent || !total) continue;
        items.push({ date: p.date, kind: 'Payment received', number: p.number, contact: inv.contact, reference: p.reference, invoiceTotal: r2(total), amount: r2(p.amount * (rent / total)), partRent: rent < total - 0.005 });
      } else if (p.kind === 'Bank receipt') {
        const rent = p.lines.filter((l) => revenue.has(l.code)).reduce((a, l) => a + l.net + l.tax, 0);
        if (rent) items.push({ date: p.date, kind: 'Bank receipt', number: '', contact: p.contact, reference: p.reference, invoiceTotal: r2(p.amount), amount: r2(rent), partRent: false });
      }
    }
    items.sort((a, b) => a.date.localeCompare(b.date));
    out[rec.tenantId] = { amount: r2(items.reduce((t, x) => t + x.amount, 0)), items };
  }
  return out;
}

// Timberfield's sales invoices and credit notes for the month, and every other company's bills from Timberfield (their own records of the same charges)
// a Timberfield credit note line is a fee when its description says rent collection, or Mgmt. Fee / Management fee
const FEE_LINE = /rent\s+collection|\bmgmt\.?\s*fee|\bmanagement\s+fee/i;
function timberfieldData(asOf) {
  const recs = listTx();
  const rec = recs.find((r) => /timberfield/i.test(r.name));
  if (!rec) return null;
  const from = asOf.slice(0, 8) + '01', names = accountNames();
  const LIVE = (t) => !/^(DRAFT|SUBMITTED|DELETED|VOIDED)$/i.test(t.status || '');
  const KINDS = /^(Sales invoice|Sales credit note|Bill credit note)$/;
  const allInvoices = queryTx([rec], names, { tenantId: rec.tenantId, from, to: asOf }).filter((t) => KINDS.test(t.kind) && LIVE(t));
  // Timberfield charges its fee by raising a credit note, in the JV's name, against the rent it owes the landlord company
  // (a sales credit note or a bill credit note, depending on how it is entered). Only lines saying "rent collection" count,
  // and each is shown as a positive fee.
  const invoices = allInvoices.filter((t) => /credit note$/.test(t.kind)).map((t) => ({ ...t, lines: (t.lines || []).filter((l) => FEE_LINE.test(l.description || '')).map((l) => ({ ...l, net: Math.round((t.kind === 'Sales credit note' ? -1 : 1) * l.net * 100) / 100, tax: Math.round((t.kind === 'Sales credit note' ? -1 : 1) * l.tax * 100) / 100 })) })).filter((t) => t.lines.length);
  const bills = {};
  for (const o of recs) {
    if (o.tenantId === rec.tenantId) continue;
    const mine = queryTx([o], names, { tenantId: o.tenantId, from, to: asOf }).filter((t) => /^(Bill|Bill credit note)$/.test(t.kind) && LIVE(t) && /timberfield/i.test(t.contact || ''));
    if (mine.length) bills[o.tenantId] = mine;
  }
  const counted = new Set(invoices.map((t) => t.id));
  const ignored = allInvoices.filter((t) => !counted.has(t.id)).map((t) => ({ date: t.date, kind: t.kind, number: t.number, contact: t.contact, description: (t.lines || []).map((l) => l.description).filter(Boolean).join('; ').slice(0, 120), amount: Math.round((t.lines?.length ? t.lines.reduce((a, l) => a + l.net, 0) : t.amount) * 100) / 100, reason: /credit note$/.test(t.kind) ? 'no line says "rent collection" or "Mgmt. Fee"' : 'not a credit note' }));
  return { company: rec.name, tenantId: rec.tenantId, invoices, allInvoices, ignored, bills };
}
const rentOpts = (asOf) => ({ tf: timberfieldData(asOf), noWestchester: true, contactMap: getRentContactMap() });
// Management fees for a month, with the balance carried forward month by month from the start month (which brings forward nothing)
function rentChain(asOf) {
  const rows = getRentFees(), snaps = listSnapshots(), cfg = getConfig(), mapping = getMapping();
  const months = snaps.flatMap((x) => Object.keys(x.months || {})).filter((v, i, a) => a.indexOf(v) === i).sort().filter((m) => m.slice(0, 7) >= RENT_FEES_START && m <= asOf);
  let bfwd = {}, out = null;
  for (const m of months) {
    out = rentFees(snaps, cfg, mapping, m, { ...rentOpts(m), bfwd }, rows);
    bfwd = Object.fromEntries(out.rows.map((x) => [x.id, x.balance === null ? x.bfwd : x.balance]));
  }
  return out && out.asOf === asOf ? out : rentFees(snaps, cfg, mapping, asOf, rentOpts(asOf), rows);
}
app.get('/api/rent-fees', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ empty: true });
  const out = rentChain(asOf);
  res.json({ ...out, rows: out.rows.map(({ wcItems, tfItems, check, ...r }) => ({ ...r, check: check && { ok: check.ok, invoiceTotal: check.invoiceTotal, billTotal: check.billTotal, billsVsTb: check.billsVsTb, unpaired: check.noBill.length + check.noInvoice.length } })), contactMap: getRentContactMap() });
});
// The transactions behind one figure: col is income, collected or westchester
app.get('/api/rent-fees/drill', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ rows: [] });
  const out = rentFees(listSnapshots(), getConfig(), getMapping(), asOf, rentOpts(asOf), getRentFees());
  const row = out.rows.find((r) => r.id === req.query.row);
  if (!row) return res.status(404).json({ error: 'Unknown row.' });
  const col = req.query.col;
  const from = asOf.slice(0, 8) + '01';
  let rows = [], note = '';
  if (col === 'westchester') {
    rows = row.wcItems.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, account: '' })) }));
    if (!out.westchesterCompany) note = "Westchester's transactions have not been read yet, so this figure is the one typed in by hand.";
  } else if (col === 'rent') {
    const p = rentPaidAll(asOf)[row.entityId];
    const recs = listTx().filter((r) => r.tenantId === row.entityId);
    if (!row.entityId) note = 'This company is not matched yet.';
    else if (!recs.length) note = "This company's transactions have not been read yet (Transactions page).";
    else if (!p || !p.items.length) note = 'No payments against rent invoices were found in this month. Rent invoices are sales invoices coded to revenue accounts; payments need to have been read within the 12 months the Transactions page reads.';
    return res.json({ col, source: 'rent', row: { id: row.id, name: row.name, entityLabel: row.entityLabel }, month: asOf, note, rows: (p?.items || []), sum: p?.amount || 0 });
  } else if (col === 'collected' && row.collectedFromXero) {
    rows = row.tfItems.map((t) => ({ ...t, lines: (t.lines || []).map((l) => ({ ...l })) }));
    const c = row.check;
    const slim = (t) => ({ date: t.date, number: t.number, reference: t.reference, contact: t.contact, kind: t.kind, status: t.status, net: Math.round((t.kind === 'Bill' || t.kind === 'Bill credit note' ? -1 : 1) * (t.lines?.length ? t.lines.reduce((a, l) => a + l.net, 0) : t.amount) * 100) / 100 });
    const total = Math.round(rows.reduce((t, x) => t + x.lines.reduce((a, l) => a + l.net, 0), 0) * 100) / 100;
    return res.json({ col, row: { id: row.id, name: row.name, entityLabel: row.entityLabel }, month: asOf, source: 'timberfield', company: out.timberfieldCompany, excluded: (row.tfExcluded || []).map((t) => ({ date: t.date, kind: t.kind, number: t.number || t.reference, lines: t.lines.map((l) => ({ description: l.description, net: l.net })) })), rows: rows.map(({ wcItems, ...t }) => t), sum: total, figure: row.collected,
      check: c && { ok: c.ok, invoiceTotal: c.invoiceTotal, billTotal: c.billTotal,
        pairs: c.pairs.map((p) => ({ invoice: slim(p.invoice), bill: p.bill, diff: p.diff })), invoicesWithoutBill: c.noBill.map(slim), billsWithoutInvoice: c.noInvoice },
      note: row.entityId ? '' : 'This company is not matched yet, so its own bills and trial balance cannot be checked.' });
  } else if (!row.entityId) {
    note = 'This company is not matched yet.';
  } else {
    const names = accountNames();
    const recs = listTx().filter((r) => r.tenantId === row.entityId);
    if (!recs.length) note = "This company's transactions have not been read yet (Transactions page).";
    const snap = listSnapshots().find((x) => x.tenantId === row.entityId);
    // exactly the accounts the figure above was built from
    const want = new Set((col === 'income'
      ? row.incomeAccounts
      : row.collectedAccounts).map(normName));
    const LIVE = (t) => !/^(DRAFT|SUBMITTED|DELETED|VOIDED)$/i.test(t.status || '');
    const all = queryTx(recs, names, { tenantId: row.entityId, from, to: asOf }).filter(LIVE);
    // shown the way the report shows it: income and fees as positive amounts (manual journals are stored debit positive)
    const flip = (t) => (col === 'income' ? (t.src === 'manualjournal' ? -1 : 1) : (t.src === 'manualjournal' ? 1 : -1));
    rows = all.map((t) => ({ ...t, lines: t.lines.filter((l) => want.has(normName(l.account))).map((l) => ({ ...l, net: Math.round(l.net * flip(t) * 100) / 100 })) })).filter((t) => t.lines.length);
    const figure = col === 'income' ? row.income : row.collected;
    const total = Math.round(rows.reduce((t, x) => t + x.lines.reduce((a, l) => a + l.net, 0), 0) * 100) / 100;
    const own = row.collectedScale || 1;
    if (!rows.length && recs.length) note = 'No transactions found for this month in those accounts. The figure comes from Xero\'s trial balance, so check that transactions are up to date (Transactions page).';
    else if (figure !== null && Math.abs(figure - total) >= 0.5) note = `These transactions total ${total.toFixed(2)} but the figure in the table, which comes from Xero's trial balance for the month, is ${Number(figure).toFixed(2)}: a difference of ${(figure - total).toFixed(2)}. Usual causes: transactions not read yet or older than the 12 months read, journals or other entries Xero does not give as transactions, or a transaction dated in another month.`;
    return res.json({ col, row: { id: row.id, name: row.name, entityLabel: row.entityLabel }, month: asOf, note, figure, accounts: [...want].length, rows: rows.map(({ wcItems, ...t }) => t), sum: total });
  }
  res.json({ col, row: { id: row.id, name: row.name, entityLabel: row.entityLabel }, month: asOf, note, rows: rows.map(({ wcItems, ...t }) => t), sum: Math.round(rows.reduce((t, x) => t + (x.lines.length ? x.lines.reduce((a, l) => a + l.net, 0) : x.amount), 0) * 100) / 100 });
});
// ---- ask Claude about the management fees figures ----
function rentContext(asOf) {
  const periods = listSnapshots().flatMap((x) => Object.keys(x.months || {})).filter((v, i, a) => a.indexOf(v) === i).sort();
  const upto = periods.filter((p) => p <= asOf && p.slice(0, 7) >= RENT_FEES_START).slice(-7);
  const rows = getRentFees(), r2 = (n) => (n === null || n === undefined ? null : Math.round(n * 100) / 100);
  const monthly = upto.map((m) => {
    const o = rentFees(listSnapshots(), getConfig(), getMapping(), m, rentOpts(m), rows);
    return { month: m, rows: o.rows.map((x) => ({ company: x.name, matchedTo: x.entityLabel, feesCollectedPerNewRate: r2(x.collected), targetPct: x.current, newRatePct: x.next, receivablePerTargetRate: r2(x.receivable), balanceThisMonth: r2(x.monthBalance), broughtForward: r2(x.bfwd), balance: r2(x.balance), whyNoFees: x.whyNoFees || undefined })),
      unmatchedTimberfieldContacts: o.timberfield ? o.timberfield.unmatched : [] };
  });
  return { selectedMonth: asOf, note: 'Fees collected are Timberfield credit notes (lines saying "rent collection" or "Mgmt. Fee") in the name of each JV, before VAT. Amounts are GBP at 100%. Months are oldest to newest.', monthly };
}
app.get('/api/ask/status', (req, res) => res.json({ hasKey: aiHasKey(), model: AI_MODEL }));
app.post('/api/ask/key', (req, res) => { aiSaveKey(String(req.body?.key || '').slice(0, 300)); res.json({ ok: true, hasKey: aiHasKey() }); });
app.post('/api/ask', async (req, res) => {
  const asOf = pickPeriod(req.body?.asOf);
  const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []).filter((m) => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string' && m.content.trim()).slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 6000) }));
  if (!asOf || !msgs.length || msgs[0].role !== 'user' || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Type an instruction first.' });
  if (!aiHasKey()) return res.status(400).json({ error: 'needs-key' });
  try {
    const answer = await askClaude({ system: 'You are helping the finance team of a UK property group review the management fees that Timberfield charges the joint ventures it manages. Answer only from the JSON data supplied. Be concrete: name the company, month and amounts. Flag anomalies (fees that jump or drop against earlier months, companies with no fees, unmatched contacts, balances that grow) and say when the data cannot answer the question. Keep it short and use plain text with simple lists.', context: JSON.stringify(rentContext(asOf)), messages: msgs });
    res.json({ answer });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
const cleanBy = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)]));
app.get('/api/rent-fees/rows', (req, res) => res.json({ rows: getRentFees(), contactMap: getRentContactMap() }));
app.post('/api/rent-fees', (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows) return res.status(400).json({ error: 'No rows sent.' });
  const clean = rows.slice(0, 100).map((r, i) => ({ id: String(r.id || 'rf' + Date.now() + i), name: String(r.name || '').trim().slice(0, 120), current: Math.max(0, Math.min(100, Number(r.current) || 0)), next: Math.max(0, Math.min(100, Number(r.next) || 0)), entityId: r.entityId ? String(r.entityId) : null, match: String(r.match || '').trim().slice(0, 120),
    florin: Number(r.florin) || 0, westchester: Number(r.westchester) || 0, florinBy: cleanBy(r.florinBy), westchesterBy: cleanBy(r.westchesterBy) })).filter((r) => r.name);
  const cm = req.body.contactMap && typeof req.body.contactMap === 'object' ? Object.fromEntries(Object.entries(req.body.contactMap).filter(([k, v]) => k && typeof v === 'string' && clean.some((r) => r.id === v)).map(([k, v]) => [k.toLowerCase(), v])) : undefined;
  saveRentFees(clean, cm);
  res.json({ ok: true });
});

// ---------- transactions ----------
const accountNames = () => Object.fromEntries(listSnapshots().map((sn) => [sn.tenantId, Object.fromEntries(Object.values(sn.accounts || {}).filter((a) => a.code).map((a) => [a.code, a.name]))]));
function txFilters(q) { return { tenantId: q.company || '', from: q.from || '', to: q.to || '', kind: q.kind || '', status: q.status || '', q: q.q || '', account: q.account || '', min: q.min ?? '', max: q.max ?? '' }; }
app.get('/api/transactions', (req, res) => {
  const all = queryTx(listTx(), accountNames(), txFilters(req.query));
  const limit = Math.max(1, Math.min(2000, Number(req.query.limit) || 200)), offset = Math.max(0, Number(req.query.offset) || 0);
  const recs = listTx();
  res.json({
    total: all.length, offset, limit, sum: Math.round(all.reduce((t, x) => t + x.amount, 0) * 100) / 100,
    kinds: [...new Set(recs.flatMap((r) => Object.values(r.items || {}).map((t) => t.kind)))].sort(),
    companies: recs.map((r) => ({ id: r.tenantId, name: r.name, count: Object.keys(r.items || {}).length, since: r.since, syncedAt: r.syncedAt })),
    rows: all.slice(offset, offset + limit),
  });
});
app.get('/api/transactions.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="transactions.csv"');
  res.end('\ufeff' + toCsv(queryTx(listTx(), accountNames(), txFilters(req.query))));
});
app.post('/api/transactions/sync', (req, res) => {
  if (DEMO) return res.status(400).json({ error: 'Demo mode uses sample transactions. Start without --demo to read them from Xero.' });
  if (!xero.hasTokens()) return res.status(400).json({ error: 'Connect to Xero first.' });
  if (!xero.hasTxScope()) return res.status(400).json({ error: 'Xero has not been given permission to read transactions yet. Use "Allow reading transactions" on Connect and sync.' });
  xero.syncTransactions();
  res.json({ started: true });
});

// The transactions behind a figure: given companies (empty = every company), account names and a period
const normName = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
app.post('/api/drill', (req, res) => {
  const b = req.body || {};
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(b.asOf || '') ? b.asOf : pickPeriod();
  const want = new Set((Array.isArray(b.accounts) ? b.accounts : []).map(normName));
  const ids = Array.isArray(b.companies) && b.companies.length ? new Set(b.companies) : null;
  const names = accountNames();
  const snaps = Object.fromEntries(listSnapshots().map((x) => [x.tenantId, x]));
  const months = b.months === 'all' ? 'all' : b.months === 'ytd' ? 'ytd' : Math.max(1, Math.min(60, Number(b.months) || 1));
  const startOf = (sn) => {
    if (months === 'all') return '';
    if (months === 'ytd') return fyStart(asOf, sn?.fyEndMonth || 12, sn?.fyEndDay || 31);
    const d = new Date(asOf + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - (months - 1), 1); return d.toISOString().slice(0, 10);
  };
  const recs = listTx().filter((r) => !ids || ids.has(r.tenantId));
  let rows = [];
  const diag = { stored: 0, inPeriod: 0, otherAccounts: new Set(), earliest: '', latest: '' };
  for (const rec of recs) {
    const from = startOf(snaps[rec.tenantId]);
    const all = Object.values(rec.items || {});
    diag.stored += all.length;
    for (const t of all) { if (t.date && (!diag.earliest || t.date < diag.earliest)) diag.earliest = t.date; if (t.date > diag.latest) diag.latest = t.date; }
    for (const t of queryTx([rec], names, { tenantId: rec.tenantId, from, to: asOf })) {
      diag.inPeriod += 1;
      // Xero gives a manual journal with debits positive; everything else here is money in positive, money out negative, so a journal's lines are turned round to match
      const sg = t.src === 'manualjournal' ? -1 : 1;
      const lines = t.lines.filter((l) => want.has(normName(l.account))).map((l) => (sg < 0 ? { ...l, net: -l.net, tax: -l.tax } : l));
      if (lines.length) rows.push({ ...t, lines });
      else for (const l of t.lines) if (diag.otherAccounts.size < 6) diag.otherAccounts.add(l.account || (l.code ? `code ${l.code} (not in the chart of accounts read)` : '(no account on the line)'));
    }
  }
  rows.sort((a, c) => c.date.localeCompare(a.date));
  const limit = Math.min(1000, Number(b.limit) || 500);
  res.json({
    total: rows.length, truncated: rows.length > limit, hasData: recs.length > 0, asOf, months,
    diag: { stored: diag.stored, inPeriod: diag.inPeriod, earliest: diag.earliest, latest: diag.latest, otherAccounts: [...diag.otherAccounts], asked: [...want].slice(0, 5) },
    sum: Math.round(rows.reduce((t, x) => t + x.lines.reduce((a, l) => a + l.net, 0), 0) * 100) / 100,
    rows: rows.slice(0, limit),
  });
});

// Profit and loss for several periods at once: cols=2026-10-31:3,2026-07-31:3 (period end : number of months)
app.get('/api/pl-report', (req, res) => {
  const have = new Set(periods());
  const snaps = listSnapshots(), cfg = getConfig(), mapping = getMapping();
  const cols = String(req.query.cols || '').split(',').slice(0, 16).map((c) => c.split(':')).filter(([a]) => have.has(a));
  res.json({ columns: cols.map(([asOf, n]) => {
    const r = plPeriod(snaps, cfg, mapping, asOf, Number(n) || 1);
    return { asOf, months: Number(n) || 1, entities: r.entities.map(({ id, label, short, ownership, included, hasData }) => ({ id, label, short, ownership, included, hasData })), lines: r.statements.pl, breakdown: r.breakdown, elimKeys: r.elimKeys, warnings: r.warnings, tolerance: cfg.tolerance ?? 1 };
  }) });
});

// Balance sheet at several dates: dates=2026-10-31,2025-10-31
app.get('/api/bs-report', (req, res) => {
  const have = new Set(periods());
  const snaps = listSnapshots(), cfg = getConfig(), mapping = getMapping();
  const dates = String(req.query.dates || '').split(',').slice(0, 16).filter((d) => have.has(d));
  // only=id,id consolidates just those companies, so the eliminations between them can be seen
  const only = req.query.only ? new Set(String(req.query.only).split(',').filter(Boolean)) : null;
  const use = only ? { ...cfg, entities: { ...cfg.entities, ...Object.fromEntries(snaps.map((x) => [x.tenantId, { ...(cfg.entities[x.tenantId] || {}), include: only.has(x.tenantId) }])) } } : cfg;
  res.json({ columns: dates.map((asOf) => {
    const r = consolidate(snaps, use, mapping, asOf);
    return { asOf, entities: r.entities.map(({ id, label, short, ownership, included, hasData }) => ({ id, label, short, ownership, included, hasData })), lines: r.statements.bs, rev: r.statements.pl.find((l) => l.key === 'REV')?.values || {}, breakdown: r.breakdown, elimKeys: r.elimKeys, buildingRules: r.buildingRules, warnings: r.warnings, checks: r.intercompany?.checks || [] };
  }) });
});

app.get('/api/pl-monthly', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  if (!asOf) return res.json({ empty: true });
  res.json(plMonthly(listSnapshots(), getConfig(), getMapping(), asOf, Number(req.query.count) || 12));
});

const DRAFT_FIELDS = ['date', 'postStatus', 'payerId', 'expenseAccountId', 'total', 'narration', 'basis', 'rankBy', 'topN', 'step', 'taxRate', 'selected', 'overrides'];
app.get('/api/recharge/log', (req, res) => res.json({ log: getPostLog().slice(-100).reverse() }));

// Post the prepared journals into each company's Xero file. The journals are rebuilt here from the inputs, never taken
// from the browser, and each carries an idempotency key so a retry cannot post the same journal twice.
app.post('/api/recharge/post', async (req, res) => {
  const b = req.body || {};
  if (DEMO) return res.status(400).json({ error: 'This is the demo: nothing is sent to Xero.' });
  if (!xero.hasTokens() || !xero.hasPostingScope()) return res.status(400).json({ error: 'Xero has not been given permission to post journals yet. Use "Allow posting to Xero" on Connect and sync.' });
  if (b.confirm !== true) return res.status(400).json({ error: 'Posting needs confirmation.' });
  const asOf = pickPeriod(b.asOf);
  const plan = rechargePlan(listSnapshots(), getConfig(), getMapping(), asOf, b);
  if (plan.problems.length) return res.status(400).json({ error: plan.problems.join(' ') });
  if (!plan.journals.length) return res.status(400).json({ error: 'There are no journals to post.' });
  const bad = plan.journals.filter((j) => !j.ready || !j.balanced);
  if (bad.length) return res.status(400).json({ error: `These journals are not ready: ${bad.map((j) => j.label).join(', ')}.` });
  const status = b.postStatus === 'DRAFT' ? 'DRAFT' : 'POSTED';
  const done = new Map(getPostLog().filter((e) => e.ok).map((e) => [e.key, e]));
  const results = [];
  for (const j of plan.journals) {
    const key = crypto.createHash('sha256').update(JSON.stringify([j.entityId, j.date, j.narration, status, j.lines.map((l) => [l.code, l.debit, l.credit])])).digest('hex');
    const prior = done.get(key);
    if (prior) { results.push({ entityId: j.entityId, label: j.label, ok: true, already: true, id: prior.id, status: prior.status }); continue; }
    const entry = { key, entityId: j.entityId, label: j.label, date: j.date, narration: j.narration, amount: j.lines.reduce((t, l) => t + l.debit, 0), requestedStatus: status, at: new Date().toISOString() };
    try {
      const r = await xero.postManualJournal(j.entityId, { narration: j.narration, date: j.date, lines: j.lines }, { status, key });
      addPostLog({ ...entry, ok: true, id: r.id, status: r.status });
      results.push({ entityId: j.entityId, label: j.label, ok: true, id: r.id, status: r.status });
    } catch (e) {
      addPostLog({ ...entry, ok: false, error: e.message });
      results.push({ entityId: j.entityId, label: j.label, ok: false, error: e.message });
    }
  }
  res.json({ results });
});

app.get('/api/recharge/draft', (req, res) => res.json({ draft: getRechargeDraft() }));
app.post('/api/recharge/draft', (req, res) => {
  const b = req.body || {};
  if (b.clear) { clearRechargeDraft(); return res.json({ ok: true }); }
  const d = {};
  for (const k of DRAFT_FIELDS) if (b[k] !== undefined) d[k] = b[k];
  d.savedAt = new Date().toISOString();
  saveRechargeDraft(d);
  res.json({ ok: true, savedAt: d.savedAt });
});

app.post('/api/recharge/plan', (req, res) => {
  const asOf = pickPeriod(req.body?.asOf);
  if (!asOf) return res.json({ empty: true });
  res.json(rechargePlan(listSnapshots(), getConfig(), getMapping(), asOf, req.body || {}));
});

app.get('/api/trend', (req, res) => {
  res.json(trend(listSnapshots(), getConfig(), getMapping()));
});

app.get('/api/groups', (req, res) => res.json(GROUPS.map(({ key, label, stmt }) => ({ key, label, stmt }))));

// ---------- entities ----------
app.post('/api/entities/:id', (req, res) => {
  req.params.id = decodeURIComponent(req.params.id);
  const cfg = getConfig();
  const cur = cfg.entities[req.params.id] || {};
  const { alias, include, ownership } = req.body || {};
  if (alias !== undefined) cur.alias = String(alias).trim() || undefined;
  if (include !== undefined) cur.include = !!include;
  if (ownership !== undefined && Number.isFinite(+ownership) && +ownership > 0 && +ownership <= 1) cur.ownership = +ownership;
  cfg.entities[req.params.id] = cur;
  saveConfig(cfg);
  res.json({ ok: true });
});

app.post('/api/settings', (req, res) => {
  const cfg = getConfig();
  if (req.body.groupName) cfg.groupName = String(req.body.groupName).slice(0, 80);
  if (req.body.tolerance !== undefined && Number.isFinite(+req.body.tolerance)) cfg.tolerance = +req.body.tolerance;
  if (Number.isInteger(+req.body.fyEndMonth) && +req.body.fyEndMonth >= 1 && +req.body.fyEndMonth <= 12) cfg.fyEndMonth = +req.body.fyEndMonth;
  if (req.body.marketValue !== undefined && Number.isFinite(+req.body.marketValue) && +req.body.marketValue >= 0) cfg.marketValue = +req.body.marketValue;
  if (typeof req.body.marketValueDate === 'string' && /^(\d{4}-\d{2}-\d{2})?$/.test(req.body.marketValueDate)) cfg.marketValueDate = req.body.marketValueDate;
  if (typeof req.body.buildings === 'string') cfg.buildings = req.body.buildings.slice(0, 5000);
  saveConfig(cfg);
  res.json({ ok: true });
});

// ---------- mortgages: the director's portfolio workbook against the books ----------
app.post('/api/portfolio/upload', (req, res) => {
  try {
    const properties = parsePortfolioFile(req.raw);
    const old = getPortfolio() || {};
    savePortfolio({ importedAt: new Date().toISOString(), fileName: String(req.headers['x-filename'] || '').slice(0, 200), properties, ownerMap: old.ownerMap || {}, nominalMap: old.nominalMap || {}, balanceMap: old.balanceMap || {} });
    res.json({ ok: true, count: properties.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/portfolio', (req, res) => {
  const pf = getPortfolio();
  if (!pf) return res.json({ imported: false });
  const have = periods();
  const asOf = have.includes(req.query.asOf) ? req.query.asOf : have[have.length - 1];
  if (!asOf) return res.json({ imported: true, empty: true, fileName: pf.fileName, importedAt: pf.importedAt });
  const cfg = getConfig();
  res.json({ imported: true, fileName: pf.fileName, importedAt: pf.importedAt, ...comparePortfolio(pf, listSnapshots(), cfg, getMapping(), asOf, Number(req.query.months) || 12, cfg.tolerance ?? 1), marketValue: cfg.marketValue, marketValueDate: cfg.marketValueDate });
});
app.post('/api/portfolio/map', (req, res) => {
  const pf = getPortfolio();
  if (!pf) return res.status(400).json({ error: 'Import the workbook first.' });
  if (req.body.owner !== undefined) pf.ownerMap = { ...pf.ownerMap, [String(req.body.owner)]: String(req.body.entity || '') };
  if (req.body.nominal !== undefined) {
    const nm = { ...pf.nominalMap };
    const ps = [].concat(req.body.properties ?? []).map(String).filter(Boolean).slice(0, 40);
    if (ps.length) nm[String(req.body.nominal)] = ps; else delete nm[String(req.body.nominal)];
    pf.nominalMap = nm;
  }
  if (req.body.balanceFor !== undefined) {
    const bm = { ...pf.balanceMap }, v = req.body.balance === '' || req.body.balance === null ? NaN : Number(req.body.balance);
    if (Number.isFinite(v) && v >= 0) bm[String(req.body.balanceFor)] = Math.round(v * 100) / 100; else delete bm[String(req.body.balanceFor)];
    pf.balanceMap = bm;
  }
  savePortfolio(pf);
  res.json({ ok: true });
});
app.post('/api/portfolio/use-values', (req, res) => {
  const cfg = getConfig();
  const v = Number(req.body.value);
  if (!Number.isFinite(v) || v < 0) return res.status(400).json({ error: 'No value to use.' });
  cfg.marketValue = Math.round(v); cfg.marketValueDate = String(req.body.date || '').slice(0, 10);
  saveConfig(cfg);
  res.json({ ok: true });
});

// ---------- mapping ----------
// ---- cash flow ----
app.get('/api/cashflow-map', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  const map = getCashflowMap();
  res.json({ asOf, map, sections: CF_SECTIONS.map(([key, label]) => ({ key, label })), groups: GROUPS.filter((g) => g.stmt === 'bs' && g.key !== 'CASH').map(({ key, label }) => ({ key, label })), nominals: cashflowNominals(listSnapshots(), getConfig(), getMapping(), map, asOf) });
});
app.post('/api/cashflow-map', (req, res) => {
  const cur = getCashflowMap(), b = req.body || {};
  saveCashflowMap({ headings: Array.isArray(b.headings) ? b.headings : cur.headings, rules: Array.isArray(b.rules) ? b.rules : cur.rules, overrides: cur.overrides });
  res.json({ ok: true });
});
app.post('/api/cashflow-map/override', (req, res) => {
  const { entityId, accountId, heading } = req.body || {};
  if (!entityId || !accountId) return res.status(400).json({ error: 'entityId and accountId are required' });
  const m = getCashflowMap();
  m.overrides[entityId] ||= {};
  if (!heading) delete m.overrides[entityId][accountId];
  else if (m.headings.some((h) => h.id === heading)) m.overrides[entityId][accountId] = heading;
  else return res.status(400).json({ error: 'Unknown heading' });
  saveCashflowMap(m);
  res.json({ ok: true });
});
app.get('/api/cashflow', (req, res) => {
  const asOf = pickPeriod(req.query.asOf);
  const ids = String(req.query.ents || '').split(',').filter(Boolean);
  res.json(cashflow(listSnapshots(), getConfig(), getMapping(), getCashflowMap(), asOf, Number(req.query.n) || 1, ids, listTx()));
});

app.get('/api/mapping', (req, res) => {
  const cfg = getConfig();
  const mapping = getMapping();
  const asOf = pickPeriod(req.query.asOf);
  const ordered = orderedSnapshots(listSnapshots(), cfg);
  const out = [];
  const roleOf = roleResolver(ordered, asOf, mapping);
  const companies = entitySummaries(listSnapshots(), cfg);
  ordered.forEach((s) => {
    const role = roleOf(s);
    const balances = Object.fromEntries((s.months?.[asOf] || []).map(([id, dr, cr]) => [id, dr - cr]));
    // Every account that is in use, plus every live account in the chart: a new account has no balance yet, and Xero leaves it out of the trial balance.
    const ids = new Set(Object.keys(s.accounts || {}).filter((id) => id in balances || s.accounts[id].status !== 'ARCHIVED'));
    for (const id of ids) {
      const a = { ...s.accounts[id], id };
      const r = resolveGroup(a, s.tenantId, role, mapping, s.name);
      const cp = IC_GROUPS.includes(r.group) ? { ...findCounterparty(a, s.tenantId, companies.filter((c) => c.included), mapping), manual: mapping.counterparties?.[s.tenantId]?.[id] || '' } : null;
      out.push({ counterparty: cp,  entityId: s.tenantId, entity: entityLabel(cfg, s), accountId: id, code: a.code, name: a.name, type: a.type, cls: a.cls, group: r.group, source: r.source, rule: r.rule || null, net: balances[id] || 0 });
    }
  });
  res.json({ asOf, accounts: out, companies: companies.filter((c) => c.included).map(({ id, short, label }) => ({ id, short, label })), rules: mapping.rules, groups: GROUPS.map(({ key, label }) => ({ key, label })) });
});

app.post('/api/mapping/override', (req, res) => {
  const { entityId, accountId, group } = req.body || {};
  if (!entityId || !accountId) return res.status(400).json({ error: 'entityId and accountId are required' });
  const m = getMapping();
  m.overrides[entityId] ||= {};
  if (!group) delete m.overrides[entityId][accountId];
  else if (GROUPS.some((g) => g.key === group)) m.overrides[entityId][accountId] = group;
  else return res.status(400).json({ error: 'Unknown group line' });
  saveMapping(m);
  res.json({ ok: true });
});

app.post('/api/mapping/counterparty', (req, res) => {
  const { entityId, accountId, counterpartyId } = req.body || {};
  if (!entityId || !accountId) return res.status(400).json({ error: 'entityId and accountId are required' });
  const m = getMapping();
  m.counterparties[entityId] ||= {};
  if (!counterpartyId) delete m.counterparties[entityId][accountId]; // back to automatic
  else m.counterparties[entityId][accountId] = String(counterpartyId); // a company id, or '-' for none
  saveMapping(m);
  res.json({ ok: true });
});

app.post('/api/mapping/rules', (req, res) => {
  const rules = req.body?.rules;
  if (!Array.isArray(rules)) return res.status(400).json({ error: 'rules must be a list' });
  for (const r of rules) {
    try { new RegExp(r.pattern, 'i'); } catch { return res.status(400).json({ error: `Invalid pattern: ${r.pattern}` }); }
  }
  const m = getMapping();
  m.rules = rules;
  saveMapping(m);
  res.json({ ok: true });
});

// ---------- Xero connection ----------
app.get('/auth/login', (req, res) => {
  if (!xero.isConfigured()) return res.redirect('/connect.html?error=Add+XERO_CLIENT_ID+and+XERO_CLIENT_SECRET+to+.env+first');
  res.redirect(xero.authUrl({ posting: req.query.posting === '1', transactions: req.query.transactions === '1' }));
});
app.get('/auth/callback', async (req, res) => {
  try {
    await xero.handleCallback(req.query);
    res.redirect('/connect.html?connected=1');
  } catch (e) {
    res.redirect('/connect.html?error=' + encodeURIComponent(e.message));
  }
});
app.get('/api/connections', async (req, res) => {
  try { res.json(await xero.listConnections()); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/sync', (req, res) => {
  if (DEMO) return res.status(400).json({ error: 'Demo mode uses sample data. Start without --demo to sync from Xero.' });
  if (!xero.hasTokens()) return res.status(400).json({ error: 'Connect to Xero first.' });
  xero.syncAll();
  res.json({ started: true });
});
app.post('/api/demo/reset', (req, res) => {
  if (!DEMO) return res.status(400).json({ error: 'Only available in demo mode.' });
  clearSnapshots();
  seedDemo();
  res.json({ ok: true });
});



const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
http.createServer(async (req, res) => {
  wrapRes(res);
  try {
    if (!authorised(req)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Group dashboard"');
      return res.status(401).send('Sign in required');
    }
    const url = new URL(req.url, 'http://localhost');
    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) return req.method === 'GET' ? serveStatic(req, res, url.pathname) : res.status(404).json({ error: 'Not found' });
    const m = url.pathname.match(r.re);
    req.params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    req.query = Object.fromEntries(url.searchParams);
    if (req.method === 'POST' && url.pathname === '/api/portfolio/upload') { req.raw = await readRaw(req); req.body = {}; }
    else req.body = req.method === 'POST' ? await readBody(req) : {};
    await r.handler(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
}).listen(port, host, () => {
  console.log(`\nGroup dashboard${DEMO ? ' (demo data)' : ''} running at http://localhost:${port}\n`);
});
