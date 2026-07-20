# Homepage Bookmarks - Docker Compose Setup

Docker Compose makes it easy to manage the containerized app with a single configuration file.

## Quick Start

### 1. Build and Start
```bash
cd /home/kf4bzt/homelab/homepage-bookmarks
docker-compose up -d
```

### 2. Verify It's Running
```bash
docker-compose ps
docker-compose logs -f homepage-bookmarks
```

### 3. Test the App
```bash
curl http://localhost:3000/api/auth/check
```

### 4. Open in Browser
- **URL:** http://localhost:3000
- **Username:** admin
- **Password:** password

## Docker Compose Commands

### Start the app
```bash
docker-compose up -d
```

### Stop the app
```bash
docker-compose stop
```

### Restart the app
```bash
docker-compose restart
```

### View logs
```bash
docker-compose logs -f homepage-bookmarks
```

### Remove everything (keeps data)
```bash
docker-compose down
```

### Remove everything including volumes
```bash
docker-compose down -v
```

### Rebuild image
```bash
docker-compose build
docker-compose up -d
```

### Scale services (not applicable for this app, but for reference)
```bash
docker-compose up -d --scale homepage-bookmarks=1
```

## Configuration

### Ports
Currently exposed on port 3000. To change:

```yaml
ports:
  - "8080:3000"  # Access on http://localhost:8080
```

### Data Persistence
All data is stored in the `./data` directory:
- `data/users.json` — User accounts
- `data/bookmarks.json` — Bookmarks

To back up:
```bash
cp -r data data-backup-$(date +%Y%m%d)
```

### Config File
The `config.json` is mounted as read-only:
```yaml
volumes:
  - ./config.json:/app/config.json:ro
```

To update configuration:
1. Edit `config.json` on the host
2. Restart the container: `docker-compose restart`

## Health Checks

The container includes a health check that:
- Runs every 30 seconds
- Fails after 3 retries
- Times out after 10 seconds
- Starts checking after 10 seconds

Check health status:
```bash
docker-compose ps
docker inspect --format='{{.State.Health.Status}}' homepage-bookmarks
```

## Networking

The service uses a bridge network called `homelab`. To connect other services:

```yaml
# In another service's docker-compose.yml
services:
  other-service:
    networks:
      - homelab

networks:
  homelab:
    external: true  # Use existing network
```

Then from other containers:
```bash
curl http://homepage-bookmarks:3000/api/auth/check
```

## Multi-Machine Deployment

### On your homelab machine (192.168.1.168):

```bash
# Build image
docker-compose build

# Start service
docker-compose up -d

# Verify
docker-compose ps
```

### Access from another machine:
```bash
# From any machine on your network
curl http://192.168.1.168:3000/api/bookmarks
```

## Production Considerations

### 1. Resource Limits
Add to `docker-compose.yml`:

```yaml
services:
  homepage-bookmarks:
    deploy:
      resources:
        limits:
          cpus: '0.5'
          memory: 256M
        reservations:
          cpus: '0.25'
          memory: 128M
```

### 2. Secure Environment
Store secrets in `.env` file:

```bash
# .env
SESSION_SECRET=your-secure-random-string-here
ADMIN_PASSWORD=secure-password
```

Then reference in docker-compose.yml:

```yaml
environment:
  - SESSION_SECRET=${SESSION_SECRET}
```

### 3. Log Rotation
Add to docker-compose.yml:

```yaml
services:
  homepage-bookmarks:
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"
```

### 4. Reverse Proxy (Nginx)
Create `nginx.conf`:

```nginx
upstream homepage {
  server homepage-bookmarks:3000;
}

server {
  listen 80;
  server_name bookmarks.local;

  location / {
    proxy_pass http://homepage;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
  }
}
```

Add to docker-compose.yml:

```yaml
services:
  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      - homepage-bookmarks
    networks:
      - homelab
```

## Troubleshooting

### Container won't start
```bash
docker-compose logs homepage-bookmarks
```

### Port already in use
```bash
lsof -i :3000
kill -9 <PID>
docker-compose up -d
```

### Can't access from other machine
```bash
# Check if listening on all interfaces
docker exec homepage-bookmarks netstat -tuln | grep 3000

# Check firewall
sudo ufw allow 3000/tcp

# Test connectivity
telnet 192.168.1.168 3000
```

### Data not persisting
Check volume mount:
```bash
docker inspect homepage-bookmarks | grep -A 5 Mounts
```

Ensure `./data` directory exists:
```bash
mkdir -p data
docker-compose restart
```

## Advanced: Full Stack Example

Deploy with database (PostgreSQL) if needed:

```yaml
version: '3.8'

services:
  homepage-bookmarks:
    build: .
    ports:
      - "3000:3000"
    depends_on:
      - db
    environment:
      - DATABASE_URL=postgresql://user:pass@db:5432/bookmarks
    networks:
      - homelab

  db:
    image: postgres:15-alpine
    environment:
      - POSTGRES_USER=user
      - POSTGRES_PASSWORD=pass
      - POSTGRES_DB=bookmarks
    volumes:
      - db_data:/var/lib/postgresql/data
    networks:
      - homelab

volumes:
  db_data:

networks:
  homelab:
    driver: bridge
```

## Backup and Restore

### Backup data
```bash
docker-compose exec -T homepage-bookmarks tar czf - /app/data > backup.tar.gz
```

### Restore data
```bash
cat backup.tar.gz | docker-compose exec -T homepage-bookmarks tar xzf -
```

## Stop and Cleanup

### Temporary stop (keeps containers)
```bash
docker-compose stop
docker-compose start  # Resume later
```

### Full cleanup (remove containers, keep volumes)
```bash
docker-compose down
```

### Full cleanup (remove everything)
```bash
docker-compose down -v
rm -rf data
```

## Tips

1. **Use `.env` file** for secrets (don't commit to git)
2. **Always backup data** before major updates
3. **Monitor logs** regularly: `docker-compose logs -f`
4. **Update images** periodically: `docker-compose build --no-cache`
5. **Test on staging** before production changes
