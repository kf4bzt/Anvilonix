// Line-preserving INI inventory parser/serializer.
// Host lines inside a plain [group] are structured; everything else is preserved verbatim.

export function parseInventory(text) {
  const lines = text.split('\n');
  // A trailing '\n' produces a final '' element — drop it so round-trip doesn't add a blank line.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const sections = [];
  let group = null;

  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      group = { type: 'group', name: header[1], entries: [] };
      sections.push(group);
      continue;
    }
    const trimmed = line.trim();
    const isComment = trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';');

    if (group && !isComment && !group.name.includes(':')) {
      const parts = trimmed.split(/\s+/);
      const name = parts.shift();
      const vars = {};
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq === -1) vars[p] = '';
        else vars[p.slice(0, eq)] = p.slice(eq + 1);
      }
      group.entries.push({ type: 'host', name, vars });
    } else if (group) {
      group.entries.push({ type: 'comment', text: line });
    } else {
      const last = sections[sections.length - 1];
      if (last && last.type === 'raw') last.lines.push(line);
      else sections.push({ type: 'raw', lines: [line] });
    }
  }
  return { sections };
}

export function serializeInventory(model) {
  const out = [];
  for (const s of model.sections || []) {
    if (s.type === 'raw') {
      out.push(...s.lines);
      continue;
    }
    out.push(`[${s.name}]`);
    for (const e of s.entries) {
      if (e.type === 'host') {
        const vars = Object.entries(e.vars || {})
          .map(([k, v]) => (v === '' ? k : `${k}=${v}`))
          .join(' ');
        out.push(vars ? `${e.name} ${vars}` : e.name);
      } else {
        out.push(e.text);
      }
    }
  }
  return out.join('\n') + '\n';
}

export function inventoryNames(model) {
  const groups = [];
  const hosts = new Set();
  for (const s of model.sections || []) {
    if (s.type !== 'group' || s.name.includes(':')) continue;
    groups.push(s.name);
    for (const e of s.entries) if (e.type === 'host') hosts.add(e.name);
  }
  return { groups, hosts: [...hosts] };
}
