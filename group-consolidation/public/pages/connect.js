import { boot, api, esc } from '../app.js';

boot('connect', 'Connect and sync', async (main, { status }) => {
  const qp = new URLSearchParams(location.search);
  let conns = [];
  if (status.connected && !status.demo) { try { conns = await api('/api/connections'); } catch (e) { qp.set('error', e.message); } }
  document.getElementById('sub').textContent = status.demo ? 'Demo mode: no Xero connection is used.' : 'Authorise your organisations once, then sync their trial balances.';
  const redirect = `${location.origin}/auth/callback`;

  main.innerHTML = `
    ${qp.get('error') ? `<div class="banner err" style="margin:0 0 14px">${esc(qp.get('error'))}</div>` : ''}
    ${qp.get('connected') ? '<div class="banner" style="margin:0 0 14px">Connected to Xero. Run a sync to load the figures.</div>' : ''}
    ${status.demo ? `<div class="empty"><h2>This is the demo</h2><p>To use your real Xero data, stop the app and start it normally (<code>npm start</code>) after adding your Xero app details.</p><button class="quiet" id="reset">Regenerate demo data</button></div>` : `
    <section><h2>Connection</h2>
      <p>${status.connected ? `Connected. <b>${conns.length}</b> ${conns.length === 1 ? 'organisation is' : 'organisations are'} authorised.` : status.configured ? 'Not connected yet.' : 'Xero app details are missing.'}</p>
      <div class="row"><a class="btn" href="/auth/login" ${status.configured ? '' : 'aria-disabled="true" style="opacity:.5"'}>${status.connected ? 'Re-authorise organisations' : 'Connect to Xero'}</a>
        <button id="sync" ${status.connected ? '' : 'disabled'}>Sync all organisations</button></div>
      ${status.connected ? `<p class="hint" style="margin-top:10px">${status.canPost ? 'Posting journals to Xero is allowed (used by Group recharge).' : 'Posting journals to Xero is not allowed yet.'} <a href="/auth/login?posting=1">${status.canPost ? 'Re-authorise posting' : 'Allow posting to Xero'}</a></p>
        <p class="hint">${status.tx?.canRead ? 'Reading transactions is allowed (used by Transactions).' : 'Reading transactions is not allowed yet.'} <a href="/auth/login?transactions=1">${status.tx?.canRead ? 'Re-authorise' : 'Allow reading transactions'}</a></p>` : ''}
      <div id="prog" style="margin-top:10px"></div>
      ${conns.length ? `<div class="tablewrap" style="max-height:300px;margin-top:12px;max-width:520px"><table><thead><tr><th class="text">Authorised organisations</th></tr></thead><tbody>${conns.map((c) => `<tr><td>${esc(c.name)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${status.lastSync ? `<p class="hint">Last sync finished ${new Date(status.lastSync.finishedAt).toLocaleString('en-GB')}${status.lastSync.errors?.length ? ` with ${status.lastSync.errors.length} problem(s).` : '.'}</p>` : ''}
    </section>
    <section class="section"><h2>One-time setup</h2>
      <ol class="steps">
        <li>In the <a href="https://developer.xero.com/app/manage" target="_blank" rel="noopener">Xero developer portal</a>, create an app of type <b>Web app</b>.</li>
        <li>Set its redirect URI to <code>${esc(redirect)}</code>.</li>
        <li>Copy the client ID and a client secret into the <code>.env</code> file next to this app, then restart it.</li>
        <li>Choose <b>Connect to Xero</b> and sign in with a Xero user who has access to all your organisations. Tick every organisation on Xero’s screen.</li>
        <li>Choose <b>Sync all organisations</b>. The first sync reads about 13 months of month-end trial balances per organisation.</li>
      </ol>
      <p class="hint">Xero allows up to 25 organisations on an app that has not been through its certification. Each Xero organisation can have at most 2 uncertified apps connected, so remove an unused one if Xero refuses the connection.</p>
    </section>`}`;

  if (status.demo) { document.getElementById('reset').onclick = async () => { await api('/api/demo/reset', {}); location.href = '/'; }; return; }

  const prog = document.getElementById('prog');
  const poll = async () => {
    const s = (await api('/api/status')).sync;
    if (s.running || s.finishedAt) {
      const p = s.total ? Math.round((s.done / s.total) * 100) : 0;
      prog.innerHTML = `${s.running ? `<div>Syncing ${esc(s.current)}</div><div class="progress"><div style="width:${p}%"></div></div><div class="hint">${p}%</div>` : '<div class="hint">Sync finished.</div>'}
        ${s.errors.length ? `<ul class="checks" style="max-width:640px;margin-top:8px">${s.errors.map((e) => `<li><span class="dot error"></span><span>${esc(e)}</span></li>`).join('')}</ul>` : ''}`;
    }
    if (s.running) setTimeout(poll, 1500);
    else if (s.finishedAt && s.done) { document.getElementById('sync').disabled = false; }
  };
  document.getElementById('sync').onclick = async (ev) => {
    ev.target.disabled = true;
    try { await api('/api/sync', {}); poll(); } catch (e) { prog.innerHTML = `<div class="banner err" style="margin:0">${esc(e.message)}</div>`; ev.target.disabled = false; }
  };
  poll();
}, { noPeriod: true, subtitle: ' ' });
