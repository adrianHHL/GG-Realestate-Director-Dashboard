// Demo data: 18 fictional UK entities so the dashboard can be reviewed before Xero is connected.
// Deliberately includes two intercompany differences so the checks have something to show.
import { listSnapshots, saveSnapshot, saveConfig, getConfig } from './store.js';
import { saveTx, listTx } from './transactions.js';
import { prevMonthEnd, fyStart } from './consolidate.js';

const NAMES = [
  'Holdings', 'Retail', 'Wholesale', 'Logistics', 'Property', 'Foods', 'Engineering', 'Digital', 'Marine',
  'Construction', 'Energy', 'Healthcare', 'Education', 'Hospitality', 'Media', 'Leasing', 'Consulting', 'Services',
].map((n) => `Harbourside ${n} Ltd`);

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r2 = (n) => Math.round(n * 100) / 100;

const ACCOUNTS = [
  ['200', 'Sales', 'SALES', 'REVENUE'],
  ['260', 'Other revenue', 'OTHERINCOME', 'REVENUE'],
    ['310', 'Cost of goods sold', 'DIRECTCOSTS', 'EXPENSE'],
  ['311', 'Buildings insurance', 'DIRECTCOSTS', 'EXPENSE'],
  ['312', 'Legal fees', 'DIRECTCOSTS', 'EXPENSE'],
  ['313', 'Council tax', 'DIRECTCOSTS', 'EXPENSE'],
  ['314', 'Managing agent fees', 'DIRECTCOSTS', 'EXPENSE'],
  ['315', 'Ground rent', 'DIRECTCOSTS', 'EXPENSE'],
  ['316', 'Letting fees', 'DIRECTCOSTS', 'EXPENSE'],
  ['317', 'Licences', 'DIRECTCOSTS', 'EXPENSE'],
  ['318', 'Cleaning', 'DIRECTCOSTS', 'EXPENSE'],
  ['319', 'R&M - roofing', 'DIRECTCOSTS', 'EXPENSE'],
  ['438', 'Loan arrangement fee', 'DIRECTCOSTS', 'EXPENSE'],
  ['477', 'Salaries and wages', 'OVERHEADS', 'EXPENSE'],
  ['469', 'Rent', 'OVERHEADS', 'EXPENSE'],
  ['472', 'Repairs and maintenance', 'OVERHEADS', 'EXPENSE'],
  ['473', 'Light and heat', 'OVERHEADS', 'EXPENSE'],
  ['474', 'Tenancy costs', 'OVERHEADS', 'EXPENSE'],
  ['461', 'Professional fees', 'OVERHEADS', 'EXPENSE'],
    ['416', 'Depreciation', 'DEPRECIATN', 'EXPENSE'],
  ['437', 'Interest expense', 'EXPENSE', 'EXPENSE'],
  ['505', 'Corporation tax charge', 'EXPENSE', 'EXPENSE'],
  ['090', 'Business bank account', 'BANK', 'ASSET'],
  ['610', 'Accounts receivable', 'CURRENT', 'ASSET', 'DEBTORS'],
  ['620', 'Prepayments', 'PREPAYMENT', 'ASSET'],
    ['710', 'Plant and equipment', 'FIXED', 'ASSET'],
  ['711', 'Freehold property - 12 High Street - Cost', 'FIXED', 'ASSET'],
  ['712', 'Freehold property - 12 High Street - Accumulated depreciation', 'FIXED', 'ASSET'],
  ['715', 'Room 1 Deerswood - Cost', 'FIXED', 'ASSET'],
  ['716', 'Room 3 Deerswood - Cost', 'FIXED', 'ASSET'],
  ['717', 'Motor Vehicles - Cost', 'FIXED', 'ASSET'],
  ['713', '48 Montague Street cost', 'FIXED', 'ASSET'],
  ['714', '48 Montague Street accumulated depreciation', 'FIXED', 'ASSET'],
  ['730', 'Investment in subsidiaries', 'NONCURRENT', 'ASSET'],
  ['800', 'Accounts payable', 'CURRLIAB', 'LIABILITY', 'CREDITORS'],
  ['820', 'VAT', 'CURRLIAB', 'LIABILITY'],
  ['860', 'Corporation tax payable', 'CURRLIAB', 'LIABILITY'],
    ['900', 'Bank loan', 'TERMLIAB', 'LIABILITY'],
  ['970', 'Share capital', 'EQUITY', 'EQUITY'],
  ['960', 'Retained earnings', 'EQUITY', 'EQUITY', 'RETAINEDEARNINGS'],
];

export function seedDemo() {
  if (listSnapshots().length) return false;

  const now = new Date();
  const months = [];
  let m = prevMonthEnd(now.toISOString().slice(0, 10));
  for (let i = 0; i < 25; i++) { months.unshift(m); m = prevMonthEnd(m); }

  const rand = rng(20261025);
  const subs = NAMES.slice(1).map((name, k) => ({
    name,
    base: 40000 + rand() * 520000,
    cos: 0.32 + rand() * 0.3,
    staff: 0.12 + rand() * 0.12,
    other: 0.06 + rand() * 0.06,
    growth: -0.004 + rand() * 0.02,
    loan: Math.round((40000 + rand() * 360000) / 1000) * 1000,
    capital: Math.round((100 + rand() * 4900) / 100) * 100,
    own: k === 3 || k === 9 ? 0.5 : 1,
    k,
  }));
  const parent = { name: NAMES[0], base: 70000, cos: 0.0, staff: 0.3, other: 0.12, growth: 0.002, capital: 1000 };
  const all = [parent, ...subs];

  // Monthly P&L per entity
  const flows = all.map((e, i) => months.map((mo, idx) => {
    const season = 1 + 0.08 * Math.sin((idx + i) / 1.9);
    const rev = e.base * (1 + e.growth * idx) * season * (0.97 + rand() * 0.06);
    const dep = (i === 0 ? 1500 : 800 + (i % 5) * 400);
    const interest = i === 0 ? 0 : e.loan * 0.0045;
    return {
      rev: rev,
      other: rev * 0.01,
      cos: rev * e.cos,
      staff: rev * e.staff,
      rent: rev * (e.other * 0.55),
      prof: rev * (e.other * 0.45),
      dep, interest,
      mgmt: i === 0 ? 0 : rev * 0.02,
    };
  }));

  const capitalTotal = subs.reduce((t, s) => t + s.own * s.capital, 0); // parent pays for its share only

  // loans between two subsidiaries (matched), plus the deliberate mismatches below
  const sideLoans = [{ from: 1, to: 2, amount: 25000 }, { from: 3, to: 5, amount: 40000 }];
  const LOAN_MISMATCH = { company: 7, amount: 1250, fromMonth: 6 };
  const CHARGE_MISMATCH = { company: 4, amount: 18, fromMonth: 1 };

  all.forEach((e, i) => {
    const acct = {};
    for (const [code, name, type, cls, system] of ACCOUNTS) {
      acct[`demo-${i}-${code}`] = { code, name, type, cls, system: system || '' };
    }
    // One intercompany account per counterparty, as real books usually have
    const pad = (n) => String(n).padStart(2, '0');
    const sh = (x) => x.name.replace(/ Ltd$/, '');
    const extra = [];
    if (i === 0) {
      subs.forEach((_, k) => {
        extra.push([`640.${pad(k + 1)}`, `Intercompany loan - ${sh(all[k + 1])}`, 'CURRENT', 'ASSET']);
        extra.push([`270.${pad(k + 1)}`, `Management charges - intercompany - ${sh(all[k + 1])}`, 'REVENUE', 'REVENUE']);
      });
    } else {
      extra.push(['840', `Intercompany loan from ${sh(parent)}`, 'CURRLIAB', 'LIABILITY']);
      extra.push(['480', `Management charge - intercompany - ${sh(parent)}`, 'OVERHEADS', 'EXPENSE']);
    }
    if (i > 0 && i % 3 === 0) extra.push(['910', 'Commercial mortgage - head office', 'TERMLIAB', 'LIABILITY']);
    if (i === 6) extra.push(['911', 'Mortgage - warehouse', 'TERMLIAB', 'LIABILITY']);
    for (const sl of sideLoans) {
      if (sl.from === i) extra.push(['641', `Intercompany loan to ${sh(all[sl.to])}`, 'CURRENT', 'ASSET']);
      if (sl.to === i) extra.push(['841', `Intercompany loan from ${sh(all[sl.from])}`, 'CURRLIAB', 'LIABILITY']);
    }
    for (const [code, name, type, cls] of extra) acct[`demo-${i}-${code}`] = { code, name, type, cls, system: '' };
    const snapshot = {
      tenantId: `demo-org-${String(i + 1).padStart(2, '0')}`,
      name: e.name,
      currency: 'GBP',
      fyEndMonth: 12,
      fyEndDay: 31,
      syncedAt: new Date().toISOString(),
      accounts: acct,
      months: {},
    };
    const cash0 = e.base * 4;
    const fa0 = e.base * 3;
    let cumDep = 0, cumProfit = 0;

    months.forEach((mo, idx) => {
      const start = fyStart(mo, 12, 31);
      const ytd = { rev: 0, other: 0, cos: 0, staff: 0, rent: 0, prof: 0, dep: 0, interest: 0, mgmt: 0 };
      months.forEach((m2, j) => {
        if (j <= idx && m2 >= start) for (const k of Object.keys(ytd)) ytd[k] += flows[i][j][k];
      });
      const cur = flows[i][idx];
      cumDep += cur.dep;
      const mg = (j) => { let t = 0; months.forEach((m2, q) => { if (q <= idx && m2 >= start) t += flows[j][q].mgmt; }); return t; };
      const chargeBooked = (j) => (j === CHARGE_MISMATCH.company && idx >= CHARGE_MISMATCH.fromMonth ? mg(j) - CHARGE_MISMATCH.amount : mg(j));
      const loanBooked = (j) => (j === LOAN_MISMATCH.company && idx >= LOAN_MISMATCH.fromMonth ? all[j].loan - LOAN_MISMATCH.amount : all[j].loan);
      const mgmtIncomeBooked = i === 0 ? subs.reduce((t, _, k) => t + chargeBooked(k + 1), 0) : 0;
      const profitYtd = ytd.rev + ytd.other + mgmtIncomeBooked - ytd.cos - ytd.staff - ytd.rent - ytd.prof - ytd.dep - ytd.interest - ytd.mgmt;
      const tax = Math.max(0, profitYtd) * 0.25;
      cumProfit += cur.rev * 0.05;

      const net = {};
      const put = (code, v) => { net[`demo-${i}-${code}`] = (net[`demo-${i}-${code}`] || 0) + v; };
      put('200', -ytd.rev);
      put('260', -ytd.other);
      put('310', ytd.cos * 0.45);
      put('311', ytd.cos * 0.08);
      put('312', ytd.cos * 0.04);
      put('313', ytd.cos * 0.07);
      put('314', ytd.cos * 0.1);
      put('315', ytd.cos * 0.05);
      put('316', ytd.cos * 0.06);
      put('317', ytd.cos * 0.03);
      put('318', ytd.cos * 0.06);
      put('319', ytd.cos * 0.06);
      put('477', ytd.staff);
      put('469', ytd.rent * 0.5);
      put('472', ytd.rent * 0.2);
      put('473', ytd.rent * 0.15);
      put('474', ytd.rent * 0.15);
      put('461', ytd.prof);
      put('416', ytd.dep);
      put('437', ytd.interest * 0.9);
      put('438', ytd.interest * 0.1);
      put('505', tax);
      put('090', cash0 + cumProfit);
      put('610', cur.rev * 1.25);
      put('620', (cur.rent + cur.prof) * 1.5);
      put('710', fa0 - cumDep);
      put('711', 350000 + i * 15000); put('712', -(14000 + i * 600) * (1 + idx / 12));
      put('715', 90000 + i * 1000); put('716', 85000 + i * 1000); put('717', 30000 + i * 500);
      put('713', 520000 + i * 9000); put('714', -(20000 + i * 800) * (1 + idx / 12));
      put('800', -(cur.cos + cur.staff * 0.2) * 0.9);
      put('820', -cur.rev * 0.2 * 0.33);
      put('860', -tax * 0.6);
      const pad2 = (n) => String(n).padStart(2, '0');
      if (i === 0) {
        subs.forEach((_, k) => {
          put(`640.${pad2(k + 1)}`, loanBooked(k + 1));
          put(`270.${pad2(k + 1)}`, -chargeBooked(k + 1));
        });
        put('730', capitalTotal);
        put('970', -e.capital);
      } else {
        put('840', -e.loan);
        put('480', ytd.mgmt);
        put('900', -e.loan * 0.5);
        if (i % 3 === 0) put('910', -(180000 + i * 20000) + idx * 1500);
        if (i === 6) put('911', -95000 + idx * 800);
        put('970', -e.capital);
      }
      for (const sl of sideLoans) {
        if (sl.from === i) put('641', sl.amount);
        if (sl.to === i) put('841', -sl.amount);
      }
      const total = Object.values(net).reduce((a, b) => a + b, 0);
      put('960', -total); // retained earnings balances the books

      snapshot.months[mo] = Object.entries(net).map(([id, v]) => (v >= 0 ? [id, r2(v), 0] : [id, 0, r2(-v)]));
    });
    saveSnapshot(snapshot);
  });

  const cfg = getConfig();
  const entities = {};
  all.forEach((e, i) => { entities[`demo-org-${String(i + 1).padStart(2, '0')}`] = { ownership: i === 0 ? 1 : subs[i - 1].own, include: true }; });
  saveConfig({ groupName: 'Harbourside Group (demo)', tolerance: cfg.tolerance, entities });
  return true;
}

// A small set of made-up transactions so the Transactions page can be tried without Xero: each month every company
// has a rent invoice, a managing agent bill, a repair paid from the bank and a rent receipt.
export function seedDemoTransactions() {
  if (listTx().length) return false;
  const snaps = listSnapshots();
  snaps.forEach((sn, i) => {
    const items = {};
    const months = Object.keys(sn.months || {}).sort();
    months.forEach((mo, k) => {
      const y = mo.slice(0, 7), r = (n) => Math.round(n * 100) / 100;
      const rent = 20000 + ((i * 7919 + k * 1031) % 15000);
      const add = (key, t) => { items[`${key}:${sn.tenantId}-${mo}`] = { id: `${sn.tenantId}-${mo}-${key}`, tenantId: sn.tenantId, due: '', number: '', reference: '', contact: '', status: 'PAID', currency: 'GBP', paid: 0, updated: mo, ...t }; };
      add('inv', { src: 'invoice', kind: 'Sales invoice', date: `${y}-01`, number: `INV-${100 + k}`, contact: 'Tenants (rent roll)', amount: r(rent * 1.0), lines: [{ code: '200', description: `Rent ${y}`, qty: 1, unit: r(rent), net: r(rent), tax: 0 }] });
      add('pay', { src: 'payment', kind: 'Payment received', date: `${y}-20`, number: `INV-${100 + k}`, contact: 'Tenants (rent roll)', reference: 'Rent', amount: r(rent * 0.9), lines: [] });
      add('bill', { src: 'invoice', kind: 'Bill', date: `${y}-05`, number: `MA-${k + 1}`, contact: 'Timberfield Property Management', amount: -r(rent * 0.02), lines: [{ code: '314', description: `Rent collection fee ${y}`, qty: 1, unit: r(rent * 0.02), net: -r(rent * 0.02), tax: 0 }] });
      add('spend', { src: 'bank', kind: 'Bank payment', date: `${y}-12`, contact: 'City Roofing Ltd', reference: 'Repair', bank: 'Business bank account', amount: -r(rent * 0.05), lines: [{ code: '319', description: 'Roof repair', qty: 1, unit: r(rent * 0.05), net: -r(rent * 0.05), tax: 0 }] });
      add('rcpt', { src: 'bank', kind: 'Bank receipt', date: `${y}-15`, contact: 'Tenants (rent roll)', reference: 'Rent received', bank: 'Business bank account', amount: r(rent), lines: [{ code: '200', description: `Rent received ${y}`, qty: 1, unit: r(rent), net: r(rent), tax: 0 }] });
    });
    saveTx({ tenantId: sn.tenantId, name: sn.name, since: months[0] || '', syncedAt: new Date().toISOString(), items, lastRun: {} });
  });
  // a pretend management company that invoices some of the companies each month
  const items = {};
  const mos = Object.keys(snaps[0]?.months || {}).sort();
  mos.forEach((mo, k) => ['Harbourside Construction Ltd', 'Harbourside Media Ltd', 'Cass Family Trust'].forEach((who, j) => {
    const net = 400 + j * 150 + (k % 3) * 25;
    items[`inv:wc-${mo}-${j}`] = { id: `wc-${mo}-${j}`, src: 'invoice', tenantId: 'demo-westchester', kind: 'Sales invoice', date: mo.slice(0, 8) + '10', due: '', number: `WC-${k * 3 + j + 1}`, reference: '', contact: who, status: 'PAID', currency: 'GBP', amount: net * 1.2, paid: 0, updated: mo, lines: [{ code: '200', description: 'Management charge', qty: 1, unit: net, net, tax: net * 0.2 }] };
  }));
  // a pretend managing agent that invoices the first few companies the same fees their own books show (one is deliberately a bit different)
  const tfItems = {};
  listTx().filter((rec) => rec.tenantId !== 'demo-westchester').sort((a, b) => a.name.localeCompare(b.name)).slice(0, 3).forEach((rec, j) => {
    for (const [k, b] of Object.entries(rec.items || {})) {
      if (!k.startsWith('bill:')) continue;
      const fee = Math.abs(b.lines[0]?.net ?? b.amount);
      if (j === 1 && !b.lines[1]) { b.lines.push({ code: '314', description: 'Repairs recharge', qty: 1, unit: 250, net: -250, tax: 0 }); b.amount -= 250; saveTx(rec); } // a landlord bill with an extra line
      const net = j === 2 && b.date.endsWith('-05') && b.date.slice(0, 7) === mos[mos.length - 1].slice(0, 7) ? Math.round((fee + 25) * 100) / 100 : fee;
      tfItems[`inv:tf-${rec.tenantId}-${b.date}`] = { id: `tf-${rec.tenantId}-${b.date}`, src: 'invoice', tenantId: 'demo-timberfield', kind: 'Sales credit note', date: b.date, due: '', number: b.number, reference: '', contact: rec.name, status: 'PAID', currency: 'GBP', amount: -net, paid: 0, updated: b.date, lines: [{ code: '200', description: b.lines[0]?.description || 'Rent collection fee', qty: 1, unit: -net, net: -net, tax: 0 }] };
    }
  });
  saveTx({ tenantId: 'demo-timberfield', name: 'Timberfield Property Management Ltd', since: mos[0] || '', syncedAt: new Date().toISOString(), items: tfItems, lastRun: {} });
  saveTx({ tenantId: 'demo-westchester', name: 'Westchester Management Ltd', since: mos[0] || '', syncedAt: new Date().toISOString(), items, lastRun: {} });
  return true;
}
