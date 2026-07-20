# Homepage Bookmarks App — Design Specification

**Date:** 2026-07-20  
**Project:** Self-hosted bookmark management dashboard for homelab  
**Status:** Design approved, ready for implementation

---

## Overview

A standalone Node.js/Express web application for managing and organizing homelab service bookmarks. Features a dark/neon UI, multi-user authentication, shared and private bookmarks, categories, search/filter, favorites, and drag-and-drop reordering. Designed to run on the homelab network and integrate with the existing Ansible Control Panel's security and deployment patterns.

---

## Requirements

### Functional Requirements

1. **Authentication & Authorization**
   - Multi-user accounts with bcrypt password hashing
   - Stateless session cookies (7-day expiry)
   - Session secret rotation to revoke all sessions
   - Users can change their own password; admins can manage all users
   - First run creates an admin account interactively (`npm run init`)

2. **Bookmark Management**
   - Add/edit/delete bookmarks with title, URL, description, category
   - Bookmarks belong to an owner (user who created them)
   - Visibility toggle: private (owner only) or shared (all logged-in users)
   - Non-owners cannot edit/delete shared bookmarks (read-only)
   - Search across title and description
   - Filter by category
   - Mark bookmarks as favorites (per-user preference)
   - Drag-and-drop reordering of bookmarks within categories and categories themselves
   - Position state persisted to storage

3. **Categories**
   - Auto-created when first bookmark is added to a new category name
   - Displayed as collapsible sections in the UI
   - No separate management UI needed; deletion happens when last bookmark in category is removed
   - Reorderable via drag-and-drop

4. **Icons**
   - Generated as colorful SVG badges with text (initials or site abbreviation)
   - Neon color palette (cyan, magenta, green, yellow, etc.)
   - One color per category or deterministic per site name
   - Served as SVG or cached in memory

5. **UI Features**
   - Search bar filters visible bookmarks in real-time
   - Category filter reduces view to a single category
   - Favorites pinned to top (within each category or globally, TBD by implementer)
   - Responsive design: desktop (2-3 column grid), tablet (2 columns), mobile (1 column)
   - Dark theme matching Ansible Control Panel's neon aesthetic
   - Keyboard navigation and ARIA labels for accessibility

### Non-Functional Requirements

- Runs on port 3000 by default (configurable)
- File-based data storage (users.json, bookmarks.json in `data/` directory)
- Stateless sessions; can be deployed as single instance or load-balanced
- Docker-ready with Dockerfile
- Systemd service template for production deployments
- Configuration via config.json (port, sessionSecret, dataDir)
- Data and config files .gitignored

---

## Architecture

### Tech Stack
- **Backend:** Node.js with Express.js
- **Frontend:** Vanilla JavaScript (no build step) or lightweight framework (Vue/Alpine)
- **Auth:** bcrypt for password hashing, signed cookies for sessions
- **Data:** JSON files (users.json, bookmarks.json)
- **Deployment:** Docker, systemd, or standalone Node

### Data Model

#### users.json
```json
{
  "admin": {
    "password": "$2b$10$...",
    "created": "2026-07-20T10:00:00Z"
  },
  "alice": {
    "password": "$2b$10$...",
    "created": "2026-07-20T10:30:00Z"
  }
}
```

#### bookmarks.json
```json
{
  "bookmarks": [
    {
      "id": "uuid-v4",
      "owner": "alice",
      "category": "Monitoring",
      "title": "Prometheus",
      "url": "http://prometheus.local:9090",
      "description": "Metrics and alerting",
      "visibility": "shared",
      "favorite": false,
      "position": 1,
      "created": "2026-07-20T10:00:00Z",
      "updated": "2026-07-20T10:00:00Z"
    }
  ]
}
```

**Fields:**
- `id`: UUID v4, unique identifier
- `owner`: username of the user who created the bookmark
- `category`: category name (string, auto-created on first use)
- `title`: bookmark title
- `url`: full URL (validated on creation)
- `description`: optional text (searchable)
- `visibility`: "private" or "shared"
- `favorite`: boolean, per-user favorite state (always false in bookmarks.json; favorite state stored per user)
- `position`: integer for ordering within category
- `created` / `updated`: ISO 8601 timestamps

**Storage for favorites:** Store in a separate per-user mapping in bookmarks.json: `{ bookmarks: [...], favorites: { "alice": ["uuid1", "uuid2"], ... } }`. On read, merge favorite state into bookmark objects returned to the client. This keeps bookmarks.json structured and favorites scoped per user.

### API Endpoints

All endpoints require authentication except `/api/auth/login`.

#### Authentication
- `POST /api/auth/login` — username + password → session cookie + user object `{ username, created }`
- `POST /api/auth/logout` — clear session cookie
- `GET /api/auth/check` — return current user or 401

#### Bookmarks
- `GET /api/bookmarks` — list all visible bookmarks (shared + own private)
  - Query params: `?category=Monitoring&search=prom`
  - Response: `{ bookmarks: [...] }`
- `POST /api/bookmarks` — create bookmark (owner = current user)
  - Body: `{ category, title, url, description, visibility }`
  - Response: created bookmark object
  - Validation: URL reachable (warn if not), required fields present
- `PATCH /api/bookmarks/:id` — update bookmark (owner only)
  - Body: partial bookmark object (any updatable field)
  - Response: updated bookmark object
  - Authorization: return 403 if not owner and visibility is private (or not owner at all)
- `DELETE /api/bookmarks/:id` — delete bookmark (owner only)
  - Authorization: return 403 if not owner
  - Response: 204 No Content
- `PATCH /api/bookmarks/:id/favorite` — toggle favorite for current user
  - Body: `{ favorite: true/false }`
  - Response: updated bookmark object
  - Note: only affects current user's view

#### Users (admin-only)
- `GET /api/users` — list all users (admin only)
  - Response: `{ users: [{ username, created }, ...] }`
- `POST /api/users` — create user (admin only)
  - Body: `{ username, password }`
  - Response: created user object
- `PATCH /api/users/:username/password` — change password
  - Owner can change own; admin can change any
  - Body: `{ currentPassword, newPassword }`
  - Response: 200 OK

#### Icons
- `GET /api/icons/generate?text=Prometheus` — generate SVG badge
  - Response: SVG (Content-Type: image/svg+xml)
  - Implementation: inline SVG in response or return data URI

### Error Handling
- 400: Invalid request (missing fields, bad URL, etc.)
- 401: Not authenticated
- 403: Forbidden (not owner, not admin, etc.)
- 404: Bookmark not found
- 500: Server error

---

## UI/UX Design

### Layout & Components

**Header**
- App logo/title on the left
- Search bar (centered or right)
- User menu (profile, logout) on the right
- "Add Bookmark" button (prominent, right side)

**Sidebar (collapsible on mobile)**
- "All" view (shows all visible bookmarks)
- List of categories with bookmark count
- Each category clickable to filter main area
- Drag-and-drop to reorder categories

**Main Area**
- Default view: all categories expanded, bookmarks in a grid
- Category filter view: single category expanded, others collapsed
- Grid: 3 columns (desktop), 2 (tablet), 1 (mobile)
- Each bookmark card:
  - Icon (neon SVG badge)
  - Title
  - Description (truncated, full text on hover)
  - URL (as clickable link)
  - Star icon (favorite toggle)
  - Edit/delete buttons (owner only)

**Add/Edit Modal**
- Form fields: title, URL, category (autocomplete), description, visibility toggle
- Save and cancel buttons
- URL validation feedback (warning if unreachable)

### Styling & Theme

- **Background:** Dark (#0f0f0f or similar)
- **Text:** Light gray (#e0e0e0 or similar)
- **Accents:** Neon palette (cyan #00ffff, magenta #ff00ff, green #00ff00, yellow #ffff00)
- **Icons:** SVG badges with text, neon colors per category or site
- **Hover/Focus:** Subtle glow effect, bright accent color
- **Dark mode only:** No light mode toggle needed

Consistency goal: match the Ansible Control Panel's existing neon theme.

### Responsive Behavior

- **Desktop (> 1024px):** 3-column grid, sidebar always visible
- **Tablet (768px–1024px):** 2-column grid, sidebar collapsible
- **Mobile (< 768px):** 1-column grid, sidebar as hamburger menu
- Touch-friendly: larger tap targets, simplified drag-and-drop UI

---

## Features & Workflows

### Adding a Bookmark

1. User clicks "Add Bookmark"
2. Modal opens with form (title, URL, category, description, visibility)
3. Category field has autocomplete from existing categories
4. User enters details and clicks Save
5. Server validates (URL reachable, required fields present)
6. Bookmark created with `owner = current user`, `id = uuid`, `created = now`
7. User is returned to dashboard; new bookmark appears in its category

### Searching & Filtering

- Search bar searches across all visible bookmarks' title and description (case-insensitive)
- Category filter limits view to one category
- Both work together (e.g., "monitoring" category + "prom" search)
- Clear search/filter with button or backspace
- Real-time feedback

### Favorites

- Click star icon on a bookmark to toggle favorite
- Favorite state stored per user in bookmarks.json's `favorites` mapping
- **Favorites appear at the top of each category** (sorted by position within the category's favorite bookmarks first, then regular bookmarks)
- Only affects the current user's view (each user has their own set of favorites)

### Drag-and-Drop Reordering

- Drag bookmarks within a category to reorder
- Drag category headers to reorder categories
- On drop, PATCH `/api/bookmarks/:id` with updated `position`
- Position values don't need to be sequential (could be 1, 10, 100 etc.)
- Visual feedback during drag (ghost element, hover highlight)

### Private vs Shared Bookmarks

- Toggle "Visibility" when creating or editing a bookmark
- **Private:** only the owner sees it (stored with `visibility: "private"`)
- **Shared:** all logged-in users see it in their bookmark list (`visibility: "shared"`)
- Non-owners see shared bookmarks as read-only (no edit/delete buttons)
- A user's own private bookmarks are never visible to others

---

## Project Structure

```
homepage-bookmarks/
├── server.js                    # Express app, session middleware, error handling
├── lib/
│   ├── auth.js                 # bcrypt password hashing, session validation
│   ├── bookmarks.js            # bookmark filtering, search, reordering logic
│   ├── icons.js                # SVG badge generation
│   └── storage.js              # read/write JSON files
├── routes/
│   ├── api.js                  # main API router
│   ├── auth.js                 # /api/auth routes
│   ├── bookmarks.js            # /api/bookmarks routes
│   └── users.js                # /api/users routes (admin)
├── public/
│   ├── index.html              # SPA shell
│   ├── app.js                  # client-side app logic, event handlers
│   ├── styles.css              # dark/neon theme, responsive layout
│   ├── components/             # optional: reusable JS components
│   │   ├── modal.js
│   │   ├── bookmark-card.js
│   │   └── search.js
├── data/                       # .gitignored; created on first run
│   ├── users.json
│   └── bookmarks.json
├── test/                       # test suite (optional but recommended)
│   ├── auth.test.js
│   ├── bookmarks.test.js
│   └── api.test.js
├── package.json
├── package-lock.json
├── config.example.json         # template for config.json
├── config.json                 # .gitignored, user creates from example
├── .gitignore
├── Dockerfile
├── .dockerignore
├── systemd/
│   └── homepage-bookmarks.service
└── README.md                   # setup, deployment, usage docs
```

---

## Deployment

### Local Development

```bash
cd homepage-bookmarks
npm install
npm run init              # creates first admin account
npm start                 # http://localhost:3000
```

### Docker

```bash
docker build -t homepage-bookmarks .
docker run -d --name bookmarks -p 3000:3000 \
  -v "$PWD/config.json:/app/config.json" \
  -v "$PWD/data:/app/data" \
  homepage-bookmarks
```

### Systemd Service

1. Copy `systemd/homepage-bookmarks.service` to `/etc/systemd/system/`
2. Adjust `WorkingDirectory`, `User`, `ExecStart` as needed
3. `sudo systemctl enable --now homepage-bookmarks`

### Configuration (config.json)

```json
{
  "port": 3000,
  "sessionSecret": "random-32-char-string-here",
  "dataDir": "./data"
}
```

- `port`: server listen port
- `sessionSecret`: random string for signing session cookies (rotate to revoke all sessions)
- `dataDir`: path to users.json and bookmarks.json directory

---

## Testing Strategy

- **Unit tests:** auth (password hashing, validation), bookmarks (filtering, search), icons (SVG generation)
- **Integration tests:** API endpoints (CRUD, auth, filtering, favorites, drag-and-drop reordering)
- **Manual E2E testing:** login, add bookmark, search, reorder, toggle favorites workflow
- Test framework: Jest or Mocha + Chai (minimum coverage: > 80% on critical auth and bookmarks logic)

---

## Security Considerations

- Passwords hashed with bcrypt (10 rounds minimum)
- Session cookies signed; httpOnly flag set (XSS protection)
- CSRF tokens on state-changing requests (POST/PATCH/DELETE)
- Input validation: URL format, title length, category name charset
- Authorization checks: non-owners cannot edit/delete shared or private bookmarks
- No URL reachability check is a security risk; validate but don't block (warn only)
- Keep on the LAN; never expose to the internet without additional auth layer (OAuth, reverse proxy, VPN)
- Data and config files .gitignored; never commit secrets

---

## Known Limitations & Future Work

- Single-instance only (no multi-instance session sharing; use config rotation or stateful storage for HA)
- Favorites stored per-user (implementation detail; consider persistence strategy)
- No user roles (all users equal except admin); could extend with operator role
- No export/import of bookmarks (could be added later)
- No webhook notifications (could integrate with Discord like Control Panel)

---

## Success Criteria

- [ ] Multi-user auth with secure session cookies
- [ ] Bookmark CRUD working with ownership/visibility enforcement
- [ ] Search and filtering working
- [ ] Drag-and-drop reordering persisted
- [ ] Favorites working per-user
- [ ] Dark/neon UI matches Control Panel theme
- [ ] Responsive on mobile/tablet/desktop
- [ ] Deployment: Docker and systemd service working
- [ ] Test coverage: > 80% on critical paths
- [ ] Documentation: README, setup, deployment guides complete

