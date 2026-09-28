import { cloudInitPreset } from './cloudInitPresets.js';

// Values live only in this temporary dialog and the approval request, never chat history.
export function requestJarvisAccountSetup({ recreate = false } = {}) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.id = 'jarvis-account-dialog';
    dialog.innerHTML = `<form method="dialog">
      <h2>Account setup</h2>
      <p>Optional first-boot account for this Linux VM or container. Requires a cloud image. Passwords are sent directly to the panel, not to Jarvis.</p>
      <label>Account template<select name="family"><option value="">Keep proposed configuration</option><option value="debian">Ubuntu / Debian</option><option value="rhel">Rocky / AlmaLinux / Fedora</option></select></label>
      <label>Guest username<input name="username" autocomplete="off"></label>
      <label>Console password<input name="password" type="password" autocomplete="new-password"></label>
      <label>SSH public key<textarea name="sshKey" spellcheck="false"></textarea></label>
      <p>Console passwords also authenticate sudo. SSH password login stays disabled. Key-only accounts use passwordless sudo. Account data is stored in the instance’s cloud-init configuration.</p>
      <p data-error role="alert"></p>
      <button type="button" data-cancel>Cancel</button><button type="submit">Approve creation</button>
    </form>`;
    if (recreate) {
      dialog.querySelector('h2').textContent = 'Recreate instance';
      dialog.querySelector('[type=submit]').textContent = 'Delete and recreate';
      const warning = document.createElement('label');
      const confirmation = document.createElement('input');
      confirmation.type = 'checkbox'; confirmation.required = true;
      warning.append(confirmation, ' I understand this permanently deletes the existing instance disk data and all snapshots. There is no automatic rollback if replacement creation fails.');
      dialog.querySelector('form').prepend(warning);
    }
    document.body.append(dialog);
    const form = dialog.querySelector('form');
    let result = null;
    form.addEventListener('submit', event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      if (!values.family && (values.username || values.password || values.sshKey)) {
        dialog.querySelector('[data-error]').textContent = 'Choose an account template or clear the account fields.'; return;
      }
      try {
        if (values.family) cloudInitPreset(values);
        result = values.family ? values : {};
        dialog.close();
      } catch (error) { dialog.querySelector('[data-error]').textContent = error.message; }
    });
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => { form.reset(); dialog.remove(); resolve(result); }, { once: true });
    dialog.showModal();
  });
}
