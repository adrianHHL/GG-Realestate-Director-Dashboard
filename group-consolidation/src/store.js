import { normaliseMap as normaliseCashflowMap } from './cashflow.js';
// Tiny JSON-file store. Everything lives in one data folder so backup = copy the folder.
import fs from 'node:fs';
import path from 'node:path';

export const DEMO = process.argv.includes('--demo') || process.env.DEMO === '1';
export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), DEMO ? 'data-demo' : 'data');

fs.mkdirSync(path.join(DATA_DIR, 'snapshots'), { recursive: true });

export const dataPath = (...p) => path.join(DATA_DIR, ...p);

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file); // atomic replace, so a crash never leaves half a file
}

// ---- config (entity labels, roles, include flags) ----
const CONFIG_FILE = dataPath('config.json');
export function getConfig() {
  const c = readJson(CONFIG_FILE, {});
  return {
    groupName: c.groupName || process.env.GROUP_NAME || 'Group',
    tolerance: c.tolerance ?? 1, // £ tolerance before an intercompany difference is flagged
    entities: c.entities || {},
    fyEndMonth: Number(c.fyEndMonth) >= 1 && Number(c.fyEndMonth) <= 12 ? Number(c.fyEndMonth) : 3, // year end used by the reports: 31 March unless changed
    marketValue: Number(c.marketValue) >= 0 ? Number(c.marketValue) : 0, // latest valuation of the properties, entered by hand
    marketValueDate: /^\d{4}-\d{2}-\d{2}$/.test(c.marketValueDate || '') ? c.marketValueDate : '',
    buildings: c.buildings || '', // fixed asset building rules, one per line: text = Building name
  };
}
export function saveConfig(c) { writeJson(CONFIG_FILE, c); }

// ---- mapping ----
const MAPPING_FILE = dataPath('mapping.json');
export const DEFAULT_RULES = [
  {
    name: 'Intercompany accounts',
    pattern: 'inter-?company|intra-?group|\\bic\\b|due (to|from) (group|related|sister|parent|subsidiar)|loan(s)? (to|from) (group|subsidiar|parent)',
    ic: true, // maps to IC_REC / IC_PAY / IC_REV / IC_EXP depending on the account class
  },
  { name: 'Investment in subsidiaries', pattern: 'investment(s)? in (subsidiar|group)|shares in (group|subsidiar)', group: 'INVEST' },
  {
    name: 'Subsidiary share capital',
    pattern: 'share capital|called.?up|ordinary shares?|share premium',
    group: 'SUBEQ',
    roles: ['subsidiary'],
  },
  { name: 'Mortgages', pattern: 'mortgage', group: 'MORT', classes: ['LIABILITY'] },
  { name: 'Property expenses', pattern: '\\brepairs?\\b|\\blight(ing|s)?\\b|\\bheat(ing)?\\b|\\btenanc', group: 'COS', classes: ['EXPENSE'], since: 2 },
  { name: 'Interest and finance costs', pattern: 'interest|finance (cost|charge)|loan (charge|fee)', group: 'FIN', classes: ['EXPENSE'] },
  { name: 'Mortgage and loan costs', pattern: '\\bmortgage\\b|arrangement|bank (charge|fee)s?|loan (charge|fee|arrangement)s?|broker|\\bfinanc(e|ing)\\b', group: 'FIN', classes: ['EXPENSE'], since: 3 },
  { name: 'Corporation tax charge', pattern: 'corporation tax|income tax|taxation|tax charge', group: 'TAX', classes: ['EXPENSE'] },
];
// Rules you have saved are kept as they are. Default rules added in a later version are appended once, so an update
// brings new rules in without overwriting yours.
export const RULES_VERSION = 3;
export function getMapping() {
  const m = readJson(MAPPING_FILE, {});
  let rules = m.rules || DEFAULT_RULES;
  const seen = m.rulesVersion || 1;
  if (m.rules && seen < RULES_VERSION) {
    const names = new Set(rules.map((r) => r.name));
    rules = [...rules, ...DEFAULT_RULES.filter((d) => (d.since || 1) > seen && !names.has(d.name))];
  }
  return { overrides: m.overrides || {}, rules, counterparties: m.counterparties || {}, rulesVersion: RULES_VERSION };
}
export function saveMapping(m) { writeJson(MAPPING_FILE, m); }

// ---- snapshots (one file per Xero organisation) ----
const snapFile = (id) => dataPath('snapshots', `${id}.json`);
export function listSnapshots() {
  const dir = dataPath('snapshots');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join(dir, f), null))
    .filter(Boolean);
}
export function saveSnapshot(s) { writeJson(snapFile(s.tenantId), s); }
export function clearSnapshots() {
  const dir = dataPath('snapshots');
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
}

// ---- tokens ----
const TOKEN_FILE = dataPath('tokens.json');
export const getTokens = () => readJson(TOKEN_FILE, null);
export const saveTokens = (t) => writeJson(TOKEN_FILE, t);

export const SYNC_FILE = dataPath('sync.json');

// ---- the recharge draft: what was typed on the Group recharge page, kept until it is cleared ----
const DRAFT_FILE = dataPath('recharge-draft.json');
export const getRechargeDraft = () => readJson(DRAFT_FILE, null);
export const saveRechargeDraft = (d) => writeJson(DRAFT_FILE, d);
export const clearRechargeDraft = () => { try { fs.rmSync(DRAFT_FILE); } catch { /* nothing to clear */ } };

// ---- what has been posted to Xero from the Group recharge page ----
const POST_LOG = dataPath('post-log.json');
export const getPostLog = () => readJson(POST_LOG, []);
export const addPostLog = (entry) => { const l = getPostLog(); l.push(entry); writeJson(POST_LOG, l); };

// ---- rent collection fees charged to JVs and other entities we manage ----
const RENTFEES_FILE = dataPath('rentfees.json');
// current = the target fee %, next = the new rate %, florin / westchester = other charges per month (a month can override with florinBy / westchesterBy)
const FLORIN = { 'Blockhurst': 1350, 'David Cass': 800, 'Deansbrook Ventures': 700, '48 Montague': 400, 'Gary Bloch and David Cass': 400, 'Issocher Gerber': 600, 'J Cohen': 0, 'Moshiach 770 Ltd': 800, 'Neasden Ventures Ltd': 600 };
export const DEFAULT_RENT_FEES = [
  ['Blockhurst', 5, 1], ['David Cass', 10, 1], ['Deansbrook Ventures', 10, 2], ['48 Montague', 10, 2],
  ['Issocher Gerber', 10, 1], ['J Cohen', 12, 12], ['Mintfield Ltd', 10, 10], ['Moshiach 770 Ltd', 10, 2], ['Neasden Ventures Ltd', 12, 1],
].map(([name, current, next], i) => ({ id: 'rf' + (i + 1), name, current, next, entityId: null, match: '', florin: FLORIN[name] || 0, westchester: 0 }));
// match: optional text to find the company by when the managed name differs from the company name (Gary Bloch and David Cass is 48 Montague)
export function getRentFees() {
  const rows = readJson(RENTFEES_FILE, null)?.rows || DEFAULT_RENT_FEES;
  // Gary Bloch and David Cass is 48 Montague
  return rows.map((r) => {
    const name = r.name === 'Gary Bloch and David Cass' ? '48 Montague' : r.name;
    return { ...r, name, match: name === '48 Montague' && (!r.match || r.match === '48 Montague') ? 'Gary Bloch and David Cass' : r.match, florin: r.florin === undefined ? FLORIN[name] || 0 : r.florin, westchester: r.westchester === undefined ? 0 : r.westchester };
  });
}
export function getRentContactMap() { return readJson(RENTFEES_FILE, null)?.contactMap || {}; }
export function saveRentFees(rows, contactMap) { writeJson(RENTFEES_FILE, { rows, contactMap: contactMap || getRentContactMap(), savedAt: new Date().toISOString() }); }

// The balance on the Management fees page is carried forward month to month from here; the first month brings forward nothing.
export const RENT_FEES_START = '2026-09';

// Cash flow mapping: the headings on the cash flow report, the rules that place balance sheet nominals under them, and hand-placed nominals.
const CASHFLOW_FILE = dataPath('cashflow-map.json');
export function getCashflowMap() { return normaliseCashflowMap(readJson(CASHFLOW_FILE, null)); }
export function saveCashflowMap(m) { writeJson(CASHFLOW_FILE, normaliseCashflowMap(m)); }

// ---- the director's portfolio workbook, once imported ----
const PORTFOLIO_FILE = dataPath('portfolio.json');
export const getPortfolio = () => readJson(PORTFOLIO_FILE, null);
export const savePortfolio = (d) => writeJson(PORTFOLIO_FILE, d);
