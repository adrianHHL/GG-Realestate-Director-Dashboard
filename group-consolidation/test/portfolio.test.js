// The property workbook compared with the books.
import assert from 'node:assert/strict';
import { parsePortfolio, comparePortfolio, toIso, sheetInterestFor } from '../src/portfolio.js';

assert.equal(toIso('7/29/2022'), '2022-07-29');
assert.equal(toIso('18-Dec-18'), '2018-12-18');
assert.equal(toIso('2025-02-06'), '2025-02-06');

const head = ['Nickname', 'Blank', 'Property Address', 'Owner', '% Owned', 'Estimated MV', 'Interest/Month', 'Mortgage Total', 'Lender', 'Mortgage', 'Effective %', 'Repayment Type', 'Loan Start', 'Lender 2', 'Mortgage 2', 'Effective % 2'];
const rows = [
  ['Some title row'], head,
  ['Langton', null, '66 Langton Road, Harrow', 'Citybourne Ltd', 1, 650000, 1443.2, 461825, 'Lendco', 461825, 0.0375, 'Interest Only', '2022-07-29'],
  ['St Marys', null, "19 St Marys Road, Kettering", 'Citybourne Ltd', 1, 550000, 1419.95, 328312.5, 'Landbay', 328312.5, 0.052, 'Interest Only', '2023-07-04'],
  ['Prince Rupert', null, '1 Prince Rupert Road', 'Citybourne Ltd', 1, 500000, 1239.68, 248350, 'Paragon', 248350, 0.06, 'Interest Only', '2024-08-15'],
  ['Edrick', null, '3 Edrick Road', 'Deansbrook Ltd', 0.5, 900000, 2635.85, 728062.5, 'Lendco', 471975, 0.037, 'Interest Only', '2022-06-01', 'Lendco', 256087.5, 0.054],
  ['Kingsley', null, '5 Kingsley Way', 'Goldengate Ltd', 1, 350000, 0, null, 'Subleased', null],
  ['Home', null, '1 Home Road', 'Personal', 1, 1100000, 2732.12, 771422.45, null, null, 0.043],
];
const props = parsePortfolio(rows);
assert.equal(props.length, 6);
assert.equal(props[3].loans.length, 2, 'second loan read');
assert.equal(props[4].leased, true);
assert.equal(props[4].loans.length, 0);
assert.equal(props[5].loans[0].balance, 771422.45, 'falls back to the mortgage total');

const acct = (code, name, cls, type) => ({ code, name, cls, type, system: '' });
const snap = (id, name, accounts, tb) => ({ tenantId: id, name, currency: 'GBP', fyEndMonth: 12, fyEndDay: 31, accounts, months: { '2026-09-30': tb[0], '2026-10-31': tb[1] } });
const cit = snap('t1', 'Citybourne Limited', {
  m1: acct('844', 'Mortgage - Lendco - 66 Langton Road', 'LIABILITY', 'TERMLIAB'),
  m2: acct('848', "Mortgage - Landbay - St Mary's", 'LIABILITY', 'TERMLIAB'),
  m3: acct('851', 'Mortgage - Paragon - Prince Rupert', 'LIABILITY', 'TERMLIAB'),
  m4: acct('852', 'Mortgage - Mystery Lender - Elsewhere', 'LIABILITY', 'TERMLIAB'),
  i1: acct('400', 'Mortgage interest', 'EXPENSE', 'OVERHEADS'),
}, [
  [['m1', 0, 461825], ['m2', 0, 328312.5], ['m3', 0, 248300], ['m4', 0, 100000], ['i1', 9000, 0]],
  [['m1', 0, 461825], ['m2', 0, 328312.5], ['m3', 0, 248300], ['m4', 0, 100000], ['i1', 12000, 0]],
]);
const cfg = { entities: {}, tolerance: 1 };
const mapping = { rules: [{ name: 'Mortgages', pattern: 'mortgage', classes: ['LIABILITY'], group: 'MORT' }, { name: 'Interest', pattern: 'interest', classes: ['EXPENSE'], group: 'FIN' }], overrides: {} };
const cmp = (pf) => comparePortfolio(pf, [cit], cfg, mapping, '2026-10-31', 1);
let r = cmp({ properties: props });
const c = r.entities.find((e) => e.id === 't1');
assert.ok(c, 'owner Citybourne Ltd matched to Citybourne Limited');
const by = Object.fromEntries(c.properties.map((p) => [p.nickname, p]));
assert.equal(by.Langton.balanceTies, true);
assert.equal(by['St Marys'].balanceTies, true, "St Mary's matches St Marys");
assert.equal(by['Prince Rupert'].balanceDiff, -50, 'books £248,300 against workbook £248,350');
assert.equal(by['Prince Rupert'].balanceTies, false);
assert.equal(c.looseMortgages.length, 1, 'the unmatched mortgage account is listed');
assert.equal(c.totals.bookBalance, 1138437.5);
assert.equal(c.totals.bookInterest, 3000, 'interest over one month is the movement in the year to date');
assert.ok(c.totals.sheetInterest > 3000 && c.totals.sheetInterest < 5000, 'expected interest from the monthly figures');
assert.deepEqual(r.unmappedOwners.map((o) => o.owner).sort(), ['Deansbrook Ltd', 'Goldengate Ltd', 'Personal']);
assert.equal(r.totals.mvShare, 1700000, 'only matched companies count towards the market value');

// a correction made by hand is honoured
r = cmp({ properties: props, nominalMap: { 't1|m4': ['Edrick'] }, ownerMap: { 'Deansbrook Ltd': 't1' } });
const c2 = r.entities.find((e) => e.id === 't1');
assert.equal(c2.looseMortgages.length, 0);
assert.equal(c2.properties.find((p) => p.nickname === 'Edrick').bookBalance, 100000);
assert.equal(c2.properties.find((p) => p.nickname === 'Edrick').mvShare, 450000, 'part owned at its share');
// several workbook loans held in one nominal
r = cmp({ properties: props, nominalMap: { 't1|m1': ['Langton', 'Prince Rupert'], 't1|m3': ['Langton', 'Prince Rupert'] } });
const c3 = r.entities.find((e) => e.id === 't1');
assert.equal(c3.sharedAccounts.length, 1);
assert.deepEqual(c3.sharedAccounts[0].nicks, ['Langton', 'Prince Rupert']);
assert.equal(c3.sharedAccounts[0].sheetBalance, 710175);
assert.equal(c3.sharedAccounts[0].bookBalance, 710125);
assert.equal(c3.sharedAccounts[0].ties, false);
assert.equal(c3.totals.bookBalance, 1138437.5, 'the books total does not change');
assert.equal(c3.properties.find((p) => p.nickname === 'Langton').shared, true);
// a lumpy interest adjustment counts as interest; a professional charge does not
const cit2 = snap('t1', 'Citybourne Limited', { ...cit.accounts, i2: acct('401', 'Interest adjustment', 'EXPENSE', 'OVERHEADS'), i3: acct('402', 'Arrangement fee', 'EXPENSE', 'OVERHEADS') },
  [[...cit.months['2026-09-30'], ['i2', 0, 0], ['i3', 0, 0]], [...cit.months['2026-10-31'], ['i2', 800, 0], ['i3', 600, 0]]]);
const r2 = comparePortfolio({ properties: props }, [cit2], cfg, mapping, '2026-10-31', 1);
assert.equal(r2.entities.find((e) => e.id === 't1').totals.bookInterest, 3800);
// an account named only after the lender is matched when that lender has one property in the company
const lp = parsePortfolio([head, ['Rosemead', null, '35 Rosemead Avenue', 'Citybourne Ltd', 1, 650000, 2249, 450580.74, 'Castle Trust', 450580.74, 0.0599, 'Interest Only', '2025-10-29'], ['High Street', null, '269 High Street', 'Citybourne Ltd', 1, 1250000, 4051, 638558.76, 'Cynergy Bank', 638558.76, 0.049, 'Repayment', '2022-08-22']]);
const lc = snap('t1', 'Citybourne Limited', { a: acct('850', 'Castle Trust Mortgage', 'LIABILITY', 'TERMLIAB'), b: acct('851', 'Cynergy Bank', 'LIABILITY', 'TERMLIAB') }, [[['a', 0, 450580.74], ['b', 0, 638558.76]], [['a', 0, 450580.74], ['b', 0, 638558.76]]]);
const lr = comparePortfolio({ properties: lp }, [lc], cfg, { rules: [{ name: 'M', pattern: 'mortgage|cynergy', classes: ['LIABILITY'], group: 'MORT' }], overrides: {} }, '2026-10-31', 1).entities[0];
assert.equal(lr.properties.find((p) => p.nickname === 'Rosemead').balanceTies, true);
assert.equal(lr.properties.find((p) => p.nickname === 'High Street').balanceTies, true);
// a repayment loan's monthly figure is a payment: interest is the balance times the rate, not the payment
const rep = { leased: false, interestMonth: 4051.45, loans: [{ balance: 638558.76, rate: 0.049, repayment: 'Repayment', start: '2022-08-22' }] };
const ri = sheetInterestFor(rep, '2026-10-31', 1).total;
assert.ok(ri > 2600 && ri < 2630, `one month of interest on a repayment loan, got ${ri}`);
const ri12 = sheetInterestFor(rep, '2026-10-31', 12).total;
assert.ok(ri12 > 31000 && ri12 < 32200, `twelve months, got ${ri12}`);
const io = sheetInterestFor({ leased: false, interestMonth: 1443.2, loans: [{ balance: 461825, rate: 0.0375, repayment: 'Interest Only', start: '2026-09-15' }] }, '2026-10-31', 12).total;
assert.ok(io > 1443 + 700 && io < 1443 + 760, `a loan that started mid-September: half of September plus October, got ${io}`);
// reconciliation to the balance sheet's Mortgages line: ignored accounts and the group's share of a part owned company
const rc = comparePortfolio({ properties: props, nominalMap: { 't1|m4': ['-'] } }, [cit], { entities: { t1: { ownership: 0.5 } }, tolerance: 1 }, mapping, '2026-10-31', 1).reconcile;
assert.equal(rc.page, 1038437.5);
assert.equal(rc.ignored, 100000);
assert.equal(rc.bs, 569218.75);
assert.equal(rc.rows.length, 1);
assert.equal(round(rc.page + rc.ignored + rc.outsideGroup * 0 + rc.share), rc.bs, 'the steps add up to the balance sheet line');
function round(n) { return Math.round(n * 100) / 100; }
// a balance typed over the workbook's
const ov = comparePortfolio({ properties: props, balanceMap: { 'Prince Rupert': 248300 } }, [cit], cfg, mapping, '2026-10-31', 1).entities[0];
const pr = ov.properties.find((p) => p.nickname === 'Prince Rupert');
assert.equal(pr.sheetBalance, 248300);
assert.equal(pr.overridden, true);
assert.equal(pr.workbookBalance, 248350);
assert.equal(pr.balanceDiff, 0);
console.log('portfolio tests passed');
