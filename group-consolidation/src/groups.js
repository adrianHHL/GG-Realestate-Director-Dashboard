// The group chart of accounts every entity is mapped onto.
// nature: 'dr' lines are shown as +net (debit), 'cr' lines as -net (credit), so everything reads positive.
// elim:   lines that are removed on consolidation (intercompany and investment/subsidiary equity).

export const GROUPS = [
  // Profit and loss
  { key: 'REV', label: 'Rental income', stmt: 'pl', nature: 'cr' },
  { key: 'IC_REV', label: 'Intercompany income', stmt: 'pl', nature: 'cr', elim: true },
  { key: 'OTHINC', label: 'Other income', stmt: 'pl', nature: 'cr' },
  { key: 'COS', label: 'Property expenses', stmt: 'pl', nature: 'dr' },
  { key: 'OPEX', label: 'Operating expenses', stmt: 'pl', nature: 'dr' },
  { key: 'IC_EXP', label: 'Intercompany expenses', stmt: 'pl', nature: 'dr', elim: true },
  { key: 'DEP', label: 'Depreciation and amortisation', stmt: 'pl', nature: 'dr' },
  { key: 'FIN', label: 'Interest and finance costs', stmt: 'pl', nature: 'dr' },
  { key: 'TAX', label: 'Tax', stmt: 'pl', nature: 'dr' },
  // Assets
  { key: 'FA', label: 'Fixed assets', stmt: 'bs', section: 'assets', nature: 'dr' },
  { key: 'INVEST', label: 'Investment in subsidiaries', stmt: 'bs', section: 'assets', nature: 'dr', elim: true },
  { key: 'AR', label: 'Trade receivables', stmt: 'bs', section: 'assets', nature: 'dr' },
  { key: 'OCA', label: 'Other current assets', stmt: 'bs', section: 'assets', nature: 'dr' },
  { key: 'CASH', label: 'Cash and bank', stmt: 'bs', section: 'assets', nature: 'dr' },
  { key: 'IC_REC', label: 'Intercompany receivables', stmt: 'bs', section: 'assets', nature: 'dr', elim: true },
  // Liabilities
  { key: 'AP', label: 'Trade payables', stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'OCL', label: 'Other current liabilities', stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'MORT', label: 'Mortgages (long-term)', stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'LTL', label: 'Other long-term liabilities', stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'DIRLOAN', label: "Directors' loan (G Bloch)", stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'HEART', label: 'Heart & Homes Ltd', stmt: 'bs', section: 'liabilities', nature: 'cr' },
  { key: 'IC_PAY', label: 'Intercompany payables', stmt: 'bs', section: 'liabilities', nature: 'cr', elim: true },
  // Equity
  { key: 'EQ', label: 'Share capital and reserves', stmt: 'bs', section: 'equity', nature: 'cr' },
  { key: 'SUBEQ', label: 'Subsidiary share capital', stmt: 'bs', section: 'equity', nature: 'cr', elim: true },
  { key: 'RE', label: 'Retained earnings', stmt: 'bs', section: 'equity', nature: 'cr' },
];

// Shown beside a statement line when it can be opened up: which way the sign goes on screen.
export const GROUP_BY_KEY = Object.fromEntries(GROUPS.map((g) => [g.key, g]));
export const ELIM_KEYS = GROUPS.filter((g) => g.elim).map((g) => g.key);

// Balancing lines created by consolidation when intercompany items do not cancel exactly.
export const DIFF_PL = { key: 'DIFF_PL', label: 'Intercompany differences (profit and loss)', nature: 'dr' };
export const DIFF_BS = { key: 'DIFF_BS', label: 'Intercompany and investment differences', nature: 'cr' };

const IC_BY_CLASS = { ASSET: 'IC_REC', LIABILITY: 'IC_PAY', REVENUE: 'IC_REV', EXPENSE: 'IC_EXP' };

// Sensible default from the Xero account type, used when no rule or override applies.
export function defaultGroup(a) {
  const t = (a.type || '').toUpperCase();
  const c = (a.cls || '').toUpperCase();
  const s = (a.system || '').toUpperCase();
  const n = (a.name || '').toLowerCase();

  if (c === 'LIABILITY' && /mortgage/.test(n)) return 'MORT';
  if (s === 'DEBTORS') return 'AR';
  if (s === 'CREDITORS') return 'AP';
  if (s === 'RETAINEDEARNINGS' || s === 'HISTORICAL') return 'RE';

  switch (t) {
    case 'REVENUE': case 'SALES': return 'REV';
    case 'OTHERINCOME': return 'OTHINC';
    case 'DIRECTCOSTS': return 'COS';
    case 'EXPENSE': case 'OVERHEADS': return 'OPEX';
    case 'DEPRECIATN': return 'DEP';
    case 'BANK': return 'CASH';
    case 'FIXED': case 'NONCURRENT': return 'FA';
    case 'CURRENT':
      return /receivable|debtor/.test(n) ? 'AR' : 'OCA';
    case 'INVENTORY': case 'PREPAYMENT': return 'OCA';
    case 'CURRLIAB': case 'LIABILITY':
      return /payable|creditor/.test(n) ? 'AP' : 'OCL';
    case 'TERMLIAB': return 'LTL';
    case 'EQUITY': return 'EQ';
    default:
  }
  switch (c) {
    case 'ASSET': return 'OCA';
    case 'LIABILITY': return 'OCL';
    case 'EQUITY': return 'EQ';
    case 'REVENUE': return 'REV';
    case 'EXPENSE': return 'OPEX';
    default: return 'OCA';
  }
}

// Resolve an account to a group line. Priority: manual override, then rule, then default.
// G Bloch's director balances: nominal 835 (the director's loan account), or any balance sheet nominal named for him. Joint balances with D Cass, drawing and
// capital accounts, bank accounts, and nominals named for another director are left out.
const DIR_NAME = /\b(g\.?\s*bloch|gary\s+bloch|bloch\s*,?\s*g(ary)?)\b/i;
const DIR_SKIP = /\b(cass|drawings?|partners?|capital|dividends?|salary|salaries|wages|bank|current\s+a\/c\s+barclays)\b/i;
const DIR_GENERIC = /\b(directors?|director'?s|loans?|account|accounts|current|a\/c|ac|the|and|to|from|by|of|dla|dlas|loan\s+account|balance|owed|due)\b/gi;
export function isDirectorLoan(a) {
  const cls = String(a.cls || '').toUpperCase(), type = String(a.type || '').toUpperCase();
  if (cls && !['ASSET', 'LIABILITY'].includes(cls)) return false;
  if (type === 'BANK' || type === 'CREDITCARD' || /^(DEBTORS|CREDITORS)$/.test(String(a.system || '').toUpperCase())) return false;
  const name = String(a.name || '');
  if (DIR_SKIP.test(name)) return false;
  if (DIR_NAME.test(name)) return true;
  if (String(a.code || '').trim() !== '835') return false;
  const rest = name.replace(/835/g, '').replace(DIR_GENERIC, ' ').replace(/['’`\-–—.,&/()0-9]/g, ' ').replace(/\bs\b/gi, ' ').trim();
  return rest === ''; // a name with another person in it is another director
}

// Balances with Heart & Homes Ltd: any balance sheet nominal with Heart & Homes in its name, and the nominal called HH in Southgreen's books.
const HEART_NAME = /heart\s*(&|and|\+)\s*homes/i;
export function isHeartHomes(a, entityName = '') {
  const cls = String(a.cls || '').toUpperCase(), type = String(a.type || '').toUpperCase();
  if (cls && !['ASSET', 'LIABILITY'].includes(cls)) return false;
  if (type === 'BANK' || type === 'CREDITCARD' || /^(DEBTORS|CREDITORS)$/.test(String(a.system || '').toUpperCase())) return false;
  if (HEART_NAME.test(String(entityName))) return false; // Heart & Homes' own books
  const name = String(a.name || '').trim();
  if (HEART_NAME.test(name)) return true;
  return /south\s*green/i.test(String(entityName)) && /^hh$/i.test(name.replace(/^\d+\s*[-–]?\s*/, '').trim());
}

export function resolveGroup(account, entityId, entityRole, mapping, entityName = '') {
  const ov = mapping.overrides?.[entityId]?.[account.id];
  if (ov && GROUP_BY_KEY[ov]) return { group: ov, source: 'override' };
  if (isDirectorLoan(account)) return { group: 'DIRLOAN', source: 'rule', rule: 'G Bloch director balances' };
  if (isHeartHomes(account, entityName)) return { group: 'HEART', source: 'rule', rule: 'Heart & Homes Ltd balances' };

  const cls = (account.cls || '').toUpperCase();
  for (const r of mapping.rules || []) {
    if (r.roles && !r.roles.includes(entityRole)) continue;
    if (r.classes && !r.classes.includes(cls)) continue;
    let re;
    try { re = new RegExp(r.pattern, 'i'); } catch { continue; }
    if (!re.test(account.name || '')) continue;
    const g = r.ic ? IC_BY_CLASS[cls] : r.group;
    // a rule can never turn an income or expense account into a balance sheet line, or the other way round
    if (g && cls && GROUP_BY_KEY[g] && (GROUP_BY_KEY[g].stmt === 'pl') !== ['EXPENSE', 'REVENUE'].includes(cls)) continue;
    if (g && GROUP_BY_KEY[g]) return { group: g, source: 'rule', rule: r.name };
  }
  return { group: defaultGroup(account), source: 'default' };
}

// What the property expenses are made of. The first category whose pattern matches the account name wins;
// anything that matches none is "Other". The order here is the order on screen.
export const PREMISES_CATEGORIES = [
  { label: 'Insurance', pattern: 'insur' },
  { label: 'Repairs and maintenance', pattern: 'repair|maintenance|\\br\\s*&\\s*m\\b|\\brm\\b' },
  { label: 'Legal', pattern: 'legal|solicitor|conveyanc' },
  { label: 'Council tax', pattern: 'council tax|business rates' },
  { label: 'Management fees', pattern: 'management|managing agent' },
  { label: 'Utilities', pattern: 'utilit|electric|\\bgas\\b|water|\\blight(ing|s)?\\b|\\bheat(ing)?\\b|energy|broadband|telephone' },
  { label: 'Ground rent', pattern: 'ground rent' },
  { label: 'Lettings fees', pattern: 'letting' },
  { label: 'Licences', pattern: 'licen[cs]e' },
  { label: 'Cleaning', pattern: 'clean' },
];
export const PREMISES_OTHER = 'Other';
const PREMISES_RES = PREMISES_CATEGORIES.map((c) => [c.label, new RegExp(c.pattern, 'i')]);
export function premisesCategory(accountName) {
  for (const [label, re] of PREMISES_RES) if (re.test(accountName || '')) return label;
  return PREMISES_OTHER;
}

// Fixed assets: one line per building, opening to the nominal accounts (cost, accumulated depreciation, additions...).
// The building is whatever is left of the account name once the generic words are taken away, so
// "Freehold property - 48 Montague Street - Cost" and "48 Montague Street accumulated depreciation" both give "48 Montague Street".
const FA_WORDS = /\b(freehold|leasehold|property|properties|building|buildings|land|cost|costs|at cost|accumulated|accum|acc|depreciation|depn|dep'n|deprec|amortisation|additions|addition|improvements|improvement|revaluation|valuation|disposals|net book value|nbv)\b\.?/gi;
const FA_OTHER = /\b(motor|vehicles?|cars?|vans?|plant|equipment|fixtures?|fittings?|furniture|computers?|it|machinery|office|tools?|software|goodwill|intangibles?)\b/i;
const FA_UNIT = /(^|[\s,\-])(room|flat|unit|apartment|apt|suite|annexe?|studio|bedsit)\s*#?\w+\b[\s,\-]*/gi;
// Rules written by the user, one per line: "deerswood = 100 Deerswood" puts every fixed asset account whose name
// contains "deerswood" under the building "100 Deerswood".
export function parseBuildingRules(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.split('=')).filter((p) => p.length >= 2 && p[0].trim() && p.slice(1).join('=').trim())
    .map((p) => ({ match: p[0].trim().toLowerCase(), building: p.slice(1).join('=').trim() }));
}
// Returns the building the account belongs to, and whether it is a building at all (motor vehicles, plant etc. are not).
export function fixedAssetBuilding(name, rules = []) {
  const raw = String(name).trim();
  const low = raw.toLowerCase();
  const rule = rules.find((r) => low.includes(r.match));
  if (rule) return { label: rule.building, building: true };
  if (FA_OTHER.test(raw)) {
    const l = raw.replace(FA_WORDS, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^(?:[\s,.&\-]|and\b)+|(?:[\s,.&\-]|\band)+$/gi, '');
    return { label: l || raw, building: false };
  }
  const parts = raw.split(/\s+[-–—:|\/]\s+|[:|]/).map((p) => p.replace(FA_WORDS, ' ').replace(FA_UNIT, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^(?:[\s,.&\-]|and\b)+|(?:[\s,.&\-]|\band)+$/gi, '')).filter(Boolean);
  const label = parts.length ? parts.join(' - ') : raw;
  return { label, building: true };
}
