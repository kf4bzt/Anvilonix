# Homepage Bookmarks

Self-hosted bookmark dashboard for homelab with dark/neon UI, multi-user auth, and drag-and-drop reordering.

## Quick Start

### Prerequisites

- Node.js 16+ (18+ recommended)
- npm or yarn
- Basic knowledge of command line

### Local Setup

1. Clone the repository and navigate to the directory:
   ```bash
   cd homepage-bookmarks
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Initialize the admin account (first run only):
   ```bash
   npm run init
   ```
   Follow the prompts to create your admin username and password.

4. Start the server:
   ```bash
   npm start
   ```

5. Open your browser and navigate to `http://localhost:3000`

6. Log in with your admin credentials

## Docker Deployment

### Build Docker Image

```bash
docker build -t homepage-bookmarks:latest .
```

### Run Docker Container

```bash
# Basic run
docker run -p 3000:3000 -v homepage-bookmarks-data:/app/data homepage-bookmarks:latest

# Run with config mount
docker run -p 3000:3000 \
  -v homepage-bookmarks-data:/app/data \
  -v $(pwd)/config.json:/app/config.json \
  homepage-bookmarks:latest

# Run in background with restart policy
docker run -d \
  --name homepage-bookmarks \
  --restart unless-stopped \
  -p 3000:3000 \
  -v homepage-bookmarks-data:/app/data \
  -v $(pwd)/config.json:/app/config.json \
  homepage-bookmarks:latest
```

### Docker Compose

Create a `docker-compose.yml`:

```yaml
version: '3.8'

services:
  homepage-bookmarks:
    image: homepage-bookmarks:latest
    build:
      context: .
      dockerfile: Dockerfile
    container_name: homepage-bookmarks
    ports:
      - "3000:3000"
    volumes:
      - homepage-bookmarks-data:/app/data
      - ./config.json:/app/config.json:ro
    restart: unless-stopped
    environment:
      NODE_ENV: production

volumes:
  homepage-bookmarks-data:
```

Run with:
```bash
docker-compose up -d
```

## Systemd Service Setup

### Installation

1. Copy the service file:
   ```bash
   sudo cp systemd/homepage-bookmarks.service /etc/systemd/system/
   ```

2. Create the application directory:
   ```bash
   sudo mkdir -p /opt/homepage-bookmarks
   ```

3. Copy your application files:
   ```bash
   sudo cp -r . /opt/homepage-bookmarks/
   sudo chown -R homelab:homelab /opt/homepage-bookmarks
   ```

4. Install dependencies:
   ```bash
   cd /opt/homepage-bookmarks
   sudo -u homelab npm install --only=production
   ```

### Managing the Service

Enable and start the service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable homepage-bookmarks
sudo systemctl start homepage-bookmarks
```

Check service status:
```bash
sudo systemctl status homepage-bookmarks
```

View logs:
```bash
sudo journalctl -u homepage-bookmarks -f
```

Restart the service:
```bash
sudo systemctl restart homepage-bookmarks
```

Stop the service:
```bash
sudo systemctl stop homepage-bookmarks
```

## Configuration

### Configuration File: config.json

Create or edit `config.json` in the root directory:

```json
{
  "port": 3000,
  "sessionSecret": "your-random-32-character-secret-string-here!!",
  "dataDir": "./data",
  "sessionExpiry": 604800000
}
```

**Configuration fields:**

- **port** (number): HTTP port to listen on. Default: `3000`
- **sessionSecret** (string): Secret key for signing session cookies. Generate a random 32+ character string. **IMPORTANT: Change this in production!**
- **dataDir** (string): Directory where user and bookmark data is stored. Default: `./data`. Should be persisted in Docker/systemd deployments.
- **sessionExpiry** (number): Session cookie expiry time in milliseconds. Default: `604800000` (7 days)

### Environment Variables

No environment variables required. All configuration is via `config.json`.

### Data Storage

Data is stored in JSON files within the `dataDir`:

- **data/users.json**: User account information with hashed passwords
  ```json
  {
    "username": {
      "password": "$2b$10$...(bcrypt hash)...",
      "created": "2026-07-20T12:34:56.789Z"
    }
  }
  ```

- **data/bookmarks.json**: All bookmarks organized by user and category
  ```json
  {
    "username": {
      "category1": [
        {
          "id": "uuid-here",
          "title": "Example",
          "url": "https://example.com",
          "description": "Optional description",
          "favorite": false,
          "order": 0
        }
      ]
    }
  }
```

## Features

### User Management

- **Multi-user accounts**: Each user has isolated bookmarks and preferences
- **Secure authentication**: Passwords hashed with bcrypt (cost factor 10)
- **Session-based auth**: Signed cookies with configurable expiry
- **Role support**: Admin and viewer roles for future expansion

### Bookmark Organization

- **Categories**: Organize bookmarks into custom categories
- **Drag-and-drop reordering**: Intuitive UI for organizing bookmarks and categories
- **Favorites**: Mark important bookmarks as favorites
- **Search**: Full-text search across bookmark titles and descriptions
- **Edit/delete**: Modify or remove bookmarks and categories

### UI Features

- **Dark/Neon theme**: Modern dark interface with neon accent colors
- **Responsive design**: Works on desktop, tablet, and mobile
- **Single Page App**: Fast, smooth interactions with no page reloads
- **Category filtering**: Show/hide categories or filter by category
- **Quick add**: Rapid bookmark creation from UI

### Security

- **LAN-only deployment**: Designed for private homelab networks
- **Bcrypt password hashing**: Industry-standard password hashing with salt
- **Signed cookies**: Tamper-proof session cookies
- **Session expiry**: Automatic logout after configurable duration
- **No external dependencies**: All auth handled internally
- **Input validation**: Username and URL validation on server
- **HTTPS ready**: Can be deployed behind reverse proxy with HTTPS

## API Endpoints

### Authentication

- `POST /api/auth/login`: Login with username/password
- `POST /api/auth/logout`: Logout and clear session
- `GET /api/auth/status`: Check if authenticated

### Bookmarks

- `GET /api/bookmarks`: List all bookmarks for current user
- `POST /api/bookmarks`: Add new bookmark
- `PUT /api/bookmarks/:id`: Update bookmark
- `DELETE /api/bookmarks/:id`: Delete bookmark

### Categories

- `GET /api/categories`: List all categories for current user
- `POST /api/categories`: Create new category
- `PUT /api/categories/:id`: Update category
- `DELETE /api/categories/:id`: Delete category

## Testing

Run the test suite:

```bash
npm test
```

Tests cover:
- Authentication (login, logout, session management)
- Bookmark CRUD operations
- Category management
- Input validation
- Session expiry

## Troubleshooting

### Server won't start

1. Check that port 3000 is not in use:
   ```bash
   lsof -i :3000
   ```

2. Verify `config.json` exists and is valid JSON:
   ```bash
   cat config.json
   ```

3. Check logs for errors:
   ```bash
   npm start
   ```

### Admin account already exists

If you see "users.json already exists" when running `npm run init`:

- Delete `data/users.json` to reset
- Or manually add users via the API (if implemented)

### Data not persisting in Docker

- Ensure you've mounted the volume correctly:
  ```bash
  docker inspect homepage-bookmarks | grep -A 5 Mounts
  ```

### Can't log in

1. Verify users.json exists in the data directory
2. Check that cookies are enabled in your browser
3. Verify session secret hasn't changed (this would invalidate existing sessions)

## Development

### Project Structure

```
homepage-bookmarks/
├── server.js              # Express app entry point
├── package.json           # Dependencies and scripts
├── config.json           # Configuration (gitignored)
├── Dockerfile            # Docker container definition
├── systemd/              # Systemd service files
├── bin/
│   └── init.js           # First-run admin account setup
├── lib/
│   ├── auth.js           # Authentication utilities
│   ├── storage.js        # File I/O helpers
│   └── validation.js     # Input validation
├── routes/
│   └── api.js            # API endpoint handlers
├── public/
│   ├── index.html        # Single page app shell
│   ├── js/
│   │   ├── app.js        # Main app logic
│   │   └── auth.js       # Client auth handling
│   └── css/
│       └── style.css     # Dark/neon theme
├── test/
│   └── *.test.js         # Test suites
└── data/                 # User/bookmark data (gitignored)
```

### Adding New Features

1. **New API endpoint**: Add route in `routes/api.js`, add auth check if needed
2. **New validation**: Add function to `lib/validation.js`
3. **Data schema change**: Update data structures in handlers and tests
4. **UI changes**: Modify `public/js/` and `public/css/`

### Security Considerations for Development

- Never commit `config.json` with production secrets
- Always hash passwords with bcrypt before storing
- Validate and sanitize all user input
- Use HTTPS in production (reverse proxy recommended)
- Rotate session secrets periodically
- Implement rate limiting for login attempts (future enhancement)

## License

MIT

## Support

For issues, questions, or contributions, refer to the project's main documentation at [ARCHITECTURE.md](../docs/superpowers/specs/2026-07-20-homepage-bookmarks-design.md).
