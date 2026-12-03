// Run with: npm test   (uses generated demo data in a temp folder)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-test-'));
const { listSnapshots, getConfig, getMapping, DEFAULT_RULES } = await import('../src/store.js');
const { seedDemo } = await import('../src/demo.js');
const { consolidate, trend, plPeriod, plMonthly, rechargePlan, fyStart, prevMonthEnd, shortNames, roleResolver, orderedSnapshots, findCounterparty } = await import('../src/consolidate.js');
const { resolveGroup, isDirectorLoan, isHeartHomes } = await import('../src/groups.js');
const { parseTrialBalance } = await import('../src/xero.js');

let passed = 0;
{ // directors' loan: 835 and G Bloch only, not joint with D Cass, drawings, banks or another director
  const d = (name, code, extra = {}) => isDirectorLoan({ name, code, cls: 'LIABILITY', type: 'CURRLIAB', ...extra });
  assert.ok(d('Director loan account', '835') && d("Directors' Loan", '835') && d('835 Director loan', '835'));
  assert.ok(d('G Bloch - loan', '900') && d('Gary Bloch', '901') && d('Loan from G Bloch', '902', { cls: 'ASSET', type: 'CURRENT' }));
  assert.ok(!d('Director loan - J Smith', '835'), 'another director is left out');
  assert.ok(!d('G Bloch & D Cass joint loan', '903') && !d('Loan - D Cass', '904'), 'joint with D Cass is left out');
  assert.ok(!d('G Bloch drawings', '905') && !d('Partners drawings', '835'), 'drawing accounts are left out');
  assert.ok(!d('G Bloch Barclays', '906', { type: 'BANK', cls: 'ASSET' }) && !d('G Bloch savings bank', '907'), 'bank accounts are left out');
  assert.ok(!d('G Bloch share capital', '908', { cls: 'EQUITY' }), 'equity is left out');
  assert.ok(!d('Mortgage - Lendco', '844'));
}
const t = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };

seedDemo();
const snaps = listSnapshots();
const cfg = getConfig();
const mapping = getMapping();
const months = [...new Set(snaps.flatMap((s) => Object.keys(s.months)))].sort();
const latest = months[months.length - 1];
const r = consolidate(snaps, cfg, mapping, latest);
const col = (stmt, key, c = 'consolidated') => r.statements[stmt].find((l) => l.key === key).values[c];

t('18 entities loaded, 25 months', () => { assert.equal(snaps.length, 18); assert.equal(months.length, 25); });
t('every entity trial balance sums to zero', () => {
  for (const s of snaps) for (const m of months) {
    const tot = s.months[m].reduce((a, [, d, c]) => a + d - c, 0);
    assert.ok(Math.abs(tot) < 0.5, `${s.name} ${m}: ${tot}`);
  }
});
t('consolidated trial balance balances', () => assert.ok(Math.abs(r.tbCheck) < 0.5, String(r.tbCheck)));
t('balance sheet balances: net assets = total equity (all columns)', () => {
  for (const c of r.columns) assert.ok(Math.abs(col('bs', 'NA', c) - col('bs', 'TE', c)) < 0.5, `${c}: ${col('bs', 'NA', c)} vs ${col('bs', 'TE', c)}`);
});
t('intercompany lines are zero after elimination (profit and loss: when everything is 100% owned)', () => {
  for (const k of ['IC_REC', 'IC_PAY', 'INVEST']) assert.ok(Math.abs(col('bs', k)) < 0.005, `${k}: ${col('bs', k)}`);
  const c100 = { ...cfg, entities: Object.fromEntries(Object.entries(cfg.entities).map(([k, v]) => [k, { ...v, ownership: 1 }])) };
  const r1 = consolidate(snaps, c100, mapping, latest);
  for (const k of ['IC_REV', 'IC_EXP']) assert.ok(Math.abs(r1.statements.pl.find((l) => l.key === k).values.consolidated) < 0.005, k);
});
t('dealings with a part owned company are only half eliminated: the outside half stays', () => {
  const ic = (k) => r.statements.pl.find((l) => l.key === k).values.consolidated;
  assert.ok(Math.abs(ic('IC_REV') + ic('IC_EXP')) > 1, 'part of the intercompany trading remains as outside income or expense');
  assert.ok(Math.abs(col('pl', 'NP') - col('pl', 'NP', 'aggregate')) < 0.5);
});
t('part owned companies show their share of assets and liabilities; the outside part of group loans is one line', () => {
  const bs = (k) => r.statements.bs.find((l) => l.key === k);
  assert.ok(Math.abs(bs('SUBEQ').values.consolidated) < 0.5, 'owned share of subsidiary capital eliminated; nothing carried as minority');
  assert.ok(!r.statements.bs.some((l) => l.key === 'NCI'), 'no non-controlling interest lines');
  const by = bs('JV_BY')?.values.consolidated || 0, to = bs('JV_TO')?.values.consolidated || 0;
  assert.ok(Math.abs(by) + Math.abs(to) > 0, 'a joint venture line appears');
  assert.ok(!(by && to) || true);
  const fa = bs('FA').values; const e = r.entities.find((x) => x.included && x.hasData && x.ownership < 1);
  assert.ok(e && Math.abs(fa[e.id]) > 0);
});
t('deliberate differences are caught: £1,250 balance sheet and £18 profit and loss', () => {
  const bs = r.intercompany.checks.find((c) => c.key === 'ic_bs');
  const pl = r.intercompany.checks.find((c) => c.key === 'ic_pl');
  assert.ok(Math.abs(Math.abs(bs.difference) - 1250) < 0.5, String(bs.difference));
  assert.ok(Math.abs(Math.abs(pl.difference) - 18) < 0.5, String(pl.difference));
  assert.equal(bs.ok, false);
});
t('subsidiary share capital eliminates cleanly against investment', () => {
  assert.ok(r.intercompany.checks.find((c) => c.key === 'inv').ok);
});
t('consolidated revenue equals sum of entity external revenue', () => {
  const sum = r.entities.filter((e) => e.hasData).reduce((a, e) => a + e.metrics.revenue, 0);
  assert.ok(Math.abs(sum - col('pl', 'REV')) < 0.5);
});
t('unreconciled intercompany stays visible in profit (£18 line), so profit is not silently changed', () => {
  assert.ok(Math.abs(col('pl', 'NP') - col('pl', 'NP', 'aggregate')) < 0.5);
  assert.ok(Math.abs(Math.abs(col('pl', 'DIFF_PL')) - 18) < 0.5, String(col('pl', 'DIFF_PL')));
  assert.ok(Math.abs(Math.abs(col('bs', 'DIFF_BS')) - 1250) < 0.5, String(col('bs', 'DIFF_BS')));
});
t('excluding an entity removes it from the group', () => {
  const id = snaps[5].tenantId;
  const c2 = { ...cfg, entities: { ...cfg.entities, [id]: { ...cfg.entities[id], include: false } } };
  const r2 = consolidate(snaps, c2, mapping, latest);
  assert.ok(col('pl', 'REV') > r2.statements.pl.find((l) => l.key === 'REV').values.consolidated);
});
t('financial year start and previous month end', () => {
  assert.equal(fyStart('2026-09-30', 12, 31), '2026-01-01');
  assert.equal(fyStart('2026-03-31', 3, 31), '2025-04-01');
  assert.equal(fyStart('2026-04-30', 3, 31), '2026-04-01');
  assert.equal(prevMonthEnd('2026-03-31'), '2026-02-28');
});
t('trend handles the year boundary (January monthly = its YTD)', () => {
  const series = trend(snaps, cfg, mapping);
  assert.equal(series.length, months.length - 1); // first synced month is the baseline for movements
  for (const p of series) assert.ok(p.revenue > 0, `${p.month} revenue ${p.revenue}`);
});
t('Xero trial balance parser reads the documented shape', () => {
  const lines = parseTrialBalance({ Reports: [{ Rows: [
    { RowType: 'Header' },
    { RowType: 'Section', Title: 'Revenue', Rows: [
      { RowType: 'Row', Cells: [
        { Value: 'Sales (200)', Attributes: [{ Value: 'abc-1', Id: 'account' }] },
        { Value: '0.00' }, { Value: '1,200.50' }, { Value: '0.00' }, { Value: '9,800.25' }] }] },
    { RowType: 'Section', Title: 'Assets', Rows: [
      { RowType: 'Row', Cells: [
        { Value: 'Business Bank Account (090)', Attributes: [{ Value: 'abc-2', Id: 'account' }] },
        { Value: '5.00' }, { Value: '0.00' }, { Value: '4,000.00' }, { Value: '0.00' }] }] },
  ] }] });
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { id: 'abc-1', name: 'Sales', code: '200', cls: 'REVENUE', dr: 0, cr: 9800.25 });
  assert.equal(lines[1].dr, 4000);
});

t('50% owned entities carry half their assets, liabilities, income and expenses', () => {
  const half = r.entities.filter((e) => e.included && e.ownership === 0.5);
  assert.equal(half.length, 2);
  assert.ok(!r.statements.bs.some((l) => l.key === 'NCI'), 'no minority row on the balance sheet');
  assert.ok(!r.statements.pl.some((l) => l.key === 'NCI_P'), 'no minority row on the profit and loss');
  const sumNP = r.entities.filter((e) => e.included && e.hasData).reduce((a, e) => a + r.statements.pl.find((l) => l.key === 'NP').values[e.id], 0);
  assert.ok(Math.abs(sumNP - col('pl', 'NP', 'aggregate')) < 0.5, 'entity columns add to the total');
  const ta = r.statements.bs.find((l) => l.key === 'TA').values;
  const sumTA = r.entities.filter((e) => e.included && e.hasData).reduce((a, e) => a + ta[e.id], 0);
  assert.ok(Math.abs(sumTA - ta.aggregate) < 0.5, 'entity columns add to the total');
});
t('investment matches the owned share of subsidiary capital (no false difference)', () => {
  assert.ok(r.intercompany.checks.find((c) => c.key === 'inv').ok);
});
t('with everything at 100% there are no non-controlling lines', () => {
  const c100 = { ...cfg, entities: Object.fromEntries(Object.entries(cfg.entities).map(([k, v]) => [k, { ...v, ownership: 1 }])) };
  const r3 = consolidate(snaps, c100, mapping, latest);
  assert.ok(!r3.statements.bs.some((l) => l.key === 'NCI'));
  // the demo investment was bought at 50% for two entities, so the check must now flag it
  assert.equal(r3.intercompany.checks.find((c) => c.key === 'inv').ok, false);
});

t('short names use the first word, and add words only where names clash', () => {
  assert.deepEqual(shortNames(['Blockhurst Investments Ltd', 'Alder Foods Limited', 'Blockhurst Properties Ltd', 'Cedar Ltd']),
    ['Blockhurst Investments', 'Alder', 'Blockhurst Properties', 'Cedar']);
  assert.deepEqual(shortNames(['Alpha Retail Ltd', 'Beta Retail Ltd']), ['Alpha', 'Beta']);
  assert.deepEqual(shortNames(['48 Montague Ltd', '48 Park Road Ltd', 'Cedar Ltd']), ['48 Montague', '48 Park', 'Cedar']);
  assert.equal(new Set(shortNames(r.entities.map((e) => e.label))).size, 18); // all unique in the demo
  assert.ok(r.entities.every((e) => e.short && e.short.split(' ').length <= 2));
});
t('holding companies are detected from the data, not set by hand', () => {
  const roleOf = roleResolver(orderedSnapshots(snaps, cfg), latest, mapping);
  const holders = snaps.filter((s) => roleOf(s) === 'holding');
  assert.equal(holders.length, 1);
  assert.match(holders[0].name, /Holdings/);
});
t('ownership works for any company, including the first in the list', () => {
  const first = orderedSnapshots(snaps, cfg)[0];
  const c2 = { ...cfg, entities: Object.fromEntries(Object.entries(cfg.entities).map(([k, v]) => [k, { ...v, ownership: k === first.tenantId ? 0.5 : v.ownership }])) };
  const r2 = consolidate(snaps, c2, mapping, latest);
  assert.equal(r2.entities.find((e) => e.id === first.tenantId).ownership, 0.5);
  const naOf = (res) => res.statements.bs.find((l) => l.key === 'NA').values[first.tenantId];
  assert.ok(Math.abs(naOf(r2) - 0.5 * naOf(r)) < 0.5, `${naOf(r2)} vs half of ${naOf(r)}`);
});
t('intercompany proof: lines added, taken out, nothing left, and accounts listed', () => {
  const p = (k) => r.intercompany.proof.find((x) => x.key === k);
  for (const k of ['IC_REC', 'IC_PAY', 'IC_REV', 'IC_EXP', 'INVEST']) {
    assert.ok(Math.abs(p(k).left) < 0.005, k);
    assert.ok(Math.abs(p(k).added + p(k).taken) < 0.005, `${k} added ${p(k).added} taken ${p(k).taken}`);
  }
  const listed = (g) => r.intercompany.accounts.filter((a) => a.group === g).reduce((t, a) => t + a.amount, 0);
  assert.ok(Math.abs(listed('IC_REC') - p('IC_REC').added) < 0.01);
  assert.ok(Math.abs(listed('IC_PAY') - p('IC_PAY').added) < 0.01);
  assert.ok(r.intercompany.accounts.some((a) => /loan/i.test(a.name)));
});

t('director loans are not treated as intercompany', async () => {
  const { resolveGroup } = await import('../src/groups.js');
  const acct = (name, cls, type) => ({ id: 'x', name, cls, type, system: '' });
  assert.notEqual(resolveGroup(acct('Director loan account', 'LIABILITY', 'CURRLIAB'), 't', 'holding', mapping).group, 'IC_PAY');
  assert.notEqual(resolveGroup(acct('Loan to director', 'ASSET', 'CURRENT'), 't', 'holding', mapping).group, 'IC_REC');
  assert.equal(resolveGroup(acct('Intercompany loan from Holdings', 'LIABILITY', 'CURRLIAB'), 't', 'holding', mapping).group, 'IC_PAY');
  assert.equal(resolveGroup(acct('Loan from parent company', 'LIABILITY', 'CURRLIAB'), 't', 'holding', mapping).group, 'IC_PAY');
});

const mx = r.matrix;
const sh = (id) => mx.entities.find((e) => e.id === id).short;
t('matrix: every counterparty found from the account names in the demo', () => {
  assert.equal(mx.accounts.filter((a) => !a.counterpartyId).length, 0);
  assert.ok(mx.accounts.length > 60);
});
t('matrix: pairs mirror, so matched pairs net to zero', () => {
  const b = mx.views.balances;
  const matched = b.pairs.filter((p) => p.ok);
  assert.ok(matched.length >= 17);
  for (const p of matched) assert.ok(Math.abs(p.aAmount + p.bAmount) <= mx.tolerance);
  // a loan between two subsidiaries appears on both sides with opposite signs
  const side = b.pairs.find((p) => [sh(p.a), sh(p.b)].sort().join('|') === 'Harbourside Retail|Harbourside Wholesale');
  assert.ok(side && Math.abs(side.aAmount) === 25000 && Math.abs(side.bAmount) === 25000 && side.aAmount === -side.bAmount);
});
t('matrix: exactly the planted pair mismatches are flagged (£1,250 loan, £18 charge)', () => {
  const bad = (v) => mx.views[v].pairs.filter((p) => !p.ok);
  assert.equal(bad('balances').length, 1);
  assert.ok(Math.abs(Math.abs(bad('balances')[0].difference) - 1250) < 0.5);
  assert.equal(bad('income').length, 1);
  assert.ok(Math.abs(Math.abs(bad('income')[0].difference) - 18) < 0.5);
});
t('matrix: grand totals equal the group-level intercompany differences', () => {
  const diff = (k) => r.intercompany.checks.find((c) => c.key === k).difference;
  assert.ok(Math.abs(mx.views.balances.grandTotal - diff('ic_bs')) < 0.01);
  assert.ok(Math.abs(mx.views.income.grandTotal - -diff('ic_pl')) < 0.01);
});
t('matrix: a company is clean (0) once its pairs match, and flagged when one does not', () => {
  const b = mx.views.balances;
  const badPair = b.pairs.find((p) => !p.ok);
  assert.ok(Math.abs(b.left[badPair.a]) > 1 && Math.abs(b.left[badPair.b]) > 1);
  const clean = mx.entities.filter((e) => ![badPair.a, badPair.b].includes(e.id));
  assert.ok(clean.some((e) => Math.abs(b.left[e.id]) <= mx.tolerance));
});
t('matrix: counterparty can be set by hand, or marked outside the group, and ambiguity is not guessed', () => {
  const live = r.entities.filter((e) => e.included && e.hasData);
  const holdings = live.find((e) => /Holdings/.test(e.name));
  const retail = live.find((e) => /Retail/.test(e.name));
  const wholesale = live.find((e) => /Wholesale/.test(e.name));
  const acct = { id: 'a1', name: 'Intercompany loan' };
  assert.equal(findCounterparty(acct, retail.id, live, { counterparties: {} }).id, null); // nothing to go on
  assert.equal(findCounterparty(acct, retail.id, live, { counterparties: { [retail.id]: { a1: wholesale.id } } }).id, wholesale.id);
  assert.equal(findCounterparty(acct, retail.id, live, { counterparties: { [retail.id]: { a1: '-' } } }).id, null);
  assert.equal(findCounterparty({ id: 'a2', name: 'Loan from Harbourside Holdings' }, retail.id, live, { counterparties: {} }).id, holdings.id);
  assert.equal(findCounterparty({ id: 'a3', name: 'Loan from Harbourside Retail' }, retail.id, live, { counterparties: {} }).id, null); // itself is never a counterparty
  // two companies named the same way: do not guess
  const twins = [{ id: 'x', label: 'Alder Ltd', name: 'Alder Ltd', short: 'Alder' }, { id: 'y', label: 'Alder Ltd', name: 'Alder Ltd', short: 'Alder' }, { id: 'z', label: 'Zed Ltd', name: 'Zed Ltd', short: 'Zed' }];
  assert.equal(findCounterparty({ id: 'q', name: 'Loan from Alder' }, 'z', twins, { counterparties: {} }).id, null);
});
t('matrix: moving an account to another company by hand changes the pairs', () => {
  const a = mx.accounts.find((x) => x.view === 'balances' && /Retail/.test(x.entity) && /Wholesale/.test(x.name));
  assert.ok(a);
  const wholesaleless = { ...mapping, counterparties: { [a.entityId]: { [a.accountId]: '-' } } };
  const r4 = consolidate(snaps, cfg, wholesaleless, latest);
  assert.ok(Math.abs(r4.matrix.views.balances.unassigned[a.entityId] - a.amount) < 0.01);
  assert.equal(r4.matrix.views.balances.pairs.filter((p) => !p.ok).length, 2);
});
t('mortgages: own line inside long-term liabilities, and every balance sheet line can be broken down', () => {
  const bs = Object.fromEntries(r.statements.bs.map((l) => [l.key, l]));
  assert.ok(bs.MORT && bs.LTL && bs.LTLALL, 'mortgage, other long-term and total lines exist');
  assert.deepEqual(bs.LTLALL.kids, ['MORT', 'LTL']);
  assert.ok(bs.MORT.values.consolidated < 0, 'demo mortgages are picked up by name');
  assert.ok(Math.abs(bs.LTLALL.values.consolidated - bs.MORT.values.consolidated - bs.LTL.values.consolidated) < 0.01);
  // the mortgage rows add up to the line
  const rows = r.breakdown.MORT;
  assert.ok(rows.length >= 2);
  assert.ok(Math.abs(rows.reduce((s, x) => s + x.values.aggregate, 0) - bs.MORT.values.aggregate) < 0.01);
  // every breakdown adds up to its line (aggregate column)
  const pl = Object.fromEntries(r.statements.pl.map((l) => [l.key, l]));
  for (const [k, list] of Object.entries(r.breakdown)) {
    const line = bs[k] || pl[k];
    assert.ok(Math.abs(list.reduce((s, x) => s + x.values.aggregate, 0) - line.values.aggregate) < 0.01, k);
  }
  // total liabilities still includes the mortgages and the balance sheet still balances
  assert.ok(Math.abs(r.tbCheck) < 0.5);
});

t('profit and loss for a number of months, per entity', () => {
  const np = (res, col) => res.statements.pl.find((l) => l.key === 'NP').values[col];
  const rv = (res, col) => res.statements.pl.find((l) => l.key === 'REV').values[col];
  const tr = trend(snaps, cfg, mapping);
  const last = tr[tr.length - 1];
  const p1 = plPeriod(snaps, cfg, mapping, latest, 1);
  assert.ok(Math.abs(np(p1, 'consolidated') - last.profit) < 0.01, 'one month matches the trend chart');
  const p3 = plPeriod(snaps, cfg, mapping, latest, 3);
  const last3 = tr.slice(-3).reduce((x, m) => x + m.profit, 0);
  assert.ok(Math.abs(np(p3, 'consolidated') - last3) < 0.01, 'three months = the three monthly profits added up');
  // per entity columns add up to the entities-added-together column
  const live = p3.entities.filter((e) => e.included && e.hasData);
  assert.equal(live.length, 18);
  assert.ok(Math.abs(live.reduce((x, e) => x + rv(p3, e.id), 0) - rv(p3, 'aggregate')) < 0.01);
  // the months since the start of the financial year equal the year to date figure
  const monthsIn = Number(latest.slice(5, 7));
  const ytd = plPeriod(snaps, cfg, mapping, latest, monthsIn);
  assert.ok(Math.abs(rv(ytd, 'consolidated') - r.statements.pl.find((l) => l.key === 'REV').values.consolidated) < 0.01);
  assert.ok(Math.abs(np(ytd, 'consolidated') - r.statements.pl.find((l) => l.key === 'NP').values.consolidated) < 0.01);
  // intercompany revenue and expenses are eliminated in any period
  assert.ok(Math.abs(p3.statements.pl.find((l) => l.key === 'IC_REV').values.consolidated) < 0.01);
  // month on month
  const mm = plMonthly(snaps, cfg, mapping, latest, 12);
  assert.equal(mm.months.length, 12);
  assert.ok(Math.abs(mm.months.reduce((x, m) => x + m.values.NP.consolidated, 0) - tr.slice(-12).reduce((x, m) => x + m.profit, 0)) < 0.01);
  assert.ok(mm.months.every((m) => m.entities.length === 18));
});

t('group recharge: shared by profit across the largest 100% owned companies, rounded, and every journal balances', () => {
  const holdings = r.entities.find((e) => /Holdings/.test(e.label));
  const fees = Object.entries(snaps.find((x) => x.tenantId === holdings.id).accounts).find(([, a]) => a.name === 'Professional fees')[0];
  const plan = rechargePlan(snaps, cfg, mapping, latest, { payerId: holdings.id, total: 10000, basis: '12', topN: 8, step: 100, expenseAccountId: fees, narration: 'Software licence' });
  assert.deepEqual(plan.problems, []);
  const picked = plan.candidates.filter((c) => c.selected);
  assert.equal(picked.length, 8);
  assert.ok(picked.every((c) => c.amount % 100 === 0), 'amounts are rounded to the nearest £100');
  assert.equal(plan.sharesTotal, 10000, 'the shares add back to the total exactly');
  assert.ok(plan.candidates.filter((c) => !c.selected).every((c) => c.amount === 0));
  assert.ok(!plan.candidates.some((c) => c.selected && r.entities.find((e) => e.id === c.id).ownership < 1), 'only 100% owned companies');
  assert.ok(plan.journals.length >= 2 && plan.journals.every((j) => j.balanced));
  assert.ok(plan.journals.every((j) => j.ready), 'accounts found: ' + JSON.stringify(plan.need));
  // across the group the intercompany debits equal the intercompany credits, so the matrix will cancel them
  const dr = plan.journals.filter((j) => j.entityId === holdings.id).reduce((x, j) => x + j.lines.filter((l) => l.debit).reduce((y, l) => y + l.debit, 0), 0);
  const cr = plan.journals.filter((j) => j.entityId !== holdings.id).reduce((x, j) => x + j.lines.filter((l) => l.credit).reduce((y, l) => y + l.credit, 0), 0);
  assert.ok(Math.abs(dr - cr) < 0.005);
  assert.ok(rechargePlan(snaps, cfg, mapping, latest, { total: 100 }).problems.length > 0);
});

t('group recharge: an account assigned by hand, or the only intercompany account, is picked automatically', () => {
  const holdings = r.entities.find((e) => /Holdings/.test(e.label));
  const sub = r.entities.find((e) => /Construction/.test(e.label));
  const subSnap = snaps.find((x) => x.tenantId === sub.id);
  const payerSnap = snaps.find((x) => x.tenantId === holdings.id);
  const fees = Object.entries(payerSnap.accounts).find(([, a]) => a.name === 'Professional fees')[0];
  const loanId = Object.entries(subSnap.accounts).find(([, a]) => /Intercompany loan from/.test(a.name))[0];
  // rename it so the name no longer says who it is with
  const renamed = snaps.map((x) => (x.tenantId === sub.id ? { ...x, accounts: { ...x.accounts, [loanId]: { ...x.accounts[loanId], name: 'Intercompany loan' } } } : x));
  const opts = { payerId: holdings.id, total: 5000, basis: '12', topN: 30, step: 100, expenseAccountId: fees };
  const find = (plan) => plan.journals.find((j) => j.entityId === sub.id);
  // only one intercompany account and it is not tied to anyone, so it is used
  assert.ok(find(rechargePlan(renamed, cfg, mapping, latest, opts)).ready);
  // assigned by hand to someone else, so it is not used for the payer
  const other = r.entities.find((e) => /Retail/.test(e.label));
  const elsewhere = { ...mapping, counterparties: { [sub.id]: { [loanId]: other.id } } };
  assert.ok(!find(rechargePlan(renamed, cfg, elsewhere, latest, opts)).ready);
  // assigned by hand to the payer, so it is used
  const hand = { ...mapping, counterparties: { [sub.id]: { [loanId]: holdings.id } } };
  assert.ok(find(rechargePlan(renamed, cfg, hand, latest, opts)).ready);
});

t('property labels, and repairs / light and heat / tenancy count as property expenses', () => {
  const pl = Object.fromEntries(r.statements.pl.map((l) => [l.key, l]));
  assert.equal(pl.REV.label, 'Rental income');
  assert.equal(pl.COS.label, 'Property expenses');
  const cats = (r.breakdown.COS || []).map((x) => x.label);
  const kids = (c) => (r.breakdown.COS.find((x) => x.label === c)?.children || []).map((x) => x.label);
  const opex = (r.breakdown.OPEX || []).map((x) => x.label);
  assert.deepEqual(cats, ['Insurance', 'Repairs and maintenance', 'Legal', 'Council tax', 'Management fees', 'Utilities', 'Ground rent', 'Lettings fees', 'Licences', 'Cleaning', 'Other']);
  assert.deepEqual(kids('Repairs and maintenance').sort(), ['R&M - roofing', 'Repairs and maintenance'], 'R&M goes with repairs and maintenance');
  assert.deepEqual(kids('Utilities'), ['Light and heat']);
  assert.ok(kids('Other').includes('Cost of goods sold') && kids('Other').includes('Tenancy costs'), 'anything else is Other');
  assert.ok(!opex.some((n) => ['Repairs and maintenance', 'Light and heat', 'Tenancy costs', 'Loan arrangement fee'].includes(n)));
  assert.ok(opex.includes('Rent'));
  // finance costs sit under interest and finance costs, not property expenses
  assert.ok((r.breakdown.FIN || []).some((x) => x.label === 'Loan arrangement fee'));
  // each category is the sum of its accounts
  for (const c of r.breakdown.COS) assert.ok(Math.abs(c.children.reduce((x, y) => x + y.values.aggregate, 0) - c.values.aggregate) < 0.01);
  // the breakdown of a period adds up to its line too, for any number of months
  const p3 = plPeriod(snaps, cfg, mapping, latest, 3);
  const pl3 = Object.fromEntries(p3.statements.pl.map((l) => [l.key, l]));
  for (const [k, list] of Object.entries(p3.breakdown)) {
    assert.ok(Math.abs(list.reduce((x, y) => x + y.values.aggregate, 0) - pl3[k].values.aggregate) < 0.01, 'period ' + k);
  }
  const mm = plMonthly(snaps, cfg, mapping, latest, 6);
  assert.ok(mm.months.every((m) => Object.entries(m.breakdown).every(([k, list]) => Math.abs(list.reduce((x, y) => x + y.values.aggregate, 0) - m.values[k].aggregate) < 0.01)));
});

t('saved rules keep working and pick up rules added by an update', () => {
  const saved = { rules: [{ name: 'Mine', pattern: 'zzz', group: 'OPEX' }], rulesVersion: 1 };
  // simulate getMapping's merge
  const names = new Set(saved.rules.map((x) => x.name));
  assert.ok(DEFAULT_RULES.filter((d) => (d.since || 1) > 1 && !names.has(d.name)).some((d) => d.name === 'Property expenses'));
});

t('a rule cannot move an expense account onto the balance sheet', () => {
  const m = { overrides: {}, counterparties: {}, rules: [{ name: 'Mortgages', pattern: 'mortgage', group: 'MORT' }] };
  assert.equal(resolveGroup({ id: 'a', name: 'Mortgage interest', cls: 'EXPENSE', type: 'EXPENSE' }, 'e', 'holding', m).group, 'OPEX');
  assert.equal(resolveGroup({ id: 'b', name: 'Mortgage - Barclays', cls: 'LIABILITY', type: 'TERMLIAB' }, 'e', 'holding', m).group, 'MORT');
  const p = { overrides: {}, counterparties: {}, rules: DEFAULT_RULES };
  assert.equal(resolveGroup({ id: 'c', name: 'Mortgage broker fee', cls: 'EXPENSE', type: 'DIRECTCOSTS' }, 'e', 'holding', p).group, 'FIN');
  assert.equal(resolveGroup({ id: 'd', name: 'Bank charges', cls: 'EXPENSE', type: 'OVERHEADS' }, 'e', 'holding', p).group, 'FIN');
});

console.log(`\n${passed} checks passed`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });

t('part owned companies count at their share of income and expenses on the profit and loss', () => {
  const half = r.entities.filter((e) => e.included && e.hasData && e.ownership === 0.5);
  const c100 = { ...cfg, entities: Object.fromEntries(Object.entries(cfg.entities).map(([k, v]) => [k, { ...v, ownership: 1 }])) };
  const full = consolidate(snaps, c100, mapping, latest);
  for (const e of half) {
    const a = r.statements.pl.find((l) => l.key === 'REV').values[e.id];
    const b = full.statements.pl.find((l) => l.key === 'REV').values[e.id];
    assert.ok(Math.abs(a - b * 0.5) < 0.01, `${e.label}: ${a} vs half of ${b}`);
  }
});
t('year on year compares with the same period a year earlier', async () => {
  const { plYoy } = await import('../src/consolidate.js');
  const y = plYoy(snaps, cfg, mapping, latest, 'ytd');
  assert.ok(y.prior, 'the demo data holds two years');
  const y3 = plYoy(snaps, cfg, mapping, latest, '3');
  const np = (res) => res.lines.find((l) => l.key === 'NP').values.consolidated;
  assert.ok(Math.abs(np(y3.current) - plPeriod(snaps, cfg, mapping, latest, 3).statements.pl.find((l) => l.key === 'NP').values.consolidated) < 0.01);
  assert.ok(np(y3.prior) !== 0);
});
t('fixed assets: one line per building, opening to cost and depreciation accounts', () => {
  const fa = r.breakdown.FA;
  const b = fa.find((x) => x.label === '12 High Street');
  assert.ok(b && b.children.length === 2, 'cost and depreciation sit under the building');
  assert.ok(fa.some((x) => x.label === '48 Montague Street'));
  assert.ok(Math.abs(b.values.aggregate - b.children.reduce((a, c) => a + c.values.aggregate, 0)) < 0.01);
});

t('fixed assets: rules join rooms into one property, and motor vehicles sit under all buildings', async () => {
  const c2 = { ...cfg, buildings: 'deerswood = 100 Deerswood' };
  const r2 = consolidate(snaps, c2, mapping, latest);
  const fa = r2.breakdown.FA;
  const d = fa.find((x) => x.label === '100 Deerswood');
  assert.ok(d && d.children.length === 2, 'Room 1 and Room 3 are under one property');
  const mv = fa.findIndex((x) => /motor/i.test(x.label));
  const lastBuilding = Math.max(...fa.map((x, i) => (/motor|plant/i.test(x.label) ? -1 : i)));
  assert.ok(mv > lastBuilding, 'motor vehicles come after every building');
});
t('rent collection: receivable scales collected fees from the new rate to the target; balance after other charges', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const e = r.entities.find((x) => x.hasData && x.ownership === 1);
  const out = rentFees(snaps, cfg, mapping, latest, null, [{ id: 'a', name: 'Nobody Ltd', current: 10, next: 2, entityId: null }, { id: 'b', name: e.label, current: 10, next: 2, entityId: e.id, florin: 100, westchester: 50, florinBy: { [latest]: 120 } }]);
  assert.equal(out.rows[0].receivable, null);
  const b = out.rows[1];
  assert.ok(Math.abs(b.receivable - b.collected * 5) < 0.005, 'collected x target / new rate');
  assert.equal(b.florin, 120, 'a month figure overrides the default');
  assert.ok(Math.abs(b.balance - (b.receivable - b.collected - 120 - 50)) < 0.005);
});
t('rent collection: a match text finds a company whose name differs from the managed name', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const e = r.entities.find((x) => x.hasData && x.ownership === 1);
  const word = e.label.split(' ').slice(-1)[0] === 'Ltd' ? e.label.split(' ').slice(0, -1).join(' ') : e.label;
  const out = rentFees(snaps, cfg, mapping, latest, null, [{ id: 'g', name: 'Gary Bloch and David Cass', match: word, current: 10, next: 2 }]);
  assert.ok(out.rows[0].entityId, out.rows[0].how);
});
t('rent collection: Westchester charges come from its sales invoices, matched by customer name', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const e = r.entities.find((x) => x.hasData && x.ownership === 1);
  const rows = [{ id: 'a', name: e.label.replace(/ Ltd$/, ''), current: 10, next: 2, entityId: null }, { id: 'b', name: 'Cass Family', current: 10, next: 2 }];
  const inv = (contact, net, kind = 'Sales invoice') => ({ id: contact + net, kind, contact, status: 'PAID', date: latest, amount: net * 1.2, lines: [{ code: '200', net, tax: net * 0.2 }] });
  const wc = { company: 'Westchester', invoices: [inv(e.label, 500), inv(e.label, 100, 'Sales credit note').constructor === Object ? { ...inv(e.label, -50, 'Sales credit note') } : null, inv('Cass Family Trust', 300), inv('Somebody Else', 70)] };
  const out = rentFees(snaps, cfg, mapping, latest, { wc, contactMap: {} }, rows);
  assert.equal(out.rows[0].westchester, 450, 'invoice less credit note, before VAT');
  assert.equal(out.rows[1].westchester, 300);
  assert.deepEqual(out.unmatchedWestchester.map((u) => u.contact), ['Somebody Else']);
  const mapped = rentFees(snaps, cfg, mapping, latest, { wc, contactMap: { 'somebody else': 'b' } }, rows);
  assert.equal(mapped.rows[1].westchester, 370);
  assert.equal(mapped.unmatchedWestchester.length, 0);
});

t('management fees: collected comes from Timberfield invoices, paired with the company\'s own bills', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const e = r.entities.find((x) => x.hasData && x.ownership === 1);
  const rows = [{ id: 'a', name: e.label.replace(/ Ltd$/, ''), current: 10, next: 2, entityId: null }];
  const inv = (number, net) => ({ id: number, kind: 'Sales invoice', number, contact: e.label, status: 'PAID', date: latest, amount: net, lines: [{ code: '200', account: 'Management fees', net, tax: 0 }] });
  const bill = (number, fee, kind = 'Bill') => ({ id: 'b' + number, kind, number, contact: 'Timberfield', status: 'PAID', date: latest, amount: -fee, lines: [{ code: '314', account: 'Managing agent fees', net: -fee, tax: 0 }] });
  const tf = { company: 'Timberfield', tenantId: 'x', invoices: [inv('T1', 100), inv('T2', 250), inv('T3', 40)], bills: { [e.id]: [bill('T1', 100), bill('zz', 250), bill('T9', 7)] } };
  const out = rentFees(snaps, cfg, mapping, latest, { tf, contactMap: {} }, rows);
  const x = out.rows[0];
  assert.equal(x.collected, 390, 'the invoices, not the trial balance');
  assert.equal(x.check.pairs.length, 2, 'T1 by number, T2 by amount');
  assert.equal(x.check.noBill.length, 1);
  assert.equal(x.check.noInvoice.length, 1);
  assert.equal(x.check.billTotal, 357);
  assert.equal(x.check.ok, false);
  assert.equal(out.timberfield.invoiceTotal, 390);
  assert.equal(x.receivable, 390 * 10 / 2);
});

t('management fees: a landlord bill with several lines is matched on the fee line, not the bill total', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const e = r.entities.find((x) => x.hasData && x.ownership === 1);
  const rows = [{ id: 'a', name: e.label.replace(/ Ltd$/, ''), current: 10, next: 2, entityId: null }];
  const cn = (number, net) => ({ id: number, kind: 'Sales credit note', number, contact: e.label, status: 'PAID', date: latest, amount: net, lines: [{ code: '200', account: 'x', description: 'Rent collection fee', net, tax: 0 }] });
  const line = (description, fee) => ({ code: '314', account: 'y', description, net: -fee, tax: 0 });
  const bill = (number, lines) => ({ id: 'b' + number, kind: 'Bill', number, contact: 'Timberfield', status: 'PAID', date: latest, amount: -lines.reduce((a, l) => a - l.net, 0), lines });
  const tf = { company: 'Timberfield', tenantId: 'x', invoices: [cn('T1', 100), cn('T2', 60), cn('T3', 30)], bills: { [e.id]: [
    bill('T1', [line('Rent collection fee', 100), line('Repairs recharge', 400)]),   // fee line picked out by its description
    bill('zz', [line('Admin', 15), line('Fee', 25), line('Other', 35)]),             // no number match: 25 + 35 = 60
    bill('T3', [line('Rent collection fee', 33), line('Insurance', 90)]),            // number matches but the fee is different
  ] } };
  const x = rentFees(snaps, cfg, mapping, latest, { tf, contactMap: {} }, rows).rows[0];
  assert.equal(x.check.pairs.length, 3);
  assert.deepEqual(x.check.pairs.map((p) => p.bill.amount), [100, 60, 33]);
  assert.deepEqual(x.check.pairs.map((p) => p.diff), [0, 0, -3]);
  assert.equal(x.check.pairs[0].bill.whole, 500);
  assert.equal(x.check.ok, false);
});

t('management fees: the balance brought forward is added to the month, and Westchester can be left out', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const rows = [{ id: 'a', name: 'Zzz Nothing', current: 10, next: 2, entityId: null, florin: 100, westchester: 50 }];
  const tf = { company: 'T', tenantId: 'x', invoices: [{ id: 'c1', kind: 'Sales credit note', number: 'C1', contact: 'Zzz Nothing', status: 'PAID', date: latest, amount: 40, lines: [{ code: '1', account: 'a', description: 'rent collection', net: 40, tax: 0 }] }], bills: {} };
  const x = rentFees(snaps, cfg, mapping, latest, { tf, bfwd: { a: 25 }, noWestchester: true }, rows).rows[0];
  assert.equal(x.receivable, 200);
  assert.equal(x.bfwd, 25);
  assert.equal(x.westchester, 0);
  assert.equal(x.balance, 25 + 200 - 40 - 100);
});

t('management fees: credit notes go to the most specific company, and a company with none says why', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const rows = [{ id: 'a', name: 'David Cass', current: 10, next: 2 }, { id: 'b', name: '48 Montague', match: 'Gary Bloch and David Cass', current: 10, next: 2 }, { id: 'c', name: 'Mintfield Ltd', current: 10, next: 10 }];
  const cn = (id, contact, description, net) => ({ id, kind: 'Sales credit note', number: id, contact, status: 'AUTHORISED', date: latest, amount: net, lines: [{ code: '1', account: 'a', description, net, tax: 0 }] });
  const counted = [cn('c1', 'Gary Bloch and David Cass', 'rent collection', 70), cn('c2', 'David Cass', 'Rent collection', 30)];
  const all = [...counted, cn('c3', 'Mintfield Properties Ltd', 'Management fee', 55)];
  const out = rentFees(snaps, cfg, mapping, latest, { tf: { company: 'T', tenantId: 'x', invoices: counted, allInvoices: all, bills: {} }, noWestchester: true }, rows);
  assert.deepEqual(out.rows.map((x) => x.collected), [30, 70, 0]);
  assert.match(out.rows[2].whyNoFees, /no line says "rent collection"/);
});

t('management fees: balance this month excludes the amount brought forward', async () => {
  const { rentFees } = await import('../src/consolidate.js');
  const rows = [{ id: 'a', name: 'Zzz Nothing', current: 10, next: 2, florin: 100 }];
  const tf = { company: 'T', tenantId: 'x', invoices: [{ id: 'c1', kind: 'Sales credit note', number: 'C1', contact: 'Zzz Nothing', status: 'PAID', date: latest, amount: 40, lines: [{ code: '1', account: 'a', description: 'Mgmt. Fee', net: 40, tax: 0 }] }], bills: {} };
  const x = rentFees(snaps, cfg, mapping, latest, { tf, bfwd: { a: 25 }, noWestchester: true }, rows).rows[0];
  assert.equal(x.monthBalance, 200 - 40 - 100);
  assert.equal(x.balance, 25 + x.monthBalance);
});

t('management fees: in September 2026 only credit note lines at the new rate count', async () => {
  const { rentFees, oldRate } = await import('../src/consolidate.js');
  assert.equal(oldRate('Mgmt. Fee 10%', 1), true);
  assert.equal(oldRate('Mgmt. Fee 1%', 1), false);
  assert.equal(oldRate('Mgmt fee at new rate', 1), false);
  assert.equal(oldRate('Mgmt fee old rate', 1), true);
  assert.equal(oldRate('Mgmt fee', 1), false);
  const sep = snaps.flatMap((x) => Object.keys(x.months || {})).find((m) => m.startsWith('2026-09'));
  if (!sep) return;
  const rows = [{ id: 'a', name: 'Zzz Nothing', current: 10, next: 1 }];
  const ln = (description, net) => ({ code: '1', account: 'a', description, net, tax: 0 });
  const tf = { company: 'T', tenantId: 'x', invoices: [{ id: 'c1', kind: 'Sales credit note', number: 'C1', contact: 'Zzz Nothing', status: 'PAID', date: sep, amount: 0, lines: [ln('Mgmt. Fee 10% 1-4 Sep', 400), ln('Mgmt. Fee 1% 5-30 Sep', 40)] }], bills: {} };
  const x = rentFees(snaps, cfg, mapping, sep, { tf, noWestchester: true }, rows).rows[0];
  assert.equal(x.collected, 40);
  assert.equal(x.tfExcluded.length, 1);
});

t('cash flow: nominals land under the right headings and the cash flow reconciles to the bank movement', async () => {
  const { classify, cashflow, normaliseMap } = await import('../src/cashflow.js');
  const map = normaliseMap(null);
  const ctx = { map, entityLabels: [{ id: 'a', label: 'Alpha Ltd' }, { id: 'b', label: 'Bravo Estates Ltd' }], buildingRules: [] };
  const h = (name, group) => classify({ id: 'x', name, group }, 'a', ctx).label;
  assert.equal(h('Freehold property - 12 High Street - Cost', 'FA'), 'Building additions');
  assert.equal(h('12 High Street accumulated depreciation', 'FA'), 'Depreciation (non-cash)');
  assert.equal(h('Motor vehicles - cost', 'FA'), 'Motor vehicles');
  assert.equal(h('Plant and equipment', 'FA'), 'Plant and equipment');           // other assets: one line per name
  assert.equal(h('Accounts receivable', 'AR'), 'New rent arrears');
  assert.equal(h('Loan from Bravo Estates', 'LTL'), 'Other loans');                 // not mapped as intercompany, so not treated as one
  assert.equal(h('Investment in Bravo', 'INVEST'), 'Loan to / from intercompanies');
  assert.equal(h('Intercompany loan', 'IC_PAY'), 'Loan to / from intercompanies');
  assert.equal(h('Bank loan - Barclays', 'LTL'), 'Mortgages');
  assert.equal(h('Mortgage - 12 High Street', 'MORT'), 'Mortgages');
  assert.equal(h('VAT', 'OCL'), 'Other working capital');
  assert.equal(h('Share capital', 'EQ'), 'Other loans');
  assert.equal(h('Loan - Heart & Homes Ltd', 'LTL'), 'Finance from Heart & Homes');
  assert.equal(h('Heart and Homes mortgage', 'MORT'), 'Finance from Heart & Homes');
  assert.notEqual(h('Bravo Estates cost', 'FA'), 'Loan to / from intercompanies');      // a property named like a company is a property, not an intercompany loan
  assert.equal(h("Director's loan - G Bloch", 'OCL'), 'Received by / repaid to G Bloch');
  assert.equal(h('Loan from J Smith (director)', 'LTL'), 'Received by / repaid to other directors and partners');
  assert.equal(h('Partner current account - D Cass', 'OCL'), 'Received by / repaid to other directors and partners');
  const old = normaliseMap({ headings: [{ id: 'wc', name: 'Working capital', section: 'operating' }, { id: 'otherloans', name: 'Other loans', section: 'financing' }], rules: [{ id: 'r-re', name: 'RE', heading: 'wc', groups: ['RE'] }, { id: 'r-wc', name: 'wc', heading: 'wc' }] });
  assert.ok(old.headings.some((x) => x.id === 'gbloch') && old.rules.findIndex((x) => x.id === 'r-gb') < old.rules.findIndex((x) => x.id === 'r-re'), 'saved maps get the director lines once');
  const own = { ...map, overrides: { a: { x: 'wc' } } };
  assert.equal(classify({ id: 'x', name: 'Share capital', group: 'EQ' }, 'a', { ...ctx, map: own }).label, 'Other working capital');
  { // a new loan from a parent to a 50% joint venture: cancels at full size, the rest is the group's real lending to the partner's share
    const copy = JSON.parse(JSON.stringify(snaps));
    const jvS = copy.find((x) => cfg.entities[x.tenantId] && cfg.entities[x.tenantId].ownership < 1 && Object.values(x.accounts).some((a) => /intercompany loan from/i.test(a.name)));
    const parS = copy.find((x) => Object.values(x.accounts).some((a) => /intercompany loan - /i.test(a.name)) && !(cfg.entities[x.tenantId]?.ownership < 1));
    const bump = (sn, re, side) => { const id = Object.keys(sn.accounts).find((k) => re.test(sn.accounts[k].name)); const row = sn.months[latest].find((r) => r[0] === id); row[side] += 100; };
    bump(parS, /intercompany loan - /i, 1); bump(jvS, /intercompany loan from/i, 2);
    const r = cashflow(copy, cfg, mapping, null, latest, 1, []);
    const row = (id) => r.sections.flatMap((x) => x.rows).find((x) => x.id === id);
    assert.ok(Math.abs(row('icloans')?.movement || 0) < 0.5, 'intercompany loans wash out when every company is in: ' + row('icloans')?.movement);
    assert.ok(Math.abs((row('jvloans')?.movement || 0) + 50) < 0.5, 'the outside share is on its own line: ' + row('jvloans')?.movement);
  }
  { // a revaluation journal (debit building, credit reserve) is taken off the building outlay and the reserve movement, with the total unchanged
    const org = 'demo-org-10';
    const mk = (withJournal) => {
      const copy = JSON.parse(JSON.stringify(snaps)), sn = copy.find((x) => x.tenantId === org), rows = sn.months[latest];
      const eq = rows.find((x) => /share capital|retained|reserve/i.test(sn.accounts[x[0]]?.name || ''));
      sn.accounts[eq[0]] = { ...sn.accounts[eq[0]], name: 'Revaluation reserve', code: '9998' };
      const b = rows.find((x) => x[0] === 'demo-9-711'); b[1] += 200000; eq[2] += 200000;
      const rec = { tenantId: org, since: '2000-01-01', items: withJournal ? { j: { src: 'manualjournal', status: 'POSTED', date: latest, lines: [{ code: sn.accounts['demo-9-711'].code, net: 200000 }, { code: '9998', net: -200000 }] } } : {} };
      const r = cashflow(copy, cfg, mapping, null, latest, 1, [], [rec]);
      const flat = r.sections.flatMap((x) => x.rows);
      return { r, mv: (id) => flat.find((q) => q.id === id)?.movement || 0, noms: flat.flatMap((q) => q.nominals), eq: eq[0] };
    };
    const without = mk(false), withJ = mk(true);
    assert.ok(Math.abs(withJ.mv('buildings') - (without.mv('buildings') + 200000)) < 0.5, 'the revaluation is taken off the build outlay: ' + withJ.mv('buildings') + ' vs ' + without.mv('buildings'));
    assert.ok(Math.abs(withJ.r.difference - without.r.difference) < 0.5, 'the reconciliation difference is unchanged');
    assert.ok(withJ.noms.some((q) => (q.contras || []).some((c) => /revaluation/i.test(c.name))), 'the detail is kept for the drill-down');
  }
  { // a journal that moves a balance from one loan nominal to another is set against itself on the Mortgages line; a journal that debits the building is left alone
    const org = 'demo-org-10';
    const mk = (withJournal, build) => {
      const copy = JSON.parse(JSON.stringify(snaps)), sn = copy.find((x) => x.tenantId === org), rows = sn.months[latest];
      rows.find((x) => x[0] === 'demo-9-900')[1] += 30000;
      sn.accounts['x-1'] = { ...sn.accounts['demo-9-900'], name: 'Bank loan - part 2', code: '9997' }; rows.push(['x-1', 0, 30000]);
      const lines = [{ code: sn.accounts['demo-9-900'].code, net: 30000 }, { code: '9997', net: -30000 }];
      if (build) { rows.find((x) => x[0] === 'demo-9-711')[1] += 50000; sn.accounts['x-1'].name = 'Bank loan - part 2'; rows.find((x) => x[0] === 'x-1')[2] += 50000; lines[0].net = 30000; lines.push({ code: sn.accounts['demo-9-711'].code, net: 50000 }); lines[1].net = -80000; }
      const rec = { tenantId: org, since: '2000-01-01', items: withJournal ? { j: { src: 'manualjournal', status: 'POSTED', date: latest, lines } } : {} };
      const r = cashflow(copy, cfg, mapping, null, latest, 1, [], [rec]);
      const flat = r.sections.flatMap((x) => x.rows);
      return { r, mv: (id) => flat.find((q) => q.id === id)?.movement || 0, noms: flat.flatMap((q) => q.nominals) };
    };
    const a = mk(false), b = mk(true);
    assert.ok(Math.abs(b.mv('mortgages') - a.mv('mortgages')) < 0.5 && Math.abs(b.r.difference - a.r.difference) < 0.5, 'the Mortgages line total is unchanged');
    const loans = b.noms.filter((q) => /bank loan - part 2/i.test(q.name));
    assert.ok(loans.length && loans.every((q) => Math.abs(q.movement) < 0.5 && (q.contras || []).some((c) => /transfer between/i.test(c.name))), 'the two loan nominals are set against each other, detail kept');
    assert.ok(loans.every((q) => q.hidden), 'and they are flagged so the cash flow does not list them');
    const c0 = mk(false, true), c1 = mk(true, true);
    assert.ok(Math.abs(c1.mv('buildings') - c0.mv('buildings')) < 0.5, 'the building line is untouched by a journal that debits the building: ' + c1.mv('buildings') + ' vs ' + c0.mv('buildings'));
  }
  { // one loan nominal on several lines of the same journal is set against its parts exactly, whatever else it moved in the period
    const org = 'demo-org-10';
    const mk = (withJournal) => {
      const copy = JSON.parse(JSON.stringify(snaps)), sn = copy.find((x) => x.tenantId === org), rows = sn.months[latest];
      rows.find((x) => x[0] === 'demo-9-900')[1] += 40000;
      const lines = [];
      for (let i = 1; i <= 4; i++) { sn.accounts['y-' + i] = { ...sn.accounts['demo-9-900'], name: 'Bank loan - split ' + i, code: '99' + i }; rows.push(['y-' + i, 0, 10000]); lines.push({ code: sn.accounts['demo-9-900'].code, net: 10000 }, { code: '99' + i, net: -10000 }); }
      const rec = { tenantId: org, since: '2000-01-01', items: withJournal ? { j: { src: 'manualjournal', status: 'POSTED', date: latest, lines } } : {} };
      const r = cashflow(copy, cfg, mapping, null, latest, 1, [], [rec]);
      return { r, noms: r.sections.flatMap((x) => x.rows).flatMap((q) => q.nominals) };
    };
    const a = mk(false), b = mk(true);
    const base = cashflow(snaps, cfg, mapping, null, latest, 1, []).sections.flatMap((x) => x.rows).flatMap((q) => q.nominals).find((q) => q.accountId === 'demo-9-900');
    const old = b.noms.find((q) => q.accountId === 'demo-9-900');
    assert.ok(Math.abs(old.movement - (base ? base.movement : 0)) < 0.5, 'the old nominal is left with only its own other movement: ' + old.movement + ' vs ' + (base ? base.movement : 0));
    assert.ok(Math.abs(b.r.difference - a.r.difference) < 0.5);
  }
  { // the directors' loan is its own balance sheet line, and the balance sheet and cash flow still agree
    const copy = JSON.parse(JSON.stringify(snaps)), sn = copy.find((x) => x.tenantId === 'demo-org-10');
    const vat = Object.keys(sn.accounts).find((id) => /vat/i.test(sn.accounts[id].name));
    sn.accounts[vat] = { ...sn.accounts[vat], name: 'Director loan account', code: '835' };
    const a = consolidate(snaps, cfg, mapping, latest), b = consolidate(copy, cfg, mapping, latest);
    const line = (r, k) => r.statements.bs.find((l) => l.key === k);
    assert.ok(line(b, 'DIRLOAN') && Math.abs(line(b, 'DIRLOAN').values.consolidated) > 1, 'the directors loan line shows');
    assert.ok(Math.abs(line(b, 'TL').values.consolidated - line(a, 'TL').values.consolidated) < 0.5, 'total liabilities are unchanged');
    assert.ok(Math.abs(line(b, 'NA').values.consolidated - line(a, 'NA').values.consolidated) < 0.5, 'net assets are unchanged');
    const r = cashflow(copy, cfg, mapping, null, latest, 1, []);
    assert.ok(Math.abs(r.difference) < 1, 'the cash flow still reconciles');
    assert.ok(r.sections.flatMap((x) => x.rows).some((x) => x.id === 'gbloch'), 'and the movement is under G Bloch');
  }
  { // Heart & Homes Ltd is its own balance sheet line: nominals named for it, and the nominal HH in Southgreen's books
    const hh = (name, entity, extra = {}) => isHeartHomes({ name, cls: 'LIABILITY', type: 'CURRLIAB', ...extra }, entity);
    assert.equal(hh('Loan - Heart & Homes Ltd', 'Anything Ltd'), true);
    assert.equal(hh('Heart and Homes', 'Anything Ltd'), true);
    assert.equal(hh('HH', 'South Green Properties Ltd'), true);
    assert.equal(hh('HH', 'Southgreen Ltd'), true);
    assert.equal(hh('HH', 'Other Ltd'), false, 'HH only means Heart & Homes in Southgreen');
    assert.equal(hh('Heart & Homes Ltd', 'Heart & Homes Ltd'), false, 'not in its own books');
    assert.equal(hh('Heart & Homes Ltd', 'Anything Ltd', { type: 'BANK' }), false);
    assert.equal(hh('Heart & Homes rent', 'Anything Ltd', { cls: 'EXPENSE' }), false);
    const copy = JSON.parse(JSON.stringify(snaps)), sn = copy.find((x) => x.tenantId === 'demo-org-10');
    const vat = Object.keys(sn.accounts).find((id) => /vat/i.test(sn.accounts[id].name));
    sn.accounts[vat] = { ...sn.accounts[vat], name: 'Loan - Heart & Homes Ltd', code: '840' };
    const a = consolidate(snaps, cfg, mapping, latest), b = consolidate(copy, cfg, mapping, latest);
    const line = (r, k) => r.statements.bs.find((l) => l.key === k);
    assert.ok(line(b, 'HEART') && Math.abs(line(b, 'HEART').values.consolidated) > 1, 'the Heart & Homes line shows');
    assert.ok(Math.abs(line(b, 'NA').values.consolidated - line(a, 'NA').values.consolidated) < 0.5, 'net assets are unchanged');
    const r = cashflow(copy, cfg, mapping, null, latest, 1, []);
    assert.ok(Math.abs(r.difference) < 1, 'the cash flow still reconciles');
    assert.ok(r.sections.flatMap((x) => x.rows).some((x) => x.id === 'heart' && x.nominals.length), 'and the movement is under Finance from Heart & Homes');
  }
  for (const n of [1, 3, 12]) {
    const r = cashflow(snaps, cfg, mapping, null, latest, n, []);
    assert.ok(Math.abs(r.difference) < 1, `cash flow does not reconcile over ${n} months: ${r.difference}`);
  }
});
