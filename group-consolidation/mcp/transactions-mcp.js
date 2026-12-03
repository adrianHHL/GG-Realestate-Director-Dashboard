#!/usr/bin/env node
// A small connector that lets Claude (Claude Desktop, Claude Code) look up the transactions kept by the dashboard.
// It only reads the files in the dashboard's data folder: it never talks to Xero and cannot change anything.
// Set DATA_DIR to the dashboard's data folder (default: ./data next to where it is started, or ../data from this file).
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
if (!process.env.DATA_DIR) process.env.DATA_DIR = path.join(here, '..', process.argv.includes('--demo') ? 'data-demo' : 'data');
const { listTx, queryTx } = await import('../src/transactions.js');
const { listSnapshots } = await import('../src/store.js');

const names = () => Object.fromEntries(listSnapshots().map((sn) => [sn.tenantId, Object.fromEntries(Object.values(sn.accounts || {}).filter((a) => a.code).map((a) => [a.code, a.name]))]));
const resolveCompany = (text) => { if (!text) return ''; const t = String(text).toLowerCase(); const hits = listTx().filter((r) => r.tenantId === text || r.name.toLowerCase().includes(t)); return hits.length === 1 ? hits[0].tenantId : hits.length ? `AMBIGUOUS:${hits.map((h) => h.name).join(' | ')}` : `NONE`; };
const FILTER_PROPS = {
  company: { type: 'string', description: 'Company name (or part of it) or organisation id' },
  from: { type: 'string', description: 'Earliest date, YYYY-MM-DD' }, to: { type: 'string', description: 'Latest date, YYYY-MM-DD' },
  kind: { type: 'string', description: 'Sales invoice, Bill, Sales credit note, Bill credit note, Bank payment, Bank receipt, Payment received, Payment made, Manual journal' },
  q: { type: 'string', description: 'Text to find in contact, number, reference or line description' },
  account: { type: 'string', description: 'Account code or part of the account name' },
  min: { type: 'number' }, max: { type: 'number' },
};
const TOOLS = [
  { name: 'list_companies', description: 'Companies with transactions stored, how many, and how far back they go.', inputSchema: { type: 'object', properties: {} } },
  { name: 'search_transactions', description: 'Find transactions (invoices, bills, credit notes, bank payments and receipts, payments, manual journals) with their lines. Money in is positive, money out negative. Returns at most `limit` (default 50, max 200) newest first, with the total count and sum.', inputSchema: { type: 'object', properties: { ...FILTER_PROPS, limit: { type: 'number' } } } },
  { name: 'summarise_transactions', description: 'Add up the line amounts of matching transactions, grouped by account, company, month, contact or type. Use this for totals instead of reading every transaction.', inputSchema: { type: 'object', properties: { ...FILTER_PROPS, group_by: { type: 'string', enum: ['account', 'company', 'month', 'contact', 'type'] } }, required: ['group_by'] } },
];

function filters(a) {
  const c = resolveCompany(a.company);
  if (c.startsWith('AMBIGUOUS') || c === 'NONE') return { error: c === 'NONE' ? `No company matches "${a.company}".` : `More than one company matches: ${c.slice(10)}.` };
  return { f: { tenantId: c, from: a.from || '', to: a.to || '', kind: a.kind || '', q: a.q || '', account: a.account || '', min: a.min ?? '', max: a.max ?? '' } };
}
const money = (n) => Math.round(n * 100) / 100;

function call(name, a = {}) {
  if (name === 'list_companies') return listTx().map((r) => { const d = Object.values(r.items || {}).map((t) => t.date).sort(); return { id: r.tenantId, name: r.name, transactions: d.length, earliest: d[0] || null, latest: d.at(-1) || null, lastRead: r.syncedAt }; });
  const { f, error } = filters(a);
  if (error) return { error };
  const rows = queryTx(listTx(), names(), f);
  if (name === 'search_transactions') {
    const limit = Math.max(1, Math.min(200, Number(a.limit) || 50));
    return { total: rows.length, sum: money(rows.reduce((t, x) => t + x.amount, 0)), shown: Math.min(limit, rows.length), transactions: rows.slice(0, limit).map(({ tenantId, src, ...t }) => t) };
  }
  if (name === 'summarise_transactions') {
    const g = {};
    const add = (k, v, n) => { const o = (g[k] ||= { total: 0, lines: 0 }); o.total = money(o.total + v); o.lines += n; };
    for (const t of rows) {
      const key = { company: () => t.company, month: () => t.date.slice(0, 7), contact: () => t.contact || '(none)', type: () => t.kind };
      if (a.group_by === 'account') { for (const l of t.lines) add(`${l.code} ${l.account || ''}`.trim() || '(none)', l.net, 1); } else add(key[a.group_by](), t.amount, 1);
    }
    return { transactions: rows.length, groups: Object.entries(g).map(([k, v]) => ({ [a.group_by]: k, ...v })).sort((x, y) => Math.abs(y.total) - Math.abs(x.total)) };
  }
  return { error: `Unknown tool ${name}` };
}

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notifications need no reply
  try {
    if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'group-transactions', version: '1.0.0' } } });
    if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } });
    if (m.method === 'tools/call') { const out = call(m.params.name, m.params.arguments); return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }], isError: !!out.error } }); }
    if (m.method === 'ping') return send({ jsonrpc: '2.0', id: m.id, result: {} });
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  } catch (e) { send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: e.message } }); }
});
