export function normalizeLocalImage(img) {
  const props = img.properties || {};
  const alias = (img.aliases && img.aliases[0] && img.aliases[0].name)
    || (img.fingerprint ? img.fingerprint.slice(0, 12) : '');
  return {
    alias,
    os: props.os || '',
    release: props.release || '',
    arch: img.architecture || '',
    type: img.type || 'container',
    fingerprint: img.fingerprint || '',
    description: props.description || '',
  };
}
