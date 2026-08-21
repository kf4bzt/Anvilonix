// Turns a declared YAML file into the exact same validated directive shape a Jarvis
// create_instance/create_profile tool call already produces, by running it through
// lib/assistantDirective.js's validateToolCall() unmodified — the identical validator,
// buildCreateSpec/validateProfile, and description/rollback builders routes/assistant.js's
// runChatLoop already uses all run unchanged downstream, so GitOps duplicates zero validation
// logic. A repo file's top-level YAML fields ARE the tool call's `spec` fields directly (the
// server name is supplied by the reconciler from the folder it read the file out of, not
// repeated inside every file).
import { readFile } from 'node:fs/promises';
import { load as loadYaml } from 'js-yaml';
import { validateToolCall } from './assistantDirective.js';

export async function loadYamlFile(path) {
  try {
    const text = await readFile(path, 'utf8');
    const doc = loadYaml(text);
    if (doc === undefined || doc === null) return { ok: false, error: 'empty YAML document' };
    if (typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, error: 'YAML document must be a mapping' };
    return { ok: true, doc };
  } catch (err) {
    return { ok: false, error: `YAML parse error: ${err.message}` };
  }
}

export function instanceSpecFromYaml(doc, serverName) {
  const directive = validateToolCall('create_instance', { server: serverName, spec: doc });
  return directive ? directive.spec : null;
}

export function profileSpecFromYaml(doc, serverName) {
  const directive = validateToolCall('create_profile', { server: serverName, spec: doc });
  return directive ? directive.spec : null;
}
