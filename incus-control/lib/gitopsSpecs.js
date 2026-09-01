// Turns a declared YAML file into the exact same validated directive shape a Jarvis
// create_instance/create_profile tool call already produces, by running it through
// lib/assistantDirective.js's validateToolCall() unmodified — the identical validator,
// buildCreateSpec/validateProfile, and description/rollback builders routes/assistant.js's
// runChatLoop already uses all run unchanged downstream, so GitOps duplicates zero validation
// logic. A repo file's top-level YAML fields ARE the tool call's `spec` fields directly (the
// server name is supplied by the reconciler from the folder it read the file out of, not
// repeated inside every file).
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { validateToolCall } from './assistantDirective.js';

// Parses raw YAML text into the {ok, doc}/{ok, error} contract used throughout GitOps — split
// out from loadYamlFile so the file editor's PUT route can validate a request body (no file on
// disk yet) through this exact same parser, not a re-implementation of it.
export function parseYamlDoc(text) {
  try {
    const doc = loadYaml(text);
    if (doc === undefined || doc === null) return { ok: false, error: 'empty YAML document' };
    if (typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, error: 'YAML document must be a mapping' };
    return { ok: true, doc };
  } catch (err) {
    return { ok: false, error: `YAML parse error: ${err.message}` };
  }
}

export async function loadYamlFile(path) {
  try {
    return parseYamlDoc(await readFile(path, 'utf8'));
  } catch (err) {
    return { ok: false, error: `YAML parse error: ${err.message}` };
  }
}

// Lists .yaml/.yml files directly inside dir — shared by the reconciler's declared-file walk
// and the file editor's "existing files" listing endpoint. A missing directory (nothing
// declared yet in this repo) is a normal empty result, not an error.
export async function listYamlFiles(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name)).map((e) => join(dir, e.name));
  } catch {
    return [];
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

// Networks/pools mirror the same thin-wrapper pattern, but this only validates the declared
// YAML's SHAPE (type/driver, name, description, values, and the raw declared perMember map).
// It does NOT resolve perMember into real cluster targets — that needs a live client call
// (see lib/clusterMembers.js's resolvePerMember), so it can only happen in the reconciler's
// syncServer(), never in this pure, I/O-free file.
export function networkSpecFromYaml(doc, serverName) {
  const directive = validateToolCall('create_network', { server: serverName, spec: doc });
  return directive ? directive.spec : null;
}

export function poolSpecFromYaml(doc, serverName) {
  const directive = validateToolCall('create_storage_pool', { server: serverName, spec: doc });
  return directive ? directive.spec : null;
}
