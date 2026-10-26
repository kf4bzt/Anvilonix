import http.client, ssl, time
from pathlib import Path
values = {}
for line in Path('/etc/anvilonix-host-agent.env').read_text().splitlines():
    if '=' in line and not line.startswith('#'):
        key, value = line.split('=', 1)
        values[key] = value.strip().strip('"').strip("'")
context = ssl.create_default_context(cafile='/etc/anvilonix-host-agent/server.crt')
for attempt in range(10):
    connection = None
    try:
        connection = http.client.HTTPSConnection(values['HOST_AGENT_BIND'], int(values.get('HOST_AGENT_PORT', '9108')), context=context, timeout=2)
        connection.request('GET', '/v1/resources', headers={'Authorization': 'Bearer ' + values['HOST_AGENT_TOKEN']})
        response = connection.getresponse()
        if response.status == 200:
            print('Local authenticated TLS health check passed.')
            break
    except Exception:
        pass
    finally:
        if connection:
            connection.close()
    time.sleep(1)
else:
    raise SystemExit('Local authenticated TLS health check failed.')
