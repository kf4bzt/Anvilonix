const names = { rockylinux: 'Rocky Linux', almalinux: 'AlmaLinux', ubuntu: 'Ubuntu', debian: 'Debian', alpine: 'Alpine Linux', fedora: 'Fedora', archlinux: 'Arch Linux', centos: 'CentOS', opensuse: 'openSUSE' };

export function imageChoices(catalog, type) {
  const supported = type === 'virtual-machine' ? 'vm' : 'container';
  const seen = new Set();
  return catalog.filter(image => image[supported] && image.alias).filter(image => {
    if (seen.has(image.alias)) return false;
    seen.add(image.alias); return true;
  }).map(image => ({
    alias: image.alias,
    os: image.os || image.alias.split('/')[0],
    osLabel: names[(image.os || image.alias.split('/')[0]).toLowerCase()] || image.os || image.alias.split('/')[0],
    version: `${image.release || image.releaseRaw || image.alias}${image.variant && image.variant !== 'default' ? ` (${image.variant})` : ''}`,
  })).sort((a, b) => a.osLabel.localeCompare(b.osLabel) || b.version.localeCompare(a.version, undefined, { numeric: true }) || a.alias.localeCompare(b.alias));
}

export function createImagePicker({ document, load, context, onSelect }) {
  const os = document.querySelector('#c-image-os');
  const version = document.querySelector('#c-image-version');
  const box = document.querySelector('#c-image-picker');
  const manual = document.querySelector('#c-image-manual');
  const manualRow = document.querySelector('#c-image-manual-row');
  const alias = document.querySelector('#c-image');
  const aliasRow = document.querySelector('#c-image-alias-row');
  const message = document.querySelector('#c-image-status');
  const retry = document.querySelector('#c-image-retry');
  let generation = 0;
  let choices = [];
  function options(select, values, placeholder) {
    select.replaceChildren();
    for (const [value, label] of [['', placeholder], ...values]) {
      const option = document.createElement('option');
      option.value = value; option.textContent = label; select.append(option);
    }
  }
  function versions(selected = '') {
    const rows = choices.filter(image => image.os === os.value);
    options(version, rows.map(image => [image.alias, image.version]), 'Choose a version');
    version.disabled = !rows.length;
    version.value = rows.some(image => image.alias === selected) ? selected : '';
  }
  async function refresh() {
    const id = ++generation;
    const state = context();
    const usePicker = !state.oci && !state.local && !manual.checked;
    box.classList.toggle('hidden', !usePicker);
    manualRow.classList.toggle('hidden', state.oci || state.local);
    aliasRow.classList.toggle('hidden', usePicker || state.local);
    alias.required = !usePicker && !state.local;
    os.required = version.required = usePicker;
    os.disabled = version.disabled = !usePicker;
    if (!usePicker) return;
    const desired = state.alias;
    alias.value = '';
    options(os, [], 'Loading operating systems…');
    options(version, [], 'Choose an operating system first');
    os.disabled = version.disabled = true;
    message.textContent = 'Loading available images…'; retry.classList.add('hidden');
    try {
      const catalog = await load(state.server);
      if (id !== generation) return;
      choices = imageChoices(catalog, state.type);
      const systems = [...new Map(choices.map(image => [image.os, image.osLabel])).entries()];
      options(os, systems, 'Choose an operating system');
      os.disabled = !systems.length;
      const match = choices.find(image => image.alias === desired);
      if (match) os.value = match.os;
      versions(match?.alias);
      alias.value = match?.alias || '';
      onSelect(alias.value);
      message.textContent = choices.length ? 'Versions are filtered for the selected workload type. Check the operating system’s CPU requirements before launching.' : 'No images are available for this workload type.';
    } catch (error) {
      if (id !== generation) return;
      options(os, [], 'Image catalog unavailable');
      message.textContent = `Could not load images: ${error.message}`;
      retry.classList.remove('hidden');
      onSelect('');
    }
  }
  os.addEventListener('change', () => { versions(); alias.value = ''; onSelect(''); });
  version.addEventListener('change', () => { alias.value = version.value; onSelect(version.value); });
  manual.addEventListener('change', () => { onSelect(alias.value); refresh(); });
  retry.addEventListener('click', () => refresh());
  return { refresh, valid: () => box.classList.contains('hidden') || (!os.disabled && !version.disabled && !!os.value && !!version.value) };
}
