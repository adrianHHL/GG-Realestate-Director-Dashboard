import { esc, money } from './app.js';

// The reconciliation shown under the "Eliminations" view: what was added up, what was eliminated, what is left,
// and whether the two sides of each intercompany pair agree.
const chip = (ok) => `<span class="${ok ? 'ok' : 'bad'}" style="padding:1px 8px;border-radius:10px;font-size:12px;background:${ok ? '#dff3e4' : '#fbe3e1'};color:${ok ? '#1d6b34' : '#a12b22'}">${ok ? 'Reconciled' : 'Does not agree'}</span>`;

export function reconHtml(kind, r) {
  const L = Object.fromEntries(r.lines.map((l) => [l.key, l.values]));
  const v = (k, c) => (L[k] ? L[k][c] || 0 : 0);
  const row = (label, k) => `<tr><td class="text">${esc(label)}</td><td>${money(v(k, 'aggregate'))}</td><td>${money(v(k, 'eliminations'))}</td><td>${money(v(k, 'consolidated'))}</td></tr>`;
  const diffRow = (label, amount, ok) => `<tr class="total"><td class="text">${esc(label)}</td><td colspan="2">${money(amount)}</td><td>${chip(ok)}</td></tr>`;
  let rows, title;
  if (kind === 'bs') {
    const ck = Object.fromEntries((r.checks || []).map((c) => [c.key, c]));
    title = 'Reconciliation of eliminations (balance sheet)';
    rows = row('Intercompany receivables', 'IC_REC') + row('Intercompany payables', 'IC_PAY') + diffRow('Receivables against payables: difference', ck.ic_bs?.difference ?? v('IC_REC', 'aggregate') + v('IC_PAY', 'aggregate'), ck.ic_bs?.ok ?? true)
      + row('Investment in subsidiaries', 'INVEST') + row('Subsidiary share capital', 'SUBEQ') + diffRow('Investment against the owned share of share capital: difference', ck.inv?.difference ?? 0, ck.inv?.ok ?? true);
  } else {
    const diff = v('DIFF_PL', 'eliminations');
    title = 'Reconciliation of eliminations (profit and loss)';
    rows = row('Intercompany income', 'IC_REV') + row('Intercompany expenses', 'IC_EXP') + diffRow('Income against expenses: difference', diff, Math.abs(diff) <= (r.tolerance ?? 1));
  }
  const left = kind === 'pl' ? v('IC_REV', 'consolidated') + v('IC_EXP', 'consolidated') : 0;
  return `<div class="section rc-card" style="margin-top:14px;max-width:760px"><h2 style="margin:0 0 6px">${title}</h2>
    <table><thead><tr><th class="text">Item</th><th>Entities added together</th><th>Eliminated</th><th>Left in the group</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="hint" style="margin-top:8px">Each pair is eliminated in full where the two sides agree. Where they do not, the difference stays visible as its own line on the report instead of being hidden.${kind === 'pl' && Math.abs(left) >= 0.5 ? ` ${money(left)} stays in the intercompany lines: it is the group's outside share of dealings with part owned companies, which are only partly eliminated.` : ''} For the company-by-company detail of what does not agree, see the <a href="/matrix.html">Elimination matrix</a>.</p></div>`;
}
