export function chooseBackupDestination(instance, options) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'backup-destination-dialog';
    dialog.innerHTML = `<form method="dialog"><h2>Create backup</h2><p data-instance></p>
      <label>Destination <select name="destination"></select></label>
      <p data-local></p><p data-policy></p>
      <p>This choice applies only to this run. Every backup first creates a local archive; S3 and SFTP receive an additional copy. Existing local retention still applies. A one-time remote selection does not prune backups on that remote target.</p>
      <p>After starting, check Anvilonix Recent runs for local backup and off-site copy results.</p>
      <button type="button" data-cancel>Cancel</button><button type="submit">Start backup</button></form>`;
    dialog.querySelector('[data-instance]').textContent = instance;
    dialog.querySelector('[data-local]').textContent = `Local storage (inside backup service): ${options.local || 'Configured local storage'}`;
    const targets = Array.isArray(options.targets) ? options.targets : [];
    const policyTarget = targets.find(t => t.id === options.policyTargetId);
    dialog.querySelector('[data-policy]').textContent = options.policyTargetId
      ? `Existing policy: local + ${policyTarget?.name || 'unavailable target'}` : 'Existing policy: local storage only';
    const select = dialog.querySelector('select');
    select.add(new Option('Use existing backup policy', 'policy'));
    select.add(new Option('Local storage only', 'local'));
    targets.forEach(target => select.add(new Option(`Local + ${target.type.toUpperCase()}: ${target.name || target.id}`, `target:${target.id}`)));
    let result = null;
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      result = select.value.startsWith('target:') ? { mode: 'target', targetId: select.value.slice(7) } : { mode: select.value };
      dialog.close();
    });
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}
