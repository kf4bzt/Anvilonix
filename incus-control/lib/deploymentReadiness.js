// Read-only, bounded guest checks. Never accept a destination host or shell code.
export function validateReadinessCheck(check) {
  if (check === null || check === undefined) return null;
  const fail = () => { throw Object.assign(new Error('Invalid HTTP readiness check'), { statusCode: 400 }); };
  if (typeof check !== 'object' || Array.isArray(check) || Object.keys(check).some(k => !['scheme', 'port', 'path', 'statuses', 'serverName'].includes(k))) fail();
  if (!['http', 'https'].includes(check.scheme) || !Number.isInteger(check.port) || check.port < 1 || check.port > 65535) fail();
  // eslint-disable-next-line no-control-regex -- reject control characters in the caller-supplied path
  if (typeof check.path !== 'string' || check.path.length > 1000 || !check.path.startsWith('/') || check.path.startsWith('//') || /[\\\s\x00-\x1f\x7f]/.test(check.path)) fail();
  if (!Array.isArray(check.statuses) || !check.statuses.length || check.statuses.length > 32 || check.statuses.some(s => !Number.isInteger(s) || s < 200 || s > 399)) fail();
  if (check.serverName !== undefined && (typeof check.serverName !== 'string' || check.serverName.length > 253 || !/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(check.serverName))) fail();
  return { ...(check.serverName ? { serverName: check.serverName } : {}), scheme: check.scheme, port: check.port, path: check.path, statuses: check.statuses };
}

// Raw cloud-init errors/logs can contain passwords and user data. Emit only
// classifications and counts. HTTP stays on loopback and never follows redirects.
export const READINESS_SCRIPT = `import json, subprocess, sys, http.client, ssl
result = {'setup': 'unknown', 'service': 'not-configured', 'errorCount': 0}
try:
    p = subprocess.run(['cloud-init', 'status', '--format', 'json'], capture_output=True, text=True, timeout=8)
    state = json.loads(p.stdout)
    status = str(state.get('extended_status', state.get('status', ''))).lower()
    errors = state.get('errors') or []
    result['errorCount'] = len(errors)
    if errors or 'error' in status or 'degraded' in status or p.returncode in [1, 2]:
        result['setup'] = 'failed'
    elif status == 'done' and p.returncode == 0:
        result['setup'] = 'complete'
    elif 'running' in status or status == 'not started':
        result['setup'] = 'running'
    elif status == 'disabled':
        result['setup'] = 'disabled'
except (OSError, ValueError, subprocess.TimeoutExpired):
    pass
check = json.loads(sys.argv[1])
if check and result['setup'] == 'complete':
    conn = None
    try:
        conn = http.client.HTTPConnection('127.0.0.1', check['port'], timeout=5)
        if check['scheme'] == 'https':
            conn.connect()
            conn.sock = ssl.create_default_context().wrap_socket(conn.sock, server_hostname=check.get('serverName', '127.0.0.1'))
        headers = {'User-Agent': 'Anvilonix-Readiness/1', 'Connection': 'close'}
        if check.get('serverName'):
            headers['Host'] = check['serverName'] + ':' + str(check['port'])
        conn.request('GET', check['path'], headers=headers)
        response = conn.getresponse()
        result['httpStatus'] = response.status
        result['service'] = 'responding' if response.status in check['statuses'] else 'unexpected-status'
    except ssl.SSLError:
        result['service'] = 'tls-error'
    except (OSError, http.client.HTTPException):
        result['service'] = 'unreachable'
    finally:
        if conn:
            conn.close()
print(json.dumps(result))
`;
export function readinessCommand(check) {
  return ['python3', '-c', READINESS_SCRIPT, JSON.stringify(validateReadinessCheck(check))];
}
export function parseReadinessResult(exec) {
  if (exec.returnCode !== 0 || typeof exec.stdout !== 'string' || exec.stdout.length > 4096) throw new Error('Guest readiness check unavailable');
  let result;
  try { result = JSON.parse(exec.stdout); } catch { throw new Error('Guest readiness check unavailable'); }
  if (!['unknown', 'failed', 'complete', 'running', 'disabled'].includes(result.setup) || !['not-configured', 'responding', 'unexpected-status', 'tls-error', 'unreachable'].includes(result.service)) throw new Error('Invalid guest readiness response');
  return { setup: result.setup, service: result.service, errorCount: Number.isInteger(result.errorCount) ? Math.max(0, result.errorCount) : 0,
    ...(Number.isInteger(result.httpStatus) && result.httpStatus >= 100 && result.httpStatus <= 599 ? { httpStatus: result.httpStatus } : {}) };
}
