import { boot, api, money, pct, days, compact, trendChart, sortableTable, emptyState, esc, longDate } from '../app.js';

boot('overview', 'Group overview', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  // every company is measured on the group's financial year, not its own: year to date runs from the first day of the group year, and last 12 months is always twelve
  const fyM = status.fyEndMonth || 3;
  const asM = Number(String(period).slice(5, 7));
  const ytdN = ((asM - (fyM % 12 + 1) + 12) % 12) + 1;
  const [d, tr, pl] = await Promise.all([api('/api/consolidated?asOf=' + period), api('/api/trend'), api(`/api/pl-report?cols=${period}:${ytdN},${period}:12`)]);
  const plLine = (c, key) => pl.columns.find((x) => x.months === c)?.lines.find((l) => l.key === key);
  const ytdFrom = new Date(Date.UTC(Number(String(period).slice(0, 4)), asM - ytdN, 1)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const live = d.entities.filter((e) => e.included && e.hasData);
  document.getElementById('sub').textContent =
    `Consolidated to ${longDate(d.asOf)}. ${live.length} of ${d.entities.length} organisations included. Profit and loss is year to date from ${ytdFrom}.`;

  const k = { ...d.kpis.consolidated };
  const yRev = plLine(ytdN, 'REV')?.values.consolidated, yGp = plLine(ytdN, 'GP')?.values.consolidated, yNp = plLine(ytdN, 'NP')?.values.consolidated, tNp = plLine(12, 'NP')?.values.consolidated, tRev = plLine(12, 'REV')?.values.consolidated;
  if (yRev !== undefined) { k.revenue = yRev; k.grossProfit = yGp; k.grossMargin = yRev ? yGp / yRev : null; k.netProfit = yNp; k.netMargin = yRev ? yNp / yRev : null; }
  const kpi = (l, v, n = '') => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;
  const unit = (await import('../app.js')).store.units === 'k' ? '£000' : '£';
  main.innerHTML = `
    <div class="kpis">
      ${kpi('Rental income', money(k.revenue, { symbol: true }), unit + ' year to date from ' + ytdFrom)}
      ${kpi('Gross margin', pct(k.grossMargin), 'gross profit ' + compact(k.grossProfit))}
      ${kpi('Net profit', money(k.netProfit, { symbol: true }), pct(k.netMargin) + ' of revenue, year to date')}
      ${tNp === undefined ? '' : kpi('Net profit, last 12 months', money(tNp, { symbol: true }), pct(tRev ? tNp / tRev : null) + ' of revenue')}
      ${kpi('Cash', money(k.cash, { symbol: true }), 'all bank accounts')}
      ${kpi('Net assets', money(k.netAssets, { symbol: true }), 'after eliminations')}
      ${kpi('Debtor days', days(k.debtorDays), 'receivables / income')}
      ${kpi('Creditor days', days(k.creditorDays), 'payables / costs')}
    </div>
    <div class="cols">
      <section><h2>Month by month</h2><div class="chart" id="trend"></div></section>
      <section><h2>Checks</h2><ul class="checks" id="checks"></ul>
        <p class="hint" style="margin-top:8px"><a href="/matrix.html">Elimination matrix</a> · <a href="/entities.html">Manage entities</a></p></section>
    </div>
    <section class="section"><h2>Entities</h2>
      <p class="help">Year to date from the start of the group year, before eliminations. Click a heading to sort.</p>
      <div class="tablewrap"><table id="league"><thead></thead><tbody></tbody></table></div>
    </section>`;

  trendChart(document.getElementById('trend'), tr);

  const ul = document.getElementById('checks');
  const shown = d.warnings.slice(0, 8);
  ul.innerHTML = shown.length
    ? shown.map((w) => `<li><span class="dot ${w.level === 'error' ? 'error' : ''}"></span><span>${esc(w.text)}</span></li>`).join('') +
      (d.warnings.length > 8 ? `<li><span></span><span class="muted">And ${d.warnings.length - 8} more.</span></li>` : '')
    : '<li><span class="dot ok"></span><span>Every entity balances and intercompany items agree.</span></li>';

  // the entity table is on the same group year: year to date from the start of the group year
  const eRev = plLine(ytdN, 'REV')?.values, eNp = plLine(ytdN, 'NP')?.values;
  if (eRev && eNp) for (const e of live) { const r = eRev[e.id], n = eNp[e.id]; if (r !== undefined && n !== undefined) e.metrics = { ...e.metrics, revenue: r, netProfit: n, netMargin: r ? n / r : null }; }
  const maxAbs = (f) => Math.max(1, ...live.map((e) => Math.abs(f(e))));
  const mr = maxAbs((e) => e.metrics.revenue), mp = maxAbs((e) => e.metrics.netProfit);
  const bar = (v, max) => `<td class="barcell"><div class="bar"><i class="${v < 0 ? 'neg' : ''}" style="width:${Math.round((Math.abs(v) / max) * 120)}px"></i><span>${money(v)}</span></div></td>`;
  sortableTable(document.getElementById('league'), live, [
    { key: 'name', label: 'Entity', text: true, sort: (e) => e.label.toLowerCase(), cell: (e) => `<td>${esc(e.label)}${e.ownership < 1 ? ` <span class="pill warn">${Math.round(e.ownership * 100)}%</span>` : ''}</td>` },
    { key: 'rev', label: 'Rental income', sort: (e) => e.metrics.revenue, cell: (e) => bar(e.metrics.revenue, mr) },
    { key: 'np', label: 'Net profit', sort: (e) => e.metrics.netProfit, cell: (e) => bar(e.metrics.netProfit, mp) },
    { key: 'nm', label: 'Net margin', sort: (e) => e.metrics.netMargin, cell: (e) => `<td>${pct(e.metrics.netMargin)}</td>` },
    { key: 'cash', label: 'Cash', sort: (e) => e.metrics.cash, cell: (e) => `<td>${money(e.metrics.cash)}</td>` },
    { key: 'na', label: 'Net assets', sort: (e) => e.metrics.netAssets, cell: (e) => `<td>${money(e.metrics.netAssets)}</td>` },
    { key: 'dd', label: 'Debtor days', sort: (e) => e.metrics.debtorDays, cell: (e) => `<td>${days(e.metrics.debtorDays)}</td>` },
    { key: 'cd', label: 'Creditor days', sort: (e) => e.metrics.creditorDays, cell: (e) => `<td>${days(e.metrics.creditorDays)}</td>` },
  ], { key: 'rev', dir: -1 });
}, { subtitle: ' ' });
