export function normalizeLocalImage(img) {
  const props = img.properties || {};
  const alias = (img.aliases && img.aliases[0] && img.aliases[0].name)
    || (img.fingerprint ? img.fingerprint.slice(0, 12) : '');
  const lastUsed = img.last_used_at;
  return {
    alias,
    os: props.os || '',
    release: props.release || '',
    arch: img.architecture || '',
    type: img.type || 'container',
    fingerprint: img.fingerprint || '',
    description: props.description || '',
    size: Number(img.size) || 0,
    cached: Boolean(img.cached),
    lastUsedAt: (lastUsed && !lastUsed.startsWith('0001-01-01')) ? lastUsed : '',
    uploadedAt: img.uploaded_at || '',
  };
}
