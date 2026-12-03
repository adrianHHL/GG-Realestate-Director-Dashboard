// Xero OAuth 2.0 + data sync. Uses plain fetch so there are no SDK surprises.
// One consent can cover many organisations; /connections lists them all.
import crypto from 'node:crypto';
import { getTokens, saveTokens, readJson, writeJson, SYNC_FILE, saveSnapshot, listSnapshots, dataPath } from './store.js';
import { getTx, saveTx, fromInvoice, fromCreditNote, fromBank, fromPayment, fromManualJournal } from './transactions.js';
import { prevMonthEnd } from './consolidate.js';

const AUTH_URL = 'https://login.xero.com/identity/connect/authorize';
const TOKEN_URL = 'https://identity.xero.com/connect/token';
const API = process.env.XERO_API_BASE || 'https://api.xero.com';

const env = () => ({
  id: process.env.XERO_CLIENT_ID,
  secret: process.env.XERO_CLIENT_SECRET,
  redirect: process.env.XERO_REDIRECT_URI || `http://localhost:${process.env.PORT || 3000}/auth/callback`,
  scopes: process.env.XERO_SCOPES || 'offline_access accounting.reports.trialbalance.read accounting.settings.read',
});
export const isConfigured = () => !!(env().id && env().secret);

const pendingStates = new Set();

// Extra permissions, asked for only when wanted and kept once given, so a plain reconnect never takes them away.
export const POSTING_SCOPE = process.env.XERO_POSTING_SCOPE || 'accounting.manualjournals';
export const TX_SCOPES = (process.env.XERO_TX_SCOPES || 'accounting.invoices.read accounting.banktransactions.read accounting.payments.read accounting.manualjournals.read').split(/\s+/).filter(Boolean);
const grantedScopes = () => new Set(String(getTokens()?.scope || '').split(/\s+/));
// a full permission (accounting.manualjournals) already includes its read-only form (accounting.manualjournals.read)
const hasScope = (have, x) => have.has(x) || have.has(x.replace(/\.read$/, ''));

export function authUrl({ posting = false, transactions = false } = {}) {
  const e = env();
  const have = grantedScopes();
  const scopes = new Set(e.scopes.split(/\s+/).filter(Boolean));
  if (posting || have.has(POSTING_SCOPE)) scopes.add(POSTING_SCOPE);
  if (transactions || TX_SCOPES.every((x) => hasScope(have, x))) TX_SCOPES.filter((x) => !hasScope(have, x) || transactions).forEach((x) => scopes.add(x));
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.add(state);
  const q = new URLSearchParams({ response_type: 'code', client_id: e.id, redirect_uri: e.redirect, scope: [...scopes].join(' '), state });
  return `${AUTH_URL}?${q}`;
}

async function tokenRequest(body) {
  const e = env();
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${e.id}:${e.secret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Xero token request failed: ${json.error_description || json.error || res.status}`);
  return { ...json, expires_at: Date.now() + (json.expires_in || 1800) * 1000 };
}

export async function handleCallback(query) {
  if (query.error) throw new Error(`Xero returned: ${query.error_description || query.error}`);
  if (!pendingStates.delete(query.state)) throw new Error('Unknown or expired sign-in attempt. Start again from Connect and sync.');
  const t = await tokenRequest({ grant_type: 'authorization_code', code: query.code, redirect_uri: env().redirect });
  saveTokens(t);
}

let refreshing = null;
async function accessToken(force = false) {
  const t = getTokens();
  if (!t) throw new Error('Not connected to Xero yet.');
  if (!force && t.expires_at - 60000 > Date.now()) return t.access_token;
  // Refresh tokens rotate, so never run two refreshes at once.
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token })
    .then((n) => { saveTokens(n); return n; })
    .finally(() => { refreshing = null; });
  return (await refreshing).access_token;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, tenantId, opts = {}, tries = 0) {
  const token = await accessToken();
  const res = await fetch(API + path, {
    method: opts.method || 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}), ...(tenantId ? { 'xero-tenant-id': tenantId } : {}) },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (res.status === 429 && tries < 6) {
    const wait = (Number(res.headers.get('retry-after')) || 15) * 1000;
    await sleep(wait + 500);
    return api(path, tenantId, opts, tries + 1);
  }
  if (res.status === 401 && tries < 1) {
    await accessToken(true);
    return api(path, tenantId, opts, tries + 1);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // Xero explains a refused journal in ValidationErrors; show that rather than the raw reply.
    try {
      const j = JSON.parse(text);
      const msgs = [...(j.Elements || []).flatMap((e) => (e.ValidationErrors || []).map((v) => v.Message)), ...(j.ValidationErrors || []).map((v) => v.Message)];
      if (msgs.length) throw Object.assign(new Error(msgs.join(' ')), { xero: true });
      if (j.Detail || j.Message) throw Object.assign(new Error(`${j.Detail || j.Message}`), { xero: true });
    } catch (e) { if (e.xero) throw e; }
    throw new Error(`Xero ${res.status} on ${path.split('?')[0]}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

// ---- Posting manual journals (needs the manual journals permission) ----
export const hasPostingScope = () => grantedScopes().has(POSTING_SCOPE);
export const hasTxScope = () => TX_SCOPES.every((x) => hasScope(grantedScopes(), x));

// journal: { narration, date: 'YYYY-MM-DD', lines: [{ code, debit, credit, description }] }. Debits are positive, credits negative.
// The idempotency key makes a retry of the same journal safe: Xero returns the first result instead of creating a second.
export async function postManualJournal(tenantId, journal, { status = 'POSTED', key } = {}) {
  const body = {
    ManualJournals: [{
      Narration: journal.narration,
      Date: journal.date,
      Status: status,
      LineAmountTypes: 'NoTax',
      JournalLines: journal.lines.map((l) => ({ LineAmount: Math.round(((l.debit || 0) - (l.credit || 0)) * 100) / 100, AccountCode: l.code, Description: l.description || journal.narration })),
    }],
  };
  const out = await api('/api.xro/2.0/ManualJournals', tenantId, { method: 'PUT', body, headers: key ? { 'Idempotency-Key': key.slice(0, 128) } : {} });
  const mj = out.ManualJournals?.[0];
  if (!mj?.ManualJournalID) throw new Error('Xero did not return a journal id.');
  return { id: mj.ManualJournalID, status: mj.Status };
}

export async function listConnections() {
  const conns = await api('/connections');
  return conns.filter((c) => c.tenantType === 'ORGANISATION').map((c) => ({ tenantId: c.tenantId, name: c.tenantName }));
}

// ---- Trial balance parsing ----
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

function classFromSection(title = '') {
  const t = title.toLowerCase();
  if (t.includes('revenue') || t.includes('income') || t.includes('sales')) return 'REVENUE';
  if (t.includes('expense') || t.includes('cost')) return 'EXPENSE';
  if (t.includes('liabilit')) return 'LIABILITY';
  if (t.includes('equity')) return 'EQUITY';
  if (t.includes('asset') || t.includes('bank')) return 'ASSET';
  return '';
}

export function parseTrialBalance(json) {
  const rows = json?.Reports?.[0]?.Rows || [];
  const lines = [];
  for (const section of rows) {
    if (section.RowType !== 'Section') continue;
    for (const r of section.Rows || []) {
      if (r.RowType !== 'Row') continue;
      const c = r.Cells || [];
      const id = c[0]?.Attributes?.find((a) => a.Id === 'account')?.Value;
      const label = c[0]?.Value || '';
      const m = label.match(/^(.*)\s\(([^()]*)\)$/);
      // Columns: account, debit, credit, YTD debit, YTD credit
      lines.push({
        id: id || `name:${label}`,
        name: m ? m[1] : label,
        code: m ? m[2] : '',
        cls: classFromSection(section.Title),
        dr: num(c[3]?.Value),
        cr: num(c[4]?.Value),
      });
    }
  }
  return lines;
}

// ---- Sync ----
const progress = { running: false, total: 0, done: 0, current: '', errors: [], startedAt: null, finishedAt: null };
export const getProgress = () => ({ ...progress, errors: [...progress.errors] });

export function lastMonths(n) {
  const out = [];
  let m = prevMonthEnd(new Date().toISOString().slice(0, 10));
  for (let i = 0; i < n; i++) { out.unshift(m); m = prevMonthEnd(m); }
  return out;
}

export async function syncAll(monthCount = (Number(process.env.SYNC_MONTHS) || 12) + 1) {
  if (progress.running) return;
  Object.assign(progress, { running: true, total: 0, done: 0, current: 'Listing organisations', errors: [], startedAt: new Date().toISOString(), finishedAt: null });
  try {
    const conns = await listConnections();
    const months = lastMonths(monthCount);
    progress.total = conns.length * (months.length + 2);
    for (const c of conns) {
      try {
        progress.current = c.name;
        const [orgJson, acctJson] = await Promise.all([api('/api.xro/2.0/Organisation', c.tenantId), api('/api.xro/2.0/Accounts', c.tenantId)]);
        progress.done += 2;
        const org = orgJson.Organisations?.[0] || {};
        const accounts = {};
        for (const a of acctJson.Accounts || []) {
          accounts[a.AccountID] = { code: a.Code || '', name: a.Name, type: a.Type, cls: a.Class, system: a.SystemAccount || '', status: a.Status || '' };
        }
        const snap = {
          tenantId: c.tenantId,
          name: org.Name || c.name,
          currency: org.BaseCurrency || '',
          fyEndMonth: org.FinancialYearEndMonth || 12,
          fyEndDay: org.FinancialYearEndDay || 31,
          syncedAt: new Date().toISOString(),
          accounts,
          months: {},
        };
        for (const mo of months) {
          progress.current = `${c.name} - ${mo}`;
          const tb = await api(`/api.xro/2.0/Reports/TrialBalance?date=${mo}`, c.tenantId);
          const lines = parseTrialBalance(tb);
          for (const l of lines) {
            if (!accounts[l.id]) accounts[l.id] = { code: l.code, name: l.name, type: '', cls: l.cls, system: '' };
          }
          snap.months[mo] = lines.map((l) => [l.id, l.dr, l.cr]);
          progress.done += 1;
        }
        saveSnapshot(snap);
      } catch (e) {
        progress.errors.push(`${c.name}: ${e.message}`);
        progress.done += months.length;
      }
    }
  } catch (e) {
    progress.errors.push(e.message);
  } finally {
    progress.running = false;
    progress.current = '';
    progress.finishedAt = new Date().toISOString();
    writeJson(SYNC_FILE, { finishedAt: progress.finishedAt, errors: progress.errors });
  }
}

export const lastSync = () => readJson(SYNC_FILE, null);
export const hasTokens = () => !!getTokens();
export const snapshotCount = () => listSnapshots().length;


// ---- Transaction level sync: invoices, bills, credit notes, bank transactions, payments and manual journals ----
// The first run reads back TX_MONTHS (default 12) months; every later run only asks Xero for what changed since the last run,
// so history keeps building going forward. Each kind of transaction is fetched on its own, so one refused permission
// does not stop the others.
const txProgress = { running: false, total: 0, done: 0, current: '', errors: [], counts: {}, startedAt: null, finishedAt: null };
export const getTxProgress = () => ({ ...txProgress, errors: [...txProgress.errors], counts: { ...txProgress.counts } });
export const lastTxSync = () => readJson(dataPath('tx-sync.json'), null);

const TX_KINDS = [
  { key: 'invoice', path: 'Invoices', list: 'Invoices', from: fromInvoice },
  { key: 'creditnote', path: 'CreditNotes', list: 'CreditNotes', from: fromCreditNote },
  { key: 'bank', path: 'BankTransactions', list: 'BankTransactions', from: fromBank },
  { key: 'payment', path: 'Payments', list: 'Payments', from: fromPayment },
  { key: 'manualjournal', path: 'ManualJournals', list: 'ManualJournals', from: fromManualJournal },
];
const dt = (iso) => `DateTime(${Number(iso.slice(0, 4))},${Number(iso.slice(5, 7))},${Number(iso.slice(8, 10))})`;
const ifModified = (iso) => iso.replace(/\.\d+Z$/, '').replace(/Z$/, '');

export async function syncTransactions() {
  if (txProgress.running) return;
  Object.assign(txProgress, { running: true, total: 0, done: 0, current: 'Listing organisations', errors: [], counts: {}, startedAt: new Date().toISOString(), finishedAt: null });
  try {
    const conns = await listConnections();
    txProgress.total = conns.length * TX_KINDS.length;
    const months = Number(process.env.TX_MONTHS) || 12;
    const d0 = new Date(); d0.setUTCMonth(d0.getUTCMonth() - months, 1);
    const defaultFrom = d0.toISOString().slice(0, 10);
    for (const c of conns) {
      const rec = getTx(c.tenantId) || { tenantId: c.tenantId, name: c.name, since: defaultFrom, items: {}, lastRun: {} };
      rec.name = c.name;
      const runStart = new Date().toISOString();
      for (const k of TX_KINDS) {
        txProgress.current = `${c.name}: ${k.path}`;
        try {
          const headers = rec.lastRun?.[k.key] ? { 'If-Modified-Since': ifModified(new Date(Date.parse(rec.lastRun[k.key]) - 10 * 60000).toISOString()) } : {};
          for (let page = 1; page < 500; page++) {
            const q = new URLSearchParams({ where: `Date>=${dt(rec.since)}`, page: String(page), pageSize: '100' });
            const out = await api(`/api.xro/2.0/${k.path}?${q}`, c.tenantId, { headers });
            const list = out[k.list] || [];
            for (const x of list) { const t = k.from(x); if (t.id) rec.items[`${k.key}:${t.id}`] = t; }
            txProgress.counts[c.name] = (txProgress.counts[c.name] || 0) + list.length;
            if (list.length < 100) break;
          }
          rec.lastRun = { ...(rec.lastRun || {}), [k.key]: runStart };
        } catch (e) {
          txProgress.errors.push(`${c.name} (${k.path}): ${e.message}`);
        }
        txProgress.done += 1;
      }
      rec.syncedAt = new Date().toISOString();
      saveTx(rec);
    }
  } catch (e) {
    txProgress.errors.push(e.message);
  } finally {
    txProgress.running = false; txProgress.current = '';
    txProgress.finishedAt = new Date().toISOString();
    writeJson(dataPath('tx-sync.json'), { finishedAt: txProgress.finishedAt, errors: txProgress.errors });
  }
}
