// Administration → API tokens: tokens for services and scripts (Deploy, the wall display,
// automation) instead of a person's account. A new token is shown once.
import {icon} from './icons.js';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const ROLE_HELP = {viewer: 'read-only, for the wall display or monitoring scripts', operator: 'can create and manage instances, for Deploy', admin: 'can do anything an administrator can, except manage accounts and tokens'};

export function createApiTokens({api, panel, notify, rerender, now = () => Date.now()}) {
  let tokens = null, error = null, loadedAt = 0, fresh = null, revokeArmed = null;
  function load(force = false) {
    if (!force && tokens && now() - loadedAt < 60000) return;
    loadedAt = now();
    api('/api/workspace/api-tokens').then((t) => { tokens = t; error = null; rerender(); }).catch((e) => { error = e.message; rerender(); });
  }

  function render() {
    load();
    const shown = fresh ? `<div class="callout display-link"><span><strong>Token ${esc(fresh.name)}</strong> (shown once). Copy it now and give it to the service; it cannot be shown again.</span><div class="display-link-row"><code>${esc(fresh.token)}</code><button type="button" class="copy-button" data-copy="${esc(fresh.token)}" aria-label="Copy token" title="Copy">${icon('copy')}</button></div></div>` : '';
    const rows = error ? `<div class="callout">${esc(error)}</div>` : !tokens ? '<p class="muted">Reading tokens…</p>' : tokens.length
      ? tokens.map((t) => {
        const expired = t.expiresAt && Date.parse(t.expiresAt) <= now();
        return `<div class="mini-row"><span class="instance-icon">${icon('key')}</span><div><strong>${esc(t.name)}</strong> <span class="pill ${t.role === 'admin' ? 'warn' : ''}">${esc(t.role)}</span>${expired ? ' <span class="pill bad">expired</span>' : ''}<small><code>${esc(t.prefix)}…</code> · created by ${esc(t.createdBy || 'unknown')} ${esc(t.createdAt)} · ${t.lastUsedAt ? `last used ${esc(t.lastUsedAt)}` : 'never used'}${t.expiresAt ? ` · ${expired ? 'expired' : 'expires'} ${esc(t.expiresAt)}` : ' · no expiry'}</small></div><button class="secondary push" data-token-revoke="${esc(t.id)}">${revokeArmed === t.id ? 'Confirm revoke' : 'Revoke'}</button></div>`;
      }).join('')
      : '<p class="muted">No tokens yet.</p>';
    const form = `<form class="token-form" data-token-form><label>Name<input name="name" maxlength="48" placeholder="For example: Deploy" autocomplete="off" required></label><label>Role<select name="role">${Object.keys(ROLE_HELP).map((r) => `<option value="${r}" ${r === 'operator' ? 'selected' : ''}>${r}</option>`).join('')}</select></label><label>Expires<select name="expires"><option value="">Never</option><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In a year</option></select></label><label class="token-admin-confirm" hidden><input type="checkbox" name="confirmAdmin"> I understand an admin token can do anything an administrator can</label><button class="secondary">Create token</button><p class="muted token-role-help">Operator: ${esc(ROLE_HELP.operator)}.</p></form>`;
    return panel('API tokens', 'For services and scripts instead of a person\'s account: they keep working when someone changes a password or turns on two-factor sign-in. A token cannot manage users, tokens, passwords or two-factor.', `${shown}${form}<div class="display-list">${rows}</div>`);
  }

  function bind(root = document) {
    const f = root.querySelector('[data-token-form]');
    if (f) {
      const sync = () => { const role = f.elements.role.value; f.querySelector('.token-admin-confirm').hidden = role !== 'admin'; f.querySelector('.token-role-help').textContent = `${role.charAt(0).toUpperCase() + role.slice(1)}: ${ROLE_HELP[role]}.`; };
      f.elements.role.addEventListener('change', sync); sync();
      f.onsubmit = async (e) => {
        e.preventDefault();
        const b = f.querySelector('button'); b.disabled = true;
        try {
          const r = await api('/api/workspace/api-tokens', {method: 'POST', body: JSON.stringify({name: f.elements.name.value.trim(), role: f.elements.role.value, expiresInDays: f.elements.expires.value ? Number(f.elements.expires.value) : null, confirmAdmin: f.elements.confirmAdmin.checked})});
          fresh = {name: r.name, token: r.token}; revokeArmed = null;
          notify(`Token ${r.name} created. Copy it now: it is shown once.`);
          load(true);
        } catch (err) { notify(err.message, 'error'); b.disabled = false; }
        rerender();
      };
    }
    root.querySelectorAll('[data-token-revoke]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.tokenRevoke;
      if (revokeArmed !== id) { revokeArmed = id; rerender(); return; }
      revokeArmed = null;
      try { await api(`/api/workspace/api-tokens/${encodeURIComponent(id)}`, {method: 'DELETE'}); notify('Token revoked. Anything using it is refused from now on.'); fresh = null; load(true); }
      catch (err) { notify(err.message, 'error'); }
      rerender();
    }));
  }
  const leave = () => { fresh = null; revokeArmed = null; };
  return {render, bind, leave};
}
