// Installation scripts are delivered as files so cloud-init executes one fail-fast
// process. An HTTP response is not treated as proof these scripts completed.
export function cloudConfig(packages, script) {
  return { 'user-data': '#cloud-config\n' + JSON.stringify({
    package_update: true,
    packages,
    write_files: [{ path: '/usr/local/sbin/anvilonix-install', permissions: '0700', content: '#!/bin/bash\nset -euo pipefail\n' + script }],
    runcmd: [['bash', '/usr/local/sbin/anvilonix-install']],
  }, null, 2) + '\n' };
}

export const serviceOverrides = {
  gitea: {
    notes: 'After cloud-init finishes, open HTTP on host port 3000 to complete the Gitea installer and create your admin account. Uses SQLite and persistent systemd service; built-in SSH listens on 2222. Supports amd64 and arm64.',
    ports: [{ host: 3000, container: 3000 }, { host: 2222, container: 2222 }],
    cloudInit: cloudConfig(['ca-certificates', 'curl', 'git', 'sqlite3'], `
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) echo 'Unsupported Gitea architecture' >&2; exit 1;; esac
version=28.1.0
url="https://dl.gitea.com/gitea/$version/gitea-$version-linux-$arch"
curl --fail --location --retry 3 "$url" -o /tmp/gitea
curl --fail --location --retry 3 "$url.sha256" -o /tmp/gitea.sha256
expected=$(awk '{print $1}' /tmp/gitea.sha256)
printf '%s  /tmp/gitea\\n' "$expected" | sha256sum --check
install -m 0755 /tmp/gitea /usr/local/bin/gitea
id git >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/git --shell /bin/bash git
install -d -o git -g git -m 0750 /var/lib/gitea /var/lib/gitea/custom /var/lib/gitea/data /var/lib/gitea/log /etc/gitea
cat > /etc/gitea/app.ini <<'INI'
RUN_USER = git
[database]
DB_TYPE = sqlite3
PATH = /var/lib/gitea/data/gitea.db
[server]
APP_DATA_PATH = /var/lib/gitea/data
HTTP_PORT = 3000
START_SSH_SERVER = true
SSH_PORT = 2222
SSH_LISTEN_PORT = 2222
INI
chown git:git /etc/gitea/app.ini
chmod 0640 /etc/gitea/app.ini
cat > /etc/systemd/system/gitea.service <<'UNIT'
[Unit]
Description=Gitea
After=network-online.target
Wants=network-online.target
[Service]
User=git
Group=git
WorkingDirectory=/var/lib/gitea
Environment=USER=git HOME=/home/git GITEA_WORK_DIR=/var/lib/gitea
ExecStart=/usr/local/bin/gitea web --config /etc/gitea/app.ini
Restart=on-failure
RestartSec=5
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now gitea
`),
  },
  nextcloud: {
    image: 'images:ubuntu/24.04/cloud',
    notes: 'Installs Nextcloud 33 with Apache, PHP 8.3 and MariaDB. Open HTTP (not HTTPS) on host port 8443 after cloud-init completes, then create your admin account in the setup wizard. Database credentials are generated inside the guest and pre-filled. Configure HTTPS before remote access.',
    cloudInit: cloudConfig(['apache2', 'mariadb-server', 'libapache2-mod-php8.3', 'php8.3-cli', 'php8.3-mysql', 'php8.3-zip', 'php8.3-gd', 'php8.3-mbstring', 'php8.3-curl', 'php8.3-xml', 'php8.3-intl', 'php8.3-bcmath', 'php8.3-gmp', 'php8.3-apcu', 'curl', 'unzip', 'ca-certificates', 'openssl'], `
curl --fail --location --retry 3 https://download.nextcloud.com/server/releases/latest-33.zip -o /tmp/nextcloud.zip
curl --fail --location --retry 3 https://download.nextcloud.com/server/releases/latest-33.zip.sha256 -o /tmp/nextcloud.sha256
expected=$(awk '{print $1}' /tmp/nextcloud.sha256)
printf '%s  /tmp/nextcloud.zip\\n' "$expected" | sha256sum --check
unzip -q /tmp/nextcloud.zip -d /var/www
install -d -o www-data -g www-data -m 0750 /var/lib/nextcloud-data
cat > /etc/mysql/mariadb.conf.d/60-nextcloud.cnf <<'DBCONF'
[mysqld]
transaction-isolation=READ-COMMITTED
binlog-format=ROW
DBCONF
systemctl enable mariadb
systemctl restart mariadb
dbpass=$(openssl rand -hex 32)
mariadb <<SQL
CREATE DATABASE nextcloud CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'nextcloud'@'localhost' IDENTIFIED BY '$dbpass';
GRANT ALL PRIVILEGES ON nextcloud.* TO 'nextcloud'@'localhost';
SQL
cat > /var/www/nextcloud/config/autoconfig.php <<PHP
<?php
\\$AUTOCONFIG = array(
  'dbtype' => 'mysql', 'dbname' => 'nextcloud', 'dbuser' => 'nextcloud',
  'dbpass' => '$dbpass', 'dbhost' => 'localhost',
  'directory' => '/var/lib/nextcloud-data'
);
PHP
chown -R www-data:www-data /var/www/nextcloud
chmod 0640 /var/www/nextcloud/config/autoconfig.php
cat > /etc/apache2/sites-available/nextcloud.conf <<'APACHE'
<VirtualHost *:80>
  DocumentRoot /var/www/nextcloud
  <Directory /var/www/nextcloud>
    Require all granted
    AllowOverride All
    Options FollowSymLinks
  </Directory>
</VirtualHost>
APACHE
printf 'memory_limit=512M\\nupload_max_filesize=512M\\npost_max_size=512M\\napc.enable_cli=1\\n' > /etc/php/8.3/apache2/conf.d/99-nextcloud.ini
cp /etc/php/8.3/apache2/conf.d/99-nextcloud.ini /etc/php/8.3/cli/conf.d/99-nextcloud.ini
printf '*/5 * * * * www-data php -f /var/www/nextcloud/cron.php\\n' > /etc/cron.d/nextcloud
a2dissite 000-default
a2ensite nextcloud
a2enmod rewrite headers env dir mime
systemctl enable apache2
systemctl restart apache2
rm /tmp/nextcloud.zip
`),
  },
  jellyfin: {
    notes: 'After cloud-init finishes, open HTTP on host port 8096 to create the admin account and add media libraries. Media mounts and GPU passthrough are configured separately in Incus Control. Uses the signed Jellyfin APT repository for the guest architecture.',
    cloudInit: cloudConfig(['ca-certificates', 'curl', 'gnupg'], `
install -d -m 0755 /etc/apt/keyrings
curl --fail --location --retry 3 https://repo.jellyfin.org/jellyfin_team.gpg.key -o /tmp/jellyfin.key
gpg --batch --yes --dearmor -o /etc/apt/keyrings/jellyfin.gpg /tmp/jellyfin.key
chmod 0644 /etc/apt/keyrings/jellyfin.gpg
arch=$(dpkg --print-architecture)
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main\\n' "$arch" > /etc/apt/sources.list.d/jellyfin.list
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y jellyfin
systemctl enable --now jellyfin
`),
  },
};
