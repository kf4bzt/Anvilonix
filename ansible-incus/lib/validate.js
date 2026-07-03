import yaml from 'js-yaml';

export function sanitizeName(name) {
  if (typeof name !== 'string' || !name ||
      name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('invalid name');
  }
  if (!/\.ya?ml$/i.test(name)) throw new Error('invalid name');
  return name;
}

export function isValidYaml(text) {
  try {
    yaml.load(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
