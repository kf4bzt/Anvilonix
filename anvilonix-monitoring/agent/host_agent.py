#!/usr/bin/env python3
"""Read-only Linux host measurements. No Incus access, shell execution, or writes."""
import hmac
import ipaddress
import json
import os
import socket
import ssl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def collect(proc=Path('/proc'), paths=('/',), sys=Path('/sys')):
    # Guest/guest_nice are already included in user/nice, so do not add them again.
    cpu = [int(x) for x in (proc / 'stat').read_text().splitlines()[0].split()[1:9]]
    filesystems = []
    for path in paths:
        try:
            stat = os.statvfs(path)
            filesystems.append({'path': path, 'total': stat.f_blocks * stat.f_frsize,
                                'used': (stat.f_blocks - stat.f_bfree) * stat.f_frsize,
                                'available': stat.f_bavail * stat.f_frsize})
        except OSError:
            filesystems.append({'path': path, 'total': None, 'used': None, 'available': None})
    memory = {}
    try:
        for line in (proc / 'meminfo').read_text().splitlines():
            key, value = line.split(':', 1)
            if key in ('MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'):
                memory[key] = int(value.split()[0]) * 1024
    except (OSError, ValueError, IndexError):
        memory = {}
    pressure = {}
    for resource in ('cpu', 'memory', 'io'):
        values = {}
        try:
            for line in (proc / 'pressure' / resource).read_text().splitlines():
                fields = line.split()
                if fields[0] in ('some', 'full'):
                    avg = dict(part.split('=', 1) for part in fields[1:]).get('avg10')
                    number = float(avg)
                    if 0 <= number <= 100:
                        values[fields[0]] = number
        except (OSError, ValueError, TypeError, IndexError):
            pass
        pressure[resource] = values
    disks = []
    try:
        for line in (proc / 'diskstats').read_text().splitlines():
            fields = line.split()
            if len(fields) < 14:
                continue
            name = fields[2]
            if name.startswith(('loop', 'ram', 'zram', 'nbd')) or (sys / 'class/block' / name / 'partition').exists():
                continue
            stats = [int(x) for x in fields[3:14]]
            if any(x < 0 for x in stats):
                continue
            disks.append({'name': name, 'deviceId': fields[0] + ':' + fields[1],
                          'reads': stats[0], 'readMs': stats[3], 'writes': stats[4],
                          'writeMs': stats[7], 'inFlight': stats[8], 'ioMs': stats[9]})
            if len(disks) >= 32:
                break
    except (OSError, ValueError):
        disks = []
    try:
        uptime = float((proc / 'uptime').read_text().split()[0])
    except (OSError, ValueError, IndexError):
        uptime = None
    return {'schemaVersion': 1, 'hostname': socket.gethostname().split('.', 1)[0], 'uptimeSeconds': uptime,
            'memoryAvailableBytes': memory.get('MemAvailable'),
            'memoryTotalBytes': memory.get('MemTotal'), 'pressure': pressure, 'disks': disks,
            'cpuIowait': cpu[4], 'bootId': (proc / 'sys/kernel/random/boot_id').read_text().strip(),
            'cpuTotal': sum(cpu), 'cpuIdle': cpu[3] + cpu[4], 'filesystems': filesystems}


def parse_allowed_networks(raw):
    """Comma-separated single IPs and/or CIDR networks -> a list of
    ip_network objects. Empty/unset means "no restriction" (caller treats an
    empty list as allow-all), matching this option's absence in every
    deployment before it existed."""
    return [ipaddress.ip_network(entry.strip(), strict=False) for entry in raw.split(',') if entry.strip()]


def ip_allowed(client_ip, allowed_networks):
    if not allowed_networks:
        return True
    try:
        addr = ipaddress.ip_address(client_ip)
    except ValueError:
        return False
    return any(addr in net for net in allowed_networks)


def serve():
    token = os.environ.get('HOST_AGENT_TOKEN', '')
    if len(token) < 32:
        raise SystemExit('HOST_AGENT_TOKEN must contain at least 32 characters')
    paths = json.loads(os.environ.get('HOST_FILESYSTEMS', '["/"]'))
    if not isinstance(paths, list) or any(not isinstance(p, str) or not p.startswith('/') for p in paths):
        raise SystemExit('HOST_FILESYSTEMS must be a JSON array of absolute mount paths')

    # Optional defense-in-depth on top of the bearer token. Unset/empty means
    # no network-level restriction -- the token is the only gate.
    allowed_networks = parse_allowed_networks(os.environ.get('HOST_AGENT_ALLOWED_IPS', ''))

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.connection.settimeout(5)
            supplied = self.headers.get('Authorization', '')
            if not hmac.compare_digest(supplied.encode(), ('Bearer ' + token).encode()):
                self.send_error(401)
                return
            if self.path != '/v1/resources':
                self.send_error(404)
                return
            try:
                body = json.dumps(collect(paths=paths)).encode()
            except (OSError, ValueError, IndexError):
                self.send_error(503)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            pass

    class Server(ThreadingHTTPServer):
        tls_context = None
        daemon_threads = True

        def get_request(self):
            connection, address = super().get_request()
            connection.settimeout(5)
            if not ip_allowed(address[0], allowed_networks):
                connection.close()
                raise OSError('Client address is not allowed')
            if self.tls_context:
                try:
                    connection = self.tls_context.wrap_socket(connection, server_side=True)
                except OSError:
                    connection.close()
                    raise
            return connection, address

        def verify_request(self, request, client_address):
            return ip_allowed(client_address[0], allowed_networks)

    server = Server((os.environ.get('HOST_AGENT_BIND', '127.0.0.1'),
                     int(os.environ.get('HOST_AGENT_PORT', '9108'))), Handler)
    cert, key = os.environ.get('HOST_AGENT_TLS_CERT'), os.environ.get('HOST_AGENT_TLS_KEY')
    if bool(cert) != bool(key):
        raise SystemExit('Both TLS certificate and key are required')
    if cert:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, key)
        server.tls_context = context
    server.serve_forever()


if __name__ == '__main__':
    serve()
