// Load Balancer type templates — each defines the instance profile, default ports, and config.

export const LOAD_BALANCER_TEMPLATES = [
  {
    id: 'traefik',
    name: 'Traefik',
    description: 'Modern reverse proxy with automatic HTTPS (Let\'s Encrypt), Docker/Incus provider, dashboard',
    icon: '🔷',
    category: 'L7 (HTTP/HTTPS)',
    recommendedImage: 'docker.io/traefik:latest',
    defaultPorts: [
      { hostPort: 80, containerPort: 80, protocol: 'tcp', description: 'HTTP' },
      { hostPort: 443, containerPort: 443, protocol: 'tcp', description: 'HTTPS' },
      { hostPort: 8080, containerPort: 8080, protocol: 'tcp', description: 'Dashboard (optional)' },
    ],
    defaultConfig: {
      cpu: '1',
      memory: '512MiB',
      disk: '2GiB',
    },
    envVars: [
      { key: 'TRAEFIK_API_DASHBOARD', value: 'true', description: 'Enable dashboard' },
      { key: 'TRAEFIK_PROVIDERS_DOCKER', value: 'true', description: 'Docker provider' },
      { key: 'TRAEFIK_PROVIDERS_DOCKER_ENDPOINT', value: 'unix:///var/run/docker.sock', description: 'Docker socket' },
      { key: 'TRAEFIK_ENTRYPOINTS_WEB_ADDRESS', value: ':80', description: 'HTTP entrypoint' },
      { key: 'TRAEFIK_ENTRYPOINTS_WEBSECURE_ADDRESS', value: ':443', description: 'HTTPS entrypoint' },
      { key: 'TRAEFIK_CERTIFICATESRESOLVERS_LE_ACME_EMAIL', value: '', description: 'ACME email (required for TLS)' },
      { key: 'TRAEFIK_CERTIFICATESRESOLVERS_LE_ACME_STORAGE', value: '/data/acme.json', description: 'ACME storage path' },
    ],
    volumes: [
      { hostPath: '/var/run/docker.sock', containerPath: '/var/run/docker.sock', description: 'Docker socket for provider' },
      { hostPath: '/etc/traefik/acme.json', containerPath: '/data/acme.json', description: 'ACME certificates' },
    ],
    profileConfig: {
      'security.nesting': 'true',
      'security.privileged': 'false',
    },
    healthCheck: { path: '/api/overview', port: 8080, interval: '10s' },
    docsUrl: 'https://doc.traefik.io/traefik/',
  },
  {
    id: 'nginx',
    name: 'NGINX',
    description: 'High-performance web server and reverse proxy, battle-tested, extensive module ecosystem',
    icon: '🟢',
    category: 'L7 (HTTP/HTTPS)',
    recommendedImage: 'docker.io/nginx:alpine',
    defaultPorts: [
      { hostPort: 80, containerPort: 80, protocol: 'tcp', description: 'HTTP' },
      { hostPort: 443, containerPort: 443, protocol: 'tcp', description: 'HTTPS' },
    ],
    defaultConfig: {
      cpu: '1',
      memory: '256MiB',
      disk: '1GiB',
    },
    envVars: [],
    volumes: [
      { hostPath: '/etc/nginx/nginx.conf', containerPath: '/etc/nginx/nginx.conf', description: 'Main config (read-only)' },
      { hostPath: '/etc/nginx/conf.d', containerPath: '/etc/nginx/conf.d', description: 'Site configs' },
      { hostPath: '/etc/nginx/certs', containerPath: '/etc/nginx/certs', description: 'TLS certificates' },
    ],
    profileConfig: {},
    healthCheck: { path: '/health', port: 80, interval: '10s' },
    docsUrl: 'https://nginx.org/en/docs/',
  },
  {
    id: 'haproxy',
    name: 'HAProxy',
    description: 'Fast, reliable L4/L7 load balancer with advanced health checks, stick tables, and runtime API',
    icon: '🟠',
    category: 'L4/L7 (TCP/HTTP)',
    recommendedImage: 'docker.io/haproxy:latest',
    defaultPorts: [
      { hostPort: 80, containerPort: 80, protocol: 'tcp', description: 'HTTP' },
      { hostPort: 443, containerPort: 443, protocol: 'tcp', description: 'HTTPS' },
      { hostPort: 8404, containerPort: 8404, protocol: 'tcp', description: 'Stats socket (optional)' },
    ],
    defaultConfig: {
      cpu: '1',
      memory: '256MiB',
      disk: '1GiB',
    },
    envVars: [],
    volumes: [
      { hostPath: '/etc/haproxy/haproxy.cfg', containerPath: '/usr/local/etc/haproxy/haproxy.cfg', description: 'Main config (read-only)' },
      { hostPath: '/etc/haproxy/certs', containerPath: '/etc/haproxy/certs', description: 'TLS certificates' },
    ],
    profileConfig: {},
    healthCheck: { path: '/', port: 80, interval: '10s' },
    docsUrl: 'https://www.haproxy.org/documentation.html',
  },
  {
    id: 'caddy',
    name: 'Caddy',
    description: 'Automatic HTTPS with zero config, simple Caddyfile, great for small-to-medium deployments',
    icon: '🔵',
    category: 'L7 (HTTP/HTTPS)',
    recommendedImage: 'docker.io/caddy:latest',
    defaultPorts: [
      { hostPort: 80, containerPort: 80, protocol: 'tcp', description: 'HTTP' },
      { hostPort: 443, containerPort: 443, protocol: 'tcp', description: 'HTTPS' },
      { hostPort: 2019, containerPort: 2019, protocol: 'tcp', description: 'Admin API (optional)' },
    ],
    defaultConfig: {
      cpu: '1',
      memory: '256MiB',
      disk: '1GiB',
    },
    envVars: [
      { key: 'CADDY_ADMIN', value: ':2019', description: 'Admin API endpoint' },
    ],
    volumes: [
      { hostPath: '/etc/caddy/Caddyfile', containerPath: '/etc/caddy/Caddyfile', description: 'Caddyfile config' },
      { hostPath: '/data/caddy', containerPath: '/data', description: 'Certificates and data' },
      { hostPath: '/config/caddy', containerPath: '/config', description: 'Caddy config' },
    ],
    profileConfig: {},
    healthCheck: { path: '/', port: 80, interval: '10s' },
    docsUrl: 'https://caddyserver.com/docs/',
  },
  {
    id: 'custom',
    name: 'Custom',
    description: 'Bring your own image and configuration — full control over the load balancer',
    icon: '⚙️',
    category: 'Custom',
    recommendedImage: '',
    defaultPorts: [],
    defaultConfig: {
      cpu: '1',
      memory: '256MiB',
      disk: '1GiB',
    },
    envVars: [],
    volumes: [],
    profileConfig: {},
    healthCheck: { path: '/', port: 80, interval: '10s' },
    docsUrl: '',
  },
];

export function getTemplate(id) {
  return LOAD_BALANCER_TEMPLATES.find(t => t.id === id);
}

export function getTemplateIds() {
  return LOAD_BALANCER_TEMPLATES.map(t => t.id);
}