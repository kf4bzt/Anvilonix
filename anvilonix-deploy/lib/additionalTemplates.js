import { cloudConfig } from './serviceTemplates.js';

// Docker workloads use ordinary VMs: no privileged/nesting profile changes are
// required on the Incus host. Published application ports belong to the guest IP.
const vmNotes = 'Incus VM: requires a VM-capable storage pool and a default profile with a NIC. Use a LAN bridge or route to the guest subnet. After boot, check cloud-init status --long, then Refresh instance status in Deploy to discover its address. ';
const credentials = 'Generated admin credentials are in /root/anvilonix-credentials inside the guest (read through the Incus Control console). ';
const dockerInstall = `
install -d -m 0755 /etc/apt/keyrings
curl --fail --location --retry 3 https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod 0644 /etc/apt/keyrings/docker.asc
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable\\n' "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/docker.list
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
umask 077
`;
const freeDnsPort = `
# Preserve upstream DNS while releasing the guest's local DNS stub port.
install -d /etc/systemd/resolved.conf.d
printf '[Resolve]\\nDNSStubListener=no\\n' > /etc/systemd/resolved.conf.d/anvilonix.conf
ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
systemctl restart systemd-resolved
`;
function template({ id, name, category, icon, description, notes, port, path = '/', scheme = 'http', memory = '2GiB', disk = '12GiB', type = 'virtual-machine', cloudInit, inputs, hostnameInput }) {
  return { schemaVersion: 1, id, name, category, icon, description,
    tags: [category, id, ...(type === 'virtual-machine' ? ['docker', 'vm'] : [])], difficulty: inputs || !port ? 'advanced' : 'intermediate',
    notes: (type === 'virtual-machine' ? vmNotes : '') + notes,
    spec: { image: 'images:ubuntu/24.04/cloud', type, profiles: ['default'], cpu: 2, memory, disk, start: true, cloudInit },
    ports: [], ...(inputs ? { inputs } : {}),
    ...(port ? { access: { scheme, containerPort: port, path, target: 'instance', ...(hostnameInput ? { hostnameInput } : {}) } } : {}),
  };
}
function composeTemplate(options, compose, prepare = '', files = [], packages = []) {
  const dir = `/opt/anvilonix/${options.id}`;
  const config = cloudConfig(['ca-certificates', 'curl', 'openssl', ...packages], dockerInstall + `
install -d -m 0750 ${dir}
cd ${dir}
${prepare}
docker compose -f compose.json config --quiet
docker compose -f compose.json pull
docker compose -f compose.json up -d
`);
  const data = JSON.parse(config['user-data'].slice('#cloud-config\n'.length));
  data.write_files.push({ path: `${dir}/compose.json`, permissions: '0600', content: JSON.stringify(compose, null, 2) }, ...files.map(file => ({ permissions: '0600', ...file })));
  config['user-data'] = '#cloud-config\n' + JSON.stringify(data, null, 2) + '\n';
  return template({ ...options, cloudInit: config });
}
const service = (image, extra) => ({ image, restart: 'unless-stopped', ...extra });
const authEnv = { AUTHENTIK_POSTGRESQL__HOST: 'postgresql', AUTHENTIK_POSTGRESQL__NAME: 'authentik', AUTHENTIK_POSTGRESQL__USER: 'authentik', AUTHENTIK_POSTGRESQL__PASSWORD: '${PG_PASS}', AUTHENTIK_SECRET_KEY: '${AUTHENTIK_SECRET_KEY}' };
export const additionalTemplates = [
  composeTemplate({ id: 'pihole', name: 'Pi-hole', category: 'network', icon: '🕳️', description: 'Network-wide DNS filtering and ad blocking with the Pi-hole administration dashboard.', port: 80, path: '/admin/', notes: credentials + 'DNS listens on guest TCP/UDP 53, dashboard on HTTP 80. Point clients/router DNS to the guest IP after testing. DHCP is not enabled.' }, {
    services: { pihole: service('pihole/pihole:latest', { ports: ['53:53/tcp', '53:53/udp', '80:80/tcp'], environment: { TZ: 'Etc/UTC', FTLCONF_webserver_api_password: '${ADMIN_PASSWORD}', FTLCONF_dns_listeningMode: 'all' }, volumes: ['./data:/etc/pihole'] }) },
  }, freeDnsPort + `password=$(openssl rand -hex 24)
printf 'ADMIN_PASSWORD=%s\\n' "$password" > .env
printf 'Pi-hole admin password: %s\\n' "$password" > /root/anvilonix-credentials`),

  template({ id: 'hermes-agent', name: 'Hermes Agent', category: 'automation', icon: '⚕️', type: 'container', memory: '4GiB', disk: '16GiB', description: 'Nous Research Hermes Agent command-line assistant with persistent learning and messaging integrations.', notes: 'Installs the official Hermes CLI as the non-root hermes user. In the Incus Control console, run: su - hermes, then hermes setup to configure your model provider and API key; run hermes to chat. Messaging gateway setup is optional. This is a CLI service, so there is no web launch button.', cloudInit: cloudConfig(['ca-certificates', 'curl', 'git', 'sudo', 'python3', 'python3-venv'], `
id hermes >/dev/null 2>&1 || useradd --create-home --shell /bin/bash hermes
curl --fail --location --retry 3 https://hermes-agent.nousresearch.com/install.sh -o /tmp/hermes-install.sh
install -o hermes -g hermes -m 0700 /tmp/hermes-install.sh /home/hermes/install.sh
runuser -l hermes -c 'bash /home/hermes/install.sh --non-interactive'
`) }),

  composeTemplate({ id: 'uptime-kuma', name: 'Uptime Kuma', category: 'monitoring', icon: '💓', description: 'Self-hosted uptime monitoring, notifications and status pages for your homelab.', port: 3001, notes: 'Open HTTP port 3001 after installation to create your administrator account. Monitoring data persists in the guest data directory.' }, {
    services: { kuma: service('louislam/uptime-kuma:2', { ports: ['3001:3001'], volumes: ['./data:/app/data'] }) },
  }),

  template({ id: 'cloudflared', name: 'Cloudflared', category: 'network', icon: '☁️', type: 'container', memory: '512MiB', disk: '4GiB', description: 'Cloudflare Tunnel connector for publishing services through your Cloudflare account.', notes: 'Installs cloudflared only; no tunnel is opened automatically. Create a tunnel in Cloudflare Zero Trust, then in the guest console run: cloudflared service install <YOUR_TUNNEL_TOKEN>. Configure origin URLs in Cloudflare. Keep the token private. This outbound connector has no local web dashboard or published ports.', cloudInit: cloudConfig(['ca-certificates', 'curl', 'gnupg'], `
install -d -m 0755 /usr/share/keyrings
curl --fail --location --retry 3 https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
printf 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main\\n' > /etc/apt/sources.list.d/cloudflared.list
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y cloudflared
`) }),

  composeTemplate({ id: 'n8n', name: 'n8n', category: 'automation', icon: '🔀', description: 'Workflow automation with integrations, webhooks and a visual workflow editor.', port: 5678, disk: '16GiB', notes: 'Create the owner account on HTTP port 5678. This LAN trial uses SQLite and N8N_SECURE_COOKIE=false for HTTP access. Before remote use configure HTTPS, N8N_SECURE_COOKIE=true, N8N_HOST, N8N_PROTOCOL and WEBHOOK_URL in the guest compose.json and recreate the service. Persistent encryption key and data are in the n8n_data volume.' }, {
    services: { n8n: service('docker.n8n.io/n8nio/n8n:2.42.5', { ports: ['5678:5678'], environment: { TZ: 'Etc/UTC', GENERIC_TIMEZONE: 'Etc/UTC', N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'true', N8N_SECURE_COOKIE: 'false' }, volumes: ['n8n_data:/home/node/.n8n'] }) }, volumes: { n8n_data: {} },
  }),

  composeTemplate({ id: 'technitium-dns', name: 'Technitium DNS', category: 'network', icon: '🌐', description: 'Recursive and authoritative DNS server with block lists and a web management console.', port: 5380, notes: credentials + 'Login as admin on HTTP 5380. DNS listens on guest TCP/UDP 53. Test before changing router DNS. DHCP, DoH, DoT and DoQ require separate network/TLS configuration.' }, {
    services: { dns: service('technitium/dns-server:latest', { ports: ['5380:5380', '53:53/udp', '53:53/tcp'], environment: { DNS_SERVER_DOMAIN: 'dns.home.arpa', DNS_SERVER_ADMIN_PASSWORD: '${ADMIN_PASSWORD}' }, volumes: ['./data:/etc/dns'] }) },
  }, freeDnsPort + `password=$(openssl rand -hex 24)
printf 'ADMIN_PASSWORD=%s\\n' "$password" > .env
printf 'Technitium username: admin\\nPassword: %s\\n' "$password" > /root/anvilonix-credentials`),

  composeTemplate({ id: 'homarr', name: 'Homarr', category: 'productivity', icon: '🏡', description: 'Customizable homelab dashboard with application shortcuts, integrations and widgets.', port: 7575, notes: 'Complete onboarding on HTTP 7575. Encryption key is generated in the guest .env; back it up with appdata. Docker socket access is not enabled; add integrations explicitly.' }, {
    services: { homarr: service('ghcr.io/homarr-labs/homarr:latest', { ports: ['7575:7575'], environment: { SECRET_ENCRYPTION_KEY: '${SECRET_ENCRYPTION_KEY}' }, volumes: ['./appdata:/appdata'] }) },
  }, `printf 'SECRET_ENCRYPTION_KEY=%s\\n' "$(openssl rand -hex 32)" > .env`),

  composeTemplate({ id: 'forgejo', name: 'Forgejo', category: 'dev', icon: '🔥', description: 'Community-driven Git hosting with repositories, issues, pull requests and collaboration.', port: 3000, disk: '20GiB', notes: 'Complete the Forgejo installer on HTTP 3000 and create an administrator. SQLite and repositories persist in /data. Git SSH uses guest port 2222. Set the public root URL and SSH port in the installer to match your routing.' }, {
    services: { forgejo: service('codeberg.org/forgejo/forgejo:16', { ports: ['3000:3000', '2222:22'], environment: { USER_UID: '1000', USER_GID: '1000' }, volumes: ['./data:/data'] }) },
  }, 'install -d -o 1000 -g 1000 data'),

  composeTemplate({ id: 'syncthing', name: 'Syncthing', category: 'productivity', icon: '🔄', description: 'Private peer-to-peer file synchronization across your computers and servers.', port: 8384, disk: '24GiB', notes: credentials + 'Login as admin on HTTP 8384. Uses guest host networking for LAN discovery (UDP 21027) and sync TCP/UDP 22000. Pair devices in the dashboard; add storage/mounts through Incus Control as needed.' }, {
    services: { syncthing: service('syncthing/syncthing:latest', { network_mode: 'host', environment: { STGUIADDRESS: '0.0.0.0:8384', PUID: '1000', PGID: '1000' }, volumes: ['./data:/var/syncthing'] }) },
  }, `install -d -o 1000 -g 1000 data
password=$(openssl rand -hex 24)
docker run --rm --user 1000:1000 --entrypoint /bin/syncthing -v "$PWD/data:/var/syncthing" syncthing/syncthing:latest generate --home=/var/syncthing/config --gui-user=admin --gui-password="$password"
printf 'Syncthing username: admin\\nPassword: %s\\n' "$password" > /root/anvilonix-credentials`),

  template({ id: 'netbird', name: 'NetBird Server', category: 'network', icon: '🕊️', memory: '4GiB', disk: '20GiB', description: 'Full self-hosted NetBird management, signal, relay and dashboard stack with built-in user management.', port: 443, scheme: 'https', hostnameInput: 'NETBIRD_DOMAIN', inputs: [{ name: 'NETBIRD_DOMAIN', label: 'NetBird public domain', type: 'domain' }, { name: 'NETBIRD_LETSENCRYPT_EMAIL', label: "Let's Encrypt email", type: 'email' }], notes: 'Before deployment, point your public DNS name to this server and route TCP 80/443 and UDP 3478 to the guest (the VM address may need a reservation). Uses the official unattended installer and included Traefik TLS proxy. Open your HTTPS domain to create the first owner. No external identity provider is required. Automatic public service proxy is disabled. Installer-generated configuration and data remain in /opt/anvilonix/netbird.', cloudInit: cloudConfig(['ca-certificates', 'curl', 'openssl'], dockerInstall + `
. /etc/anvilonix/inputs.env
install -d -m 0750 /opt/anvilonix/netbird
cd /opt/anvilonix/netbird
curl --fail --location --retry 3 https://github.com/netbirdio/netbird/releases/latest/download/getting-started.sh -o install.sh
export NETBIRD_NON_INTERACTIVE=true NETBIRD_REVERSE_PROXY_TYPE=0 NETBIRD_ENABLE_PROXY=false NETBIRD_ENABLE_CROWDSEC=false
bash install.sh
`) }),

  composeTemplate({ id: 'authentik', name: 'Authentik', category: 'security', icon: '🔑', memory: '4GiB', disk: '20GiB', description: 'Identity provider for single sign-on, OAuth2, OpenID Connect and SAML applications.', port: 9000, notes: credentials + 'Login as akadmin on HTTP 9000 (HTTPS is also available on 9443). PostgreSQL and worker are included. Configure your public HTTPS URL, email and identity providers before integrating applications. Outposts are managed manually; Docker socket mounting is not enabled.' }, {
    services: {
      postgresql: service('postgres:16-alpine', { environment: { POSTGRES_DB: 'authentik', POSTGRES_USER: 'authentik', POSTGRES_PASSWORD: '${PG_PASS}' }, volumes: ['database:/var/lib/postgresql/data'], healthcheck: { test: ['CMD-SHELL', 'pg_isready -d authentik -U authentik'], interval: '10s', timeout: '5s', retries: 10 } }),
      server: service('ghcr.io/goauthentik/server:2026.8.3', { command: 'server', environment: authEnv, depends_on: { postgresql: { condition: 'service_healthy' } }, ports: ['9000:9000', '9443:9443'], volumes: ['./data:/data', './custom-templates:/templates'], shm_size: '512mb' }),
      worker: service('ghcr.io/goauthentik/server:2026.8.3', { command: 'worker', environment: { ...authEnv, AUTHENTIK_BOOTSTRAP_PASSWORD: '${ADMIN_PASSWORD}' }, depends_on: { postgresql: { condition: 'service_healthy' } }, user: 'root', volumes: ['./data:/data', './certs:/certs', './custom-templates:/templates'], shm_size: '512mb' }),
    }, volumes: { database: {} },
  }, `password=$(openssl rand -hex 24)
printf 'PG_PASS=%s\\nAUTHENTIK_SECRET_KEY=%s\\nADMIN_PASSWORD=%s\\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 48)" "$password" > .env
printf 'Authentik username: akadmin\\nPassword: %s\\n' "$password" > /root/anvilonix-credentials`),

  composeTemplate({ id: 'traefik', name: 'Traefik', category: 'web', icon: '🚦', description: 'Reverse proxy and ingress router with a protected dashboard and file-based routing configuration.', port: 8080, path: '/dashboard/', notes: credentials + 'Dashboard uses admin credentials on HTTP 8080. Reverse-proxy entrypoints are guest 80 and 443. Add routes and TLS settings in /opt/anvilonix/traefik/dynamic. File provider is enabled; Docker socket discovery is not enabled. Configure trusted HTTPS before remote dashboard access.' }, {
    services: { traefik: service('traefik:v3.7', { ports: ['80:80', '443:443', '8080:8080'], command: ['--api.dashboard=true', '--api.insecure=false', '--entrypoints.web.address=:80', '--entrypoints.websecure.address=:443', '--entrypoints.admin.address=:8080', '--providers.file.directory=/dynamic', '--providers.file.watch=true'], volumes: ['./dynamic:/dynamic:ro', './users:/etc/traefik/users:ro', './certs:/certs:ro'] }) },
  }, `install -d dynamic certs
password=$(openssl rand -hex 24)
htpasswd -bnB admin "$password" > users
chmod 0644 users
printf 'Traefik username: admin\\nPassword: %s\\n' "$password" > /root/anvilonix-credentials`, [{ path: '/opt/anvilonix/traefik/dynamic/dashboard.yml', permissions: '0644', content: `http:
  routers:
    dashboard:
      rule: PathPrefix(\`/api\`) || PathPrefix(\`/dashboard\`)
      entryPoints: [admin]
      service: api@internal
      middlewares: [dashboard-auth]
  middlewares:
    dashboard-auth:
      basicAuth:
        usersFile: /etc/traefik/users
` }], ['apache2-utils']),

  composeTemplate({ id: 'npmplus', name: 'NPMplus', category: 'web', icon: '🧭', description: 'Nginx Proxy Manager fork with a graphical reverse-proxy and certificate management interface.', port: 81, notes: 'Open HTTP 81 to create the initial administrator in the setup wizard. Proxy traffic uses guest TCP 80/443 and UDP 443 for HTTP/3. Uses the upstream-recommended host networking inside its dedicated VM. Configure your domains, upstream services and certificates in the dashboard.' }, {
    services: { npmplus: service('docker.io/zoeyvid/npmplus:latest', { network_mode: 'host', cap_drop: ['ALL'], cap_add: ['NET_BIND_SERVICE', 'SETGID'], security_opt: ['no-new-privileges:true'], environment: { TZ: 'Etc/UTC' }, volumes: ['./data:/data'] }) },
  }),
];
