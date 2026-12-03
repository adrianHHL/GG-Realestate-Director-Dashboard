import { boot, api, money, emptyState, esc, monthLabel, rememberState } from '../app.js';
import { openDrill } from '../drill.js';
import { entPickHtml, mountEntPick } from '../entpick.js';
import { reconHtml } from '../recon.js';

// Profit and loss, laid out like Xero: pick the reporting period, the companies to include and how many comparison
// periods to show beside it. Columns are periods; "Companies" splits the current period into a column per company.
const st = { ptype: 'ytd', ending: '', from: '', to: '', ncomp: 1, ents: 'all', custom: new Set(), cols: 'periods', cash: false };
const saveView = rememberState('pnl', st);
let focus = null;           // property expenses drill-down (Companies view): { id }
const openLines = new Set();
const openCats = new Set();
const openCols = new Set(); // in the company-by-company view: which figures are opened, by line and column

const PTYPES = [['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year (12 months)'], ['ytd', 'Year to date'], ['cfy', 'Current financial year'], ['lfy', 'Last financial year'], ['custom', 'Custom']];
const ENTS = [['all', 'All companies (consolidated)'], ['full', '100% owned'], ['part', 'JVs (50% owned)'], ['custom', 'Choose companies…']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const shortMonth = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const order = (list, turnover) => list.slice().sort((a, b) => ((b.ownership === 1) - (a.ownership === 1)) || ((turnover[b.id] || 0) - (turnover[a.id] || 0)) || a.label.localeCompare(b.label));
const NCI_LINES = ['NCI_P', 'OWN_P'];

// month end arithmetic on ISO dates
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const ym = (iso) => [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
const addM = (iso, k) => { const [y, m] = ym(iso); const t = y * 12 + (m - 1) + k; return monthEnd(Math.floor(t / 12), (t % 12) + 1); };
const diffM = (a, b) => { const [ya, ma] = ym(a), [yb, mb] = ym(b); return (ya * 12 + ma) - (yb * 12 + mb); };

boot('pnl', 'Profit and loss and cashflow', async (main, { status }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  const periods = status.periods;
  const latest = periods[periods.length - 1];
  const fyM = status.fyEndMonth || 3; // financial year end: 31 March unless changed in the settings
  main.innerHTML = `
    <div class="tablewrap stmtwrap" id="wrap"><table id="stmt" class="sticky1 ent"></table></div>
    <div class="hint" id="hint"></div>
    <p class="hint" id="foot"></p>
    <div id="panel"></div>`;
  // the filters sit in the page heading, to the right of the title, to save height
  const optsHost = Object.assign(document.createElement('div'), { id: 'opts', className: 'row' }); document.querySelector('header.top').insertBefore(optsHost, document.querySelector('header.top .controls'));
  const sub = (t) => { document.getElementById('sub').textContent = t; };
  const optsEl = optsHost, table = main.querySelector('#stmt'), foot = main.querySelector('#foot'), hint = main.querySelector('#hint'), panel = main.querySelector('#panel');

  const fyEndFor = (iso) => { const [y, m] = ym(iso); return monthEnd(m <= fyM ? y : y + 1, fyM); };
  const ytdLen = (iso) => ((ym(iso)[1] - (fyM + 1) + 12) % 12) + 1;
  const pick = (iso) => (periods.includes(iso) ? iso : [...periods].reverse().find((p) => p <= iso) || latest);

  // the columns to show: [{ asOf, n, label, sub }]
  const specs = () => {
    const E = pick(st.ending || latest);
    let end = E, n = 1, step = 1, fixedPrev = false;
    if (st.ptype === 'quarter') { n = 3; step = 3; }
    else if (st.ptype === 'year') { n = 12; step = 12; }
    else if (st.ptype === 'ytd') { n = ytdLen(E); step = 12; }
    else if (st.ptype === 'cfy') { const fe = fyEndFor(E); end = fe > latest ? latest : fe; n = ytdLen(end); step = 12; fixedPrev = fe; }
    else if (st.ptype === 'lfy') { end = addM(fyEndFor(E), -12); n = 12; step = 12; }
    else if (st.ptype === 'custom') { const to = pick(st.to || E), from = st.from || addM(to, -2); end = to; n = Math.max(1, Math.min(24, diffM(to, from) + 1)); step = n; }
    const count = st.cols !== 'periods' ? 0 : st.ncomp;
    const out = [];
    for (let i = 0; i <= count; i++) {
      const e = i === 0 ? end : fixedPrev ? addM(fixedPrev, -12 * i) : addM(end, -step * i);
      const len = i > 0 && fixedPrev ? 12 : n;
      out.push({ asOf: e, n: len, label: len === 1 ? shortMonth(e) : `${shortMonth(addM(e, -(len - 1)))} – ${shortMonth(e)}`, sub: { month: '', quarter: 'Quarter', year: '12 months', ytd: 'Year to date', cfy: 'Financial year', lfy: 'Financial year', custom: '' }[st.ptype] });
    }
    // Months, quarters and custom spans run end to end, so comparing them can also show the total across all of them.
    if (count >= 1 && ['month', 'quarter', 'custom'].includes(st.ptype) && n * (count + 1) <= 60) out.push({ asOf: end, n: n * (count + 1), label: 'Total', sub: `${n * (count + 1)} months`, total: true });
    return out;
  };

  const keep = (e) => st.cols === 'elim' || st.ents === 'all' || (st.ents === 'custom' ? st.custom.has(e.id) : st.ents === 'full' ? e.ownership === 1 : e.ownership < 1);
  const seg = (items, cur, attr) => `<div class="seg" role="group">${items.map(([k, l]) => `<button data-${attr}="${k}" aria-pressed="${String(cur) === String(k)}">${l}</button>`).join('')}</div>`;
  const sel = (id, label, items, cur) => `<label class="hint" style="display:grid;gap:2px">${label}<select id="${id}">${items.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const twisty = (set, key, label) => `<button class="twisty" data-set="${set === openLines ? 'line' : 'cat'}" data-k="${esc(key)}" aria-expanded="${set.has(key)}" aria-label="Show what ${esc(label)} is made of">${set.has(key) ? '▾' : '▸'}</button>`;
  const gap = '<span class="twisty-gap"></span>';
  const txa = (o) => ` data-tx="${esc(JSON.stringify(o))}"`;
  const acctNames = (bd, key, row, parent) => {
    const rows = bd?.[key] || [];
    if (parent) return [row];
    if (row) { const r = rows.find((x) => x.label === row); return r?.children ? r.children.map((k) => k.label) : [row]; }
    return rows.flatMap((r) => (r.children ? r.children.map((k) => k.label) : [r.label]));
  };

  // ---------- controls ----------
  function controls() {
    const ending = pick(st.ending || latest);
    const monthOptions = periods.slice().reverse().map((m) => [m, shortMonth(m)]);
    optsEl.innerHTML = [
      sel('o-type', 'Reporting period', PTYPES, st.ptype),
      st.ptype === 'custom' ? sel('o-from', 'From', monthOptions.slice().reverse(), st.from || addM(ending, -2)) + sel('o-to', 'To', monthOptions, st.to || ending) : st.ptype === 'lfy' || st.ptype === 'cfy' ? sel('o-end', 'As at', monthOptions, ending) : sel('o-end', 'Ending', monthOptions, ending),
      entPickHtml(st, st.cols === 'elim'),
      sel('o-comp', 'Comparison periods', Array.from({ length: 12 }, (_, i) => [i, i === 0 ? 'None' : i]), st.cols !== 'periods' ? 0 : st.ncomp).replace('<select', st.cols !== 'periods' ? '<select disabled' : '<select'),
      `<label class="hint" style="display:grid;gap:2px">Columns${seg([['periods', 'Periods'], ['companies', 'Companies'], ['elim', 'Eliminations']], st.cols, 'c')}</label>`,
    ].join('');
    const $ = (id) => optsEl.querySelector(id);
    $('#o-type').onchange = (e) => { st.ptype = e.target.value; go(); };
    if ($('#o-end')) $('#o-end').onchange = (e) => { st.ending = e.target.value; go(); };
    if ($('#o-from')) { $('#o-from').onchange = (e) => { st.from = e.target.value; go(); }; $('#o-to').onchange = (e) => { st.to = e.target.value; go(); }; }
    const pk = mountEntPick(optsEl, st, keep, () => draw()); pk.setList(allList);
    $('#o-comp').onchange = (e) => { st.ncomp = Number(e.target.value); go(); };
    optsEl.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { st.cols = b.dataset.c; focus = null; go(); }; });
  }
  let allList = [];
  function entityList(all) { allList = all; optsEl.querySelector('#o-ents')?.setList?.(all); }

  // ---------- data and drawing ----------
  let cols = [], data = [];
  // ---- optional: reconcile the profit to cash ----
  const openCf = new Set();
  const openCfCols = new Set(); // company-by-company view: which heading and column are opened
  const gbp0 = (v) => money(v);
  // The reconciliation follows the columns of the report above: periods, a column per company, or the elimination view.
  let cfCache = { sig: '', res: null }, cfSeq = 0;
  async function drawCash(heads, x) {
    const seq = ++cfSeq;
    const ncol = heads.length + 1;
    const put = (html) => { table.querySelector('tbody#cfrows')?.remove(); table.insertAdjacentHTML('beforeend', `<tbody id="cfrows">${html}</tbody>`); };
    const cfHead = () => `<tr class="cfheadrow"><td colspan="${ncol}"><button class="cfhead" id="cf-toggle" aria-expanded="${!!st.cash}"><span class="cfarrow">${st.cash ? '▾' : '▸'}</span> Cash flow reconciliation</button></td></tr>`;
    const wireToggle = () => { table.querySelector('#cf-toggle').onclick = () => { st.cash = !st.cash; saveView(); drawCash(heads, x); }; };
    if (!st.cash) { put(cfHead()); wireToggle(); return; }
    const sig = JSON.stringify([heads.map((h) => [h.id, h.col]), cols.map((c) => [c.asOf, c.n]), x]);
    let res = cfCache.sig === sig ? cfCache.res : null;
    if (!res) {
    put(cfHead() + `<tr><td colspan="${ncol}" class="hint">Working out the cash flow…</td></tr>`);
    wireToggle();
    const call = async (c, ids) => { try { return await api(`/api/cashflow?asOf=${c.asOf}&n=${c.n}&ents=${encodeURIComponent(ids.join(','))}`); } catch (e) { return { error: e.message }; } };
    const idsFor = (h) => (h.ent ? [h.ent.id] : h.id === 'aggregate' ? x.all : x.filtered ? x.shown : []);
    res = await Promise.all(heads.map((h) => (h.id === 'eliminations' ? null : call(cols[h.col], idsFor(h)))));
    if (seq !== cfSeq) return; // a newer draw has started
    const hi = heads.findIndex((h) => h.id === 'eliminations');
    if (hi >= 0) { // eliminations = consolidated less the entities added together
      const ag = res[heads.findIndex((h) => h.id === 'aggregate')], co = res[heads.findIndex((h) => h.id === 'consolidated')];
      if (ag && co && !ag.error && !co.error) {
        const num = ['netProfit', 'nci', 'computed', 'openingCash', 'closingCash', 'cashMovement', 'difference'];
        const e = { sections: [], warnings: [], asOf: co.asOf, open: co.open };
        num.forEach((k) => { e[k] = co[k] - ag[k]; });
        e.sections = co.sections.map((sc) => { const o = ag.sections.find((q) => q.key === sc.key); const ids = new Set([...sc.rows.map((r) => r.id), ...(o ? o.rows.map((r) => r.id) : [])]); const rows = [...ids].map((id) => { const p = sc.rows.find((r) => r.id === id), q = o?.rows.find((r) => r.id === id); return { id, name: (p || q).name, movement: (p?.movement || 0) - (q?.movement || 0), nominals: [] }; }); return { key: sc.key, label: sc.label, rows, total: sc.total - (o?.total || 0) }; });
        res[hi] = e;
      } else res[hi] = { error: 'n/a' };
    }
    cfCache = { sig, res };
    }
    const toggle = cfHead();
    const again = () => drawCash(heads, x);
    const ok = res.filter((d) => d && !d.error);
    if (!ok.length) { put(`${toggle}<tr><td colspan="${ncol}" class="hint">${esc(res.find((d) => d?.error)?.error || 'No cash flow could be worked out.')}</td></tr>`); wireToggle(); return; }
    const drills = [];
    const dr = (i, title, all) => {
      const nominals = all.filter((n) => !n.pseudo); if (!nominals.length) return null;
      const contras = nominals.flatMap((n) => n.contras || []);
      const extra = contras.flatMap((c) => c.name.replace(/^[^:]+:\s*/, '').split(', ')); // the nominals the contra came from, so their transactions are listed too
      drills.push({ title: `${title} (${heads[i].ent ? heads[i].ent.label : x.filtered ? 'chosen companies' : 'the group'}, ${cols[heads[i].col].label})`, companies: [...new Set(nominals.map((n) => n.entityId))], accounts: [...new Set([...nominals.map((n) => n.name), ...extra])], asOf: cols[heads[i].col].asOf, months: cols[heads[i].col].n,
        note: contras.length ? `Set against this figure: ${contras.map((c) => `${c.name} (${money(c.amount, { plain: true })})`).join('; ')}.` : '' });
      return drills.length - 1;
    };
    const byCol = st.cols === 'companies' && heads.length > 1; // each company's figure has its own arrow
    const cell = (d, v, cls = '', di = null, arrow = '') => `<td class="${cls}${di !== null && di !== undefined ? ' txd' : ''}"${di !== null && di !== undefined ? ` data-dr="${di}" title="Show the transactions behind this figure"` : ''}>${arrow}${!d || d.error ? '–' : v === null ? '' : Math.abs(v) < 0.005 && heads[res.indexOf(d)]?.id === 'eliminations' ? '–' : gbp0(v)}</td>`;
    const row = (label, get, cls = '') => `<tr class="${cls}"><td>${label}</td>${res.map((d, i) => cell(d, d && !d.error ? get(d) : null, heads[i].cls || '')).join('')}</tr>`;
    let h = toggle;
    if (ok.some((d) => Math.abs(d.nci) >= 0.5)) h += row('Add: share of profit belonging to joint venture partners (their cash is in the bank balances)', (d) => d.nci);
    const secKeys = [...new Set(ok.flatMap((d) => d.sections.map((sc) => sc.key)))];
    const secOrder = ok[0].sections.map((sc) => sc.key);
    for (const key of secOrder.filter((k) => secKeys.includes(k))) {
      const secs = res.map((d) => (d && !d.error ? d.sections.find((sc) => sc.key === key) : null));
      const rowIds = []; // union of headings, in the order the first column that has them shows them
      secs.forEach((sc) => (sc?.rows || []).forEach((r) => { if (!rowIds.find((q) => q.id === r.id)) rowIds.push({ id: r.id, name: r.name }); }));
      if (!rowIds.length && key !== 'operating') continue;
      const label = ok[0].sections.find((sc) => sc.key === key).label;
      h += `<tr class="sechead"><td colspan="${ncol}"><b>${esc(label)}</b></td></tr>`;
      for (const r of rowIds) {
        const k = r.id, open = byCol ? res.some((d, i) => openCfCols.has(`${k}@${i}`)) : openCf.has(k);
        const d0 = (i) => res[i];
        if (k === 'icloans') { // money coming in is a loan from other group companies, money going out a loan to them
          const vals = res.map((d, i) => (secs[i] ? secs[i].rows.find((q) => q.id === r.id)?.movement || 0 : 0));
          r.name = vals.every((v) => v >= -0.005) ? 'Loan from intercompanies' : vals.every((v) => v <= 0.005) ? 'Loan to intercompanies' : 'Loan to / from intercompanies';
        }
        if (k === 'arrears') { // a fall in tenant arrears is cash collected; a rise is tenant debt building up
          const vals = res.map((d, i) => (secs[i] ? secs[i].rows.find((q) => q.id === r.id)?.movement || 0 : 0));
          r.name = vals.every((v) => v >= -0.005) ? 'Arrears collected' : vals.every((v) => v <= 0.005) ? 'Increase in tenant debt' : 'Arrears collected / increase in tenant debt';
        }
        const mv = (i) => (secs[i] ? (secs[i].rows.find((q) => q.id === r.id)?.movement || 0) : d0(i) && !res[i].error ? 0 : null);
        const openIdx = byCol ? res.map((d, i) => i).filter((i) => openCfCols.has(`${k}@${i}`)) : res.map((d, i) => i);
        const arrowFor = (i) => { const v = mv(i); if (v === null || Math.abs(v) < 0.5) return ''; const o = openCfCols.has(`${k}@${i}`); return `<button class="twisty colarrow" data-cfc="${esc(k)}@${i}" aria-expanded="${o}" aria-label="Show the nominals in ${esc(r.name)} for ${esc(heads[i].title || heads[i].label)}">${o ? '▾' : '▸'}</button>`; };
        h += `<tr><td class="indent">${byCol ? '<span class="twisty-gap"></span>' : `<button class="twisty" data-cf="${esc(k)}" aria-expanded="${open}" aria-label="Show the nominals in ${esc(r.name)}">${open ? '▾' : '▸'}</button>`}${esc(r.name)}</td>${res.map((d, i) => cell(d, mv(i), heads[i].cls || '', dr(i, r.name, secs[i]?.rows.find((q) => q.id === r.id)?.nominals || []), byCol ? arrowFor(i) : '')).join('')}</tr>`;
        if (open) {
          const noms = new Map();
          secs.forEach((sc, i) => (sc?.rows.find((q) => q.id === r.id)?.nominals || []).forEach((n) => { const nk = n.entityId + '|' + n.accountId; if (!noms.has(nk)) noms.set(nk, { n, v: {}, hid: true }); const o = noms.get(nk); o.v[i] = n.movement; if (!n.hidden) o.hid = false; }));
          for (const { n, v, hid } of noms.values()) if (!hid) if (openIdx.some((i) => v[i] !== undefined)) h += `<tr class="acct"><td class="indent2" title="${esc(n.entity)}: ${esc((n.code ? n.code + ' ' : '') + n.name)}">${esc(n.entity)}: ${esc((n.code ? n.code + ' ' : '') + n.name)}</td>${res.map((d, i) => cell(d, d && !d.error && openIdx.includes(i) ? (v[i] || 0) : null, heads[i].cls || '', v[i] === undefined || !openIdx.includes(i) ? null : dr(i, `${n.entity}: ${n.name}`, [n]))).join('')}</tr>`;
        }
      }
      if (key === 'operating') { // net profit plus the adjustments above, cast down in one subtotal
        h += `<tr class="total cashgen"><td>Cash generated from operating activities</td>${res.map((d, i) => cell(d, d && !d.error ? d.netProfit + (secs[i]?.total || 0) : null, heads[i].cls || '')).join('')}</tr>`;
      } else h += `<tr class="total"><td>Total ${esc(label.toLowerCase())}</td>${res.map((d, i) => cell(d, secs[i] ? secs[i].total : d && !d.error ? 0 : null, heads[i].cls || '')).join('')}</tr>`;
    }
    h += row('Net cash movement', (d) => d.computed, 'strong');
    h += row('Bank balances at the start of the period', (d) => d.openingCash);
    h += row('Bank balances at the end of the period', (d) => d.closingCash);
    h += row('Movement on the bank accounts', (d) => d.cashMovement, 'strong');
    const bad = ok.some((d) => Math.abs(d.difference) >= 0.5);
    h += `<tr class="total"><td>${bad ? '<span style="color:var(--neg)">Not explained (check retained earnings and any nominal on the wrong heading)</span>' : '<span style="color:var(--pos)">✓ Reconciles to the bank accounts</span>'}</td>${res.map((d, i) => cell(d, d && !d.error ? d.difference : null, heads[i].cls || '')).join('')}</tr>`;
    const warns = [...new Set(ok.flatMap((d) => d.warnings || []))];
    if (warns.length) h += `<tr><td colspan="${ncol}" class="hint">${warns.slice(0, 6).map(esc).join(' ')}</td></tr>`;
    put(h);
    wireToggle();
    table.querySelectorAll('#cfrows td[data-dr]').forEach((td) => { td.onclick = () => { const r = drills[Number(td.dataset.dr)]; if (r) openDrill({ box: panel, title: r.title, companies: r.companies, accounts: r.accounts, asOf: r.asOf, months: r.months, note: [r.note, 'Part owned companies show here in full; the report counts their share.'].filter(Boolean).join(' ') }); }; });
    table.querySelectorAll('#cfrows button[data-cfc]').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); const k = b.dataset.cfc; openCfCols.has(k) ? openCfCols.delete(k) : openCfCols.add(k); again(); }; });
    table.querySelectorAll('#cfrows button[data-cf]').forEach((b) => { b.onclick = () => { const k = b.dataset.cf; openCf.has(k) ? openCf.delete(k) : openCf.add(k); again(); }; });
  }

  async function go() {
    saveView();
    controls();
    const next = specs();
    const r = await api(`/api/pl-report?cols=${next.map((c) => `${c.asOf}:${c.n}`).join(',')}`);
    const got = next.map((c) => r.columns.find((x) => x.asOf === c.asOf && x.months === c.n) || null);
    cols = next; data = got; // set together, so a click while loading never sees half of each
    await draw();
  }
  const wire = () => table.querySelectorAll('.twisty:not(.colarrow)').forEach((b) => { b.onclick = () => { const set = b.dataset.set === 'line' ? openLines : openCats; set.has(b.dataset.k) ? set.delete(b.dataset.k) : set.add(b.dataset.k); draw(); }; });
  const wireTx = (resolve) => table.querySelectorAll('td[data-tx]').forEach((td) => {
    td.classList.add('txd'); td.title = 'Show the transactions behind this figure';
    td.onclick = () => { const r = resolve(JSON.parse(td.dataset.tx)); if (r && r.accounts.length) openDrill({ box: panel, title: r.title, companies: r.companies, accounts: r.accounts, asOf: r.asOf, months: r.months, note: 'Part owned companies show here in full; the report counts their share.' }); };
  });

  async function draw() {
    saveView();
    const first = data.find(Boolean);
    if (!first) { table.innerHTML = ''; hint.textContent = ''; foot.textContent = `No data is synced for ${cols[0] ? shortMonth(cols[0].asOf) : 'this period'}. Run a sync on Connect and sync.`; return; }
    const allEnts = first.entities.filter((e) => e.included && e.hasData);
    entityList(allEnts);
    const elimView = st.cols === 'elim';
    const filtered = st.ents !== 'all' && !elimView;
    const lineDefs = first.lines.filter((ln) => !(filtered && (NCI_LINES.includes(ln.key) || ln.diff)));
    const split = st.cols === 'companies';
    const r0 = data[0] || first;
    const live = (r) => (r ? r.entities.filter((e) => e.included && e.hasData && keep(e)) : []);
    const info = Object.fromEntries(first.entities.map((e) => [e.id, e]));
    const rowsFor = (key) => {
      const names = new Map();
      data.forEach((r) => (r?.breakdown?.[key] || []).forEach((x) => names.set(x.label, (names.get(x.label) || 0) + Math.abs(x.values.aggregate))));
      const labels = [...names.keys()];
      if (key === 'COS') { const pos = (l) => { for (const r of data) { const i = (r?.breakdown?.COS || []).findIndex((x) => x.label === l); if (i >= 0) return i; } return 99; }; labels.sort((a, b) => pos(a) - pos(b)); } else labels.sort((a, b) => names.get(b) - names.get(a));
      return labels;
    };
    const findRow = (r, key, label, parent) => { const top = (r?.breakdown?.[key] || []).find((x) => x.label === (parent || label)); return parent ? (top?.children || []).find((x) => x.label === label) : top; };

    // ---- the columns ----
    let heads;
    if (elimView) {
      heads = [{ id: 'aggregate', label: 'Entities added together', col: 0 }, { id: 'eliminations', label: 'Eliminations', col: 0 }, { id: 'consolidated', label: 'Consolidated', cls: 'cons-col', col: 0 }];
    } else if (split) {
      const rev = r0.lines.find((l) => l.key === 'REV').values;
      const shown = order(live(r0), rev);
      heads = [...(shown.length === 1 ? [] : [{ id: filtered ? 'shown' : 'consolidated', label: filtered ? 'Total' : 'Consolidated', cls: filtered ? 'tot-col' : 'cons-col', col: 0 }]), ...shown.map((e) => ({ id: e.id, label: e.short + (e.ownership < 1 ? `<br><span class="hint">${Math.round(e.ownership * 100)}% share</span>` : ''), raw: true, title: e.label, col: 0, ent: e }))];
      heads.shown = shown;
    } else {
      heads = cols.map((c, i) => ({ id: filtered ? 'shown' : 'consolidated', label: c.label, sub: i === 0 || c.total ? c.sub : '', cls: c.total ? 'tot-col' : i === 0 ? (filtered ? 'tot-col' : 'cons-col') : '', col: i, total: !!c.total }));
      const tot = heads.findIndex((h) => h.total); if (tot > 0) heads.unshift(...heads.splice(tot, 1)); // the total across the periods goes on the left
    }
    const shownIds = (r) => live(r).map((e) => e.id);
    const lineVal = (ln, h) => { const r = data[h.col]; if (!r) return null; const l = r.lines.find((x) => x.key === ln.key); if (!l) return 0; if (h.id === 'consolidated' || h.id === 'aggregate' || h.id === 'eliminations') return l.values[h.id]; if (h.id === 'shown') return shownIds(r).reduce((t, id) => t + (l.values[id] || 0), 0); return l.values[h.id] || 0; };
    const rowVal = (rr, key, h) => { const r = data[h.col]; if (!r || !rr) return rr ? null : 0; if (h.id === 'aggregate') return rr.values.aggregate; if (h.id === 'eliminations') return ['IC_REV', 'IC_EXP'].includes(key) ? -rr.values.aggregate : null; if (h.id === 'consolidated') return r.elimKeys.includes(key) ? null : rr.values.aggregate; if (h.id === 'shown') return shownIds(r).reduce((t, id) => t + (rr.values[id] || 0), 0); return rr.values[h.id] || 0; };
    const cell = (v, h, tx, extra = '') => `<td class="${h.cls || ''}${extra}"${tx ? txa({ ...tx, h: heads.indexOf(h) }) : ''}>${v === null ? (data[h.col] ? '' : '–') : money(v)}</td>`;

    // a figure with its own arrow: opens what it is made of in this column alone
    const cellA = (v, h, tx, ak, extraAttrs = '') => {
      if (v === null || Math.abs(v) < 0.5) ak = '';
      const open = ak && openCols.has(ak);
      const arrow = ak ? `<button class="twisty colarrow" data-ak="${esc(ak)}" aria-expanded="${!!open}" aria-label="Show what this figure is made of in ${esc(h.title || h.label)}">${open ? '▾' : '▸'}</button>` : '';
      return `<td class="${h.cls || ''}${extraAttrs ? ' drill' : ''}"${extraAttrs}${tx ? txa({ ...tx, h: heads.indexOf(h) }) : ''}>${arrow}${v === null ? (data[h.col] ? '' : '–') : money(v)}</td>`;
    };
    const head = '<tr><th class="text"><button class="quiet" id="collapseall" title="Close every opened line and figure">Collapse all</button></th>' + heads.map((h) => `<th class="${h.cls || ''}" title="${esc(h.title || h.label)}">${h.raw ? h.label : esc(h.label)}${h.sub ? `<br><span class="hint">${esc(h.sub)}</span>` : ''}</th>`).join('') + '</tr>';
    const isZero = (v) => v === null || v === undefined || Math.abs(v) < 0.5;
    const body = lineDefs.filter((ln) => !(filtered && heads.every((hd) => isZero(lineVal(ln, hd))))).filter((ln) => !ln.diff || data.some((r) => r && Math.abs(r.lines.find((x) => x.key === ln.key)?.values.consolidated || 0) > 0.5)).map((ln) => {
      const rows = rowsFor(ln.key);
      const isCos = ln.key === 'COS';
      const cl = [ln.strong ? 'strong' : ln.total ? 'total' : '', ln.diff ? 'diff' : ''].join(' ');
      const byCol = split && rows.length; // each company's figure has its own arrow
      let h = `<tr class="${cl}"><td class="${ln.indent ? 'indent' : ''}">${rows.length && !byCol ? twisty(openLines, ln.key, ln.label) : gap}${esc(ln.label)}</td>`
        + heads.map((hd) => (byCol ? cellA(lineVal(ln, hd), hd, { key: ln.key }, `${ln.key}@${hd.id}`, split && isCos && hd.ent ? ` data-ent="${esc(hd.id)}" title="Analyse ${esc(hd.ent.label)}'s property expenses"` : '')
          : split && isCos && hd.ent ? `<td class="${hd.cls || ''} drill" data-ent="${esc(hd.id)}" title="Analyse ${esc(hd.ent.label)}'s property expenses">${money(lineVal(ln, hd))}</td>` : cell(lineVal(ln, hd), hd, rows.length ? { key: ln.key } : null))).join('') + '</tr>';
      const openHeads = byCol ? heads.filter((hd) => openCols.has(`${ln.key}@${hd.id}`)) : [];
      if (byCol && openHeads.length) {
        const rowOf = (label, parent, cls2, withArrow) => {
          const rv = heads.map((hd) => (openHeads.includes(hd) ? rowVal(findRow(data[hd.col], ln.key, label, parent), ln.key, hd) : null));
          if (rv.every(isZero)) return '';
          return `<tr class="acct ${cls2}"><td class="${parent ? 'indent3' : 'indent2'}">${esc(label)}</td>${heads.map((hd, i) => {
            if (!openHeads.includes(hd)) return '<td></td>';
            const kids = withArrow ? (findRow(data[hd.col], ln.key, label)?.children || []) : [];
            return cellA(rv[i], hd, { key: ln.key, row: label, parent: parent || undefined }, kids.length ? `${ln.key}|${label}@${hd.id}` : '');
          }).join('')}</tr>`;
        };
        for (const label of rows) {
          h += rowOf(label, null, '', isCos);
          if (!isCos) continue;
          const kids = new Set(); data.forEach((r) => (findRow(r, ln.key, label)?.children || []).forEach((k) => kids.add(k.label)));
          const kidHeads = openHeads.filter((hd) => openCols.has(`${ln.key}|${label}@${hd.id}`));
          if (kids.size && kidHeads.length) for (const k of kids) {
            const rv = heads.map((hd) => (kidHeads.includes(hd) ? rowVal(findRow(data[hd.col], ln.key, k, label), ln.key, hd) : null));
            if (rv.every(isZero)) continue;
            h += `<tr class="acct acct2"><td class="indent3">${esc(k)}</td>${heads.map((hd, i) => (kidHeads.includes(hd) ? cell(rv[i], hd, { key: ln.key, row: k, parent: label }) : '<td></td>')).join('')}</tr>`;
          }
        }
      } else if (!byCol && openLines.has(ln.key)) {
        const sub1 = (label, parent, twist, cls2) => filtered && heads.every((hd) => isZero(rowVal(findRow(data[hd.col], ln.key, label, parent), ln.key, hd))) ? '' : `<tr class="acct ${cls2}"><td class="${parent ? 'indent3' : 'indent2'}">${twist ? twisty(openCats, `${ln.key}|${label}`, label) : ''}${esc(label)}</td>`
          + heads.map((hd) => cell(rowVal(findRow(data[hd.col], ln.key, label, parent), ln.key, hd), hd, { key: ln.key, row: label, parent: parent || undefined })).join('') + '</tr>';
        for (const label of rows) {
          h += sub1(label, null, isCos, '');
          if (isCos && openCats.has(`${ln.key}|${label}`)) { const kids = new Set(); data.forEach((r) => (findRow(r, 'COS', label)?.children || []).forEach((k) => kids.add(k.label))); for (const k of kids) h += sub1(k, label, false, 'acct2'); }
        }
      }
      return h;
    }).join('');
    table.innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
    wire();
    table.querySelector('#collapseall').onclick = () => { for (const set of [openLines, openCats, openCols, openCf, openCfCols]) set.clear(); draw(); };
    table.querySelectorAll('.colarrow').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); const k = b.dataset.ak; openCols.has(k) ? openCols.delete(k) : openCols.add(k); draw(); }; });
    wireTx((o) => {
      const hd = heads[o.h], r = data[hd.col]; if (!r) return null;
      const ln = lineDefs.find((l) => l.key === o.key) || {};
      const who = hd.ent ? hd.ent.label : filtered ? 'chosen companies' : 'the group';
      return { title: `${ln.label || o.key}${o.row ? ': ' + (o.parent ? o.parent + ' / ' : '') + o.row : ''} (${who}, ${cols[hd.col].label})`, companies: hd.ent ? [hd.ent.id] : filtered ? shownIds(r) : [], accounts: acctNames(r.breakdown, o.key, o.row, o.parent), asOf: cols[hd.col].asOf, months: cols[hd.col].n };
    });
    table.querySelectorAll('td.drill').forEach((td) => { td.onclick = () => { focus = { id: td.dataset.ent }; drawPanel(r0, heads.shown); }; });
    if (split && focus) drawPanel(r0, heads.shown); else if (!panel.querySelector('.rc-card')) panel.innerHTML = '';

    const rc = main.querySelector('#recon') || panel.insertAdjacentElement('beforebegin', Object.assign(document.createElement('div'), { id: 'recon' }));
    rc.innerHTML = elimView && data[0] ? reconHtml('pl', data[0]) : '';
    const c0 = cols[0];
    sub(`${c0.label}${st.ptype === 'cfy' || st.ptype === 'lfy' ? ' (financial year ending 31 ' + MONTHS[fyM - 1] + ')' : ''}${elimView ? ', with eliminations' : split ? ', a column for each company' : st.ncomp ? `, with ${st.ncomp} comparison period${st.ncomp === 1 ? '' : 's'}` : ''}.`);
    hint.textContent = '';
    const missing = data.map((r, i) => (r ? '' : cols[i].label)).filter(Boolean);
    const warnCount = data.reduce((t, r) => t + (r?.warnings?.length || 0), 0);
    foot.innerHTML = '';
    drawCash(heads, { filtered, shown: shownIds(r0), all: shownIds(r0) });
  }

  // Property expenses for one company (Companies view), without opening the rest of the group.
  function drawPanel(r, shown) {
    const e = shown.find((x) => x.id === focus?.id);
    if (!e) { panel.innerHTML = ''; return; }
    const cats = (r.breakdown?.COS || []).map((c) => ({ ...c, v: c.values[e.id] || 0, kids: (c.children || []).map((k) => ({ ...k, v: k.values[e.id] || 0 })).filter((k) => Math.abs(k.v) >= 0.5) })).filter((c) => Math.abs(c.v) >= 0.5);
    const total = cats.reduce((t, c) => t + c.v, 0);
    const pct = (v) => (total ? ((v / total) * 100).toFixed(1) + '%' : '–');
    panel.innerHTML = `<div class="section rc-card" style="max-width:640px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Property expenses: ${esc(e.label)}${e.ownership < 1 ? ` <span class="hint">(${Math.round(e.ownership * 100)}% share)</span>` : ''}</h2>
      <span class="row"><select id="p-ent" aria-label="Company">${shown.map((x) => `<option value="${esc(x.id)}" ${x.id === e.id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select><button class="quiet" id="p-close">Close</button></span></div>
      <p class="hint">${esc(cols[0].label)}. Click an arrow to see the accounts in a category.</p>
      <table><thead><tr><th class="text">Category</th><th>Amount</th><th>Share</th></tr></thead><tbody>
      ${cats.map((c) => { const k = 'P|' + c.label; return `<tr><td class="text">${c.kids.length ? twisty(openCats, k, c.label) : gap}${esc(c.label)}</td><td>${money(c.v)}</td><td>${pct(c.v)}</td></tr>` + (openCats.has(k) ? c.kids.map((x) => `<tr class="acct"><td class="indent2 text">${esc(x.label)}</td><td>${money(x.v)}</td><td>${pct(x.v)}</td></tr>`).join('') : ''); }).join('') || '<tr><td class="text muted" colspan="3">No property expenses for this company in this period.</td></tr>'}
      </tbody><tfoot><tr class="total"><td class="text">Total property expenses</td><td>${money(total)}</td><td></td></tr></tfoot></table></div>`;
    panel.querySelector('#p-close').onclick = () => { focus = null; panel.innerHTML = ''; };
    panel.querySelector('#p-ent').onchange = (ev) => { focus = { id: ev.target.value }; drawPanel(r, shown); };
    panel.querySelectorAll('.twisty').forEach((b) => { b.onclick = () => { openCats.has(b.dataset.k) ? openCats.delete(b.dataset.k) : openCats.add(b.dataset.k); drawPanel(r, shown); }; });
  }

  await go();
}, { subtitle: ' ', noPeriod: true, noUnits: true });
