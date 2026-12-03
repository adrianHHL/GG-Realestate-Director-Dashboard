import { boot, api, money, esc, longDate, emptyState } from '../app.js';

const KEY = 'gc.view.summary';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

boot('summary', "Directors' summary", async (main, { status }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  const periods = status.periods; // month ends, oldest first
  const latest = periods[periods.length - 1];
  const fyM = status.fyEndMonth || 3;
  const st = { preset: '12', end: latest, months: 12, ...load() };
  if (!periods.includes(st.end)) st.end = latest;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* optional */ } };

  const ytdLen = (end) => ((Number(end.slice(5, 7)) - (fyM % 12 + 1) + 12) % 12) + 1;
  const spec = () => {
    const end = st.preset === 'custom' ? st.end : latest;
    const n = st.preset === 'custom' ? Math.max(1, Math.min(24, Math.floor(Number(st.months)) || 1)) : st.preset === 'ytd' ? ytdLen(end) : Number(st.preset);
    return { end, n };
  };
  const monthName = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
  const startOf = (end, n) => new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)) - n, 1)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

  main.innerHTML = `
    <div class="sumbar">
      <label>Period<br><select id="preset">
        <option value="3">Last 3 months</option><option value="6">Last 6 months</option><option value="12">Last 12 months</option>
        <option value="ytd">This financial year so far</option><option value="custom">Choose my own</option></select></label>
      <span id="custom" hidden>
        <label>Up to the end of<br><select id="cend">${[...periods].reverse().map((p) => `<option value="${p}">${monthName(p)}</option>`).join('')}</select></label>
        <label>Number of months<br><input type="number" id="cmonths" min="1" max="24" step="1" style="width:90px"></label>
      </span>
    </div>
    <div id="story"></div>`;
  const $ = (id) => main.querySelector('#' + id);
  $('preset').value = st.preset; $('cend').value = st.end; $('cmonths').value = st.months;
  const sync = () => { $('custom').hidden = st.preset !== 'custom'; };
  sync();
  $('preset').onchange = () => { st.preset = $('preset').value; sync(); save(); go(); };
  $('cend').onchange = () => { st.end = $('cend').value; save(); go(); };
  $('cmonths').onchange = () => { st.months = $('cmonths').value; save(); go(); };

  const gbp = (v) => money(Math.abs(v), { symbol: true });
  const pc = (a, b) => (b ? `${Math.round((Math.abs(a) / Math.abs(b)) * 100)}%` : null);

  async function go() {
    const { end, n } = spec();
    const box = $('story');
    box.innerHTML = '<p class="hint">Working it out…</p>';
    const [pl, cf, bs] = await Promise.all([api(`/api/pl-report?cols=${end}:${n}`), api(`/api/cashflow?asOf=${end}&n=${n}&ents=`), api(`/api/bs-report?dates=${end}`)]);
    const col = pl.columns[0];
    const v = (k) => col?.lines.find((l) => l.key === k)?.values.consolidated || 0;
    const rev = v('REV'), oth = v('OTHINC'), cos = Math.abs(v('COS')), opex = Math.abs(v('OPEX')) + Math.abs(v('DEP')), fin = Math.abs(v('FIN')), tax = Math.abs(v('TAX')), np = v('NP');
    const opProfit = rev + oth - cos - opex;
    const from = startOf(end, n);

    // ---- profit: the words, then the five figures ----
    const parts = [];
    parts.push(`Between ${from} and ${longDate(end)}, the group's properties brought in ${gbp(rev)} in rent${oth > 0.5 ? `, plus ${gbp(oth)} of other income` : ''}.`);
    parts.push(`Looking after the properties (repairs, insurance, utilities and similar) cost ${gbp(cos)}${pc(cos, rev) ? `, which is ${pc(cos, rev)} of the rent` : ''}. Running the business (office costs, professional fees, staff and depreciation) cost a further ${gbp(opex)}.`);
    parts.push(`That left an operating profit of ${opProfit < 0 ? 'a loss of ' : ''}${gbp(opProfit)}. Interest and other finance costs on the group's borrowing took ${gbp(fin)}${tax > 0.5 ? ` and tax took ${gbp(tax)}` : ''}.`);
    parts.push(np >= 0 ? `The net profit for the period was ${gbp(np)}${pc(np, rev) ? `, or about ${Math.round(Math.abs(np / rev) * 100)}p of every £1 of rent` : ''}.` : `The business made a net loss of ${gbp(np)} for the period.`);
    const fig = (label, val, note, cls = '') => `<div class="sumrow ${cls}"><div><b>${label}</b><span class="hint">${note}</span></div><div class="amt">${val}</div></div>`;
    const profitTile = `<section class="sumtile"><h2>Profit for the period</h2>
      <p class="story">${parts.join(' ')}</p>
      ${fig('Total rental income', gbp(rev), 'rent charged to tenants')}
      ${fig('Total property costs', gbp(cos), 'repairs, insurance, utilities and similar')}
      ${fig('Total operating costs', gbp(opex), 'running the business, including depreciation')}
      ${fig('Total finance costs', gbp(fin), 'interest on mortgages and loans')}
      ${fig('Total net profit', `${np < 0 ? '−' : ''}${gbp(np)}`, np >= 0 ? 'what is left after every cost' : 'a loss after every cost', 'net')}
    </section>`;

    // ---- cash: the most material items, the rest bundled ----
    const open = cf.openingCash, close = cf.closingCash;
    const operating = cf.sections.find((s) => s.key === 'operating');
    const items = [{ name: 'Cash made by running the properties', amount: cf.netProfit + (operating?.total || 0) }];
    for (const s of cf.sections) if (s.key !== 'operating') for (const r of s.rows) if (Math.abs(r.movement) >= 0.5) items.push({ name: r.name, amount: r.movement });
    const total = items.reduce((t, i) => t + Math.abs(i.amount), 0) || 1;
    const sorted = [...items].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    const big = sorted.filter((i, idx) => idx < 6 && Math.abs(i.amount) / total >= 0.05);
    const small = items.filter((i) => !big.includes(i));
    const rest = small.reduce((t, i) => t + i.amount, 0);
    const shownItems = items.filter((i) => big.includes(i));
    const word = (a) => (a >= 0 ? 'came in' : 'went out');
    const cparts = [`The group started the period with ${gbp(open)} in the bank and finished with ${gbp(close)}, ${close >= open ? 'an increase' : 'a decrease'} of ${gbp(close - open)}.`];
    const outs = shownItems.filter((i) => i.amount < 0).sort((a, b) => a.amount - b.amount);
    const ins = shownItems.filter((i) => i.amount > 0).sort((a, b) => b.amount - a.amount);
    if (ins.length) cparts.push(`The main cash that came in was ${ins.map((i) => `${i.name.toLowerCase()} (${gbp(i.amount)})`).join(', ')}.`);
    if (outs.length) cparts.push(`The main cash that went out was ${outs.map((i) => `${i.name.toLowerCase()} (${gbp(i.amount)})`).join(', ')}.`);
    if (small.length) cparts.push(`Everything else was small, ${small.length === 1 ? 'one item' : small.length + ' items'} in all, and is grouped together below.`);
    const cashRow = (i) => fig(esc(i.name), `${i.amount < 0 ? '−' : ''}${gbp(i.amount)}`, word(i.amount), i.amount < 0 ? 'out' : 'in');
    const unexplained = Math.abs(cf.difference || 0) >= 1 ? `<p class="hint">Note: ${gbp(cf.difference)} of the change in cash could not be explained from the accounts. Your finance team can see the detail on the cash flow page.</p>` : '';
    const cashTile = `<section class="sumtile"><h2>Where the cash went</h2>
      <p class="story">${cparts.join(' ')}</p>
      ${shownItems.map(cashRow).join('')}
      ${small.length ? cashRow({ name: 'Other cash items', amount: rest }) : ''}
      <div class="sumsep"></div>
      ${fig('Cash at the start', gbp(open), longDate(new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5, 7)) - n, 0)).toISOString().slice(0, 10)), 'bal')}
      ${fig('Cash at the end', gbp(close), longDate(end), 'bal')}
      ${unexplained}
    </section>`;
    // ---- what the group owns and owes at the end of the period ----
    const bl = (k) => bs.columns[0]?.lines.find((l) => l.key === k)?.values.consolidated || 0;
    const book = Math.abs(bl('FA')), mort = Math.abs(bl('MORT')), cashEnd = bl('CASH');
    const owedDir = -bl('DIRLOAN'); // positive: the company owes the director
    let mv = status.marketValue || 0;
    const mvDate = status.marketValueDate || '';
    const bparts = [`At ${longDate(end)} the group's properties and other fixed assets stood in the accounts at ${gbp(book)} (their book value, which is what they cost less depreciation).`];
    if (mv > 0) bparts.push(`The latest valuation${mvDate ? ' (' + longDate(mvDate) + ')' : ''} puts them at ${gbp(mv)}, which is ${gbp(mv - book)} ${mv >= book ? 'more' : 'less'} than the accounts show.${mort > 0.5 ? ` The mortgages of ${gbp(mort)} are about ${Math.round((mort / mv) * 100)}% of that value.` : ''}`);
    else bparts.push('No valuation has been entered yet. Add the latest one below and it will be compared with the book value and the mortgages.');
    bparts.push(`The group held ${gbp(cashEnd)} in cash${Math.abs(owedDir) > 0.5 ? (owedDir > 0 ? ` and owed ${gbp(owedDir)} to the director` : ` and was owed ${gbp(owedDir)} by the director`) : ''}.`);
    const posTile = `<section class="sumtile"><h2>What the group owns and owes</h2>
      <p class="story">${bparts.join(' ')}</p>
      ${fig('Cash held at the end', gbp(cashEnd), longDate(end))}
      ${fig('Total mortgages', gbp(mort), 'money still owed to lenders')}
      ${fig('Book value of fixed assets', gbp(book), 'cost less depreciation, as in the accounts')}
      ${fig('Market value of the properties', mv > 0 ? gbp(mv) : 'not entered', mv > 0 ? (mvDate ? 'valuation of ' + longDate(mvDate) : 'latest valuation') : 'enter it below')}
      ${Math.abs(owedDir) > 0.5 ? fig(owedDir > 0 ? 'Owed to the director' : 'Owed by the director', gbp(owedDir), "the director's loan account") : ''}
      <div class="sumval"><label>Latest valuation (£)<br><input type="number" id="mv" min="0" step="1000" value="${mv || ''}" style="width:150px"></label>
        <label>As at<br><input type="date" id="mvd" value="${esc(mvDate)}"></label><button class="quiet" id="mvsave">Save valuation</button><span class="hint" id="mvmsg"></span></div>
    </section>`;
    box.innerHTML = `<div class="sumgrid">${profitTile}${cashTile}${posTile}</div>
      <p class="hint" style="margin-top:12px">Figures are for the whole group after taking out what group companies owe each other. A company you part own counts at your share.</p>`;
  }
  main.addEventListener('click', async (ev) => {
    if (ev.target.id !== 'mvsave') return;
    await api('/api/settings', { marketValue: $('mv').value || 0, marketValueDate: $('mvd').value });
    status.marketValue = Number($('mv').value) || 0; status.marketValueDate = $('mvd').value;
    go();
  });
  go();
}, { subtitle: 'The last few months in plain words.', noUnits: true });
