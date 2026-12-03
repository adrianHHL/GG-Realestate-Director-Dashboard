import { boot, api, money, emptyState, esc, longDate, rememberState } from '../app.js';
import { openDrill } from '../drill.js';
import { entPickHtml, mountEntPick } from '../entpick.js';
import { reconHtml } from '../recon.js';

// Balance sheet, laid out like Xero: the date, the companies to include and how many comparison dates to show.
const st = { ptype: 'month', ending: '', ncomp: 1, ents: 'all', custom: new Set(), cols: 'periods' };
const saveView = rememberState('balance', st);
const openLines = new Set();
const openCols = new Set(); // the Companies view: a figure opened in one company's column only, as `${line}@${column}`

const PTYPES = [['month', 'Month end'], ['quarter', 'Quarter end (compare with earlier quarters)'], ['year', 'Same date each year'], ['lfy', 'Last financial year end']];
const ENTS = [['all', 'All companies (consolidated)'], ['full', '100% owned'], ['part', 'JVs (50% owned)'], ['custom', 'Choose companies…']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const shortMonth = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const NCI = ['NCI', 'OWN', 'NCI_P', 'OWN_P'];
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const ym = (iso) => [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
const addM = (iso, k) => { const [y, m] = ym(iso); const t = y * 12 + (m - 1) + k; return monthEnd(Math.floor(t / 12), (t % 12) + 1); };

boot('balance', 'Balance sheet', async (main, { status }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  const periods = status.periods, latest = periods[periods.length - 1];
  const fyM = status.fyEndMonth || 3; // financial year end: 31 March unless changed in the settings
  main.innerHTML = `
    <div class="tablewrap stmtwrap"><table id="stmt" class="sticky1 ent"></table></div>
    <div class="hint" id="hint"></div>
    <div id="txpanel"></div>
    <div id="rules"></div>
    <p class="hint" id="foot"></p>`;
  const optsHost = Object.assign(document.createElement('div'), { id: 'opts', className: 'row' }); document.querySelector('header.top').insertBefore(optsHost, document.querySelector('header.top .controls'));
  const optsEl = optsHost, table = main.querySelector('#stmt'), hint = main.querySelector('#hint'), foot = main.querySelector('#foot');
  const sub = (t) => { document.getElementById('sub').textContent = t; };
  const pick = (iso) => (periods.includes(iso) ? iso : [...periods].reverse().find((p) => p <= iso) || latest);
  const fyEndOnOrBefore = (iso) => { const [y, m] = ym(iso); return monthEnd(m >= fyM ? y : y - 1, fyM); };

  // the dates to show: [{ asOf, label }]
  const specs = () => {
    const E = pick(st.ending || latest);
    const end = st.ptype === 'lfy' ? fyEndOnOrBefore(E) : E;
    const step = st.ptype === 'quarter' ? 3 : st.ptype === 'month' ? 1 : 12;
    const count = st.cols !== 'periods' ? 0 : st.ncomp;
    return Array.from({ length: count + 1 }, (_, i) => { const d = addM(end, -step * i); return { asOf: d, label: shortMonth(d), sub: '' }; });
  };
  const keep = (e) => st.cols === 'elim' || st.ents === 'all' || (st.ents === 'custom' ? st.custom.has(e.id) : st.ents === 'full' ? e.ownership === 1 : e.ownership < 1);
  const seg = (items, cur, attr) => `<div class="seg" role="group">${items.map(([k, l]) => `<button data-${attr}="${k}" aria-pressed="${String(cur) === String(k)}">${l}</button>`).join('')}</div>`;
  const sel = (id, label, items, cur, extra = '') => `<label class="hint" style="display:grid;gap:2px">${label}<select id="${id}" ${extra}>${items.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const txa = (o) => ` data-tx="${esc(JSON.stringify(o))}"`;
  const acctNames = (bd, key, row, parent) => {
    const rows = bd?.[key] || [];
    if (parent) return [row];
    if (row) { const r = rows.find((x) => x.label === row); return r?.children ? r.children.map((k) => k.label) : [row]; }
    return rows.flatMap((r) => (r.children ? r.children.map((k) => k.label) : [r.label]));
  };
  const twisty = (key, label) => `<button class="twisty" data-k="${esc(key)}" aria-expanded="${openLines.has(key)}" aria-label="Show what ${esc(label)} is made of">${openLines.has(key) ? '▾' : '▸'}</button>`;
  const gap = '<span class="twisty-gap"></span>';

  function controls() {
    const ending = pick(st.ending || latest);
    const monthOptions = periods.slice().reverse().map((m) => [m, shortMonth(m)]);
    optsEl.innerHTML = [
      sel('o-type', 'Reporting period', PTYPES, st.ptype),
      sel('o-end', st.ptype === 'lfy' ? 'As at' : 'Ending', monthOptions, ending),
      entPickHtml(st, st.cols === 'elim'),
      sel('o-comp', 'Comparison periods', Array.from({ length: 12 }, (_, i) => [i, i === 0 ? 'None' : i]), st.cols !== 'periods' ? 0 : st.ncomp, st.cols !== 'periods' ? 'disabled' : ''),
      `<label class="hint" style="display:grid;gap:2px">Columns${seg([['periods', 'Dates'], ['companies', 'Companies'], ['elim', 'Eliminations']], st.cols, 'c')}</label>`,
    ].join('');
    const $ = (id) => optsEl.querySelector(id);
    $('#o-type').onchange = (e) => { st.ptype = e.target.value; go(); };
    $('#o-end').onchange = (e) => { st.ending = e.target.value; go(); };
    const pk = mountEntPick(optsEl, st, keep, () => draw()); pk.setList(allList);
    $('#o-comp').onchange = (e) => { st.ncomp = Number(e.target.value); go(); };
    optsEl.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { st.cols = b.dataset.c; go(); }; });
  }
  let allList = [];
  function entityList(all) { allList = all; optsEl.querySelector('#o-ents')?.setList?.(all); }

  let cols = [], data = [], subData = [];
  async function go() {
    saveView();
    controls();
    const next = specs();
    const r = await api(`/api/bs-report?dates=${next.map((c) => c.asOf).join(',')}`);
    const got = next.map((c) => r.columns.find((x) => x.asOf === c.asOf) || null);
    // with some companies chosen, the same companies are consolidated on their own so the column shows the result of the eliminations between them
    let subs = next.map(() => null);
    if (st.ents !== 'all' && st.cols !== 'elim') {
      const ids = (got.find(Boolean)?.entities || []).filter((e) => e.included && e.hasData && keep(e)).map((e) => e.id);
      if (ids.length) { const r2 = await api(`/api/bs-report?dates=${next.map((c) => c.asOf).join(',')}&only=${encodeURIComponent(ids.join(','))}`); subs = next.map((c) => r2.columns.find((x) => x.asOf === c.asOf) || null); }
    }
    subData = subs;
    cols = next; data = got; // set together, so a click while loading never sees half of each
    draw();
  }

  function draw() {
    saveView();
    const first = data.find(Boolean);
    if (!first) { table.innerHTML = ''; hint.textContent = ''; foot.textContent = `No data is synced for ${cols[0] ? shortMonth(cols[0].asOf) : 'this date'}. Run a sync on Connect and sync.`; return; }
    const split = st.cols === 'companies';
    const elimView = st.cols === 'elim';
    const filtered = st.ents !== 'all' && !elimView;
    const r0 = data[0] || first;
    const allEnts = first.entities.filter((e) => e.included && e.hasData);
    entityList(allEnts);
    const live = (r) => (r ? r.entities.filter((e) => e.included && e.hasData && keep(e)) : []);
    const shownIds = (r) => live(r).map((e) => e.id);
    const lines = first.lines.filter((ln) => !(filtered && NCI.includes(ln.key)) && !(split && ln.diff));

    let heads;
    if (elimView) {
      heads = [{ id: 'aggregate', label: 'Entities added together', col: 0 }, { id: 'eliminations', label: 'Eliminations', col: 0 }, { id: 'consolidated', label: 'Consolidated', cls: 'cons-col', col: 0 }];
    } else if (split) {
      const shown = live(r0).slice().sort((a, b) => ((b.ownership === 1) - (a.ownership === 1)) || ((r0.rev[b.id] || 0) - (r0.rev[a.id] || 0)) || a.label.localeCompare(b.label));
      heads = [...(shown.length === 1 ? [] : [{ id: filtered ? 'subcons' : 'consolidated', label: 'Consolidated', cls: 'cons-col', col: 0 }]), ...shown.map((e) => ({ id: e.id, label: e.short + (e.ownership < 1 ? `<br><span class="hint">${Math.round(e.ownership * 100)}%</span>` : ''), raw: true, title: e.label, col: 0, ent: e }))];
    } else {
      heads = cols.map((c, i) => ({ id: filtered ? 'subcons' : 'consolidated', label: c.label, sub: c.sub, cls: i === 0 ? 'cons-col' : '', col: i }));
    }
    const nilIds = split ? heads.filter((h) => h.ent).map((h) => h.id) : null;
    const lineVal = (ln, h) => { const r = data[h.col]; if (!r) return null; const l = r.lines.find((x) => x.key === ln.key); if (!l) return 0; if (h.id === 'consolidated' || h.id === 'aggregate' || h.id === 'eliminations') return l.values[h.id]; if (h.id === 'subcons') return subData[h.col]?.lines.find((x) => x.key === ln.key)?.values.consolidated ?? (subData[h.col] ? 0 : shownIds(r).reduce((t, id) => t + (l.values[id] || 0), 0)); if (h.id === 'shown') return shownIds(r).reduce((t, id) => t + (l.values[id] || 0), 0); return l.values[h.id] || 0; };
    const rowVal = (rr, key, h) => { const r = data[h.col]; if (!r) return null; if (!rr) return 0; if (h.id === 'aggregate') return rr.values.aggregate; if (h.id === 'eliminations') return ['IC_REC', 'IC_PAY', 'INVEST'].includes(key) ? -rr.values.aggregate : null; if (h.id === 'consolidated') return r.elimKeys.includes(key) ? null : rr.values.aggregate; if (h.id === 'subcons') return (subData[h.col] || r).elimKeys.includes(key) ? null : shownIds(r).reduce((t, id) => t + (rr.values[id] || 0), 0); if (h.id === 'shown') return shownIds(r).reduce((t, id) => t + (rr.values[id] || 0), 0); return rr.values[h.id] || 0; };
    const cell = (v, h, tx) => `<td class="${h.cls || ''}"${tx ? txa({ ...tx, h: heads.indexOf(h) }) : ''}>${v === null ? (data[h.col] ? '' : '–') : money(v)}</td>`;
    // a figure with its own arrow: opens what it is made of in this column alone
    const cellA = (v, h, tx, ak) => {
      if (v === null || Math.abs(v) < 0.5) ak = '';
      const open = ak && openCols.has(ak);
      const arrow = ak ? `<button class="twisty colarrow" data-ak="${esc(ak)}" aria-expanded="${!!open}" aria-label="Show what this figure is made of in ${esc(h.title || h.label)}">${open ? '▾' : '▸'}</button>` : '';
      return `<td class="${h.cls || ''}"${tx ? txa({ ...tx, h: heads.indexOf(h) }) : ''}>${arrow}${v === null ? (data[h.col] ? '' : '–') : money(v)}</td>`;
    };
    const isNil = (vals) => vals.every((v) => v === null || Math.abs(v) < 0.5);

    const rowsFor = (key) => {
      const names = new Map();
      data.forEach((r) => (r?.breakdown?.[key] || []).forEach((x) => names.set(x.label, (names.get(x.label) || 0) + Math.abs(x.values.aggregate))));
      return [...names.keys()].sort((a, b) => names.get(b) - names.get(a));
    };
    const findRow = (r, key, label, parent) => { const top = (r?.breakdown?.[key] || []).find((x) => x.label === (parent || label)); return parent ? (top?.children || []).find((x) => x.label === label) : top; };

    const anyOpen = openLines.size > 0 || openCols.size > 0;
    const head = `<tr><th class="text">${anyOpen ? '<button class="quiet" id="collapseall" title="Close every opened line">Collapse all</button>' : '&nbsp;'}</th>` + heads.map((h) => `<th class="${h.cls || ''}" title="${esc(h.title || h.label)}">${h.raw ? h.label : esc(h.label)}${h.sub && !split ? `<br><span class="hint">${esc(h.sub)}</span>` : ''}</th>`).join('') + '</tr>';
    const body = lines.map((ln) => {
      if (ln.parent && !openLines.has(ln.parent)) return '';
      const vals = heads.map((h) => lineVal(ln, h));
      if ((filtered || split) && isNil(vals)) return ''; // nothing to show for the companies chosen
      if (ln.diff && !data.some((r) => r && Math.abs(r.lines.find((x) => x.key === ln.key)?.values.consolidated || 0) > 0.5)) return '';
      const rows = ln.kids ? [] : rowsFor(ln.key);
      const cl = [ln.strong ? 'strong' : ln.total ? 'total' : '', ln.diff ? 'diff' : ''].join(' ');
      let h = `<tr class="${cl}"><td class="${ln.indent || ln.parent ? 'indent' : ''}">${ln.kids || (rows.length && !split) ? twisty(ln.key, ln.label) : gap}${esc(ln.label)}</td>${heads.map((hd, i) => (split && rows.length ? cellA(vals[i], hd, { key: ln.key }, `${ln.key}@${hd.id}`) : cell(vals[i], hd, rows.length ? { key: ln.key } : null))).join('')}</tr>`;
      const openHeads = split ? heads.filter((hd) => openCols.has(`${ln.key}@${hd.id}`)) : [];
      if (split && openHeads.length && rows.length) {
        const rowOf = (label, parent, cls2, withArrow) => {
          const rv = heads.map((hd) => (openHeads.includes(hd) ? rowVal(findRow(data[hd.col], ln.key, label, parent), ln.key, hd) : null));
          if (isNil(rv)) return '';
          return `<tr class="acct ${cls2}"><td class="${parent ? 'indent3' : 'indent2'}">${esc(label)}</td>${heads.map((hd, i) => {
            if (!openHeads.includes(hd)) return '<td></td>';
            const kids = withArrow ? (findRow(data[hd.col], ln.key, label)?.children || []) : [];
            return cellA(rv[i], hd, { key: ln.key, row: label, parent: parent || undefined }, kids.length ? `${ln.key}|${label}@${hd.id}` : '');
          }).join('')}</tr>`;
        };
        for (const label of rows) {
          h += rowOf(label, null, '', true);
          const kids = new Set(); data.forEach((r) => (findRow(r, ln.key, label)?.children || []).forEach((k) => kids.add(k.label)));
          const kidHeads = openHeads.filter((hd) => openCols.has(`${ln.key}|${label}@${hd.id}`));
          if (kids.size && kidHeads.length) for (const k of kids) {
            const rv = heads.map((hd) => (kidHeads.includes(hd) ? rowVal(findRow(data[hd.col], ln.key, k, label), ln.key, hd) : null));
            if (isNil(rv)) continue;
            h += `<tr class="acct acct2"><td class="indent3">${esc(k)}</td>${heads.map((hd, i) => (kidHeads.includes(hd) ? cell(rv[i], hd, { key: ln.key, row: k, parent: label }) : '<td></td>')).join('')}</tr>`;
          }
        }
      } else if (!split && openLines.has(ln.key) && rows.length) {
        const sub1 = (label, parent, twist, cls2) => {
          const rv = heads.map((hd) => rowVal(findRow(data[hd.col], ln.key, label, parent), ln.key, hd));
          if (filtered && isNil(rv)) return '';
          const ck = `${ln.key}|${label}`;
          return `<tr class="acct ${cls2}"><td class="${parent ? 'indent3' : 'indent2'}">${twist ? twisty(ck, label) : ''}${esc(label)}</td>${heads.map((hd, i) => cell(rv[i], hd, { key: ln.key, row: label, parent: parent || undefined })).join('')}</tr>`;
        };
        for (const label of rows) {
          const kids = new Set(); data.forEach((r) => (findRow(r, ln.key, label)?.children || []).forEach((k) => kids.add(k.label)));
          h += sub1(label, null, kids.size > 0, '');
          if (kids.size && openLines.has(`${ln.key}|${label}`)) for (const k of kids) h += sub1(k, label, false, 'acct2');
        }
      }
      return h;
    }).join('');
    table.innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
    table.querySelectorAll('.twisty:not(.colarrow)').forEach((b) => { b.onclick = () => { openLines.has(b.dataset.k) ? openLines.delete(b.dataset.k) : openLines.add(b.dataset.k); draw(); }; });
    table.querySelector('#collapseall')?.addEventListener('click', () => { openLines.clear(); openCols.clear(); draw(); });
    table.querySelectorAll('.colarrow').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); const k = b.dataset.ak; openCols.has(k) ? openCols.delete(k) : openCols.add(k); draw(); }; });
    table.querySelectorAll('td[data-tx]').forEach((td) => {
      td.classList.add('txd'); td.title = 'Show the transactions behind this figure';
      td.onclick = () => {
        const o = JSON.parse(td.dataset.tx), hd = heads[o.h], r = data[hd.col]; if (!r) return;
        const accounts = acctNames(r.breakdown, o.key, o.row, o.parent); if (!accounts.length) return;
        const ln = lines.find((l) => l.key === o.key) || {};
        const who = hd.ent ? hd.ent.label : filtered ? 'chosen companies' : 'the group';
        openDrill({ box: main.querySelector('#txpanel'), title: `${ln.label || o.key}${o.row ? ': ' + (o.parent ? o.parent + ' / ' : '') + o.row : ''} (${who}, ${cols[hd.col].label})`, companies: hd.ent ? [hd.ent.id] : filtered ? shownIds(r) : [], accounts, asOf: cols[hd.col].asOf, months: 3, choices: true, note: 'A balance is built up over time, so these are the recent movements on the account.' });
      };
    });
    const rc = main.querySelector('#recon') || main.querySelector('#txpanel').insertAdjacentElement('beforebegin', Object.assign(document.createElement('div'), { id: 'recon' }));
    rc.innerHTML = elimView && data[0] ? reconHtml('bs', data[0]) : '';
    sub(`As at ${longDate(cols[0].asOf)}${elimView ? ', with eliminations' : split ? ', a column for each company' : st.ncomp ? `, compared with ${st.ncomp} earlier date${st.ncomp === 1 ? '' : 's'}` : ''}.`);
    hint.textContent = '';
    const missing = data.map((r, i) => (r ? '' : cols[i].label)).filter(Boolean);
    foot.textContent = missing.length ? `Nothing is synced for ${missing.join(', ')}: set SYNC_MONTHS higher in your .env file and run a sync to bring earlier dates in.` : (first.warnings?.length ? `${first.warnings.length} data ${first.warnings.length === 1 ? 'check needs' : 'checks need'} attention. See the overview.` : '');
    if (!main.querySelector('#bld-rules')) main.querySelector('#rules').innerHTML = `<details class="section" style="margin-top:14px"><summary>Group fixed assets into buildings</summary>
      <p class="hint">Fixed assets are grouped into buildings by account name. To put accounts under one building, add a rule per line: <code>text in the account name = Building name</code>, for example <code>deerswood = 100 Deerswood</code> puts every account containing "deerswood" under 100 Deerswood. The first matching rule wins. Motor vehicles, plant and equipment always sit underneath the buildings.</p>
      <textarea id="bld-rules" rows="5" style="width:100%;max-width:560px" spellcheck="false">${esc(first.buildingRules || '')}</textarea>
      <div class="row"><button id="bld-save">Save and refresh</button><span class="hint" id="bld-msg"></span></div></details>`;
    if (!main.querySelector('#bld-save').onclick) main.querySelector('#bld-save').onclick = async () => { try { await api('/api/settings', { buildings: main.querySelector('#bld-rules').value }); location.reload(); } catch (e) { main.querySelector('#bld-msg').textContent = e.message; } };
  }
  await go();
}, { noPeriod: true, noUnits: true });
