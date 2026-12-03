// The director's portfolio workbook (properties, lenders, balances, rates, market values) compared with the books.
import { readXlsx } from './xlsx.js';
import { entityNets, entityLabel, entityOwnership, isIncluded, orderedSnapshots, roleResolver, prevMonthEnd, fyStart } from './consolidate.js';
import { GROUP_BY_KEY } from './groups.js';

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = typeof v === 'number' ? v : Number(String(v).replace(/[£,\s]/g, '')); return Number.isFinite(n) ? n : null; };
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function toIso(v) {
  if (!v) return '';
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; // the workbook's text dates are month first
  if ((m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/)) && MON[m[2].toLowerCase()]) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${String(MON[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

// Rows of one sheet -> properties. The header row is the one that starts with "Nickname"; a second loan's columns end in " 2".
export function parsePortfolio(sheetRows) {
  const hi = sheetRows.findIndex((r) => r && r[0] === 'Nickname');
  if (hi < 0) throw new Error('No sheet with a "Nickname" column was found.');
  const seen = {};
  const idx = {};
  sheetRows[hi].forEach((h, i) => {
    if (!h) return;
    const k = String(h).trim();
    seen[k] = (seen[k] || 0) + 1;
    idx[seen[k] > 1 ? `${k} 2` : k] = i;
  });
  const need = ['Owner', 'Estimated MV', 'Lender'];
  for (const n of need) if (idx[n] === undefined) throw new Error(`The sheet has no "${n}" column.`);
  const props = [];
  for (const r of sheetRows.slice(hi + 1)) {
    const nick = r?.[0] && String(r[0]).trim();
    if (!nick || !r[idx.Owner]) continue;
    const g = (n) => (idx[n] === undefined ? null : r[idx[n]] ?? null);
    const lender1 = g('Lender');
    const leased = /sublease|lease/i.test(String(lender1 || '')) || /^n\/?a$/i.test(String(g('Repayment Type') || '')) && !num(g('Mortgage'));
    const mk = (suffix) => {
      const lender = g('Lender' + suffix), bal = num(g('Mortgage' + suffix));
      if (!lender && !bal) return null;
      return {
        lender: lender ? String(lender).trim() : '(lender not stated)', balance: bal || 0, rate: num(g('Effective %' + suffix)),
        repayment: g('Repayment Type' + suffix) ? String(g('Repayment Type' + suffix)) : '', start: toIso(g('Loan Start' + suffix)), fixEnd: toIso(g('Offer End' + suffix)),
      };
    };
    const loans = leased ? [] : [mk(''), mk(' 2')].filter(Boolean);
    const total = num(g('Mortgage Total'));
    if (!leased && total && !loans.reduce((t, l) => t + l.balance, 0)) loans.push({ lender: '(lender not stated)', balance: total, rate: num(g('Effective %')), repayment: '', start: '', fixEnd: '' });
    props.push({
      nickname: nick, address: g('Property Address') ? String(g('Property Address')) : '', owner: g('Owner') ? String(g('Owner')).trim() : '',
      pct: num(g('% Owned')) ?? 1, type: g('Type') ? String(g('Type')) : '', leased,
      mv: num(g('Estimated MV')) || 0, statedMv: num(g('Stated MV')), lastValuation: num(g('Last Valuation- MV')), lastValuationDate: toIso(g('Last Valn Date')),
      rent: num(g('Rent')), interestMonth: leased ? 0 : num(g('Interest/Month')) || 0, loans,
    });
  }
  if (!props.length) throw new Error('The sheet has no properties in it.');
  return props;
}

export function parsePortfolioFile(buf) {
  const wb = readXlsx(buf);
  const pref = ['Data', 'All BTL (raw)'];
  const cands = [...pref.map((n) => wb.sheets.find((s) => s.name === n)).filter(Boolean), ...wb.sheets];
  let err;
  for (const s of cands) { try { return parsePortfolio(s.rows); } catch (e) { err = e; } }
  throw new Error(`Could not find the property list in that workbook. ${err?.message || ''}`);
}

// ---------- matching ----------
const norm = (s) => String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const GENERIC = new Set(['road', 'street', 'avenue', 'lane', 'drive', 'close', 'court', 'the', 'flat', 'and', 'house', 'mortgage', 'loan', 'limited', 'ltd', 'london', 'north', 'south']);
const entName = (s) => norm(s).replace(/\b(limited|ltd|plc|llp|the)\b/g, '').replace(/\s+/g, ' ').trim();

function propKeys(p) {
  const first = String(p.address || '').split(',')[0];
  const words = norm(`${p.nickname} ${first}`).split(' ').filter(Boolean);
  return { nick: norm(p.nickname), words: [...new Set(words.filter((w) => w.length >= 4 && !/^\d/.test(w) && !GENERIC.has(w)))], nums: [...new Set(words.filter((w) => /^\d+$/.test(w)))], lender: norm(p.loans[0]?.lender).split(' ')[0] || '', lenders: [...new Set(p.loans.flatMap((l) => norm(l.lender).split(' ').filter((w) => w.length >= 4 && !GENERIC.has(w) && !['bank', 'trust', 'mortgage', 'lender', 'finance', 'capital', 'home', 'loans'].includes(w)).slice(0, 1)))] };
}
const hasWord = (text, w) => ` ${text} `.includes(` ${w} `);
function score(keys, name) {
  const t = norm(name);
  let s = 0;
  if (keys.nick && ` ${t} `.includes(` ${keys.nick} `)) s += 10;
  for (const w of keys.words) if (hasWord(t, w)) s += 2;
  for (const n of keys.nums) if (hasWord(t, n)) s += 3;
  if (s && keys.lender && keys.lender.length > 2 && hasWord(t, keys.lender)) s += 1;
  return s;
}
// why an account could not be matched: which properties tie for it, or that none of them is named in it
function whyUnmatched(props, keyList, name) {
  const sc = props.map((p, i) => [p.nickname, score(keyList[i], name)]).filter((x) => x[1] >= 2).sort((a, b) => b[1] - a[1]);
  if (sc.length > 1 && sc[0][1] === sc[1][1]) return `fits ${sc.filter((x) => x[1] === sc[0][1]).map((x) => x[0]).join(' and ')} equally well`;
  const lender = props.filter((p, i) => keyList[i].lenders.some((w) => hasWord(norm(name), w)));
  if (lender.length > 1) return `names a lender with ${lender.length} properties (${lender.map((p) => p.nickname).join(', ')})`;
  return 'no property name or lender in the account name matches';
}
// the best property for an account name (null if none is clearly best)
function bestProperty(props, keyList, name) {
  let best = null, tie = false;
  props.forEach((p, i) => {
    const s = score(keyList[i], name);
    if (s < 2) return;
    if (!best || s > best.s) { best = { p, s }; tie = false; } else if (s === best.s) tie = true;
  });
  if (best && !tie) return best.p;
  if (best) return null;
  // no property name in the account name: if only one property in the company has this lender, it is that one
  const t = norm(name);
  const byLender = props.filter((p, i) => keyList[i].lenders.some((w) => hasWord(t, w)));
  return byLender.length === 1 ? byLender[0] : null;
}

const PRO_CHARGE = /\b(fees?|legal|solicitors?|conveyancing|valuations?|surveys?|brokers?|broker|professional|arrangement|facility|admin(istration)?|accountan\w*|audit|commission|penalt\w*|early repayment|erc|exit|redemption|bank charges?)\b/i;
const dim = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
// Interest on a property's loans over the n months ending at asOf. Interest only loans: balance x rate. Repayment loans: the sheet's
// monthly figure is the payment (interest plus capital), so the balance is walked back month by month and the interest is each month's balance x rate.
// A loan with no rate falls back to the sheet's monthly figure.
export function sheetInterestFor(p, asOf, n) {
  if (p.leased || !p.loans.length) return { total: 0, method: '' };
  const prevEnd = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
  const ioInt = p.loans.filter((l) => !/repay/i.test(l.repayment) && l.rate).reduce((t, l) => t + (l.balance * l.rate) / 12, 0);
  const rep = p.loans.filter((l) => /repay/i.test(l.repayment) && l.rate);
  const repBal = rep.reduce((t, l) => t + l.balance, 0);
  const pay = Math.max(0, p.interestMonth - ioInt); // what the sheet's monthly figure says is paid on the repayment loans together
  let total = 0, fallback = false;
  for (const l of p.loans) {
    if (!l.rate) { fallback = true; continue; }
    const isRep = /repay/i.test(l.repayment);
    const P = isRep && repBal ? (pay * l.balance) / repBal : 0;
    let bal = l.balance, m = asOf;
    for (let j = 0; j < n; j++) {
      const prev = prevEnd(m);
      const from = l.start && l.start > prev ? l.start : prev; // the loan did not exist before its start date
      const f = Math.max(0, Math.min(1, (Date.parse(m) - Date.parse(from)) / 86400000 / dim(m)));
      const opening = isRep && P ? (bal + P) / (1 + l.rate / 12) : bal;
      total += opening * (l.rate / 12) * f;
      if (f < 1 && l.start && l.start > prev) break;
      bal = opening; m = prev;
    }
  }
  if (fallback) {
    const noRate = p.loans.filter((l) => !l.rate);
    const share = p.loans.length ? noRate.reduce((t, l) => t + l.balance, 0) / (p.loans.reduce((t, l) => t + l.balance, 0) || 1) : 0;
    total += p.interestMonth * share * n;
  }
  return { total, method: rep.length ? 'repayment' : 'interest only' };
}
const round2 = (n) => Math.round(n * 100) / 100;

export function comparePortfolio(portfolio, snaps, cfg, mapping, asOf, months, tol = 1) {
  const n = Math.max(1, Math.min(24, Math.floor(months) || 12));
  const ordered = orderedSnapshots(snaps, cfg);
  const roleOf = roleResolver(ordered, asOf, mapping);
  const ownerMap = portfolio.ownerMap || {}, nominalMap = portfolio.nominalMap || {};
  const start = (() => { let m = asOf; for (let i = 0; i < n; i++) m = prevMonthEnd(m); return m; })(); // end of the month before the period
  const ents = ordered.map((snap) => ({ snap, id: snap.tenantId, label: entityLabel(cfg, snap), key: entName(entityLabel(cfg, snap)), included: isIncluded(cfg, snap), ownership: entityOwnership(cfg, snap) }));

  // which company owns each sheet owner name
  const owners = [...new Set(portfolio.properties.map((p) => p.owner))];
  const ownerEnt = {};
  for (const o of owners) {
    if (ownerMap[o] !== undefined) { ownerEnt[o] = ownerMap[o] || null; continue; }
    const k = entName(o);
    const exact = ents.filter((e) => e.key === k);
    if (exact.length === 1) { ownerEnt[o] = exact[0].id; continue; }
    const near = ents.filter((e) => e.key && k && (e.key.startsWith(k + ' ') || k.startsWith(e.key + ' ')));
    ownerEnt[o] = near.length === 1 ? near[0].id : null;
  }

  // book side: mortgage balances at the date, and interest over the period
  const book = {};
  for (const e of ents) {
    const role = roleOf(e.snap);
    const at = entityNets(e.snap, asOf, mapping, role);
    const b = { hasData: !!at, mort: [], interest: [], other: [], fin: 0 };
    book[e.id] = b;
    if (!at) continue;
    for (const l of at.lines) {
      const g = GROUP_BY_KEY[l.group];
      if (l.group === 'MORT' || (g?.stmt === 'bs' && g.section === 'liabilities' && l.group !== 'IC_PAY' && l.group !== 'DIRLOAN' && l.group !== 'HEART' && /mortgage/i.test(l.name))) {
        if (Math.abs(l.net) > 0.005) b.mort.push({ id: l.id, code: e.snap.accounts[l.id]?.code || '', name: l.name, balance: round2(-l.net), grp: l.group });
      }
    }
    const series = {}; // per finance cost account, the cost in each month of the period (oldest first)
    let m = asOf, ok = true;
    for (let j = 0; j < n; j++) {
      const cur = entityNets(e.snap, m, mapping, role);
      const prev = prevMonthEnd(m);
      const needPrev = prev >= fyStart(m, e.snap.fyEndMonth, e.snap.fyEndDay);
      const before = needPrev ? entityNets(e.snap, prev, mapping, role) : null;
      if (!cur || (needPrev && !before)) { ok = false; break; }
      const mine = {};
      for (const l of cur.lines) if (l.group === 'FIN') mine[l.id] = { name: l.name, net: l.net };
      for (const l of before?.lines || []) if (l.group === 'FIN') mine[l.id] = { name: l.name, net: (mine[l.id]?.net || 0) - l.net };
      for (const [id, v] of Object.entries(mine)) { series[id] = series[id] || { name: v.name, by: Array(n).fill(0) }; series[id].by[n - 1 - j] = v.net; }
      m = prev;
    }
    b.hasInterest = ok;
    b.monthly = Array(n).fill(0);
    if (ok) for (const [id, v] of Object.entries(series)) {
      const total = v.by.reduce((t, x) => t + x, 0);
      b.fin += total;
      v.by.forEach((x, i) => { b.monthly[i] += x; });
      if (Math.abs(total) <= 0.005) continue;
      // everything in Interest and finance costs counts as interest, even large lumpy amounts that look like interest adjustments, unless the description says some other professional charge
      const regular = !PRO_CHARGE.test(v.name);
      const nz = v.by.filter((x) => Math.abs(x) > 0.005);
      (regular ? b.interest : b.other).push({ id, code: e.snap.accounts[id]?.code || '', name: v.name, amount: round2(total), months: nz.length });
    }
  }

  const outside = { properties: [], mv: 0, mvShare: 0 };
  const entities = [];
  for (const e of ents) {
    const props = portfolio.properties.filter((p) => ownerEnt[p.owner] === e.id).map((p) => {
      const ov = portfolio.balanceMap?.[p.nickname];
      if (!Number.isFinite(ov) || p.leased) return p;
      const orig = p.loans.reduce((t, l) => t + l.balance, 0);
      const loans = p.loans.length
        ? p.loans.map((l) => ({ ...l, balance: orig ? (l.balance * ov) / orig : l.balance + (l === p.loans[0] ? ov : 0) }))
        : [{ lender: '(lender not stated)', balance: ov, rate: null, repayment: '', start: '', fixEnd: '' }];
      return { ...p, loans, overridden: true, workbookBalance: round2(orig) };
    });
    const b = book[e.id];
    if (!props.length && !b.mort.length) continue;
    const keys = props.map(propKeys);
    const bucket = new Map(props.map((p) => [p.nickname, { mort: [] }]));
    const sharedMap = new Map();
    const nominals = [];
    const loose = { mort: [] };
    for (const acct of b.mort) {
      const key = `${e.id}|${acct.id}`;
      const man = nominalMap[key] === undefined ? null : [].concat(nominalMap[key]);
      let assigned = [], manual = !!man;
      if (man) assigned = man.filter((x) => x === '-' || props.some((p) => p.nickname === x));
      else { const p = bestProperty(props, keys, acct.name); if (p) assigned = [p.nickname]; }
      const rec = { key, code: acct.code, name: acct.name, balance: acct.balance, assigned, manual };
      nominals.push(rec);
      if (assigned.includes('-')) continue;
      if (!assigned.length) loose.mort.push({ ...acct, key, why: whyUnmatched(props, keys, acct.name) });
      else if (assigned.length === 1) bucket.get(assigned[0]).mort.push(acct);
      else {
        const gk = [...assigned].sort().join('|');
        if (!sharedMap.has(gk)) sharedMap.set(gk, { nicks: [...assigned].sort(), nominals: [] });
        sharedMap.get(gk).nominals.push({ ...acct, key });
      }
    }
    const inShared = new Set([...sharedMap.values()].flatMap((g) => g.nicks));
    const rows = props.map((p) => {
      const bk = bucket.get(p.nickname);
      const sheetBal = round2(p.loans.reduce((t, l) => t + l.balance, 0));
      const bookBal = round2(bk.mort.reduce((t, a) => t + a.balance, 0));
      const si = sheetInterestFor(p, asOf, n);
      const sheetInt = round2(si.total);
      const activeMonths = p.interestMonth ? round2(sheetInt / p.interestMonth) : 0;
      const wr = sheetBal ? p.loans.reduce((t, l) => t + l.balance * (l.rate || 0), 0) / sheetBal : null;
      return {
        nickname: p.nickname, overridden: !!p.overridden, workbookBalance: p.workbookBalance ?? null, address: p.address, type: p.type, pct: p.pct, leased: p.leased, loans: p.loans, rent: p.rent,
        mv: p.mv, mvShare: round2(p.mv * p.pct), lastValuation: p.lastValuation, lastValuationDate: p.lastValuationDate, statedMv: p.statedMv,
        ltv: p.mv ? sheetBal / p.mv : null, rate: wr, interestMonth: p.interestMonth, activeMonths, interestMethod: si.method,
        sheetBalance: sheetBal, bookBalance: bookBal, balanceDiff: round2(bookBal - sheetBal), balanceTies: Math.abs(bookBal - sheetBal) <= tol, hasBook: bk.mort.length > 0 || inShared.has(p.nickname), shared: inShared.has(p.nickname),
        bookNominals: bk.mort, sheetInterest: sheetInt,
      };
    });
    const sum = (f) => round2(rows.reduce((t, r) => t + f(r), 0));
    const byNick = Object.fromEntries(rows.map((r) => [r.nickname, r]));
    const shared = [...sharedMap.values()].map((g) => {
      const sheetBalance = round2(g.nicks.reduce((t, k) => t + (byNick[k]?.sheetBalance || 0), 0));
      const bookBalance = round2(g.nominals.reduce((t, a) => t + a.balance, 0));
      return { ...g, sheetBalance, bookBalance, diff: round2(bookBalance - sheetBalance), ties: Math.abs(bookBalance - sheetBalance) <= tol };
    });
    const looseBal = round2(loose.mort.reduce((t, a) => t + a.balance, 0));
    const sharedBal = round2(shared.reduce((t, g) => t + g.bookBalance, 0));
    const regInt = round2(b.interest.reduce((t, a) => t + a.amount, 0));
    const t = {
      sheetBalance: sum((r) => r.sheetBalance), bookBalance: round2(sum((r) => r.bookBalance) + looseBal + sharedBal),
      sheetInterest: sum((r) => r.sheetInterest), bookInterest: regInt,
      mv: sum((r) => r.mv), mvShare: sum((r) => r.mvShare),
    };
    t.balanceDiff = round2(t.bookBalance - t.sheetBalance); t.interestDiff = round2(t.bookInterest - t.sheetInterest);
    t.balanceTies = Math.abs(t.balanceDiff) <= tol;
    entities.push({ id: e.id, label: e.label, included: e.included, ownership: e.ownership, hasData: b.hasData, hasInterest: b.hasInterest, owners: owners.filter((o) => ownerEnt[o] === e.id), properties: rows, looseMortgages: loose.mort, sharedAccounts: shared, nominals, totals: t, finTotal: round2(b.fin), regularAccounts: b.interest, oneOffAccounts: b.other.sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount)), oneOff: round2(b.fin - regInt), monthly: (b.monthly || []).map(round2) });
  }
  // how the books total on this page differs from the Mortgages line on the balance sheet
  const rec = { rows: [], ignored: 0, outsideGroup: 0, share: 0, page: 0, bs: 0 };
  for (const en of entities) {
    if (!en.included) continue;
    const b = book[en.id];
    const all = round2(b.mort.reduce((t, a) => t + a.balance, 0));
    const inMort = round2(b.mort.filter((a) => a.grp === 'MORT').reduce((t, a) => t + a.balance, 0));
    const ignoredAccts = en.nominals.filter((x) => x.assigned.includes('-'));
    const ignored = round2(ignoredAccts.reduce((t, a) => t + a.balance, 0));
    const other = round2(all - inMort);
    const page = round2(all - ignored), bs = round2(inMort * en.ownership), share = round2(bs - inMort);
    rec.page += page; rec.bs += bs; rec.ignored += ignored; rec.outsideGroup += other; rec.share += share;
    if (Math.abs(page - bs) > 0.5) rec.rows.push({ id: en.id, label: en.label, page, bs, diff: round2(bs - page), ownership: en.ownership, ignored, ignoredNames: ignoredAccts.map((a) => a.name), other, otherNames: b.mort.filter((a) => a.grp !== 'MORT').map((a) => `${a.code ? a.code + ' ' : ''}${a.name}`), share });
  }
  for (const k of ['page', 'bs', 'ignored', 'outsideGroup', 'share']) rec[k] = round2(rec[k]);
  const unmappedOwners = [];
  for (const o of owners) {
    if (ownerEnt[o]) continue;
    const ps = portfolio.properties.filter((p) => p.owner === o);
    unmappedOwners.push({ owner: o, properties: ps.map((p) => p.nickname), mv: ps.reduce((t, p) => t + p.mv * p.pct, 0), balance: ps.reduce((t, p) => t + p.loans.reduce((a, l) => a + l.balance, 0), 0) });
    for (const p of ps) { outside.properties.push(p.nickname); outside.mv += p.mv; outside.mvShare += p.mv * p.pct; }
  }
  const inGroup = entities.filter((e) => e.included);
  const totals = {
    mvShare: round2(inGroup.reduce((t, e) => t + e.totals.mvShare, 0)), sheetBalance: round2(inGroup.reduce((t, e) => t + e.totals.sheetBalance, 0)), bookBalance: round2(inGroup.reduce((t, e) => t + e.totals.bookBalance, 0)),
    sheetInterest: round2(inGroup.reduce((t, e) => t + e.totals.sheetInterest, 0)), bookInterest: round2(inGroup.reduce((t, e) => t + e.totals.bookInterest, 0)),
  };
  totals.balanceDiff = round2(totals.bookBalance - totals.sheetBalance); totals.interestDiff = round2(totals.bookInterest - totals.sheetInterest);
  return {
    reconcile: rec, asOf, months: n, periodStart: start, tolerance: tol, entities, unmappedOwners, outsideGroup: { ...outside, mv: round2(outside.mv), mvShare: round2(outside.mvShare) }, totals,
    entityChoices: ents.map((e) => ({ id: e.id, label: e.label })), allProperties: portfolio.properties.map((p) => ({ nickname: p.nickname, owner: p.owner })), ownerMap: ownerEnt,
  };
}
