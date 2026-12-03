import { boot, api, money, emptyState, esc, longDate, monthLabel } from '../app.js';

let view = 'balances';

boot('matrix', 'Elimination matrix', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  // a month picker in the page heading; the choice is remembered
  let saved = ''; try { saved = localStorage.getItem('gc.view.matrix.month') || ''; } catch { /* nothing saved */ }
  const month = status.periods.includes(saved) ? saved : period;
  const pick = Object.assign(document.createElement('div'), { id: 'opts', className: 'row' });
  pick.innerHTML = `<label class="hint" style="display:grid;gap:2px">Month end<select id="mx-month">${status.periods.slice().reverse().map((m) => `<option value="${m}" ${m === month ? 'selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select></label>`;
  document.querySelector('header.top').insertBefore(pick, document.querySelector('header.top .controls'));
  pick.querySelector('select').onchange = (e) => { try { localStorage.setItem('gc.view.matrix.month', e.target.value); } catch { /* storage unavailable */ } location.reload(); };
  const d = await api('/api/consolidated?asOf=' + month);
  const mx = d.matrix;
  if (!mx) {
    main.innerHTML = '<div class="banner err" style="margin:0">This page needs the latest dashboard program. Close the black window and start the dashboard again.</div>';
    return;
  }
  document.getElementById('sub').textContent = `Every company against every other company, ${longDate(d.asOf)}.`;
  const ids = mx.entities.map((e) => e.id);
  const name = Object.fromEntries(mx.entities.map((e) => [e.id, e]));
  const tol = mx.tolerance;
  const plain = (n) => money(n, { plain: true });

  const draw = () => {
    const v = mx.views[view];
    const noun = view === 'balances' ? ['is owed', 'owes'] : ['earned from', 'paid to'];
    const head = `<tr><th class="text">Company</th>${ids.map((id) => `<th title="${esc(name[id].label)}">${esc(name[id].short)}</th>`).join('')}
      <th>Not assigned</th><th class="cons-col">Total position</th><th class="cons-col">Left after matching pairs</th></tr>`;
    const rows = ids.map((a) => {
      const cells = ids.map((b) => {
        if (a === b) return '<td class="diag"></td>';
        const val = v.cells[a][b] || 0;
        const mirror = v.cells[b][a] || 0;
        const bad = Math.abs(val + mirror) > tol;
        return `<td class="${bad ? 'pairwarn' : ''}" title="${esc(name[a].short)} vs ${esc(name[b].short)}: ${plain(val)} here, ${plain(mirror)} the other way">${money(val)}</td>`;
      }).join('');
      const left = v.left[a];
      return `<tr><td title="${esc(name[a].label)}">${esc(name[a].short)}</td>${cells}
        <td>${money(v.unassigned[a])}</td><td class="cons-col">${money(v.position[a])}</td>
        <td class="cons-col">${Math.abs(left) <= tol ? '<span class="pill ok">0 ✓</span>' : `<span class="pill warn">${plain(left)}</span>`}</td></tr>`;
    }).join('');
    const foot = `<tr><td>Total</td>${ids.map((b) => `<td>${money(v.columnTotals[b])}</td>`).join('')}<td>${money(v.unassignedTotal)}</td>
      <td class="cons-col">${Math.abs(v.grandTotal) <= tol ? '<span class="pill ok">0 ✓</span>' : plain(v.grandTotal)}</td><td class="cons-col"></td></tr>`;
    document.getElementById('mx').innerHTML = `<thead>${head}</thead><tbody>${rows}</tbody><tfoot>${foot}</tfoot>`;

    const bad = v.pairs.filter((p) => !p.ok);
    const good = v.pairs.filter((p) => p.ok);
    const pairRow = (p) => `<tr><td>${esc(name[p.a].short)}</td><td>${esc(name[p.b].short)}</td><td>${money(p.aAmount)}</td><td>${money(p.bAmount)}</td>
      <td>${Math.abs(p.difference) <= tol ? '<span class="pill ok">0 ✓</span>' : `<span class="pill bad">${plain(p.difference)}</span>`}</td></tr>`;
    const pairHead = `<thead><tr><th class="text">Company</th><th class="text">With</th><th>Company’s books</th><th>Other company’s books</th><th>Net effect</th></tr></thead>`;
    document.getElementById('pairs').innerHTML = `
      <p class="help">${good.length} ${good.length === 1 ? 'pair matches' : 'pairs match'} and cancel to zero. ${bad.length ? `<b>${bad.length} ${bad.length === 1 ? 'pair does' : 'pairs do'} not.</b>` : 'Nothing is left over.'}</p>
      ${bad.length ? `<div class="tablewrap" style="max-height:none;margin-bottom:12px"><table>${pairHead}<tbody>${bad.map(pairRow).join('')}</tbody></table></div>` : ''}
      ${good.length ? `<details><summary class="hint" style="cursor:pointer">Show the ${good.length} matched ${good.length === 1 ? 'pair' : 'pairs'}</summary>
        <div class="tablewrap" style="max-height:50vh;margin-top:8px"><table>${pairHead}<tbody>${good.map(pairRow).join('')}</tbody></table></div></details>` : ''}`;

    const free = mx.accounts.filter((a) => a.view === view && !a.counterpartyId);
    document.getElementById('free').innerHTML = free.length ? `
      <h2>Accounts without a counterparty</h2>
      <p class="help">These could not be tied to another company, so they sit in the “Not assigned” column and cannot be matched. Choose the company on the <a href="/mapping.html">Account mapping</a> page (filter by “Intercompany, no counterparty yet”).</p>
      <div class="tablewrap" style="max-height:40vh"><table><thead><tr><th class="text">Company</th><th class="text">Account</th><th class="text">Treated as</th><th>Balance</th></tr></thead><tbody>
      ${free.map((a) => `<tr><td>${esc(a.short)}</td><td class="text">${a.code ? `<span class="muted">${esc(a.code)}</span> ` : ''}${esc(a.name)}</td><td class="text muted">${esc(a.groupLabel)}</td><td>${money(a.amount)}</td></tr>`).join('')}
      </tbody></table></div>` : '';
  };

  main.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <div class="seg" role="group" aria-label="What to match">
        <button data-v="balances" aria-pressed="true">Balances (loans)</button>
        <button data-v="income" aria-pressed="false">Income (charges and fees)</button>
      </div>
    </div>
    <p class="help" id="how"></p>
    <div class="tablewrap stmtwrap" style="max-height:calc(100vh - 330px)"><table id="mx" class="sticky1 ent mx"></table></div>
    <section class="section"><h2>Pair by pair</h2><div id="pairs"></div></section>
    <section class="section" id="free"></section>`;

  const how = () => {
    document.getElementById('how').innerHTML = view === 'balances'
      ? 'Read across: the row company’s loan balance with the column company. <b>Positive</b> means the row company is owed money, <b>negative</b> means it owes. A matched pair mirrors, so the cell and its opposite cell add up to nothing. <b>Left after matching pairs</b> is that sum for each company, and should be 0.'
      : 'Read across: the row company’s income with the column company. <b>Positive</b> means it earned (charged) that amount, <b>negative</b> means it paid. A matched pair mirrors, so the cell and its opposite cell add up to nothing. <b>Left after matching pairs</b> should be 0.';
  };
  main.querySelectorAll('.seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.v === view));
    b.onclick = () => { view = b.dataset.v; main.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === view))); how(); draw(); };
  });
  how(); draw();
});
