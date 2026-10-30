# 🌐 Homepage Bookmarks

> A self-hosted, dark-themed bookmark dashboard for organizing and accessing your homelab sites. Built with vanilla JavaScript, Express, and file-based JSON storage.

Perfect for homelab enthusiasts who want a beautiful, lightweight bookmark manager without database overhead.

![Status](https://img.shields.io/badge/status-ready-brightgreen) ![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen) ![Docker](https://img.shields.io/badge/docker-ready-blue) ![License](https://img.shields.io/badge/license-MIT-blue)

---

## ✨ Features

🎨 **Dark & Neon UI** - Cyberpunk-inspired interface with cyan and magenta accents  
🔐 **Multi-User Auth** - Secure bcrypt hashing + stateless session cookies  
📌 **Bookmark Management** - Add, edit, delete, organize with ease  
🏷️ **Smart Categories** - Auto-create categories, automatic counting  
🔍 **Search & Filter** - Real-time search + category filtering  
⭐ **Favorites** - Per-user favorite bookmarks for quick access  
🎯 **Drag & Drop** - Reorder bookmarks with smooth persistence  
📱 **Fully Responsive** - Desktop, tablet, and mobile ready  
💾 **No Database** - JSON file storage with atomic writes  
🐳 **Docker Ready** - One-command deployment  

---

## 🚀 Quick Start

### Option 1: Docker (recommended)

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp config.example.json config.json
cp .env.example .env                 # optional; defaults work
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/homepage-bookmarks`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 3000 (`PUBLISH_PORT`).

Then open **http://localhost:3000**.

Bookmarks and accounts are stored in `./data`; back that folder up.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.


### Option 2: Node.js

```bash
git clone <repository-url>
cd homepage-bookmarks
npm install
npm start
```

Then open: **http://localhost:3000**

### Default Credentials
- **Username:** `admin`
- **Password:** `password`

⚠️ **Change the password immediately after first login!**

---

## 📖 Usage

### Adding Bookmarks

1. Click **"+ Add Bookmark"**
2. Fill in Title, URL, Category, and optional Description
3. Choose visibility (Private = only you, Shared = all users)
4. Click **"Save Bookmark"**

### Managing Categories

1. Click **"+ Add Category"**
2. Enter category name
3. Categories update automatically as you add/remove bookmarks

### Features

| Feature | How to Use |
|---------|-----------|
| **Search** | Type in the search box to filter by title/description |
| **Filter** | Click a category in the sidebar to filter bookmarks |
| **Favorites** | Click the ⭐ icon to mark bookmarks as favorites |
| **Edit** | Click the ✎ icon to edit bookmark details |
| **Delete** | Click the 🗑️ icon to delete a bookmark |
| **Reorder** | Drag bookmarks to reorder (saves automatically) |

---

## 🏗️ Architecture

```
homepage-bookmarks/
├── server.js              # Express app entry point
├── public/
│   ├── index.html        # SPA with templates
│   ├── app.js            # Client logic (~1000 lines, vanilla JS)
│   └── styles.css        # Dark neon theme
├── routes/
│   ├── api.js            # API router
│   ├── auth.js           # Login/logout endpoints
│   └── bookmarks.js      # CRUD endpoints
├── lib/
│   ├── auth.js           # bcrypt + session signing
│   ├── storage.js        # JSON file I/O (atomic writes)
│   ├── bookmarks.js      # Search, filter, group logic
│   └── icons.js          # SVG badge generation
├── data/
│   ├── users.json        # User accounts
│   └── bookmarks.json    # Bookmarks + favorites
├── config.json           # Runtime configuration
└── docker-compose.yml    # Docker setup
```

**Tech Stack:**
- **Backend:** Node.js + Express
- **Frontend:** Vanilla JavaScript (no build step!)
- **Auth:** bcrypt + HMAC-SHA256 sessions
- **Storage:** JSON files with atomic writes
- **Styling:** CSS variables + responsive grid
- **Icons:** SVG badges with deterministic colors

---

## ⚙️ Configuration

Edit `config.json`:

```json
{
  "port": 3000,
  "sessionSecret": "your-secure-random-string-here",
  "dataDir": "./data",
  "sessionExpiry": 604800000
}
```

| Option | Default | Description |
|--------|---------|-------------|
| `port` | 3000 | HTTP server port |
| `sessionSecret` | (random) | Secret for signing sessions (change in production!) |
| `dataDir` | ./data | Where user/bookmark data lives |
| `sessionExpiry` | 604800000 | Session lifetime (7 days in ms) |

---

## 🐳 Docker

### Docker Compose (Recommended)

```bash
docker-compose up -d
```

Check status:
```bash
docker-compose ps
docker-compose logs -f
```

Stop:
```bash
docker-compose down
```

### Manual Docker

```bash
# Build
docker build -t homepage-bookmarks:latest .

# Run
docker run -d \
  --name homepage-bookmarks \
  -p 3000:3000 \
  -v homepage-bookmarks-data:/app/data \
  -v $(pwd)/config.json:/app/config.json:ro \
  --restart unless-stopped \
  homepage-bookmarks:latest
```

---

## 📦 API Reference

### Authentication
- `POST /api/auth/login` - Login (username + password)
- `POST /api/auth/logout` - Logout
- `GET /api/auth/check` - Check auth status

### Bookmarks
- `GET /api/bookmarks?category=X&search=Y` - List with filters
- `POST /api/bookmarks` - Create bookmark
- `PATCH /api/bookmarks/:id` - Update bookmark
- `DELETE /api/bookmarks/:id` - Delete bookmark
- `PATCH /api/bookmarks/:id/favorite` - Toggle favorite

---

## 💾 Data Format

### users.json
```json
{
  "admin": {
    "password": "$2b$10$...(bcrypt hash)...",
    "created": "2026-07-20T12:00:00.000Z"
  }
}
```

### bookmarks.json
```json
{
  "bookmarks": [
    {
      "id": "uuid",
      "title": "Proxmox",
      "url": "https://proxmox.local",
      "category": "Virtualization",
      "description": "VM management",
      "visibility": "private",
      "owner": "admin",
      "position": 0,
      "createdAt": "2026-07-20T12:00:00.000Z"
    }
  ],
  "favorites": {
    "admin": ["uuid1", "uuid2"]
  }
}
```

---

## 🔒 Security

✅ **Best Practices:**
- Change default password immediately
- Use HTTPS in production (reverse proxy + Nginx)
- Keep session secret strong and random
- Backup `./data` directory regularly
- Restrict network access (firewall rules)
- Run on private/local networks only
- Update dependencies: `npm audit`

---

## 🐛 Troubleshooting

### Port already in use
```bash
lsof -i :3000
kill -9 <PID>
```

### Can't access from other machines
```bash
# Check if listening
netstat -tuln | grep 3000

# Allow firewall
sudo ufw allow 3000/tcp
```

### Modals not working
- Hard refresh: `Ctrl+Shift+R` (or `Cmd+Shift+R` on Mac)
- Clear browser cache
- Check console: `F12` → Console tab

### Docker issues
```bash
docker-compose logs homepage-bookmarks
docker inspect homepage-bookmarks | grep -A 5 Mounts
```

---

## 📚 Development

### Running Tests

Manual browser testing:
1. Open DevTools: `F12`
2. Login and test features
3. Check Network tab for API calls
4. Check Console for errors

### Adding Features

1. Add API route in `routes/bookmarks.js`
2. Add client handler in `public/app.js`
3. Update `public/index.html` templates if needed
4. Commit: `git commit -m "feat: description"`

### Project Structure Tips

- **No build step** - Vanilla JS, CSS, HTML only
- **No database** - JSON files with atomic writes prevent corruption
- **Session-based auth** - Signed cookies, stateless server
- **File-based config** - Easy to customize, backup, deploy

---

## 📋 Changelog

### v1.0.0 - Initial Release
- ✅ Full CRUD for bookmarks
- ✅ Multi-user authentication
- ✅ Search, filter, favorites, drag-drop
- ✅ Dark neon theme, fully responsive
- ✅ Docker + systemd ready
- ✅ File-based JSON storage

---

## 📄 License

MIT - Free to use and modify for personal/commercial use

---

## 🤝 Contributing

Found a bug or have a feature idea?
- Check the git log for recent changes
- Submit a pull request or create an issue
- Share feedback with the author

---

**Made with ❤️ for homelab enthusiasts**

Questions? See the git history or check the code—it's all vanilla JS and well-commented!
