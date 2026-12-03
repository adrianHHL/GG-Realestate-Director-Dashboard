import { boot, api, money, esc, longDate, ukDate, emptyState, pct, monthLabel } from '../app.js';

const KEY = 'gc.view.mortgages';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

boot('mortgages', 'Mortgages', async (main, { status }) => {
  const st = { months: 12, ...load() };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* optional */ } };
  const gbp = (v) => money(v, { symbol: true, plain: true }) === '–' ? '–' : money(v, { symbol: true, plain: true });
  const periods = status.periods || [];
  if (!st.asOf || !periods.includes(st.asOf)) st.asOf = periods[periods.length - 1] || '';

  main.innerHTML = `
    <div class="sumbar">
      <label>Property workbook (.xlsx)<br><input type="file" id="file" accept=".xlsx"></label>
      <button class="quiet" id="import">Import</button>
      <label>Balances at<br><select id="asof">${[...periods].reverse().map((p) => `<option value="${p}">${longDate(p)}</option>`).join('')}</select></label>
      <label>Interest over<br><select id="months"><option value="3">3 months</option><option value="6">6 months</option><option value="12">12 months</option></select></label>
      <span class="hint" id="msg"></span>
    </div>
    <div id="body"></div>`;
  const $ = (id) => main.querySelector('#' + id);
  $('asof').value = st.asOf; $('months').value = String(st.months);
  const say = (t, bad) => { $('msg').textContent = t; $('msg').style.color = bad ? 'var(--neg)' : ''; };
  $('asof').onchange = () => { st.asOf = $('asof').value; save(); go(); };
  $('months').onchange = () => { st.months = Number($('months').value); save(); go(); };
  $('import').onclick = async () => {
    const f = $('file').files[0];
    if (!f) return say('Choose the Excel file first.', true);
    say('Reading the workbook…');
    try {
      const res = await fetch('/api/portfolio/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': f.name }, body: await f.arrayBuffer() });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'The import failed.');
      say(`Imported ${j.count} properties.`);
      go();
    } catch (e) { say(e.message, true); }
  };

  // small differences are rounding and timing, so they count as agreeing (green); only material ones are flagged
  // material means more than the higher of 0.5% of the workbook figure and £1,000
  const okBal = (dff, base) => Math.abs(dff) <= Math.max(1000, 0.005 * Math.abs(base || 0));
  const diffPill = (dff, base) => okBal(dff, base) ? `<span class="pill ok" title="${dff > 0 ? 'books higher' : 'books lower'} than the workbook">ties${Math.abs(dff) >= 1 ? `, out by ${gbp(Math.abs(dff))}` : ''}</span>` : `<span class="pill bad" title="books ${dff > 0 ? 'higher' : 'lower'} than the workbook">out by ${gbp(Math.abs(dff))}</span>`;
  const okInt = (dff, sheet) => okBal(dff, sheet);
  const intPill = (dff, sheet) => {
    if (!sheet && !dff) return '';
    if (okInt(dff, sheet)) return `<span class="pill ok" title="${dff > 0 ? 'books higher' : 'books lower'} than the workbook">ties${Math.abs(dff) >= 1 ? `, out by ${gbp(Math.abs(dff))}` : ''}</span>`;
    return `<span class="pill ${Math.abs(dff) / (sheet || 1) <= 0.1 ? 'warn' : 'bad'}" title="books ${dff > 0 ? 'higher' : 'lower'} than the workbook">out by ${gbp(Math.abs(dff))}</span>`;
  };
  const rateTxt = (loans) => loans.filter((l) => l.rate).map((l) => `${(l.rate * 100).toFixed(2)}%`).join(' / ') || '–';

  async function go() {
    const box = $('body');
    box.innerHTML = '<p class="hint">Working it out…</p>';
    let d;
    try { d = await api(`/api/portfolio?asOf=${st.asOf}&months=${st.months}`); } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
    if (!d.imported) { box.innerHTML = '<div class="sumtile"><h2>Import the property workbook</h2><p class="story">Choose the Excel file the director made (the one with the Data sheet listing each property, its lender, balance, rate and value) and press Import. The page then lines each property up with the mortgage accounts in the books, compares the interest, and picks up the market values. Importing again later replaces the figures but keeps any matching you have corrected.</p></div>'; return; }
    if (d.empty) { box.innerHTML = '<p class="hint">There is no accounting data synced yet.</p>'; return; }
    const t = d.totals;
    const fig = (label, val, sub) => `<div class="sumrow"><span>${label}</span><b>${val}</b>${sub ? `<small class="hint"> ${sub}</small>` : ''}</div>`;
    const tiles = `<div class="sumgrid">
      <section class="sumtile"><h2>Mortgage balances</h2>${fig('Per the workbook', gbp(t.sheetBalance))}${fig('Per the books', gbp(t.bookBalance), 'at ' + longDate(d.asOf))}${fig('Difference', diffPill(t.balanceDiff, t.sheetBalance))}</section>
      <section class="sumtile"><h2>Interest, ${d.months} months</h2>${fig('Expected from the workbook', gbp(t.sheetInterest), 'each loan\'s balance × rate for the months it ran; capital repayments excluded')}${fig('Per the books', gbp(t.bookInterest), 'Interest and finance costs, less professional fees and charges')}${fig('Difference', intPill(t.interestDiff, t.sheetInterest))}</section>
      <section class="sumtile"><h2>Market value</h2>${fig('Group share of the properties', gbp(t.mvShare), 'companies in the dashboard, at your % share')}${d.outsideGroup.properties.length ? fig('Not in the dashboard', gbp(d.outsideGroup.mvShare), esc(d.outsideGroup.properties.join(', '))) : ''}
        <div class="sumval"><button class="quiet" id="usemv">Use ${gbp(t.mvShare)} in the Directors' summary</button><span class="hint" id="mvmsg">${d.marketValue ? 'Currently ' + gbp(d.marketValue) + (d.marketValueDate ? ' (' + ukDate(d.marketValueDate) + ')' : '') : ''}</span></div></section>
    </div><p class="hint" style="margin:8px 0">Workbook: ${esc(d.fileName || 'imported file')}, imported ${ukDate(d.importedAt.slice(0, 10))}. Balances in the workbook are the full loan; part owned companies are shown at 100% here, and the market value at your share.</p>`;

    const rc = d.reconcile;
    const recHtml = !rc ? '' : Math.abs(rc.page - rc.bs) < 1
      ? `<p class="hint" style="margin:8px 0">The mortgage total in the books (${gbp(rc.page)}) agrees with the Mortgages line on the balance sheet.</p>`
      : `<section class="sumtile" style="margin:12px 0"><h2>Mortgages here against the balance sheet</h2>
        <div class="sumrow"><span>Books total on this page (each company at 100%)</span><b class="num">${gbp(rc.page)}</b></div>
        ${Math.abs(rc.ignored) >= 1 ? `<div class="sumrow"><span>Add accounts you ignored here (they are in the balance sheet line)</span><b class="num">${gbp(rc.ignored)}</b></div>` : ''}
        ${Math.abs(rc.outsideGroup) >= 1 ? `<div class="sumrow"><span>Less accounts here that are not in the Mortgages group on the balance sheet</span><b class="num">${gbp(-rc.outsideGroup)}</b></div>` : ''}
        ${Math.abs(rc.share) >= 1 ? `<div class="sumrow"><span>Part owned companies counted at the group's share on the balance sheet</span><b class="num">${gbp(rc.share)}</b></div>` : ''}
        <div class="sumrow"><span><b>Mortgages line on the balance sheet</b></span><b class="num">${gbp(rc.bs)}</b></div>
        <div class="tablewrap mwrap" style="margin-top:8px"><table class="mtab" style="min-width:0"><thead><tr><th class="txt">Company</th><th class="num">Here</th><th class="num">Balance sheet</th><th class="num">Difference</th><th class="txt">Why</th></tr></thead><tbody>
        ${rc.rows.map((r) => `<tr><td class="txt"><b>${esc(r.label)}</b></td><td class="num">${gbp(r.page)}</td><td class="num">${gbp(r.bs)}</td><td class="num">${gbp(r.diff)}</td><td class="txt">${[
          r.ownership < 1 ? `owned ${Math.round(r.ownership * 1000) / 10}%: the balance sheet counts only the group's share of its mortgages (${gbp(r.share)})` : '',
          Math.abs(r.ignored) >= 1 ? `ignored here: ${esc(r.ignoredNames.join('; '))}` : '',
          Math.abs(r.other) >= 1 ? `not in the Mortgages group on the balance sheet: ${esc(r.otherNames.join('; '))}` : '',
        ].filter(Boolean).join('. ')}</td></tr>`).join('')}</tbody></table></div></section>`;
    const unm = d.unmappedOwners.length ? `<section class="sumtile" style="margin:12px 0"><h2>Owners not matched to a company</h2>
      <p class="story">These owners in the workbook have no company in the dashboard with the same name, so their properties are left out of the comparison. Choose the company if one applies.</p>
      ${d.unmappedOwners.map((o) => `<div class="sumrow"><span><b>${esc(o.owner)}</b> <small class="hint">${esc(o.properties.join(', '))}</small></span>
        <select data-owner="${esc(o.owner)}"><option value="">Not in the dashboard</option>${d.entityChoices.map((e) => `<option value="${esc(e.id)}">${esc(e.label)}</option>`).join('')}</select></div>`).join('')}</section>` : '';

    const ents = d.entities.map((e) => {
      const ctl = (key, cur, label = 'change') => `<details class="assign"><summary>${label}</summary><div class="assignbox">${e.properties.map((p) => `<label><input type="checkbox" value="${esc(p.nickname)}"${cur.includes(p.nickname) ? ' checked' : ''}> ${esc(p.nickname)}</label>`).join('')}<button class="quiet" data-save="${esc(key)}">Save</button> <button class="quiet" data-ignore="${esc(key)}">Ignore this account</button> <button class="quiet" data-reset="${esc(key)}">Reset to automatic</button></div></details>`;
      const nm = (a) => esc((a.code ? a.code + ' ' : '') + a.name);
      const rows = e.properties.map((p) => {
        const noBook = !p.hasBook && p.sheetBalance;
        const ties = !p.shared && !p.leased && !noBook && p.sheetBalance && okBal(p.balanceDiff, p.sheetBalance);
        const status = p.shared ? '<span class="pill">shared account</span>' : p.leased ? '<span class="pill">leased</span>' : noBook ? '<span class="pill bad">no mortgage in books</span>' : (!p.sheetBalance && p.hasBook) ? '<span class="pill bad">not in workbook</span>' : diffPill(p.balanceDiff, p.sheetBalance);
        // the account names are only worth showing, with a way to change the match, when the balance does not agree
        const names = !ties && p.bookNominals.length ? '<br>' + p.bookNominals.map((a) => `<small class="hint" title="${esc(a.name)}">${nm(a)}</small> ${ctl(`${e.id}|${a.id}`, [p.nickname])}`).join('<br>') : '';
        return `<tr>
          <td class="txt" title="${esc(p.address)}">${esc(p.nickname)}${p.pct < 1 ? ` <small class="hint">${Math.round(p.pct * 100)}%</small>` : ''}</td>
          <td class="txt">${p.loans.map((l) => `${esc(l.lender)}${l.repayment ? ' <small class="hint" style="white-space:nowrap">' + esc(l.repayment.replace('Interest Only', 'IO').replace('Repayment', 'Repay')) + '</small>' : ''}`).join('<br>') || '–'}</td>
          <td class="num">${rateTxt(p.loans)}</td>
          <td class="num">${gbp(p.sheetBalance)}${p.overridden ? `<br><small class="hint">your figure; workbook ${gbp(p.workbookBalance)}</small>` : ''}${p.leased || (ties && !p.overridden) ? '' : `<details class="assign"><summary>${p.overridden ? 'edit' : 'override'}</summary><div class="assignbox"><input type="number" step="0.01" min="0" value="${p.overridden ? p.sheetBalance : ''}" placeholder="Balance" data-bal="${esc(p.nickname)}"><button class="quiet" data-balsave="${esc(p.nickname)}">Save</button>${p.overridden ? `<button class="quiet" data-balreset="${esc(p.nickname)}">Back to the workbook</button>` : ''}</div></details>`}</td>
          <td class="num">${gbp(p.bookBalance)}${names ? `<div class="txt">${names}</div>` : ''}</td>
          <td class="txt">${status}</td>
          <td class="num"${p.pct < 1 ? ` title="${Math.round(p.pct * 100)}% of ${gbp(p.mv)}"` : ''}>${gbp(p.mvShare)}</td>
          <td class="num">${p.ltv !== null && p.ltv !== undefined && p.sheetBalance ? pct(p.ltv) : '–'}</td>
          <td class="num">${gbp(p.sheetInterest)}${p.interestMethod === 'repayment' ? ' <small class="hint" title="repayment loan: interest excludes capital">R</small>' : ''}</td><td class="num"></td><td></td></tr>`;
      }).join('');
      const looseRows = e.looseMortgages.map((a) => `<tr class="looserow"><td colspan="3" class="txt" title="${esc(a.why || '')}"><small class="hint">Unmatched:</small> ${nm(a)}</td>
        <td class="num"></td><td class="num">${gbp(a.balance)}</td><td class="txt" colspan="6">${ctl(a.key, [], 'choose the property or properties')}</td></tr>`).join('');
      const sharedRows = e.sharedAccounts.map((g) => `<tr class="looserow"><td colspan="3" class="txt"><b>Shared account</b> <small class="hint">${g.nominals.map(nm).join('; ')}<br>holds the loans on ${g.nicks.map(esc).join(', ')}</small></td>
        <td class="num">${gbp(g.sheetBalance)}</td><td class="num">${gbp(g.bookBalance)}</td><td class="txt">${diffPill(g.diff, g.sheetBalance)}</td><td class="txt" colspan="5">${g.nominals.map((a) => ctl(a.key, g.nicks, 'change')).join('')} ${g.nominals.map((a) => `<button class="quiet" data-reset="${esc(a.key)}">Unshare</button>`).join('')}</td></tr>`).join('');
      const ignoredRows = e.nominals.filter((x) => x.assigned.includes('-')).map((a) => `<tr class="looserow"><td colspan="3" class="txt"><small class="hint">Ignored:</small> ${nm(a)}</td><td class="num"></td><td class="num">${gbp(a.balance)}</td><td class="txt" colspan="6"><button class="quiet" data-reset="${esc(a.key)}">Restore</button></td></tr>`).join('');
      const matchPanel = e.nominals.length ? `<details class="assign" style="margin-top:8px"><summary>Match accounts to properties</summary><div class="assignbox" style="max-height:none">${e.nominals.map((a) => `<div class="sumrow"><span>${nm(a)} <small class="hint">${gbp(a.balance)}</small></span><span>${a.assigned.includes('-') ? '<small class="hint">ignored</small> ' : a.assigned.length ? '<small class="hint">' + a.assigned.map(esc).join(', ') + (a.manual ? '' : ' (automatic)') + '</small> ' : '<small class="hint">no property</small> '}${ctl(a.key, a.assigned.filter((x) => x !== '-'), 'change')}${a.assigned.includes('-') ? `<button class="quiet" data-reset="${esc(a.key)}">Restore</button>` : ''}</span></div>`).join('')}</div></details>` : '';
      const tt = e.totals;
      const mlab = (i) => { let m = d.asOf; for (let k = 0; k < e.monthly.length - 1 - i; k++) { const dt = new Date(m + 'T00:00:00Z'); dt.setUTCDate(0); m = dt.toISOString().slice(0, 10); } return m; };
      const note = !e.hasData ? `<p class="hint">No balances for ${longDate(d.asOf)} for this company.</p>` : !e.hasInterest ? `<p class="hint">Interest could not be worked out because some months in the period are missing for this company.</p>` : '';
      return `<section class="sumtile" style="margin:12px 0"><h2>${esc(e.label)}${e.included ? '' : ' <small class="hint">(not included in the group)</small>'}</h2>
        <div class="tablewrap mwrap"><table class="mtab"><colgroup><col style="width:13%"><col style="width:13%"><col style="width:6%"><col style="width:9%"><col style="width:9%"><col style="width:11%"><col style="width:9%"><col style="width:5%"><col style="width:8%"><col style="width:8%"><col style="width:9%"></colgroup>
        <thead><tr><th class="txt">Property</th><th class="txt">Lender</th><th class="num">Rate</th><th class="num">Workbook</th><th class="num">Books</th><th class="txt">Ties?</th><th class="num">Market value</th><th class="num">LTV</th><th class="num">Interest: workbook</th><th class="num">Interest: books</th><th class="txt">Ties?</th></tr></thead>
        <tbody>${rows}${sharedRows}${looseRows}${ignoredRows}</tbody>
        <tfoot><tr><th colspan="3" class="txt">Total</th><th class="num">${gbp(tt.sheetBalance)}</th><th class="num">${gbp(tt.bookBalance)}</th><th class="txt">${diffPill(tt.balanceDiff, tt.sheetBalance)}</th><th class="num">${gbp(tt.mvShare)}</th><th></th><th class="num">${gbp(tt.sheetInterest)}</th><th class="num">${gbp(tt.bookInterest)}</th><th class="txt">${intPill(tt.interestDiff, tt.sheetInterest)}</th></tr></tfoot></table></div>${matchPanel}${note}</section>`;
    }).join('');
    box.innerHTML = tiles + recHtml + unm + ents + '<p class="hint">Loans are matched to mortgage accounts by the property name in the account name (for example "Mortgage - Lendco - 66 Langton Road" with Langton). Where an account is left unmatched, choose its property in the drop-down and it is remembered. Interest in the books comes from Interest and finance costs in the profit and loss and is compared by company. Where one account holds the loans on several properties, tick all of those properties in its choose/change control.</p>';
  }
  main.addEventListener('change', async (ev) => {
    const el = ev.target;
    if (el.dataset.owner !== undefined && el.value) { await api('/api/portfolio/map', { owner: el.dataset.owner, entity: el.value }); go(); }
  });
  main.addEventListener('click', async (ev) => {
    const el = ev.target;
    if (el.dataset.balsave !== undefined) {
      const v = el.closest('.assignbox').querySelector('input').value;
      await api('/api/portfolio/map', { balanceFor: el.dataset.balsave, balance: v }); go();
    } else if (el.dataset.balreset !== undefined) { await api('/api/portfolio/map', { balanceFor: el.dataset.balreset, balance: '' }); go();
    } else if (el.dataset.save !== undefined) {
      const props = [...el.closest('.assignbox').querySelectorAll('input:checked')].map((x) => x.value);
      await api('/api/portfolio/map', { nominal: el.dataset.save, properties: props }); go();
    } else if (el.dataset.reset !== undefined) { await api('/api/portfolio/map', { nominal: el.dataset.reset, properties: [] }); go();
    } else if (el.dataset.ignore !== undefined) { await api('/api/portfolio/map', { nominal: el.dataset.ignore, properties: ['-'] }); go(); }
  });
  main.addEventListener('click', async (ev) => {
    if (ev.target.id !== 'usemv') return;
    const d = await api(`/api/portfolio?asOf=${st.asOf}&months=${st.months}`);
    await api('/api/portfolio/use-values', { value: d.totals.mvShare, date: d.importedAt.slice(0, 10) });
    $('mvmsg').textContent = 'Saved. The Directors\' summary now uses this value.';
  });
  go();
}, { subtitle: 'The property workbook compared with the mortgages and interest in the books.', noUnits: true });
