// Shared shell, formatting and chart helpers.
const NAV = [
  ['overview', '/', 'Overview'],
  ['summary', '/summary.html', "Directors' summary"],
  ['mortgages', '/mortgages.html', 'Mortgages'],
  ['entities', '/entities.html', 'Entities'],
  ['pnl', '/pnl.html', 'Profit and loss and cashflow'],
  ['balance', '/balance.html', 'Balance sheet'],
  ['matrix', '/matrix.html', 'Elimination matrix'],
  ['recharge', '/recharge.html', 'Group recharge'],
  ['rentfees', '/rentfees.html', 'Management fees'],
  ['transactions', '/transactions.html', 'Transactions'],
  ['mapping', '/mapping.html', 'Account mapping'],
  ['cashflowmap', '/cashflowmap.html', 'Cash flow mapping'],
  ['connect', '/connect.html', 'Connect and sync'],
];

const menuCollapsed = () => { try { return localStorage.getItem('gc.menu') === '1'; } catch { return false; } };
const EXPECTED_VERSION = '0.27.18';

export const store = {
  get period() { return localStorage.getItem('gc.period') || ''; },
  set period(v) { localStorage.setItem('gc.period', v); },
  units: 'full', // figures are always shown in whole pounds
};

export async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- formatting ----
const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
let wholePounds = false; // pages without the units picker always show whole pounds
export function money(n, { symbol = false, plain = false } = {}) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  const k = !wholePounds && store.units === 'k';
  const v = k ? n / 1000 : n;
  const r = Math.round(v);
  if (r === 0) return '–';
  const body = nf0.format(Math.abs(r));
  const s = (symbol && !k ? '£' : '') + body;
  if (plain) return (r < 0 ? '-' : '') + s;
  return r < 0 ? `<span class="neg">(${s})</span>` : s;
}
export function compact(n) {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `£${nf1.format(a / 1e6)}m` : a >= 1e3 ? `£${nf0.format(a / 1e3)}k` : `£${nf0.format(a)}`;
  return n < 0 ? '-' + s : s;
}
export const pct = (n) => (n === null || n === undefined ? '–' : `${nf1.format(n * 100)}%`);
export const days = (n) => (n === null || n === undefined ? '–' : nf0.format(n));
// Remember a page's selections (reporting period, companies, columns...) so they are still there when you come back to it
export function rememberState(key, st) {
  try { Object.assign(st, JSON.parse(localStorage.getItem(`gc.view.${key}`) || '{}'), {}); } catch { /* nothing saved */ }
  st.custom = new Set(Array.isArray(st.custom) ? st.custom : []);
  return () => { try { localStorage.setItem(`gc.view.${key}`, JSON.stringify({ ...st, custom: [...st.custom] })); } catch { /* storage unavailable */ } };
}
export const ukDate = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso || ''); // 31/03/2026
export const monthLabel = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
export const longDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// ---- shell ----
export async function boot(pageKey, title, render, { subtitle, noPeriod, noUnits, bare } = {}) {
  wholePounds = !!noUnits;
  const status = await api('/api/status');
  const root = document.getElementById('root');
  root.innerHTML = `
    <div class="shell ${menuCollapsed() ? 'collapsed' : ''}" id="shell">
      <aside class="rail">
        <div class="brand"><b>${esc(status.groupName)}</b><span>Group accounts</span></div>
        <nav>${NAV.map(([k, href, label]) => `<a href="${href}" ${k === pageKey ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
        <div class="foot">${status.entityCount} ${status.entityCount === 1 ? 'organisation' : 'organisations'} in this group<br>Version ${EXPECTED_VERSION}</div>
      </aside>
      <div class="body">
        <header class="top">
          <div class="titlebar"><button class="quiet menubtn" id="menutoggle" aria-label="Show or hide the menu" title="Show or hide the menu">☰</button><div><h1>${esc(title)}</h1><div class="sub" id="sub">${esc(subtitle || '')}</div></div></div>
          ${bare ? '' : `<div class="controls">
            <button class="quiet" id="print" title="Print or save as PDF">Print</button>
          </div>`}
        </header>
        ${status.version !== EXPECTED_VERSION ? '<div class="banner err">The dashboard program that is running is older than these pages, so some figures may be missing or wrong. Close the black window, then start the dashboard again. If this message stays, copy the whole new folder over the old one, not just part of it.</div>' : ''}
        ${status.demo ? '<div class="banner">Demo data: 18 fictional companies so you can review the layout. Nothing here comes from Xero.</div>' : ''}
        <main id="main"></main>
      </div>
    </div>
    <div class="tooltip" id="tip"></div>`;

  document.title = `${title} · ${status.groupName}`;
  document.getElementById('menutoggle').onclick = () => {
    const sh = document.getElementById('shell');
    sh.classList.toggle('collapsed');
    try { localStorage.setItem('gc.menu', sh.classList.contains('collapsed') ? '1' : '0'); } catch { /* remembering is optional */ }
  };
  const printBtn = document.getElementById('print'); if (printBtn) printBtn.onclick = () => window.print();
  const run = async () => {
    const main = document.getElementById('main');
    try { await render(main, { status, period: store.period }); }
    catch (e) { main.innerHTML = `<div class="banner err">${esc(e.message)}</div>`; }
  };
  // no period selector: pages that need one use the latest synced month, or have their own controls
  store.period = status.periods[status.periods.length - 1] || '';
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  await run();
  return status;
}

export function emptyState(main, status) {
  main.innerHTML = `<div class="empty"><h2>No accounts loaded yet</h2>
    <p>${status.connected ? 'Xero is connected. Run a sync to pull each organisation’s trial balances.' : 'Connect Xero and authorise all the organisations in your group, then run a sync.'}</p>
    <a class="btn" href="/connect.html">Connect and sync</a></div>`;
}

// ---- tooltip ----
export function tip(el, text) {
  const t = document.getElementById('tip');
  el.addEventListener('mousemove', (e) => { t.style.display = 'block'; t.innerHTML = text; t.style.left = e.clientX + 12 + 'px'; t.style.top = e.clientY + 12 + 'px'; });
  el.addEventListener('mouseleave', () => { t.style.display = 'none'; });
}

// ---- charts ----
export function trendChart(container, series) {
  if (!series.length) { container.innerHTML = '<p class="muted" style="padding:20px">Not enough months synced to show a trend.</p>'; return; }
  const W = 760, H = 280, m = { l: 52, r: 14, t: 14, b: 30 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const maxV = Math.max(0, ...series.map((s) => Math.max(s.revenue, s.profit)));
  const minV = Math.min(0, ...series.map((s) => s.profit));
  const rough = ((maxV - minV) || 1) / 4;
  const pw = 10 ** Math.floor(Math.log10(rough));
  const fr = rough / pw;
  const step = (fr <= 1 ? 1 : fr <= 2 ? 2 : fr <= 5 ? 5 : 10) * pw;
  const bottom = Math.floor(minV / step) * step, top = Math.ceil(maxV / step) * step;
  const y = (v) => m.t + ih - ((v - bottom) / (top - bottom)) * ih;
  const bw = iw / series.length;
  let g = '';
  for (let v = bottom; v <= top + step / 1000; v += step) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--rule-soft)"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${compact(v)}</text>`;
  }
  const bars = series.map((s, i) => {
    const x = m.l + i * bw + bw * 0.18;
    const w = bw * 0.64;
    return `<rect data-i="${i}" x="${x}" y="${Math.min(y(s.revenue), y(0))}" width="${w}" height="${Math.abs(y(s.revenue) - y(0))}" fill="var(--series-soft)"/>`;
  }).join('');
  const pts = series.map((s, i) => `${m.l + i * bw + bw / 2},${y(s.profit)}`);
  const line = `<polyline fill="none" stroke="var(--brass)" stroke-width="2.2" points="${pts.join(' ')}"/>` +
    series.map((s, i) => `<circle data-i="${i}" cx="${m.l + i * bw + bw / 2}" cy="${y(s.profit)}" r="3.2" fill="var(--brass)"/>`).join('');
  const labels = series.map((s, i) => (series.length > 8 && i % 2 ? '' : `<text x="${m.l + i * bw + bw / 2}" y="${H - 10}" text-anchor="middle">${new Date(s.month + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</text>`)).join('');
  container.innerHTML = `<div class="legend"><span><i style="background:var(--series-soft)"></i>Rental income in the month</span><span><i style="background:var(--brass)"></i>Net profit in the month</span></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly revenue and net profit">${g}<line x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--muted)"/>${bars}${line}${labels}</svg>`;
  container.querySelectorAll('[data-i]').forEach((el) => {
    const s = series[+el.dataset.i];
    tip(el, `<b>${monthLabel(s.month)}</b><br>Rental income ${compact(s.revenue)}<br>Net profit ${compact(s.profit)}`);
  });
}

export function sortableTable(table, rows, cols, initial) {
  let sort = { key: initial.key, dir: initial.dir || -1 };
  const draw = () => {
    const sorted = rows.slice().sort((a, b) => {
      const av = cols.find((c) => c.key === sort.key).sort(a), bv = cols.find((c) => c.key === sort.key).sort(b);
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      return (av > bv ? 1 : -1) * sort.dir;
    });
    table.querySelector('thead').innerHTML = '<tr>' + cols.map((c) => `<th class="sortable ${c.text ? 'text' : ''}" data-k="${c.key}" ${sort.key === c.key ? `aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${c.label}${sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
    table.querySelector('tbody').innerHTML = sorted.map((r) => '<tr>' + cols.map((c) => c.cell(r)).join('') + '</tr>').join('');
    table.querySelectorAll('th.sortable').forEach((th) => { th.onclick = () => { sort = { key: th.dataset.k, dir: sort.key === th.dataset.k ? -sort.dir : -1 }; draw(); }; });
  };
  draw();
}
