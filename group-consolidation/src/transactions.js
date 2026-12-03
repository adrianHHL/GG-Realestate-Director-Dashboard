// Transaction level detail: what Xero sends is turned into one plain record per transaction, kept on this computer
// (data/transactions/<organisation>.json) and searched here. Nothing in this file talks to Xero.
import fs from 'node:fs';
import { dataPath, readJson, writeJson } from './store.js';

const dir = () => dataPath('transactions');
const fileFor = (tenantId) => `${dir()}/${String(tenantId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`;

export function getTx(tenantId) { return readJson(fileFor(tenantId), null); }
export function saveTx(rec) { fs.mkdirSync(dir(), { recursive: true }); writeJson(fileFor(rec.tenantId), rec); }
export function listTx() {
  try { return fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).map((f) => readJson(`${dir()}/${f}`, null)).filter(Boolean); } catch { return []; }
}

// ---- turning Xero records into ours ----
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export function xeroDate(s) {
  if (!s) return '';
  const m = /\/Date\((-?\d+)/.exec(s);
  if (m) return new Date(Number(m[1])).toISOString().slice(0, 10);
  return String(s).slice(0, 10);
}
const lineOf = (l, sign = 1) => ({ code: l.AccountCode || '', description: l.Description || '', qty: l.Quantity ?? null, unit: l.UnitAmount ?? null, net: r2(sign * (l.LineAmount ?? 0)), tax: r2(sign * (l.TaxAmount ?? 0)) });

export function fromInvoice(x) {
  const sales = x.Type === 'ACCREC';
  return { src: 'invoice', id: x.InvoiceID, kind: sales ? 'Sales invoice' : 'Bill', date: xeroDate(x.DateString || x.Date), due: xeroDate(x.DueDateString || x.DueDate), number: x.InvoiceNumber || '', reference: x.Reference || '', contact: x.Contact?.Name || '', status: x.Status || '', currency: x.CurrencyCode || '', amount: r2((sales ? 1 : -1) * x.Total), paid: r2(x.AmountPaid), lines: (x.LineItems || []).map((l) => lineOf(l, sales ? 1 : -1)), updated: x.UpdatedDateUTC ? xeroDate(x.UpdatedDateUTC) : '' };
}
export function fromCreditNote(x) {
  const sales = x.Type === 'ACCRECCREDIT';
  return { src: 'creditnote', id: x.CreditNoteID, kind: sales ? 'Sales credit note' : 'Bill credit note', date: xeroDate(x.DateString || x.Date), due: '', number: x.CreditNoteNumber || '', reference: x.Reference || '', contact: x.Contact?.Name || '', status: x.Status || '', currency: x.CurrencyCode || '', amount: r2((sales ? -1 : 1) * x.Total), paid: 0, lines: (x.LineItems || []).map((l) => lineOf(l, sales ? -1 : 1)), updated: x.UpdatedDateUTC ? xeroDate(x.UpdatedDateUTC) : '' };
}
export function fromBank(x) {
  const out = /^SPEND/.test(x.Type || '');
  const kinds = { SPEND: 'Bank payment', RECEIVE: 'Bank receipt', 'SPEND-OVERPAYMENT': 'Overpayment (paid)', 'RECEIVE-OVERPAYMENT': 'Overpayment (received)', 'SPEND-PREPAYMENT': 'Prepayment (paid)', 'RECEIVE-PREPAYMENT': 'Prepayment (received)' };
  const s = out ? -1 : 1;
  return { src: 'bank', id: x.BankTransactionID, kind: kinds[x.Type] || x.Type || 'Bank transaction', date: xeroDate(x.DateString || x.Date), due: '', number: '', reference: x.Reference || '', contact: x.Contact?.Name || '', status: x.Status || '', currency: x.CurrencyCode || '', amount: r2(s * x.Total), paid: 0, bank: x.BankAccount?.Name || '', lines: (x.LineItems || []).map((l) => lineOf(l, s)), updated: x.UpdatedDateUTC ? xeroDate(x.UpdatedDateUTC) : '' };
}
export function fromPayment(x) {
  const sales = /^ACCREC/.test(x.PaymentType || '');
  const s = sales ? 1 : -1;
  return { src: 'payment', id: x.PaymentID, kind: sales ? 'Payment received' : 'Payment made', date: xeroDate(x.DateString || x.Date), due: '', number: x.Invoice?.InvoiceNumber || x.CreditNote?.CreditNoteNumber || '', reference: x.Reference || '', contact: x.Invoice?.Contact?.Name || x.CreditNote?.Contact?.Name || '', status: x.Status || '', currency: x.CurrencyCode || '', amount: r2(s * x.Amount), paid: 0, bank: x.Account?.Code || '', lines: [], updated: x.UpdatedDateUTC ? xeroDate(x.UpdatedDateUTC) : '' };
}
export function fromManualJournal(x) {
  const lines = (x.JournalLines || []).map((l) => ({ code: l.AccountCode || '', description: l.Description || '', qty: null, unit: null, net: r2(l.LineAmount), tax: r2(l.TaxAmount) }));
  return { src: 'manualjournal', id: x.ManualJournalID, kind: 'Manual journal', date: xeroDate(x.DateString || x.Date), due: '', number: '', reference: '', contact: '', status: x.Status || '', currency: '', amount: r2(lines.filter((l) => l.net > 0).reduce((t, l) => t + l.net, 0)), paid: 0, narration: x.Narration || '', lines, updated: x.UpdatedDateUTC ? xeroDate(x.UpdatedDateUTC) : '' };
}

// ---- searching ----
// filters: tenantId, from, to (YYYY-MM-DD), kind, status, q (text), account (code or name text), min, max (on the amount, ignoring sign)
export function queryTx(records, accountsByTenant, f = {}) {
  const q = String(f.q || '').toLowerCase().trim();
  const acct = String(f.account || '').toLowerCase().trim();
  const min = f.min !== undefined && f.min !== '' ? Number(f.min) : null, max = f.max !== undefined && f.max !== '' ? Number(f.max) : null;
  const out = [];
  for (const rec of records) {
    if (f.tenantId && rec.tenantId !== f.tenantId) continue;
    const names = accountsByTenant?.[rec.tenantId] || {};
    for (const t of Object.values(rec.items || {})) {
      if (f.from && t.date < f.from) continue;
      if (f.to && t.date > f.to) continue;
      if (f.kind && t.kind !== f.kind) continue;
      if (f.status ? t.status !== f.status : (f.hideVoided !== false && /^(DELETED|VOIDED)$/.test(t.status))) continue;
      const lines = t.lines.map((l) => ({ ...l, account: names[l.code] || '' }));
      if (acct && !lines.some((l) => `${l.code} ${l.account}`.toLowerCase().includes(acct))) continue;
      const a = Math.abs(t.amount);
      if (min !== null && a < min) continue;
      if (max !== null && a > max) continue;
      if (q && !`${t.contact} ${t.number} ${t.reference} ${t.narration || ''} ${t.kind} ${lines.map((l) => l.description).join(' ')}`.toLowerCase().includes(q)) continue;
      out.push({ ...t, lines, tenantId: rec.tenantId, company: rec.name });
    }
  }
  out.sort((a, b) => (b.date.localeCompare(a.date)) || String(b.number).localeCompare(String(a.number)));
  return out;
}

const uk = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d || '');
export function toCsv(rows) {
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Company', 'Date', 'Type', 'Number', 'Contact', 'Reference', 'Status', 'Account code', 'Account', 'Description', 'Net', 'Tax', 'Transaction amount'];
  const lines = [head.join(',')];
  for (const t of rows) {
    const ls = t.lines.length ? t.lines : [{ code: '', account: '', description: t.narration || '', net: '', tax: '' }];
    ls.forEach((l, i) => lines.push([t.company, uk(t.date), t.kind, t.number, t.contact, t.reference, t.status, l.code, l.account, l.description, l.net, l.tax, i === 0 ? t.amount : ''].map(esc).join(',')));
  }
  return lines.join('\n');
}
