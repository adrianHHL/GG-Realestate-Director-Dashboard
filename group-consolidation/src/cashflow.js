// Cash flow: every balance sheet nominal is allocated to a cash flow heading, and the movement in the headings, together with
// the profit, is reconciled to the movement on the bank accounts.
import { GROUPS, GROUP_BY_KEY, fixedAssetBuilding, parseBuildingRules, resolveGroup } from './groups.js';
import { entityNets, prevMonthEnd, fyStart, monthsBefore, orderedSnapshots, roleResolver, entityLabel, entityOwnership, isIncluded } from './consolidate.js';

const PL_KEYS = GROUPS.filter((g) => g.stmt === 'pl').map((g) => g.key);
export const SECTIONS = [['operating', 'Operating activities'], ['investing', 'Investing activities'], ['financing', 'Financing activities'], ['excluded', 'Left out of the cash flow']];
const r2 = (n) => Math.round(n * 100) / 100;

// What you get before you change anything. Headings are what appear on the report; rules decide which nominal goes where
// (checked in order, first match wins); a single nominal can also be placed by hand (overrides).
export const DEFAULT_CASHFLOW_MAP = {
  headings: [
    { id: 'dep', name: 'Depreciation (non-cash)', section: 'operating', order: 10 },
    { id: 'arrears', name: 'New rent arrears', section: 'operating', order: 20 },
    { id: 'wc', name: 'Other working capital', section: 'operating', order: 30 },
    { id: 'buildings', name: 'Building additions', section: 'investing', order: 40 },
    { id: 'vehicles', name: 'Motor vehicles', section: 'investing', order: 50 },
    { id: 'otherassets', name: 'Other assets', section: 'investing', order: 60 },
    { id: 'mortgages', name: 'Mortgages', section: 'financing', order: 70 },
    { id: 'icloans', name: 'Loan to / from intercompanies', section: 'financing', order: 80 },
    { id: 'heart', name: 'Finance from Heart & Homes', section: 'financing', order: 85 },
    { id: 'otherloans', name: 'Other loans', section: 'financing', order: 90 },
    { id: 'gbloch', name: 'Received by / repaid to G Bloch', section: 'financing', order: 92 },
    { id: 'dirs', name: 'Received by / repaid to other directors and partners', section: 'financing', order: 94 },
    { id: 'retained', name: 'Dividends and other reserve movements', section: 'financing', order: 100 },
  ],
  // kind: 'entity' = the nominal's name contains the name of another company in the group; 'building' / 'otherfa' split fixed
  // assets the way the balance sheet does; groups = the account mapping groups it must be in; pattern = regex on the nominal name.
  rules: [
    { id: 'r-ic', name: 'Intercompany accounts', heading: 'icloans', groups: ['IC_REC', 'IC_PAY'] },
    { id: 'r-icname', name: 'Investment in subsidiaries and subsidiary share capital (these cancel on consolidation, as on the balance sheet)', heading: 'icloans', groups: ['INVEST', 'SUBEQ'] },
    { id: 'r-gb', name: 'G Bloch director balances', heading: 'gbloch', pattern: 'bloch' },
    { id: 'r-dir', name: 'Other director and partner balances', heading: 'dirs', groups: ['OCL', 'LTL', 'OCA', 'AP', 'AR', 'MORT'], pattern: 'director|partner|shareholder' },
    { id: 'r-re', name: 'Retained earnings (profit closed into it at the year end is taken out)', heading: 'retained', groups: ['RE'] },
    { id: 'r-dep', name: 'Accumulated depreciation', heading: 'dep', groups: ['FA'], pattern: 'deprec|depn|amortis|accum' },
    { id: 'r-veh', name: 'Motor vehicles', heading: 'vehicles', groups: ['FA'], pattern: 'motor|vehicle|\\bcars?\\b|\\bvans?\\b' },
    { id: 'r-bld', name: 'A property (any building name)', heading: 'buildings', groups: ['FA'], kind: 'building' },
    { id: 'r-fa', name: 'Other fixed assets, one line per name', heading: 'otherassets', groups: ['FA'], kind: 'otherfa', perName: true },
    { id: 'r-ar', name: 'Accounts receivable', heading: 'arrears', groups: ['AR'] },
    { id: 'r-heart', name: 'Heart & Homes finance', heading: 'heart', pattern: 'heart\\s*(&|and|\\+)\\s*homes' },
    { id: 'r-mort', name: 'Bank loans and mortgages', heading: 'mortgages', groups: ['MORT', 'LTL', 'OCL'], pattern: 'mortgage|bank loan|bank borrowing|bounce\\s*back|\\bbbl\\b|cbils|\\bloan\\b.*\\bbank\\b|\\bbank\\b.*\\bloan\\b' },
    { id: 'r-wc', name: 'Working capital (debtors, creditors, VAT, accruals, prepayments, stock)', heading: 'wc', groups: ['OCA', 'AP', 'OCL'] },
    { id: 'r-other', name: 'Everything else on the balance sheet', heading: 'otherloans' },
  ],
  overrides: {},
};

export function normaliseMap(m) {
  const base = DEFAULT_CASHFLOW_MAP;
  const wasV = m?.v || 1;
  // a map saved before the director lines existed gets them added once (v2), without touching anything the user changed
  if (m && Array.isArray(m.headings) && m.headings.length && !(m.v >= 2)) {
    m = { ...m, v: 8, headings: [...m.headings], rules: Array.isArray(m.rules) ? [...m.rules] : [...base.rules] };
    for (const id of ['gbloch', 'dirs']) if (!m.headings.some((h) => h.id === id)) m.headings.push(base.headings.find((h) => h.id === id));
    for (const id of ['r-gb', 'r-dir']) if (!m.rules.some((r) => r.id === id)) { const at = m.rules.findIndex((r) => r.id === 'r-re'); m.rules.splice(at >= 0 ? at : Math.max(0, m.rules.length - 1), 0, base.rules.find((r) => r.id === id)); }
  }
  if (m && Array.isArray(m.headings) && Array.isArray(m.rules) && wasV < 8) { // the Heart & Homes line, added once to a saved map
    m = { ...m, headings: [...m.headings], rules: [...m.rules] };
    if (!m.headings.some((h) => h.id === 'heart')) m.headings.push(base.headings.find((h) => h.id === 'heart'));
    if (!m.rules.some((r) => r.id === 'r-heart')) { const at = m.rules.findIndex((r) => r.id === 'r-mort'); m.rules.splice(at >= 0 ? at : Math.max(0, m.rules.length - 1), 0, base.rules.find((r) => r.id === 'r-heart')); }
  }
  // a saved map made before v5 matched nominals by company name; intercompany is now exactly what the balance sheet and the Elimination matrix use (the account mapping groups)
  if (m && Array.isArray(m.rules) && wasV < 8) { const d = base.rules.find((q) => q.id === 'r-icname'); m = { ...m, v: 8, headings: (m.headings || []).map((h) => (h.id === 'wc' && h.name === 'Working capital' ? { ...h, name: 'Other working capital' } : h)), rules: m.rules.map((r) => (r.id === 'r-icname' && !r.pattern ? { ...r, name: d.name, groups: d.groups, kind: '' } : r)) }; }
  if (m && Array.isArray(m.headings) && wasV < 9) { // mortgages now come above intercompany loans (a saved map still on the old default order is swapped once)
    const ic = m.headings.find((h) => h.id === 'icloans'), mo = m.headings.find((h) => h.id === 'mortgages');
    m = { ...m, headings: m.headings.map((h) => (ic && mo && ic.order === 70 && mo.order === 80 ? (h.id === 'icloans' ? { ...h, order: 80 } : h.id === 'mortgages' ? { ...h, order: 70 } : h) : h)).map((h) => (h.id === 'icloans' && h.name === 'Loan to intercompanies' ? { ...h, name: 'Loan to / from intercompanies' } : h)) };
  }
  const headings = (Array.isArray(m?.headings) && m.headings.length ? m.headings : base.headings).map((h, i) => ({ id: String(h.id || `h${i}`), name: String(h.name || '').trim() || 'Untitled', section: SECTIONS.some((s) => s[0] === h.section) ? h.section : 'operating', order: Number.isFinite(+h.order) ? +h.order : (i + 1) * 10 }));
  const rules = (Array.isArray(m?.rules) ? m.rules : base.rules).map((r, i) => ({ id: String(r.id || `r${i}`), name: String(r.name || '').trim(), heading: String(r.heading || ''), groups: Array.isArray(r.groups) ? r.groups.filter((g) => GROUP_BY_KEY[g]) : [], pattern: String(r.pattern || ''), kind: ['entity', 'building', 'otherfa'].includes(r.kind) ? r.kind : '', perName: !!r.perName }));
    return { v: 9, headings, rules, overrides: m?.overrides && typeof m.overrides === 'object' ? m.overrides : {} };
}

const words = (s) => String(s || '').toLowerCase().replace(/\b(limited|ltd|llp|plc|the|and|co|company|properties|property|holdings|group)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length > 1);
const hasWords = (name, entity) => { const have = words(name), need = words(entity); return need.length > 0 && need.every((w) => have.includes(w)); };

// Which heading a balance sheet nominal belongs to, and why.
export function classify(acct, entityId, ctx) {
  const { map, entityLabels, buildingRules } = ctx;
  const heads = Object.fromEntries(map.headings.map((h) => [h.id, h]));
  const ov = map.overrides?.[entityId]?.[acct.id];
  if (ov && heads[ov]) return { heading: ov, label: heads[ov].name, source: 'chosen' };
  if (acct.group === 'DIRLOAN' && heads.gbloch) return { heading: 'gbloch', label: heads.gbloch.name, source: 'rule', rule: 'G Bloch director balances (balance sheet line)', ruleId: 'r-gb' };
  if (acct.group === 'HEART' && heads.heart) return { heading: 'heart', label: heads.heart.name, source: 'rule', rule: 'Heart & Homes Ltd balances (balance sheet line)', ruleId: 'r-heart' };
  for (const r of map.rules) {
    const h = heads[r.heading];
    if (!h) continue;
    if (r.groups?.length && !r.groups.includes(acct.group)) continue;
    if (r.pattern) { let re; try { re = new RegExp(r.pattern, 'i'); } catch { continue; } if (!re.test(acct.name || '')) continue; }
    if (r.kind === 'entity' && !entityLabels.some((l) => l.id !== entityId && hasWords(acct.name, l.label))) continue;
    if (r.kind === 'building' && !fixedAssetBuilding(acct.name, buildingRules).building) continue;
    if (r.kind === 'otherfa' && fixedAssetBuilding(acct.name, buildingRules).building) continue;
    if (r.perName) { const label = fixedAssetBuilding(acct.name, buildingRules).label || acct.name; return { heading: `name:${label}`, label, section: h.section, order: h.order, source: 'rule', rule: r.name }; }
    return { heading: h.id, label: h.name, source: 'rule', rule: r.name, ruleId: r.id };
  }
  return { heading: 'otherloans', label: heads.otherloans?.name || 'Other balances', source: 'default' };
}

// The period's profit and loss movement for one company, the way the profit and loss page works it out (TB movement month by month).
function periodNets(snap, role, asOf, n, mapping) {
  const nets = {};
  let m = asOf;
  for (let j = 0; j < n; j++) {
    const cur = entityNets(snap, m, mapping, role);
    const prev = prevMonthEnd(m);
    const needPrev = prev >= fyStart(m, snap.fyEndMonth, snap.fyEndDay);
    const before = needPrev ? entityNets(snap, prev, mapping, role) : null;
    if (!cur || (needPrev && !before)) return null;
    for (const k of PL_KEYS) nets[k] = (nets[k] || 0) + (cur.nets[k] || 0) - (before ? before.nets[k] || 0 : 0);
    m = prev;
  }
  return nets;
}

// Cash flow for the n months ending asOf, for the companies in `ids` (all included companies when omitted).
export function cashflow(snaps, cfg, mapping, cfmap, asOf, n, ids, txRecords = []) {
  const txOf = Object.fromEntries((txRecords || []).filter(Boolean).map((r) => [r.tenantId, r]));
  const map = normaliseMap(cfmap);
  const months = Math.max(1, Math.min(24, Math.floor(n) || 1));
  const open = monthsBefore(asOf, months);
  const ordered = orderedSnapshots(snaps, cfg);
  const roleOf = roleResolver(ordered, asOf, mapping);
  const entityLabels = ordered.filter((s) => isIncluded(cfg, s)).map((s) => ({ id: s.tenantId, label: entityLabel(cfg, s) }));
  const buildingRules = parseBuildingRules(cfg.buildings);
  const want = ids && ids.length ? new Set(ids) : null;
  const warnings = [];
  const heads = {}; // heading id -> { id, name, section, order, movement, nominals: [] }
  let np100 = 0, npShare = 0, openCash = 0, closeCash = 0, used = 0;
  const cashAccounts = [], perEnt = {};
  for (const snap of ordered) {
    if (!isIncluded(cfg, snap) || (want && !want.has(snap.tenantId))) continue;
    const label = entityLabel(cfg, snap), role = roleOf(snap), own = entityOwnership(cfg, snap);
    const a = entityNets(snap, asOf, mapping, role), b = entityNets(snap, open, mapping, role), pl = periodNets(snap, role, asOf, months, mapping);
    if (!a || !b || !pl) { warnings.push(`${label}: no data for ${!a ? asOf : !b ? open : 'part of the period'}, so it is left out.`); continue; }
    used++;
    const profit = -PL_KEYS.reduce((t, k) => t + (pl[k] || 0), 0);
    np100 += profit; npShare += profit * own;
    perEnt[snap.tenantId] = { label, profit: profit * own, cash: 0 };
    const before = Object.fromEntries(b.lines.map((l) => [l.id, l.net]));
    // At each year end the year's profit is closed into retained earnings. That profit is already in the profit above, so it is taken out of the reserves movement.
    let closed = 0;
    for (let d = asOf; fyStart(d, snap.fyEndMonth, snap.fyEndDay) > open;) {
      const f = prevMonthEnd(fyStart(d, snap.fyEndMonth, snap.fyEndDay)), at = entityNets(snap, f, mapping, role);
      if (!at) { warnings.push(`${label}: no data for ${f}, the year end, so the profit closed into retained earnings could not be taken out.`); break; }
      closed += own * PL_KEYS.reduce((t, k) => t + (at.nets[k] || 0), 0);
      d = f;
    }
    const seen = new Set();
    for (const l of a.lines) {
      seen.add(l.id);
      if (GROUP_BY_KEY[l.group]?.stmt !== 'bs') continue;
      const acct = snap.accounts[l.id] || { name: l.name };
      const was = (before[l.id] || 0) * own, now = l.net * own;
      if (l.group === 'CASH') { perEnt[snap.tenantId].cash += now - was; openCash += was; closeCash += now; cashAccounts.push({ entity: label, code: acct.code || '', name: l.name, opening: r2(was), closing: r2(now) }); continue; }
      const move = -(now - was);
      if (Math.abs(move) < 0.005) continue;
      const c = classify({ id: l.id, name: l.name, group: l.group, type: acct.type, cls: acct.cls }, snap.tenantId, { map, entityLabels, buildingRules });
      const h = (heads[c.heading] ||= (map.headings.find((x) => x.id === c.heading) ? { ...map.headings.find((x) => x.id === c.heading), movement: 0, nominals: [] } : { id: c.heading, name: c.label, section: c.section || 'investing', order: c.order || 60, movement: 0, nominals: [] }));
      h.movement += move;
      h.nominals.push({ entity: label, entityId: snap.tenantId, accountId: l.id, code: acct.code || '', name: l.name, group: l.group, movement: r2(move), full: r2(move / own), isNew: Math.abs(was) < 0.005, source: c.source, rule: c.rule || '', ruleId: c.ruleId || '' });
    }
    if (Math.abs(closed) >= 0.005) {
      const c = classify({ id: '__close', name: 'Profit closed into retained earnings at the year end', group: 'RE' }, snap.tenantId, { map, entityLabels, buildingRules });
      const h = (heads[c.heading] ||= (map.headings.find((x) => x.id === c.heading) ? { ...map.headings.find((x) => x.id === c.heading), movement: 0, nominals: [] } : { id: c.heading, name: c.label, section: 'financing', order: 100, movement: 0, nominals: [] }));
      h.movement += closed;
      h.nominals.push({ entity: label, entityId: snap.tenantId, accountId: '__close', code: '', name: 'Profit closed into retained earnings at the year end', group: 'RE', movement: r2(closed), source: 'rule', rule: c.rule || '' });
    }
    for (const l of b.lines) { // an account that had a balance at the start and none now
      if (seen.has(l.id) || GROUP_BY_KEY[l.group]?.stmt !== 'bs') continue;
      const acct = snap.accounts[l.id] || { name: l.name };
      if (l.group === 'CASH') { perEnt[snap.tenantId].cash -= l.net * own; openCash += l.net * own; cashAccounts.push({ entity: label, code: acct.code || '', name: l.name, opening: r2(l.net * own), closing: 0 }); continue; }
      const move = l.net * own; if (Math.abs(move) < 0.005) continue;
      const c = classify({ id: l.id, name: l.name, group: l.group, type: acct.type, cls: acct.cls }, snap.tenantId, { map, entityLabels, buildingRules });
      const h = (heads[c.heading] ||= (map.headings.find((x) => x.id === c.heading) ? { ...map.headings.find((x) => x.id === c.heading), movement: 0, nominals: [] } : { id: c.heading, name: c.label, section: c.section || 'investing', order: c.order || 60, movement: 0, nominals: [] }));
      h.movement += move;
      h.nominals.push({ entity: label, entityId: snap.tenantId, accountId: l.id, code: acct.code || '', name: l.name, group: l.group, movement: r2(move), full: r2(move / own), source: c.source, rule: c.rule || '' });
    }
  }
  // With every company in, intercompany balances cancel at full size. What is left of them comes from counting a joint venture at its
  // share only, and is shown on its own line (the same money as Owed by / to joint ventures on the balance sheet), not as an intercompany loan.
  const allIn = !want || entityLabels.every((l) => want.has(l.id));
  const ic = heads.icloans;
  if (allIn && ic) {
    const jv = ic.nominals.map((n) => ({ ...n, movement: r2(n.movement - n.full) })).filter((n) => Math.abs(n.movement) >= 0.005);
    if (jv.length) {
      const part = jv.reduce((t, n) => t + n.movement, 0);
      ic.nominals.forEach((n) => { n.movement = n.full; });
      ic.movement -= part;
      heads.jvloans = { id: 'jvloans', name: 'Lent to / repaid by joint ventures', section: ic.section, order: ic.order + 1, movement: part, nominals: jv };
      if (!ic.nominals.some((n) => Math.abs(n.movement) >= 0.005)) delete heads.icloans;
    }
  }
  if (allIn && heads.icloans && Math.abs(heads.icloans.movement) >= 0.5) { // say where the leftover comes from, so it can be chased
    const top = [...heads.icloans.nominals].filter((n) => Math.abs(n.movement) >= 0.5).sort((p, q) => Math.abs(q.movement) - Math.abs(p.movement)).slice(0, 4).map((n) => `${n.entity}: ${n.name} ${n.movement < 0 ? '-' : ''}£${Math.abs(Math.round(n.movement)).toLocaleString('en-GB')}`);
    warnings.push(`Loan to intercompanies does not cancel (£${Math.round(heads.icloans.movement).toLocaleString('en-GB')} left). The movement on both sides of an intercompany balance should match. Largest nominals: ${top.join('; ')}. Open the heading to see the nominals, or check the Elimination matrix.`);
  }
  // each nominal's share (a part owned company counts at its share), fixed before any journal is set against it so a nominal on several lines of a journal is scaled the same way each time
  const ownOf = new Map(Object.values(heads).flatMap((h) => h.nominals).map((q) => [q, q.full ? q.movement / q.full : 1]));
  { // Revaluations, found from the journals: a manual journal that debits a building and credits a revaluation reserve is not cash. Its amount is
    // taken off the building outlay and off the reserve movement, in the same figures, and shows only as a contra when drilling in.
    const all = Object.values(heads).flatMap((h) => h.nominals.map((nm) => ({ h, n: nm })));
    const isRes = (nm) => /revaluation|revalued|fair value reserve/i.test(nm);
    for (const [e, rec] of Object.entries(txOf)) {
      const mine = all.filter(({ n: q }) => q.entityId === e && q.code);
      const byCode = (c) => mine.filter(({ n: q }) => q.code === c);
      const bld = new Set(mine.filter(({ h }) => h.id === 'buildings').map(({ n: q }) => q.code));
      for (const t of Object.values(rec.items || {})) {
        if (t.src !== 'manualjournal' || /^(DELETED|VOIDED)$/.test(t.status || '') || !(t.date > open && t.date <= asOf)) continue;
        const debits = t.lines.filter((l) => l.net > 0 && bld.has(l.code));
        const credits = t.lines.filter((l) => l.net < 0 && byCode(l.code).some(({ n: q }) => isRes(q.name)));
        const dTot = debits.reduce((q, l) => q + l.net, 0), cTot = -credits.reduce((q, l) => q + l.net, 0), R = Math.min(dTot, cTot);
        if (R < 0.005) continue;
        const label = (nm) => `Revaluation: ${nm}`;
        for (const l of debits) for (const { h, n: q } of byCode(l.code)) {
          const share = R * (l.net / dTot), own = ownOf.get(q) ?? 1, amt = r2(share * own);
          q.movement = r2(q.movement + amt); h.movement += amt;
          (q.contras ||= []).push({ name: label(credits.map((c) => byCode(c.code)[0]?.n.name).filter(Boolean).join(', ')), amount: amt });
        }
        for (const l of credits) for (const { h, n: q } of byCode(l.code)) {
          const share = R * (-l.net / cTot), own = ownOf.get(q) ?? 1, amt = r2(share * own);
          q.movement = r2(q.movement - amt); h.movement -= amt;
          (q.contras ||= []).push({ name: label(debits.map((d) => byCode(d.code)[0]?.n.name).filter(Boolean).join(', ')), amount: -amt });
        }
      }
    }
  }
  { // A journal that only moves a balance from one mortgage or loan nominal to another is not borrowing or repayment:
    // the nominals are set against each other on the Mortgages line, so what is left is the real movement. Shown as a contra when drilling in.
    const all = Object.values(heads).flatMap((h) => h.nominals.map((nm) => ({ h, n: nm })));
    const lab = (e) => entityLabels.find((q) => q.id === e)?.label || e;
    for (const e of [...new Set(all.filter(({ h }) => h.id === 'mortgages').map(({ n: q }) => q.entityId))]) {
      if (!txOf[e]) warnings.push(`${lab(e)}: no transactions are stored, so mortgage journals could not be looked at. Read them on the Transactions page.`);
      else if (txOf[e].since && txOf[e].since > open) warnings.push(`${lab(e)}: transactions are only stored from ${txOf[e].since}, so mortgage journals before that cannot be found.`);
    }
    for (const [e, rec] of Object.entries(txOf)) {
      const mine = all.filter(({ n: q }) => q.entityId === e && q.code);
      const byCode = (c) => mine.filter(({ n: q }) => q.code === c);
      let seen = 0, netted = 0, warnedJ = 0;
      for (const t of Object.values(rec.items || {})) {
        if (t.src !== 'manualjournal' || /^(DELETED|VOIDED)$/.test(t.status || '') || !(t.date > open && t.date <= asOf) || !t.lines.length) continue;
        // only the lines on mortgage or loan nominals are looked at: what one side took out of a loan and the other put into a loan cancels, up to the
        // smaller side. Anything else in the journal (a fee, a bank line, the building) is left as it is.
        const KEEP = new Set(['icloans', 'jvloans', 'gbloch', 'dirs', 'heart', 'buildings']);
        const isLoan = ({ h, n: q }) => h.id === 'mortgages' || (!KEEP.has(h.id) && h.section !== 'investing' && h.section !== 'operating' && /mortgage|\bloan\b|bounce\s*back|\bbbl\b|cbils/i.test(q.name));
        const ml = t.lines.map((l) => ({ l, hit: byCode(l.code).filter(isLoan) })).filter((f) => f.hit.length);
        const D = ml.filter((f) => f.l.net > 0).reduce((q, f) => q + f.l.net, 0), C = -ml.filter((f) => f.l.net < 0).reduce((q, f) => q + f.l.net, 0), M = Math.min(D, C);
        if (ml.length) seen++;
        if (M < 0.005) continue;
        netted++;
        for (const f of ml) for (const { h, n: q } of f.hit) {
          const own = ownOf.get(q) ?? 1, amt = r2(f.l.net * (M / (f.l.net > 0 ? D : C)) * own);
          const others = ml.filter((g) => g !== f && g.l.net * f.l.net < 0).flatMap((g) => g.hit.map(({ n: z }) => z.name));
          q.movement = r2(q.movement + amt); h.movement += amt;
          (q.contras ||= []).push({ name: `Transfer between nominals: ${[...new Set(others)].join(', ')}`, amount: amt });
        }
        if (Math.abs(D - C) >= 0.5 && warnedJ < 3) { // part of the journal is not between loan nominals: say what it is, so it can be placed
          warnedJ++;
          const rest = t.lines.map((l) => ({ l, hit: byCode(l.code) })).filter((f) => !f.hit.some(isLoan)).map((f) => `${f.hit[0] ? f.hit[0].n.name + ' (' + f.hit[0].h.name + ')' : 'account ' + f.l.code + ' (not in this cash flow)'} ${f.l.net > 0 ? 'debit' : 'credit'} £${Math.abs(Math.round(f.l.net)).toLocaleString('en-GB')}`);
          warnings.push(`${lab(e)}: journal ${t.date}${t.narration ? ' "' + t.narration + '"' : ''}: loan nominals moved £${Math.round(D).toLocaleString('en-GB')} out and £${Math.round(C).toLocaleString('en-GB')} in, so £${Math.round(Math.abs(D - C)).toLocaleString('en-GB')} was not matched. Other lines: ${rest.join('; ') || 'none'}.`);
        }
      }
      if (seen && mine.some(({ h }) => h.id === 'mortgages')) warnings.push(`${lab(e)}: ${seen} journal${seen === 1 ? '' : 's'} on mortgage nominals in this period, ${netted} moving a balance between them.`);
    }
  }
  // a nominal whose movement has been set wholly against others is kept on its heading, so its transactions show when drilling in, but is not listed in the cash flow
  for (const h of Object.values(heads)) for (const q of h.nominals) if ((q.contras || []).length && Math.abs(q.movement) < 0.005) q.hidden = true;
  { // a company whose own figures do not reconcile is named, so the month or nominal can be chased
    const moved = {};
    for (const h of Object.values(heads)) if (h.section !== 'excluded') for (const n of h.nominals) moved[n.entityId] = (moved[n.entityId] || 0) + n.movement;
    const bad = Object.entries(perEnt).map(([id, e]) => [e.label, e.cash - (e.profit + (moved[id] || 0))]).filter(([, d]) => Math.abs(d) >= 1).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1])).slice(0, 4);
    if (bad.length) warnings.push(`These companies do not reconcile on their own over ${months} month${months === 1 ? '' : 's'}: ${bad.map(([k, d]) => `${k} ${d < 0 ? '-' : ''}£${Math.abs(Math.round(d)).toLocaleString('en-GB')}`).join('; ')}. Check that their trial balance for ${open}, each month in between and any year end is synced and balances.`);
  }
  const sections = SECTIONS.map(([key, label]) => {
    const rows = Object.values(heads).filter((h) => h.section === key).sort((x, y) => x.order - y.order || x.name.localeCompare(y.name))
      .map((h) => ({ id: h.id, name: h.name, movement: r2(h.movement), nominals: h.nominals.sort((p, q) => p.entity.localeCompare(q.entity) || p.name.localeCompare(q.name)) }));
    return { key, label, rows, total: r2(rows.reduce((t, r) => t + r.movement, 0)) };
  });
  const nci = 0; // part owned companies are counted at the group's share throughout, so nothing is added back
  const computed = r2(npShare + Object.values(heads).filter((h) => h.section !== 'excluded').reduce((t, h) => t + h.movement, 0));
  const actual = r2(closeCash - openCash);
  return {
    asOf, open, months, companies: used, warnings,
    netProfit: r2(npShare), nci, netProfit100: r2(np100),
    sections, computed, openingCash: r2(openCash), closingCash: r2(closeCash), cashMovement: actual,
    difference: r2(actual - computed), cashAccounts,
  };
}

// Every balance sheet nominal with the heading it falls under today: the list on the mapping page.
export function cashflowNominals(snaps, cfg, mapping, cfmap, asOf) {
  const map = normaliseMap(cfmap);
  const ordered = orderedSnapshots(snaps, cfg);
  const roleOf = roleResolver(ordered, asOf, mapping);
  const entityLabels = ordered.filter((s) => isIncluded(cfg, s)).map((s) => ({ id: s.tenantId, label: entityLabel(cfg, s) }));
  const buildingRules = parseBuildingRules(cfg.buildings);
  const out = [];
  for (const snap of ordered) {
    if (!isIncluded(cfg, snap)) continue;
    const role = roleOf(snap);
    const res = entityNets(snap, asOf, mapping, role);
    if (!res) continue;
    for (const l of res.lines) {
      if (GROUP_BY_KEY[l.group]?.stmt !== 'bs' || l.group === 'CASH') continue;
      const acct = snap.accounts[l.id] || {};
      const c = classify({ id: l.id, name: l.name, group: l.group, type: acct.type, cls: acct.cls }, snap.tenantId, { map, entityLabels, buildingRules });
      out.push({ entityId: snap.tenantId, entity: entityLabel(cfg, snap), accountId: l.id, code: acct.code || '', name: l.name, group: l.group, groupLabel: GROUP_BY_KEY[l.group].label, balance: r2(l.net), heading: c.heading, headingLabel: c.label, source: c.source, rule: c.rule || '' });
    }
    // accounts with no balance at this date are listed too, so they can be placed before money moves through them
    const seen = new Set(res.lines.map((l) => l.id));
    for (const [id, acct] of Object.entries(snap.accounts || {})) {
      if (seen.has(id)) continue;
      const { group } = resolveGroup({ ...acct, id }, snap.tenantId, role, mapping, snap.name);
      if (GROUP_BY_KEY[group]?.stmt !== 'bs' || group === 'CASH') continue;
      const c = classify({ id, name: acct.name, group, type: acct.type, cls: acct.cls }, snap.tenantId, { map, entityLabels, buildingRules });
      out.push({ entityId: snap.tenantId, entity: entityLabel(cfg, snap), accountId: id, code: acct.code || '', name: acct.name, group, groupLabel: GROUP_BY_KEY[group].label, balance: 0, heading: c.heading, headingLabel: c.label, source: c.source, rule: c.rule || '' });
    }
  }
  return out;
}
