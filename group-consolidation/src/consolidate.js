// Consolidation engine. Pure functions: snapshots + mapping + config in, statements out.
// Sign convention internally: net = debit - credit. All trial balances therefore sum to zero.
import { GROUPS, GROUP_BY_KEY, ELIM_KEYS, DIFF_PL, DIFF_BS, resolveGroup, PREMISES_CATEGORIES, PREMISES_OTHER, premisesCategory, fixedAssetBuilding, parseBuildingRules } from './groups.js';

const DAY = 86400000;
const utc = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const iso = (t) => new Date(t).toISOString().slice(0, 10);

export function monthEnd(year, month1) { return iso(Date.UTC(year, month1, 0)); }
export function prevMonthEnd(asOf) {
  const t = utc(asOf);
  const d = new Date(t);
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
}

// Start of the financial year containing asOf, given the organisation's year-end.
export function fyStart(asOf, fyEndMonth = 12, fyEndDay = 31) {
  const t = utc(asOf);
  const y = new Date(t).getUTCFullYear();
  const lastDay = new Date(Date.UTC(y, fyEndMonth, 0)).getUTCDate();
  let end = Date.UTC(y, fyEndMonth - 1, Math.min(fyEndDay, lastDay));
  if (end >= t) {
    const ly = y - 1;
    const ld = new Date(Date.UTC(ly, fyEndMonth, 0)).getUTCDate();
    end = Date.UTC(ly, fyEndMonth - 1, Math.min(fyEndDay, ld));
  }
  return iso(end + DAY);
}
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY) + 1;

// Holding companies are worked out from the data, not set by hand: a company with a balance on
// "Investment in subsidiaries" is a holder. Share capital in the other companies is treated as subsidiary
// capital and eliminated against that investment. If nobody holds an investment, nothing is eliminated this way.
export function roleResolver(snaps, asOf, mapping) {
  const holders = new Set();
  for (const sn of snaps) {
    const rows = sn.months?.[asOf];
    if (!rows) continue;
    for (const [id, dr, cr] of rows) {
      const a = { ...(sn.accounts[id] || { name: id, type: '', cls: '', system: '' }), id };
      if (Math.abs(dr - cr) > 0.005 && resolveGroup(a, sn.tenantId, 'holding', mapping).group === 'INVEST') { holders.add(sn.tenantId); break; }
    }
  }
  return (snap) => (holders.size === 0 || holders.has(snap.tenantId) ? 'holding' : 'subsidiary');
}

// Share of the entity the group owns: 100% unless set otherwise.
export function entityOwnership(cfg, snap) {
  const o = Number(cfg.entities[snap.tenantId]?.ownership);
  return Number.isFinite(o) && o > 0 && o <= 1 ? o : 1;
}

// Short column names: first word, adding words only where two names would otherwise clash.
const SUFFIXES = new Set(['ltd', 'limited', 'llp', 'plc', 'inc', 'llc', 'lp', 'co', 'company']);
export function shortNames(labels) {
  const clean = labels.map((l) => {
    const t = String(l).split(/\s+/).filter(Boolean);
    const c = t.filter((w, i) => i === 0 || !SUFFIXES.has(w.toLowerCase().replace(/[.,]/g, '')));
    return c.length ? c : t;
  });
  // A name that starts with a number (a street address such as "48 Montague") is not told apart by the number alone.
  const n = clean.map((t) => (/^\d+[a-z]?$/i.test(t[0]) && t.length > 1 ? 2 : 1));
  for (let round = 0; round < 12; round++) {
    const names = clean.map((t, i) => t.slice(0, n[i]).join(' ').toLowerCase());
    const counts = {};
    names.forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
    let changed = false;
    names.forEach((x, i) => { if (counts[x] > 1 && n[i] < clean[i].length) { n[i]++; changed = true; } });
    if (!changed) break;
  }
  return clean.map((t, i) => t.slice(0, n[i]).join(' '));
}
const NA_KEYS = ['FA', 'INVEST', 'AR', 'OCA', 'CASH', 'IC_REC', 'AP', 'OCL', 'LTL', 'MORT', 'DIRLOAN', 'HEART', 'IC_PAY'];

export function entityLabel(cfg, snap) {
  return cfg.entities[snap.tenantId]?.alias || snap.name;
}
export function isIncluded(cfg, snap) {
  return cfg.entities[snap.tenantId]?.include !== false;
}

// Sorted entity list (alphabetical, stable) used everywhere.
export function orderedSnapshots(snaps, cfg) {
  return [...snaps].sort((a, b) => entityLabel(cfg, a).localeCompare(entityLabel(cfg, b)));
}

// Net per group line for one entity at one date.
export function entityNets(snap, asOf, mapping, role) {
  const rows = snap.months?.[asOf];
  if (!rows) return null;
  const nets = {};
  const unmapped = [];
  const lines = []; // every account, so a statement line can be expanded into what makes it up
  const detail = []; // account-level lines for the intercompany and investment groups, so they can be inspected
  for (const [id, dr, cr] of rows) {
    const acct = snap.accounts[id] || { id, name: id, type: '', cls: '', system: '' };
    const { group, source } = resolveGroup({ ...acct, id }, snap.tenantId, role, mapping, snap.name);
    nets[group] = (nets[group] || 0) + (dr - cr);
    if (GROUP_BY_KEY[group]) lines.push({ id, name: acct.name, group, net: dr - cr });
    if (ELIM_KEYS.includes(group)) detail.push({ id, code: acct.code || '', name: acct.name, group, net: dr - cr });
    if (source === 'default' && !acct.type) unmapped.push(acct.name);
  }
  return { nets, unmapped, detail, lines };
}

// Part owned companies count at their share of income and expenses on every profit and loss figure.
const plScale = (nets, f) => { const o = { ...nets }; for (const k of PL_KEYS) o[k] = (nets[k] || 0) * f; return o; };
// A part owned company counts at the group's share of everything: assets, liabilities, equity, income and expenses.
const allScale = (nets, f) => { const o = {}; for (const k of Object.keys(nets)) o[k] = (nets[k] || 0) * f; return o; };
const AMOUNT_METRICS = ['revenue', 'grossProfit', 'ebit', 'ebitda', 'netProfit'];
const scaleMetrics = (m, f) => { const o = { ...m }; for (const k of AMOUNT_METRICS) o[k] = m[k] * f; return o; };
export function monthsBefore(asOf, n) { let m = asOf; for (let i = 0; i < n; i++) m = prevMonthEnd(m); return m; }

const gbp = (n) => '£' + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (o, keys) => keys.reduce((t, k) => t + (o[k] || 0), 0);
const view = (key, net) => (GROUP_BY_KEY[key]?.nature || (key === 'DIFF_BS' ? 'cr' : 'dr')) === 'cr' ? -net : net;

// Headline numbers from a map of group nets (a single entity, the aggregate, or the consolidated).
export function metrics(n, daysYtd) {
  const rev = view('REV', n.REV || 0);
  const cos = n.COS || 0;
  const grossProfit = rev - cos;
  const dep = n.DEP || 0;
  const ebit = -sum(n, ['REV', 'IC_REV', 'OTHINC', 'COS', 'OPEX', 'IC_EXP', 'DEP', 'DIFF_PL']);
  const profit = ebit - (n.FIN || 0) - (n.TAX || 0);
  const cash = n.CASH || 0;
  const ar = n.AR || 0;
  const ap = -(n.AP || 0);
  const assets = sum(n, ['FA', 'INVEST', 'AR', 'OCA', 'CASH', 'IC_REC']);
  const liabilities = -sum(n, ['AP', 'OCL', 'LTL', 'MORT', 'DIRLOAN', 'HEART', 'IC_PAY']);
  const costBase = cos + (n.OPEX || 0);
  return {
    revenue: rev,
    grossProfit,
    grossMargin: rev ? grossProfit / rev : null,
    ebit,
    ebitda: ebit + dep,
    netProfit: profit,
    netMargin: rev ? profit / rev : null,
    cash,
    receivables: ar,
    payables: ap,
    netAssets: assets - liabilities,
    debtorDays: rev > 0 && daysYtd ? (ar / rev) * daysYtd : null,
    creditorDays: costBase > 0 && daysYtd ? (ap / costBase) * daysYtd : null,
  };
}


// Label, name and short name for every company, used when matching counterparties.
export function entitySummaries(snaps, cfg) {
  const ordered = orderedSnapshots(snaps, cfg);
  const labels = ordered.map((sn) => entityLabel(cfg, sn));
  const shorts = shortNames(labels);
  return ordered.map((sn, i) => ({ id: sn.tenantId, name: sn.name, label: labels[i], short: shorts[i], included: isIncluded(cfg, sn) }));
}

// ---- Intercompany matrix ----
// Xero's trial balance does not say which company an intercompany balance is with, so the counterparty is read from
// the account name (company names are matched as whole words) unless it has been set by hand.
const normName = (x) => ' ' + String(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const stripSuffix = (x) => String(x).replace(/\b(ltd|limited|llp|plc|inc|llc)\b\.?/gi, '');
function candidateNames(e) {
  const out = new Set();
  for (const n of [e.label, e.name, e.short, stripSuffix(e.label), stripSuffix(e.name)]) {
    const c = normName(n).trim();
    if (c.length >= 4) out.add(c);
  }
  return [...out];
}
export function findCounterparty(account, selfId, live, mapping) {
  const manual = mapping.counterparties?.[selfId]?.[account.id];
  if (manual === '-') return { id: null, method: 'manual' };
  if (manual && live.some((e) => e.id === manual && e.id !== selfId)) return { id: manual, method: 'manual' };
  const hay = normName(account.name);
  let best = null;
  let tie = false;
  for (const e of live) {
    if (e.id === selfId) continue;
    for (const c of candidateNames(e)) {
      if (!hay.includes(' ' + c + ' ')) continue;
      if (!best || c.length > best.len) { best = { id: e.id, len: c.length }; tie = false; }
      else if (c.length === best.len && e.id !== best.id) tie = true;
    }
  }
  return best && !tie ? { id: best.id, method: 'name' } : { id: null, method: 'none' };
}

// cell(A, B) is what company A's books show against company B. For balances: positive = A is owed money,
// negative = A owes. For income: positive = A earned from B, negative = A paid B. A matched pair mirrors, so
// cell(A, B) + cell(B, A) = 0.
function buildMatrix(live, mapping, tol) {
  const ids = live.map((e) => e.id);
  const defs = { balances: { groups: ['IC_REC', 'IC_PAY'], sign: 1 }, income: { groups: ['IC_REV', 'IC_EXP'], sign: -1 } };
  const accounts = [];
  const views = {};
  for (const [name, def] of Object.entries(defs)) {
    const cells = {};
    const unassigned = {};
    ids.forEach((a) => { cells[a] = {}; unassigned[a] = 0; });
    for (const e of live) {
      for (const d of e.detail) {
        if (!def.groups.includes(d.group)) continue;
        const cp = findCounterparty(d, e.id, live, mapping);
        const amount = def.sign * d.net;
        accounts.push({
          view: name, entityId: e.id, entity: e.label, short: e.short, accountId: d.id, code: d.code, name: d.name,
          group: d.group, groupLabel: GROUP_BY_KEY[d.group].label, amount,
          counterpartyId: cp.id, method: cp.method, manual: mapping.counterparties?.[e.id]?.[d.id] || '',
        });
        if (cp.id) cells[e.id][cp.id] = (cells[e.id][cp.id] || 0) + amount;
        else unassigned[e.id] += amount;
      }
    }
    const position = {}; // everything A shows, against everyone
    const left = {};     // what is left for A once each pair is matched against the other side
    const pairs = [];
    ids.forEach((a) => {
      position[a] = unassigned[a] + ids.reduce((t, b) => t + (cells[a][b] || 0), 0);
      left[a] = unassigned[a];
    });
    ids.forEach((a, ia) => ids.forEach((b, ib) => {
      if (a === b) return;
      const va = cells[a][b] || 0;
      const vb = cells[b][a] || 0;
      left[a] += va + vb;
      if (ia < ib && (va !== 0 || vb !== 0)) pairs.push({ a, b, aAmount: va, bAmount: vb, difference: va + vb, ok: Math.abs(va + vb) <= tol });
    }));
    pairs.sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference));
    const columnTotals = {};
    ids.forEach((b) => { columnTotals[b] = ids.reduce((t, a) => t + (cells[a][b] || 0), 0); });
    const unassignedTotal = ids.reduce((t, a) => t + unassigned[a], 0);
    views[name] = {
      cells, unassigned, position, left, pairs, columnTotals, unassignedTotal,
      grandTotal: ids.reduce((t, a) => t + position[a], 0), // equals the group-level difference
    };
  }
  return { entities: live.map((e) => ({ id: e.id, short: e.short, label: e.label })), tolerance: tol, views, accounts };
}

export function consolidate(snaps, cfg, mapping, asOf) {
  const ordered = orderedSnapshots(snaps, cfg);
  const warnings = [];
  const entities = [];
  const perEntity = {};

  const roleOf = roleResolver(ordered, asOf, mapping);
  ordered.forEach((snap) => {
    const role = roleOf(snap);
    const base = {
      id: snap.tenantId, name: snap.name, label: entityLabel(cfg, snap), ownership: entityOwnership(cfg, snap),
      currency: snap.currency, included: isIncluded(cfg, snap),
      fyEndMonth: snap.fyEndMonth, fyEndDay: snap.fyEndDay,
    };
    const res = entityNets(snap, asOf, mapping, role);
    if (!res) {
      if (base.included) warnings.push({ level: 'warn', text: `${base.label}: no data synced for ${asOf}.` });
      entities.push({ ...base, hasData: false });
      return;
    }
    const days = daysBetween(fyStart(asOf, snap.fyEndMonth, snap.fyEndDay), asOf);
    const tbTotal = Object.values(res.nets).reduce((a, b) => a + b, 0);
    if (Math.abs(tbTotal) > 0.5) warnings.push({ level: 'error', text: `${base.label}: trial balance does not sum to zero (difference ${gbp(tbTotal)}).` });
    if (res.unmapped.length) warnings.push({ level: 'warn', text: `${base.label}: ${res.unmapped.length} account(s) have no type in Xero and were mapped by default.` });
    if (base.currency && base.currency !== 'GBP' && base.included) warnings.push({ level: 'error', text: `${base.label} reports in ${base.currency}. Currency conversion is not built yet, so its figures are added at face value.` });
    perEntity[snap.tenantId] = res.nets;
    const mRaw = metrics(res.nets, days);
    entities.push({ ...base, hasData: true, daysYtd: days, nets: res.nets, sn: allScale(res.nets, base.ownership), pn: plScale(res.nets, base.ownership), detail: res.detail, lines: res.lines, mRaw, metrics: scaleMetrics(mRaw, base.ownership) });
  });

  const live = entities.filter((e) => e.included && e.hasData);

  const fyKeys = new Set(live.map((e) => `${e.fyEndMonth}-${e.fyEndDay}`));
  if (fyKeys.size > 1) warnings.push({ level: 'warn', text: 'Entities have different financial year ends, so year-to-date profit and loss covers different periods.' });

  const shorts = shortNames(entities.map((e) => e.label));
  entities.forEach((e, i) => { e.short = shorts[i]; });

  // Aggregate (simple sum) by group line
  const keys = GROUPS.map((g) => g.key);
  const agg = {};
  for (const k of keys) agg[k] = live.reduce((t, e) => t + (e.sn[k] || 0), 0);

  // Eliminations. Only the group's owned share of a subsidiary's share capital is eliminated against the
  // investment; the rest stays in equity as the non-controlling share.
  const elim = {};
  for (const k of keys) elim[k] = ELIM_KEYS.includes(k) ? -agg[k] : 0;
  const ownedSubeq = agg.SUBEQ || 0; // already at the group's share
  elim.SUBEQ = -ownedSubeq;

  // Whatever does not cancel is shown, not hidden.
  const plResidual = (agg.IC_REV || 0) + (agg.IC_EXP || 0);
  // The gap that is a real error is measured on the full figures. What scaling a part owned company leaves unmatched is the
  // group's real outside share of the loan, shown as one line: owed by (or to) joint ventures.
  const bsResidual = live.reduce((t, e) => t + (e.nets.IC_REC || 0) + (e.nets.IC_PAY || 0), 0);
  const jvNet = (agg.IC_REC || 0) + (agg.IC_PAY || 0) - bsResidual;
  const eqResidual = (agg.INVEST || 0) + ownedSubeq;
  elim.DIFF_PL = plResidual;
  elim.DIFF_BS = bsResidual + eqResidual; // equity-side line, shown as a credit
  elim.JVBAL = jvNet;
  agg.DIFF_PL = 0; agg.DIFF_BS = 0; agg.JVBAL = 0;

  const cons = {};
  for (const k of [...keys, 'DIFF_PL', 'DIFF_BS', 'JVBAL']) cons[k] = (agg[k] || 0) + (elim[k] || 0);

  const tol = cfg.tolerance ?? 1;
  const checks = [
    { key: 'ic_bs', label: 'Intercompany receivables against payables', difference: bsResidual },
    { key: 'ic_pl', label: 'Intercompany revenue against expenses', difference: live.reduce((t, e) => t + (e.nets.IC_REV || 0) + (e.nets.IC_EXP || 0), 0) },
    { key: 'inv', label: 'Investment in subsidiaries against the owned share of subsidiary share capital', difference: eqResidual },
  ].map((c) => ({ ...c, ok: Math.abs(c.difference) <= tol }));
  for (const c of checks) if (!c.ok) warnings.push({ level: 'warn', text: `${c.label} differ by ${gbp(c.difference)}.` });

  const consTotal = Object.values(cons).reduce((a, b) => a + b, 0);
  if (Math.abs(consTotal) > 0.5) warnings.push({ level: 'error', text: `Consolidated trial balance does not balance (${gbp(consTotal)}).` });

  // Statement rows, computed once for aggregate / eliminations / consolidated / each entity
  const cols = { aggregate: agg, eliminations: elim, consolidated: cons };
  for (const e of live) cols[e.id] = e.sn;
  // Non-controlling interests: the minority share of each partly owned entity's net assets and profit.
  const nciOf = () => 0; // part owned companies are counted at the group's share, so no minority share is carried
  const sumBy = (f) => live.reduce((t, e) => t + f(e), 0);
  const totalNci = sumBy(nciOf);
  const totalNciP = 0;
  const extras = { aggregate: { nci: totalNci, nciP: totalNciP }, eliminations: { nci: 0, nciP: 0 }, consolidated: { nci: totalNci, nciP: totalNciP } };
  for (const e of live) extras[e.id] = { nci: 0, nciP: 0 };
  const maxDays = live.length ? Math.max(...live.map((e) => e.daysYtd)) : 0;

  // Profit and loss: every figure at the group's share. A company owned 50% contributes 50% of its income and expenses.
  const aggP = {}, elimP = {}, consP = {};
  for (const k of PL_KEYS) aggP[k] = live.reduce((t, e) => t + (e.pn[k] || 0), 0);
  for (const k of PL_KEYS) elimP[k] = ELIM_KEYS.includes(k) ? -aggP[k] : 0;
  // The unreconciled gap is measured on full figures. What halving leaves unmatched is the group's real outside share of dealings with a part owned company, so it stays in the intercompany line.
  const rawRes = live.reduce((t, e) => t + (e.nets.IC_REV || 0) + (e.nets.IC_EXP || 0), 0);
  elimP.DIFF_PL = rawRes;
  elimP.IC_EXP = (elimP.IC_EXP || 0) + ((aggP.IC_REV || 0) + (aggP.IC_EXP || 0) - rawRes);
  aggP.DIFF_PL = 0;
  for (const k of [...PL_KEYS, 'DIFF_PL']) consP[k] = (aggP[k] || 0) + (elimP[k] || 0);
  const colsP = { aggregate: aggP, eliminations: elimP, consolidated: consP };
  for (const e of live) colsP[e.id] = e.pn;
  const noNci = Object.fromEntries(Object.keys(colsP).map((k) => [k, { nci: 0, nciP: 0 }]));
  const statements = { ...buildStatements(cols, extras), pl: buildStatements(colsP, noNci).pl };
  // headline figures: income, costs and profit at the group's share; cash and net assets as they are
  const kpi = (full, pl) => ({ ...metrics({ ...full, ...pl }, maxDays), cash: metrics(full, maxDays).cash, netAssets: metrics(full, maxDays).netAssets, receivables: metrics(full, maxDays).receivables, payables: metrics(full, maxDays).payables });

  return {
    asOf,
    groupName: cfg.groupName,
    buildingRules: cfg.buildings || '',
    tolerance: cfg.tolerance ?? 1,
    entities: entities.map(({ nets, sn, pn, detail, lines, mRaw, ...rest }) => rest),
    breakdown: buildBreakdown(live, cfg.buildings),
    elimKeys: ELIM_KEYS,
    columns: Object.keys(cols),
    statements,
    kpis: { consolidated: kpi(cons, consP), aggregate: kpi(agg, aggP) },
    intercompany: {
      checks,
      // What was added up, what was taken out, and what is left, for every line that should disappear
      proof: [
        ...['IC_REC', 'IC_PAY', 'IC_REV', 'IC_EXP', 'INVEST', 'SUBEQ'].map((k) => ({
          key: k, label: GROUP_BY_KEY[k].label,
          added: view(k, agg[k] || 0), taken: view(k, elim[k] || 0), left: view(k, cons[k] || 0),
        })),
        { key: 'DIFF_PL', label: DIFF_PL.label, added: null, taken: null, left: view('DIFF_PL', cons.DIFF_PL || 0) },
        { key: 'DIFF_BS', label: DIFF_BS.label, added: null, taken: null, left: view('DIFF_BS', cons.DIFF_BS || 0) },
      ],
      accounts: live.flatMap((e) => e.detail.map((d) => ({
        entityId: e.id, entity: e.label, short: e.short, code: d.code, name: d.name, group: d.group,
        groupLabel: GROUP_BY_KEY[d.group].label, amount: view(d.group, d.net) * e.ownership,
      }))),
    },
    matrix: buildMatrix(live, mapping, tol),
    warnings,
    tbCheck: consTotal,
  };
}

// What each statement line is made of: one row per account name, with a figure for each entity.
// Signs match the statement: liabilities and expenses show as negatives.
const displaySign = (key) => {
  const g = GROUP_BY_KEY[key];
  return g.stmt === 'pl' ? (g.nature === 'dr' ? -1 : 1) : (g.section === 'liabilities' ? -1 : 1);
};
function buildBreakdown(live, buildingRules = '') {
  const out = {};
  for (const e of live) {
    for (const l of e.lines || []) {
      if (!GROUP_BY_KEY[l.group]) continue;
      const key = l.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const grp = (out[l.group] ||= {});
      const row = (grp[key] ||= { label: l.name, values: { aggregate: 0 } });
      const share = e.ownership; // everything at the group's share
      const v = displaySign(l.group) * view(l.group, l.net) * share;
      row.values[e.id] = (row.values[e.id] || 0) + v;
      row.values.aggregate += v;
    }
  }
  const res = {};
  for (const [g, rows] of Object.entries(out)) {
    res[g] = Object.values(rows).filter((r) => Object.values(r.values).some((x) => Math.abs(x) >= 0.5))
      .sort((a, b) => Math.abs(b.values.aggregate) - Math.abs(a.values.aggregate));
  }
  // Property expenses are shown in categories (insurance, repairs, legal...), each opening to its accounts.
  if (res.COS) {
    const order = [...PREMISES_CATEGORIES.map((c) => c.label), PREMISES_OTHER];
    const cats = {};
    for (const r of res.COS) {
      const label = premisesCategory(r.label);
      const c = (cats[label] ||= { label, values: {}, children: [] });
      for (const [k, v] of Object.entries(r.values)) c.values[k] = (c.values[k] || 0) + v;
      c.children.push(r);
    }
    res.COS = order.filter((l) => cats[l]).map((l) => cats[l]);
  }
  // Fixed assets are shown building by building, each opening to its nominal accounts.
  if (res.FA) {
    const bld = {};
    const rules = parseBuildingRules(buildingRules);
    for (const r of res.FA) {
      const { label, building } = fixedAssetBuilding(r.label, rules);
      const b = (bld[label.toLowerCase()] ||= { label, building, values: {}, children: [] });
      for (const [k, v] of Object.entries(r.values)) b.values[k] = (b.values[k] || 0) + v;
      b.children.push(r);
    }
    // buildings first, biggest first; motor vehicles, plant and other equipment come underneath
    res.FA = Object.values(bld).sort((a, b) => (b.building - a.building) || Math.abs(b.values.aggregate) - Math.abs(a.values.aggregate))
      .map(({ building, ...b }) => (b.children.length === 1 && b.children[0].label === b.label ? b.children[0] : b));
  }
  return res;
}

function buildStatements(cols, extras) {
  const out = { pl: [], bs: [] };
  const ids = Object.keys(cols);
  const val = (c, k) => view(k, cols[c][k] || 0);
  const line = (key, label, fn, opts = {}) => ({ key, label, values: Object.fromEntries(ids.map((c) => [c, fn(c)])), ...opts });
  const g = (k) => (c) => val(c, k);
  const total = (...fns) => (c) => fns.reduce((t, f) => t + f(c), 0);
  const neg = (f) => (c) => -f(c);

  const rev = g('REV'), icRev = g('IC_REV'), cos = g('COS'), oth = g('OTHINC');
  const opex = g('OPEX'), icExp = g('IC_EXP'), dep = g('DEP'), fin = g('FIN'), tax = g('TAX'), dpl = (c) => (cols[c].DIFF_PL || 0);

  const gp = (c) => rev(c) + icRev(c) - cos(c);
  const ebit = (c) => gp(c) + oth(c) - opex(c) - icExp(c) - dep(c) - dpl(c);
  const np = (c) => ebit(c) - fin(c) - tax(c);

  out.pl.push(
    line('REV', 'Rental income', rev),
    line('IC_REV', 'Intercompany income', icRev, { indent: true }),
    line('COS', 'Property expenses', neg(cos)),
    line('GP', 'Gross profit', gp, { total: true }),
    line('OTHINC', 'Other income', oth),
    line('OPEX', 'Operating expenses', neg(opex)),
    line('IC_EXP', 'Intercompany expenses', neg(icExp), { indent: true }),
    line('DEP', 'Depreciation and amortisation', neg(dep)),
    line('DIFF_PL', DIFF_PL.label, neg(dpl), { indent: true, diff: true }),
    line('EBIT', 'Operating profit', ebit, { total: true }),
    line('FIN', 'Interest and finance costs', neg(fin)),
    line('TAX', 'Tax', neg(tax)),
    line('NP', 'Net profit', np, { total: true, strong: true }),
  );
  const hasNci = Object.values(extras).some((x) => Math.abs(x.nci) > 0.005 || Math.abs(x.nciP) > 0.005);
  if (hasNci) {
    out.pl.push(
      line('NCI_P', 'Attributable to non-controlling interests', (c) => extras[c].nciP, { indent: true }),
      line('OWN_P', 'Attributable to owners of the parent', (c) => np(c) - extras[c].nciP, { total: true }),
    );
  }

  const fa = g('FA'), inv = g('INVEST'), ar = g('AR'), oca = g('OCA'), cash = g('CASH'), icr = g('IC_REC');
  const ap = g('AP'), ocl = g('OCL'), ltl = g('LTL'), mort = g('MORT'), icp = g('IC_PAY'), dl = g('DIRLOAN'), hh = g('HEART');
  const ltlAll = total(ltl, mort);
  const eq = g('EQ'), subeq = g('SUBEQ'), re = g('RE');
  const dbs = (c) => -(cols[c].DIFF_BS || 0); // credit nature display
  const jv = (c) => view('JVBAL', cols[c].JVBAL || 0); // net owed by (positive) or to (negative) joint ventures
  const owedBy = (c) => Math.max(0, jv(c)), owedTo = (c) => Math.max(0, -jv(c));
  const ta = total(fa, inv, ar, oca, cash, icr, owedBy);
  const tl = total(ap, ocl, ltl, mort, dl, hh, icp, owedTo);
  const na = (c) => ta(c) - tl(c);
  const te = total(eq, subeq, re, np, dbs);

  out.bs.push(
    line('FA', 'Fixed assets', fa),
    line('INVEST', 'Investment in subsidiaries', inv, { indent: true }),
    line('AR', 'Trade receivables', ar),
    line('OCA', 'Other current assets', oca),
    line('CASH', 'Cash and bank', cash),
    line('IC_REC', 'Intercompany receivables', icr, { indent: true }),
    ...(ids.some((c) => owedBy(c) > 0.004) ? [line('JV_BY', 'Owed by joint ventures', owedBy, { indent: true })] : []),
    line('TA', 'Total assets', ta, { total: true }),
    line('AP', 'Trade payables', neg(ap)),
    line('OCL', 'Other current liabilities', neg(ocl)),
    line('LTLALL', 'Long-term liabilities', neg(ltlAll), { kids: ['MORT', 'LTL'] }),
    line('MORT', 'Mortgages', neg(mort), { parent: 'LTLALL' }),
    line('LTL', 'Other long-term liabilities', neg(ltl), { parent: 'LTLALL' }),
    ...(ids.some((c) => Math.abs(dl(c)) > 0.004) ? [line('DIRLOAN', "Directors' loan (G Bloch)", neg(dl))] : []),
    ...(ids.some((c) => Math.abs(hh(c)) > 0.004) ? [line('HEART', 'Heart & Homes Ltd', neg(hh))] : []),
    line('IC_PAY', 'Intercompany payables', neg(icp), { indent: true }),
    ...(ids.some((c) => owedTo(c) > 0.004) ? [line('JV_TO', 'Owed to joint ventures', neg(owedTo), { indent: true })] : []),
    line('TL', 'Total liabilities', neg(tl), { total: true }),
    line('NA', 'Net assets', na, { total: true, strong: true }),
    line('EQ', 'Share capital and reserves', eq),
    line('SUBEQ', 'Subsidiary share capital', subeq, { indent: true }),
    line('RE', 'Retained earnings', re),
    line('CYE', 'Profit for the year', np),
    line('DIFF_BS', DIFF_BS.label, dbs, { indent: true, diff: true }),
    line('TE', 'Total equity', te, { total: true, strong: true }),
  );
  if (hasNci) {
    out.bs.push(
      line('NCI', 'Of which non-controlling interests', (c) => extras[c].nci, { indent: true }),
      line('OWN', 'Attributable to owners of the parent', (c) => te(c) - extras[c].nci, { total: true }),
    );
  }
  return out;
}


// ---- Profit and loss for a number of months, per entity ----
// The trial balance is year to date, so a month is this month's year-to-date minus last month's (or the year-to-date
// itself in the first month of a financial year). Several months are those movements added together.
const PL_KEYS = GROUPS.filter((g) => g.stmt === 'pl').map((g) => g.key);

export function plPeriod(snaps, cfg, mapping, asOf, months) {
  const n = Math.max(1, Math.min(24, Math.floor(months) || 1));
  const ordered = orderedSnapshots(snaps, cfg);
  const roleOf = roleResolver(ordered, asOf, mapping);
  const labels = ordered.map((sn) => entityLabel(cfg, sn));
  const shorts = shortNames(labels);
  const warnings = [];
  const entities = ordered.map((snap, i) => {
    const base = { id: snap.tenantId, label: labels[i], short: shorts[i], ownership: entityOwnership(cfg, snap), included: isIncluded(cfg, snap) };
    const role = roleOf(snap);
    const nets = {};
    const byAcct = {};
    let m = asOf;
    for (let j = 0; j < n; j++) {
      const cur = entityNets(snap, m, mapping, role);
      const prev = prevMonthEnd(m);
      const needPrev = prev >= fyStart(m, snap.fyEndMonth, snap.fyEndDay);
      const before = needPrev ? entityNets(snap, prev, mapping, role) : null;
      if (!cur || (needPrev && !before)) {
        if (base.included) warnings.push({ level: 'warn', text: `${base.label}: no data for ${needPrev && cur ? prev : m}, so it is left out of this period.` });
        return { ...base, hasData: false };
      }
      for (const k of PL_KEYS) nets[k] = (nets[k] || 0) + (cur.nets[k] || 0) - (before ? before.nets[k] || 0 : 0);
      for (const l of cur.lines) if (GROUP_BY_KEY[l.group]?.stmt === 'pl') byAcct[l.id] = { ...l, net: (byAcct[l.id]?.net || 0) + l.net };
      for (const l of before?.lines || []) if (GROUP_BY_KEY[l.group]?.stmt === 'pl') byAcct[l.id] = { ...l, net: (byAcct[l.id]?.net || 0) - l.net };
      m = prev;
    }
    return { ...base, hasData: true, nets, pn: plScale(nets, base.ownership), lines: Object.values(byAcct), metrics: metrics(plScale(nets, base.ownership), 0) };
  });
  const live = entities.filter((e) => e.included && e.hasData);
  const agg = {};
  for (const k of PL_KEYS) agg[k] = live.reduce((t, e) => t + (e.pn[k] || 0), 0);
  const elim = {};
  for (const k of PL_KEYS) elim[k] = ELIM_KEYS.includes(k) ? -agg[k] : 0;
  const rawRes = live.reduce((t, e) => t + (e.nets.IC_REV || 0) + (e.nets.IC_EXP || 0), 0);
  elim.DIFF_PL = rawRes;
  elim.IC_EXP += (agg.IC_REV || 0) + (agg.IC_EXP || 0) - rawRes; // the outside share of dealings with part owned companies stays in the line
  agg.DIFF_PL = 0;
  const cons = {};
  for (const k of [...PL_KEYS, 'DIFF_PL']) cons[k] = (agg[k] || 0) + (elim[k] || 0);
  const cols = { aggregate: agg, eliminations: elim, consolidated: cons };
  for (const e of live) cols[e.id] = e.pn;
  const extras = Object.fromEntries(Object.keys(cols).map((k) => [k, { nci: 0, nciP: 0 }]));
  return {
    asOf, months: n, warnings,
    entities: entities.map(({ nets, pn, lines, metrics: mm, ...rest }) => rest),
    statements: { pl: buildStatements(cols, extras).pl },
    breakdown: buildBreakdown(live, cfg.buildings),
    elimKeys: ELIM_KEYS,
  };
}

// One column per month, for the last `count` months up to asOf. Each month carries the group figure and each entity's.
export function plMonthly(snaps, cfg, mapping, asOf, count) {
  const all = [...new Set(snaps.flatMap((s) => Object.keys(s.months || {})))].filter((m) => m <= asOf).sort().slice(-Math.max(1, Math.min(24, count || 12)));
  const out = [];
  let lines = null, entities = [];
  for (const m of all) {
    const r = plPeriod(snaps, cfg, mapping, m, 1);
    if (!r.entities.some((e) => e.included && e.hasData)) continue; // nothing computable yet, e.g. the baseline month
    lines ||= r.statements.pl.map(({ values, ...def }) => def);
    entities = r.entities;
    const values = {};
    for (const ln of r.statements.pl) values[ln.key] = ln.values;
    out.push({ month: m, values, breakdown: r.breakdown, entities: r.entities.filter((e) => e.included && e.hasData).map((e) => e.id), warnings: r.warnings.length });
  }
  return { asOf, elimKeys: ELIM_KEYS, lines: lines || [], entities: entities.map((e) => ({ id: e.id, label: e.label, short: e.short, ownership: e.ownership })), months: out };
}


// Year on year: the same period this year and a year earlier, for the profit and loss.
export function plYoy(snaps, cfg, mapping, asOf, periodSel) {
  const ytd = periodSel === 'ytd';
  const run = (m) => (ytd ? consolidate(snaps, cfg, mapping, m) : plPeriod(snaps, cfg, mapping, m, Number(periodSel) || 1));
  const priorAsOf = monthsBefore(asOf, 12);
  const have = snaps.some((x) => x.months && x.months[priorAsOf]);
  const cur = run(asOf);
  const strip = (r) => ({ asOf: r.asOf, entities: r.entities.map(({ id, label, short, ownership, included, hasData }) => ({ id, label, short, ownership, included, hasData })), lines: r.statements.pl, breakdown: r.breakdown, elimKeys: r.elimKeys, warnings: r.warnings || [] });
  return { asOf, priorAsOf, ytd, current: strip(cur), prior: have ? strip(run(priorAsOf)) : null };
}

// ---- Rent collection fees: what we charge the JVs and other entities we manage, as a percentage of their rental income ----
const NAME_NOISE = new Set(['ltd', 'limited', 'and', 'the', 'llp', 'plc', '&', '-']);
const toks = (t) => String(t).toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').split(/\s+/).filter((w) => w && !NAME_NOISE.has(w));
// opts.wc = { company, invoices } : Westchester's sales invoices and credit notes dated in the month (from its transactions).
// Each is matched to a managed company by its contact name (the managed name, the match text or the company's own name),
// or by opts.contactMap { 'contact name': rowId } for the ones that cannot be matched by name.
export const NEW_RATE_MONTH = '2026-09';
// true when a fee line's description says it was charged at the old rate rather than the new one
export function oldRate(description, newRate) {
  const d = String(description || '').toLowerCase();
  if (/\bnew\s+rate\b|\bnew\s+fee\b/.test(d)) return false;
  if (/\bold\s+rate\b|\bprevious\s+rate\b|\bold\s+fee\b/.test(d)) return true;
  const pcts = [...d.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
  if (!pcts.length) return false;
  return !pcts.some((p) => Math.abs(p - newRate) < 0.051);
}
export function rentFees(snaps, cfg, mapping, asOf, opts, rows) {
  opts = opts || {};
  const r = plPeriod(snaps, cfg, mapping, asOf, 1); // one month at a time
  const rev = r.statements.pl.find((l) => l.key === 'REV')?.values || {};
  const ents = r.entities.filter((e) => e.included && e.hasData);
  // management fees each company paid in the month: the fees collected by us, taken straight from Xero
  const mgmt = {};
  const mgmtAcc = {}; // the account names behind each company's figure, so the drill-in uses exactly the same ones
  const addMgmt = (rowsIn) => {
    for (const row of rowsIn || []) for (const [id, v] of Object.entries(row.values || {})) if (id !== 'aggregate') {
      mgmt[id] = (mgmt[id] || 0) + v;
      const leaves = row.children?.length ? row.children : [row];
      for (const lf of leaves) if (Math.abs(lf.values?.[id] || 0) >= 0.005) (mgmtAcc[id] ||= new Set()).add(lf.label);
    }
  };
  const incAcc = {};
  for (const row of r.breakdown.REV || []) for (const [id, v] of Object.entries(row.values || {})) if (id !== 'aggregate' && Math.abs(v) >= 0.005) for (const lf of (row.children?.length ? row.children : [row])) if (Math.abs(lf.values?.[id] || 0) >= 0.005) (incAcc[id] ||= new Set()).add(lf.label);
  addMgmt((r.breakdown.COS || []).filter((c) => c.label === 'Management fees'));
  addMgmt((r.breakdown.OPEX || []).filter((a) => /management|managing agent/i.test(a.label)));
  const num = (v) => Number(v) || 0;
  const wc = opts.wc || null;
  const net = (t) => (t.lines?.length ? t.lines.reduce((a, l) => a + l.net, 0) : t.amount);
  const wcBy = {}, wcLeft = {};
  const sameSet = (a, b) => a.length === b.length && a.every((w) => b.includes(w));
  // a company whose name is exactly another row's name belongs to that row (David Cass must not take Gary Bloch and David Cass)
  const claimed = new Set(rows.filter((x) => !x.entityId).flatMap((x) => ents.filter((e) => sameSet(toks(x.match || x.name), toks(e.label))).map((e) => e.id + '|' + x.id)).map((k) => k.split('|')[0]));
  const resolved = rows.map((row) => {
    let e = row.entityId ? ents.find((x) => x.id === row.entityId) : null, how = e ? 'chosen' : null;
    if (!e) {
      const need = toks(row.match || row.name);
      const hits = need.length ? ents.filter((x) => { const have = toks(x.label); return need.every((w) => have.includes(w)) && (!claimed.has(x.id) || sameSet(need, have)); }) : [];
      if (hits.length === 1) { e = hits[0]; how = 'matched by name'; } else if (hits.length > 1) how = 'several companies match';
    }
    return { row, e, how };
  });
  // share out a managing company's sales invoices to the managed companies, by customer name or the chosen mapping
  const assign = (items) => {
    const by = {}, left = {};
    for (const t of items || []) {
      const ct = toks(t.contact), mapped = opts.contactMap?.[String(t.contact).toLowerCase()];
      // the most specific row wins: a name equal to the contact's, then the one sharing most words (David Cass must not take Gary Bloch and David Cass)
      let hit = resolved.find((x) => x.row.id === mapped), bestScore = 0;
      if (!hit) for (const x of resolved) {
        for (const n of [toks(x.row.match || x.row.name), x.e ? toks(x.e.label) : []].filter((q) => q.length)) {
          if (!ct.length || !n.every((w) => ct.includes(w))) continue;
          const score = (sameSet(n, ct) ? 1000 : 0) + n.length;
          if (score > bestScore) { bestScore = score; hit = x; }
        }
      }
      if (hit) (by[hit.row.id] ||= []).push(t);
      else { const o = (left[t.contact || '(no contact)'] ||= { contact: t.contact || '(no contact)', amount: 0, count: 0 }); o.amount += net(t); o.count += 1; }
    }
    return { by, left };
  };
  const wcA = assign(wc?.invoices);
  Object.assign(wcLeft, wcA.left);
  Object.assign(wcBy, wcA.by);
  const tf = opts.tf || null; // Timberfield's sales invoices, and each managed company's bills from Timberfield
  const tfA = tf ? assign(tf.invoices) : { by: {}, left: {} };
  const key = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const r2 = (n) => Math.round(n * 100) / 100;
  // pair each Timberfield invoice with the bill in the managed company's own books: same number, else same net amount
  const crossCheck = (invs, bills) => {
    // A bill in the company's books can carry several lines (rent, other charges...). Only the line, or lines, that are the fee count.
    const isRc = (l) => /rent\s+collection/i.test(l.description || '');
    const linesOf = (b) => (b.lines?.length ? b.lines.map((l) => ({ description: l.description || '', amount: r2(-l.net) })) : [{ description: '', amount: r2(-b.amount) }]); // bills are held negative
    const sum = (ls) => r2(ls.reduce((t, l) => t + l.amount, 0));
    const exactLines = (b, target) => {
      const ls = linesOf(b), rc = ls.filter(isRc);
      if (rc.length && Math.abs(sum(rc) - target) < 0.005) return rc;
      if (ls.length <= 14) { // the smallest set of lines that adds up to the credit note
        let best = null;
        for (let m = 1; m < 1 << ls.length; m++) {
          const pick = ls.filter((_, i) => m & (1 << i));
          if (Math.abs(sum(pick) - target) < 0.005 && (!best || pick.length < best.length)) best = pick;
        }
        if (best) return best;
      }
      return null;
    };
    const view = (b, picked) => ({ date: b.date, number: b.number, reference: b.reference, kind: b.kind, status: b.status, lines: picked, amount: sum(picked), whole: sum(linesOf(b)), multiLine: linesOf(b).length > 1 });
    const fallback = (b) => { const ls = linesOf(b), rc = ls.filter(isRc); return rc.length ? rc : ls; };
    const left = [...(bills || [])], pairs = [], noBill = [];
    const take = (pred) => { const i = left.findIndex(pred); return i < 0 ? null : left.splice(i, 1)[0]; };
    for (const inv of invs) {
      const target = net(inv);
      let b = key(inv.number) ? take((x) => key(x.number) === key(inv.number) || key(x.reference) === key(inv.number)) : null, picked = b && (exactLines(b, target) || fallback(b));
      if (!b) { b = take((x) => !!exactLines(x, target)); picked = b && exactLines(b, target); }
      if (b) { const v = view(b, picked); pairs.push({ invoice: inv, bill: v, diff: r2(target - v.amount) }); } else noBill.push(inv);
    }
    const noInvoice = left.map((b) => view(b, fallback(b)));
    return { pairs, noBill, noInvoice, invoiceTotal: r2(invs.reduce((t, x) => t + net(x), 0)), billTotal: r2(pairs.reduce((t, p) => t + p.bill.amount, 0) + noInvoice.reduce((t, v) => t + v.amount, 0)) };
  };
  // for a company with no fees: say what Timberfield does have that looks like it
  const whyNone = (row, e) => {
    if (!tf) return '';
    const words = [...new Set([...toks(row.match || row.name), ...(e ? toks(e.label) : [])])].filter((w) => w.length >= 3);
    const like = (c) => { const ct = toks(c); return words.some((w) => ct.includes(w)); };
    const docs = (tf.allInvoices || []).filter((t) => like(t.contact));
    if (docs.length) {
      const cn = docs.filter((t) => /credit note$/.test(t.kind));
      if (!cn.length) return `Timberfield has ${docs.length} invoice${docs.length === 1 ? '' : 's'} for "${docs[0].contact}" this month but no credit note.`;
      return `Timberfield has ${cn.length} credit note${cn.length === 1 ? '' : 's'} for "${cn[0].contact}" this month, but no line says "rent collection" or "Mgmt. Fee" (${cn[0].lines?.[0]?.description ? '"' + cn[0].lines[0].description.slice(0, 40) + '"' : 'no description'}).`;
    }
    const lefts = Object.values(tfA.left).filter((o) => like(o.contact));
    if (lefts.length) return `Possible match not linked to this row: "${lefts[0].contact}".`;
    return 'Timberfield has no credit note for this company dated in the month.';
  };
  const out = resolved.map(({ row, e, how }) => {
    const own = e ? e.ownership || 1 : 1;
    const paid = e && opts.paid ? opts.paid[e.id] || { amount: 0, items: [] } : null; // rent actually received in the month, from the company's own payments
    const rentCollected = paid ? paid.amount : null;
    const tbFees = e ? -(mgmt[e.id] || 0) / own : null; // management fees in the company's trial balance: expenses are negative on the statement
    let tfItems = tfA.by[row.id] || [];
    // September 2026 only: the rate moved a few days in, so lines charged at the old rate are left out and only the new rate counts.
    // A line is at the new rate when its description says "new rate" or a % equal to the new rate, and at the old rate when it says
    // "old rate" or a different %. A line that says neither counts.
    const tfExcluded = [];
    if (tf && asOf.slice(0, 7) === NEW_RATE_MONTH && num(row.next) !== num(row.current)) {
      tfItems = tfItems.map((t) => {
        const keep = [], drop = [];
        for (const l of t.lines || []) (oldRate(l.description, num(row.next)) ? drop : keep).push(l);
        if (drop.length) tfExcluded.push({ ...t, lines: drop });
        return { ...t, lines: keep };
      }).filter((t) => t.lines.length);
    }
    // fees collected: Timberfield's own sales invoices to the company (before VAT); the trial balance only when Timberfield has not been read
    const collected = tf ? tfItems.reduce((t, x) => t + net(x), 0) : tbFees;
    const check = tf ? crossCheck(tfItems, (tf.bills || {})[e?.id] || []) : null;
    if (check) {
      check.trialBalance = tbFees;                                  // the managed company's own trial balance
      check.billsVsTb = tbFees === null ? null : r2(check.billTotal - tbFees);
      check.ok = !!e && check.pairs.length === tfItems.length && !check.noInvoice.length && !check.pairs.some((p) => Math.abs(p.diff) >= 0.005); // the two ledgers agree, credit note for bill
    }
    const target = num(row.current), nxt = num(row.next);
    const receivable = collected === null || nxt <= 0 ? null : (collected * target) / nxt;
    const florin = row.florinBy && row.florinBy[asOf] !== undefined ? num(row.florinBy[asOf]) : num(row.florin);
    const wcItems = wcBy[row.id] || [];
    const westchester = opts.noWestchester ? 0 : wc ? wcItems.reduce((t, x) => t + net(x), 0) : (row.westchesterBy && row.westchesterBy[asOf] !== undefined ? num(row.westchesterBy[asOf]) : num(row.westchester));
    const bfwd = num(opts.bfwd?.[row.id]); // the balance carried forward from the previous month
    const monthBalance = receivable === null ? null : receivable - collected - florin - westchester; // this month alone
    const balance = monthBalance === null ? null : bfwd + monthBalance;
    return { id: row.id, name: row.name, match: row.match || '', current: target, next: nxt, entityId: e ? e.id : row.entityId || null, entityLabel: e ? e.label : null, how, rentCollected, collected, collectedFromXero: !!tf, tfCount: tfItems.length, tfItems, tfExcluded, check, whyNoFees: tf && !tfItems.length ? whyNone(row, e) : '', trialBalanceFees: tbFees, incomeAccounts: e ? [...(incAcc[e.id] || [])] : [], collectedAccounts: e ? [...(mgmtAcc[e.id] || [])] : [], collectedScale: own, receivable, florin, monthBalance, bfwd, westchester, westchesterFromXero: !!wc, wcCount: wcItems.length, wcItems, balance };
  });
  // Timberfield's own books: its invoices, account by account, against its trial balance for the month
  let tfBooks = null;
  if (tf) {
    const tent = ents.find((x) => x.id === tf.tenantId);
    const inv = {};
    for (const t of tf.allInvoices || tf.invoices) for (const l of t.lines || []) { const k = l.account || (l.code ? `code ${l.code}` : '(no account)'); inv[k] = (inv[k] || 0) + l.net; }
    const tb = {};
    if (tent) for (const rowsG of Object.values(r.breakdown)) for (const rw of rowsG) for (const lf of (rw.children?.length ? rw.children : [rw])) {
      const v = (lf.values?.[tent.id] || 0) / (tent.ownership || 1);
      if (Math.abs(v) >= 0.005 && inv[lf.label] !== undefined) tb[lf.label] = (tb[lf.label] || 0) + v;
    }
    const accounts = Object.keys(inv).map((k) => ({ account: k, invoices: r2(inv[k]), trialBalance: tent ? r2(tb[k] || 0) : null, diff: tent ? r2(inv[k] - (tb[k] || 0)) : null })).sort((a, b) => a.account.localeCompare(b.account));
    tfBooks = { company: tf.company, inGroup: !!tent, invoiceTotal: r2(accounts.reduce((t, x) => t + x.invoices, 0)), trialBalanceTotal: tent ? r2(accounts.reduce((t, x) => t + x.trialBalance, 0)) : null, accounts,
      unmatched: Object.values(tfA.left).map((o) => ({ ...o, amount: r2(o.amount) })), ignored: tf.ignored || [] };
  }
  return { asOf: r.asOf, westchesterCompany: wc?.company || null, timberfieldCompany: tf?.company || null, timberfield: tfBooks, unmatchedWestchester: Object.values(wcLeft).map((o) => ({ ...o, amount: Math.round(o.amount * 100) / 100 })), rows: out, entities: ents.map((e) => ({ id: e.id, label: e.label })) };
}

// ---- Group recharge: spread a cost paid by one company across others, in proportion to profit ----
// Works in pence so the shares add up exactly. Nothing is sent to Xero here: this only prepares the journals.
export function rechargePlan(snaps, cfg, mapping, asOf, o = {}) {
  const problems = [];
  const snapBy = Object.fromEntries(snaps.map((x) => [x.tenantId, x]));
  const people = entitySummaries(snaps, cfg).filter((e) => e.included);
  const basis = String(o.basis || 'ytd');
  const r = basis === 'ytd' ? consolidate(snaps, cfg, mapping, asOf) : plPeriod(snaps, cfg, mapping, asOf, Number(basis));
  const line = (k) => r.statements.pl.find((l) => l.key === k)?.values || {};
  const np = line('NP'), rev = line('REV');
  const rankBy = o.rankBy === 'revenue' ? 'revenue' : 'profit';
  const topN = Math.max(1, Math.min(30, Math.floor(o.topN) || 8));
  const step = [1, 10, 100, 1000].includes(Number(o.step)) ? Number(o.step) : 100;
  const total = Math.round((Number(o.total) || 0) * 100);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(o.date || '') ? o.date : asOf; // the date on every journal

  const candidates = r.entities.filter((e) => e.included && e.hasData && e.ownership === 1)
    .map((e) => ({ id: e.id, label: e.label, short: e.short, profit: np[e.id] || 0, revenue: rev[e.id] || 0 }))
    .sort((a, b) => (rankBy === 'revenue' ? b.revenue - a.revenue : b.profit - a.profit) || a.label.localeCompare(b.label));
  const selected = new Set(Array.isArray(o.selected) ? o.selected : candidates.slice(0, topN).map((c) => c.id));
  candidates.forEach((c) => { c.selected = selected.has(c.id); c.weight = c.selected ? Math.max(0, Math.round(c.profit * 100)) : 0; });

  const payer = candidates.find((c) => c.id === o.payerId) || (people.find((p) => p.id === o.payerId) && { id: o.payerId });
  if (!o.payerId || !payer) problems.push('Choose the company that paid the cost.');
  if (total <= 0) problems.push('Enter the amount to recharge.');
  const weightSum = candidates.reduce((t, c) => t + c.weight, 0);
  if (weightSum <= 0) problems.push('None of the selected companies has a profit for this period, so there is nothing to share the cost by.');

  // Shares, rounded to the chosen step. Rounding leftovers go to the payer when it is one of the group, else the biggest.
  const shares = {};
  if (weightSum > 0 && total > 0) {
    const stepP = step * 100;
    for (const c of candidates) if (c.weight > 0) shares[c.id] = Math.round((total * c.weight / weightSum) / stepP) * stepP;
    const diff = total - Object.values(shares).reduce((t, x) => t + x, 0);
    const sink = shares[o.payerId] !== undefined ? o.payerId : candidates.filter((c) => c.weight > 0).sort((a, b) => b.weight - a.weight)[0].id;
    shares[sink] += diff;
  }
  candidates.forEach((c) => { c.amount = (shares[c.id] || 0) / 100; c.pct = weightSum && c.weight ? c.weight / weightSum : 0; });

  // Accounts. A company needs an expense account, and an intercompany account for each other company it deals with.
  const chart = (id) => Object.entries(snapBy[id]?.accounts || {}).filter(([, a]) => a.status !== 'ARCHIVED').map(([aid, a]) => ({ id: aid, code: a.code || '', name: a.name, type: a.type, cls: (a.cls || '').toUpperCase() }));
  const byId = (id, aid) => chart(id).find((a) => a.id === aid) || null;
  // The account a company uses for what it owes, or is owed by, another company. Any balance sheet account can be
  // used (some books use an asset account for both directions), and the side asked for wins when there is a choice.
  const BS = ['ASSET', 'LIABILITY', 'EQUITY'];
  const isIc = (entityId, a) => ['IC_REC', 'IC_PAY'].includes(resolveGroup(a, entityId, 'holding', mapping).group);
  const icAccount = (entityId, otherId, cls) => {
    const forced = o.overrides?.[`ic:${entityId}:${otherId}`];
    if (forced) return byId(entityId, forced);
    const mine = chart(entityId).filter((a) => BS.includes(a.cls)).sort((a, b) => (b.cls === cls) - (a.cls === cls));
    const chosen = mine.find((a) => mapping.counterparties?.[entityId]?.[a.id] === otherId);
    if (chosen) return chosen;
    const named = mine.find((a) => isIc(entityId, a) && findCounterparty(a, entityId, people, mapping).id === otherId);
    if (named) return named;
    const spare = mine.filter((a) => isIc(entityId, a) && findCounterparty(a, entityId, people, mapping).method === 'none');
    return spare.length === 1 ? spare[0] : null;
  };
  const payerExp = byId(o.payerId, o.expenseAccountId);
  if (o.payerId && !payerExp) problems.push('Choose the expense account the cost sits in, in the paying company.');
  const expenseFor = (id) => {
    const forced = o.overrides?.[`exp:${id}`];
    if (forced) return byId(id, forced);
    if (!payerExp) return null;
    const list = chart(id).filter((a) => a.cls === 'EXPENSE');
    return list.find((a) => a.name.toLowerCase() === payerExp.name.toLowerCase()) || (payerExp.code && list.find((a) => a.code === payerExp.code)) || null;
  };
  const L = (a, debitP, creditP) => ({ accountId: a?.id || null, code: a?.code || '', name: a?.name || '', debit: debitP / 100, credit: creditP / 100 });

  const journals = [];
  if (!problems.length) {
    const recips = candidates.filter((c) => c.id !== o.payerId && (shares[c.id] || 0) !== 0);
    const own = shares[o.payerId] || 0;
    const narr = o.narration || 'Group recharge';
    const payerLines = [L(payerExp, 0, total - own)];
    for (const c of recips) {
      const rec = icAccount(o.payerId, c.id, 'ASSET');
      payerLines.push({ ...L(rec, shares[c.id], 0), with: c.label, withId: c.id, need: rec ? null : `Intercompany receivable from ${c.short}` });
      const exp = expenseFor(c.id);
      const pay = icAccount(c.id, o.payerId, 'LIABILITY');
      journals.push({
        entityId: c.id, label: c.label, narration: narr, date,
        lines: [{ ...L(exp, shares[c.id], 0), need: exp ? null : 'Expense account' }, { ...L(pay, 0, shares[c.id]), with: payer.label || people.find((p) => p.id === o.payerId)?.label, withId: o.payerId, need: pay ? null : `Intercompany payable to ${payer.short || payer.label || 'the payer'}` }],
      });
    }
    if (total - own > 0) journals.unshift({ entityId: o.payerId, label: people.find((p) => p.id === o.payerId)?.label || '', narration: narr, date, lines: payerLines });
    for (const j of journals) {
      j.lines.forEach((l) => { if (l.accountId && !l.code) l.need = 'This account has no code in Xero, so it cannot be used in a journal'; });
      j.ready = j.lines.every((l) => l.accountId && l.code);
      j.balanced = Math.abs(j.lines.reduce((t, l) => t + l.debit - l.credit, 0)) < 0.005;
    }
  }
  const need = {};
  for (const j of journals) for (const l of j.lines) if (l.need) (need[j.label] ||= []).push(l.need);
  const involved = new Set([o.payerId, ...journals.map((j) => j.entityId)].filter(Boolean));
  const choices = {};
  for (const id of involved) {
    choices[id] = chart(id).filter((a) => ['EXPENSE', ...BS].includes(a.cls))
      .map((a) => ({ ...a, ic: isIc(id, a), cp: a.cls === 'EXPENSE' ? null : (mapping.counterparties?.[id]?.[a.id] || findCounterparty(a, id, people, mapping).id || null) }))
      .sort((a, b) => (a.code + a.name).localeCompare(b.code + b.name));
  }
  return {
    asOf, date, basis, rankBy, topN, step, total: total / 100, problems, candidates, journals, need, choices,
    payerExpenseChoices: o.payerId ? chart(o.payerId).filter((a) => a.cls === 'EXPENSE').sort((a, b) => (a.code + a.name).localeCompare(b.code + b.name)) : [],
    entities: people.map((p) => ({ id: p.id, label: p.label, short: p.short })),
    sharesTotal: Object.values(shares).reduce((t, x) => t + x, 0) / 100,
  };
}

// Monthly movement series for charts. Uses each entity's own financial-year boundary.
export function trend(snaps, cfg, mapping) {
  const ordered = orderedSnapshots(snaps, cfg).filter((s) => isIncluded(cfg, s));
  const months = [...new Set(ordered.flatMap((s) => Object.keys(s.months || {})))].sort();
  const series = [];
  for (const m of months) {
    let revenue = 0, profit = 0, cash = 0, entitiesSeen = 0;
    const prev = prevMonthEnd(m);
    const roleOf = roleResolver(ordered, m, mapping);
    ordered.forEach((s) => {
      const role = roleOf(s);
      const cur = entityNets(s, m, mapping, role);
      if (!cur) return;
      const start = fyStart(m, s.fyEndMonth, s.fyEndDay);
      const share = entityOwnership(cfg, s); // part owned companies count at their share
      const curM = metrics(plScale(cur.nets, share), 1);
      let pm = { revenue: 0, netProfit: 0 };
      if (prev >= start) {
        const p = entityNets(s, prev, mapping, role);
        if (!p) return; // cannot compute a clean monthly movement without the prior month
        pm = metrics(plScale(p.nets, share), 1);
      }
      entitiesSeen++;
      revenue += curM.revenue - pm.revenue;
      profit += curM.netProfit - pm.netProfit;
      cash += metrics(cur.nets, 1).cash * share;
    });
    if (entitiesSeen) series.push({ month: m, revenue, profit, cash, entities: entitiesSeen });
  }
  return series;
}
