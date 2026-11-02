import { additionalTemplates } from './additionalTemplates.js';
import { serviceOverrides } from './serviceTemplates.js';
// Built-in service templates — each is a self-contained spec that maps
// directly to Incus Control's POST /api/servers/:serverId/instances body.
// https://linuxcontainers.org/incus/docs/main/howto/instances_create/

const templates = [
  {
    id: 'nginx-web',
    name: 'Nginx Web Server',
    category: 'web',
    icon: '🌐',
    description: 'Lightweight Nginx reverse proxy and static file server. Perfect for hosting simple sites or as a gateway to other services.',
    tags: ['web', 'proxy', 'static'],
    difficulty: 'beginner',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '512MiB',
      disk: '4GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
packages:
  - nginx
runcmd:
  - systemctl enable nginx
  - systemctl start nginx
`,
      },
    },
    ports: [{ host: 8080, container: 80 }],
  },
  {
    id: 'caddy-proxy',
    name: 'Caddy Reverse Proxy',
    category: 'web',
    icon: '🔄',
    description: 'Automatic HTTPS reverse proxy with Caddy. Routes traffic to your other containers and handles TLS certificates automatically.',
    tags: ['web', 'proxy', 'tls', 'https'],
    difficulty: 'beginner',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '512MiB',
      disk: '4GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y caddy
  - systemctl enable caddy
  - systemctl start caddy
`,
      },
    },
    ports: [{ host: 80, container: 80 }, { host: 443, container: 443 }],
  },
  {
    id: 'gitea',
    name: 'Gitea Git Server',
    category: 'dev',
    icon: '🔧',
    description: 'Self-hosted lightweight Git service. Fork of Gogs with better community support. Great for private repos and CI.',
    tags: ['git', 'dev', 'ci'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 2,
      memory: '1GiB',
      disk: '10GiB',
      start: true,
      cloudInit: serviceOverrides.gitea.cloudInit,
    },
    ports: [{ host: 3000, container: 3000 }, { host: 2222, container: 2222 }],
  },
  {
    id: 'nextcloud',
    name: 'Nextcloud Hub',
    category: 'productivity',
    icon: '☁️',
    description: 'Self-hosted file sync, calendar, contacts, and collaboration platform. Replace Google Drive and Dropbox with your own instance.',
    tags: ['cloud', 'files', 'sync', 'productivity'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 2,
      memory: '2GiB',
      disk: '20GiB',
      start: true,
      cloudInit: serviceOverrides.nextcloud.cloudInit,
    },
    ports: [{ host: 8443, container: 80 }],
  },
  {
    id: 'jellyfin',
    name: 'Jellyfin Media Server',
    category: 'media',
    icon: '🎬',
    description: 'Free, open-source media server. Stream movies, TV shows, and music to any device. No tracking, no subscriptions.',
    tags: ['media', 'streaming', 'movies', 'music'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 2,
      memory: '2GiB',
      disk: '30GiB',
      start: true,
      cloudInit: serviceOverrides.jellyfin.cloudInit,
    },
    ports: [{ host: 8096, container: 8096 }],
  },
  {
    id: 'homeassistant',
    name: 'Home Assistant',
    category: 'iot',
    icon: '🏠',
    description: 'Open-source home automation platform. Control smart devices, create automations, and manage IoT from one dashboard.',
    tags: ['iot', 'smart-home', 'automation'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 2,
      memory: '1GiB',
      disk: '10GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y python3 python3-pip python3-venv
  - useradd --system --create-home --shell /bin/bash homeassistant || true
  - mkdir -p /srv/homeassistant
  - chown homeassistant:homeassistant /srv/homeassistant
  - sudo -u homeassistant bash -c "cd /srv/homeassistant && python3 -m venv . && source bin/activate && pip install homeassistant"
  - sudo -u homeassistant bash -c "cd /srv/homeassistant && source bin/activate && hass &"
`,
      },
    },
    ports: [{ host: 8123, container: 8123 }],
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL Database',
    category: 'database',
    icon: '🐘',
    description: 'Powerful open-source relational database. Use as the backend for your other services or as a standalone data store.',
    tags: ['database', 'sql', 'postgres'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '1GiB',
      disk: '15GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
packages:
  - postgresql
runcmd:
  - systemctl enable postgresql
  - systemctl start postgresql
`,
      },
    },
    ports: [{ host: 5432, container: 5432 }],
  },
  {
    id: 'redis',
    name: 'Redis Cache',
    category: 'database',
    icon: '⚡',
    description: 'In-memory key-value store. Use as a cache, message queue, or session store for your other services.',
    tags: ['database', 'cache', 'redis', 'nosql'],
    difficulty: 'beginner',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '512MiB',
      disk: '2GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
packages:
  - redis-server
runcmd:
  - systemctl enable redis-server
  - systemctl start redis-server
`,
      },
    },
    ports: [{ host: 6379, container: 6379 }],
  },
  {
    id: 'grafana',
    name: 'Grafana Dashboard',
    category: 'monitoring',
    icon: '📊',
    description: 'Visualization and analytics platform. Create dashboards from Prometheus, InfluxDB, or any data source. Pairs well with Anvilonix Monitoring.',
    tags: ['monitoring', 'dashboard', 'metrics', 'visualization'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '512MiB',
      disk: '5GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y apt-transport-https software-properties-common wget
  - wget -q -O - https://apt.grafana.com/gpg.key | gpg --dearmor -o /etc/apt/trusted.gpg.d/grafana.gpg
  - echo "deb https://apt.grafana.com stable main" > /etc/apt/sources.list.d/grafana.list
  - apt-get update
  - apt-get install -y grafana
  - systemctl enable grafana-server
  - systemctl start grafana-server
`,
      },
    },
    ports: [{ host: 3001, container: 3000 }],
  },
  {
    id: 'vaultwarden',
    name: 'Vaultwarden Password Manager',
    category: 'security',
    icon: '🔐',
    description: 'Lightweight self-hosted Bitwarden-compatible password manager. Securely store and sync passwords across all your devices.',
    tags: ['security', 'passwords', 'bitwarden'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '256MiB',
      disk: '2GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y docker.io
  - docker run -d --name vaultwarden -v /vw-data:/data -p 80:80 vaultwarden/server:latest
`,
      },
    },
    ports: [{ host: 8222, container: 80 }],
  },
  {
    id: 'wireguard',
    name: 'WireGuard VPN',
    category: 'network',
    icon: '🛡️',
    description: 'Fast, modern VPN server. Securely access your homelab from anywhere. WireGuard is simpler and faster than OpenVPN.',
    tags: ['vpn', 'network', 'security', 'wireguard'],
    difficulty: 'advanced',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '256MiB',
      disk: '2GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y wireguard qrencode
  - wg genkey | tee /etc/wireguard/server_private.key | wg pubkey > /etc/wireguard/server_public.key
  - chmod 600 /etc/wireguard/server_private.key
`,
      },
    },
    ports: [{ host: 51820, container: 51820, protocol: 'udp' }],
  },
  {
    id: 'adguard',
    name: 'AdGuard Home DNS',
    category: 'network',
    icon: '🚫',
    description: 'Network-wide ad and tracker blocking DNS server. Blocks ads for every device on your network without browser extensions.',
    tags: ['dns', 'adblock', 'network', 'privacy'],
    difficulty: 'intermediate',
    spec: {
      image: 'images:debian/12',
      type: 'container',
      profiles: ['default'],
      cpu: 1,
      memory: '256MiB',
      disk: '2GiB',
      start: true,
      cloudInit: {
        'user-data': `#cloud-config
runcmd:
  - apt-get update && apt-get install -y curl tar
  - curl -s -L https://github.com/AdguardTeam/AdGuardHome/releases/latest/download/AdGuardHome_linux_amd64.tar.gz | tar xz
  - ./AdGuardHome/AdGuardHome -s install
`,
      },
    },
    ports: [{ host: 53, container: 53 }, { host: 3002, container: 3000 }],
  },
];

const webPorts = { 'nginx-web': 80, 'caddy-proxy': 80, gitea: 3000, nextcloud: 80, jellyfin: 8096, homeassistant: 8123, grafana: 3000, vaultwarden: 80, adguard: 3000 };
export const builtinTemplates = [...templates.map(template => {
  const { cloudInit, image, ...metadata } = serviceOverrides[template.id] || {};
  return {
    ...template, ...metadata, schemaVersion: 1,
    ...(webPorts[template.id] ? { access: { scheme: 'http', containerPort: webPorts[template.id], path: '/' } } : {}),
    spec: { ...template.spec,
      image: image || `${template.spec.image}/cloud`,
      cloudInit: cloudInit || { ...template.spec.cloudInit, 'user-data': template.spec.cloudInit['user-data'].replace('#cloud-config', '#cloud-config\npackage_update: true') },
    },
  };
}), ...additionalTemplates];
