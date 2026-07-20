# Homepage Bookmarks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone Node.js/Express web app for managing homelab service bookmarks with multi-user auth, categories, search/filter, favorites, and drag-and-drop reordering.

**Architecture:** Express backend with file-based JSON storage (users.json, bookmarks.json), stateless session cookies, and a vanilla-JS frontend SPA. Auth mirrors the Ansible Control Panel pattern (bcrypt + signed cookies). All data persisted to disk; single-instance deployment via Docker or systemd.

**Tech Stack:** Node.js (16+), Express.js, bcrypt, signed-cookie sessions, UUID v4 for bookmark IDs, vanilla JS (no build step), dark/neon CSS theme.

## Global Constraints

- File-based storage only (users.json, bookmarks.json in `data/` directory)
- Stateless sessions: signed cookies with 7-day expiry
- Dark theme with neon accents (cyan, magenta, green, yellow)
- Mobile responsive (1 column on mobile, 2-3 on desktop)
- Data and config files .gitignored; never commit secrets
- Bookmarks owned by creator; visibility: "private" or "shared"
- Icons: SVG badges with text/initials, randomly colored per category
- Passwords hashed with bcrypt (10+ rounds)

---

## File Structure

```
homepage-bookmarks/
├── server.js                       # Express app, middleware, error handling
├── lib/
│   ├── auth.js                    # bcrypt hashing, session validation
│   ├── bookmarks.js               # bookmark logic (filter, search, sort)
│   ├── icons.js                   # SVG badge generation
│   └── storage.js                 # JSON file I/O with atomic writes
├── routes/
│   ├── api.js                     # main API router, middleware setup
│   ├── auth.js                    # POST login, logout, GET check
│   ├── bookmarks.js               # GET/POST/PATCH/DELETE /api/bookmarks
│   └── users.js                   # admin-only user management
├── public/
│   ├── index.html                 # SPA shell with form templates
│   ├── app.js                     # client logic, event handlers, DOM updates
│   └── styles.css                 # dark/neon theme, responsive grid
├── data/                          # .gitignored, created on first run
│   ├── users.json
│   └── bookmarks.json
├── test/
│   ├── auth.test.js               # auth lib tests
│   ├── bookmarks.test.js          # bookmark logic tests
│   ├── storage.test.js            # JSON I/O tests
│   └── api.test.js                # full API endpoint tests
├── package.json
├── config.example.json            # template
├── config.json                    # .gitignored
├── .gitignore
├── Dockerfile
├── .dockerignore
├── systemd/homepage-bookmarks.service
├── README.md
└── .npmrc                         # optional: pin versions
```

---

## Task Breakdown

### Phase 1: Project Setup

### Task 1: Initialize project structure and dependencies

**Files:**
- Create: `package.json`
- Create: `config.example.json`
- Create: `.gitignore`
- Create: `README.md` (minimal stub)

**Interfaces:**
- Produces: Node.js project with dependencies installed; config template ready for copying

- [ ] **Step 1: Create package.json**

```bash
cd /home/kf4bzt/homelab && mkdir -p homepage-bookmarks && cd homepage-bookmarks
cat > package.json << 'EOF'
{
  "name": "homepage-bookmarks",
  "version": "1.0.0",
  "description": "Self-hosted bookmark dashboard for homelab",
  "main": "server.js",
  "type": "module",
  "scripts": {
    "start": "node server.js",
    "init": "node bin/init.js",
    "test": "node --test test/**/*.test.js --reporter=tap"
  },
  "keywords": ["bookmarks", "homelab", "dashboard"],
  "author": "homelab",
  "license": "MIT",
  "dependencies": {
    "express": "^4.18.2",
    "bcrypt": "^5.1.1",
    "uuid": "^9.0.1",
    "cookie-parser": "^1.4.6"
  },
  "devDependencies": {
    "node-test-simple": "^1.0.0"
  },
  "engines": {
    "node": ">=16.0.0"
  }
}
EOF
cat package.json
```

- [ ] **Step 2: Create config.example.json**

```bash
cat > config.example.json << 'EOF'
{
  "port": 3000,
  "sessionSecret": "change-me-to-a-random-32-char-string-xxxxxxxxxxxxxxxx",
  "dataDir": "./data",
  "sessionExpiry": 604800000
}
EOF
cat config.example.json
```

- [ ] **Step 3: Create .gitignore**

```bash
cat > .gitignore << 'EOF'
node_modules/
package-lock.json
data/
config.json
.env
.DS_Store
*.log
EOF
cat .gitignore
```

- [ ] **Step 4: Create README.md stub**

```bash
cat > README.md << 'EOF'
# Homepage Bookmarks

Self-hosted bookmark dashboard for homelab with dark/neon UI, multi-user auth, and drag-and-drop reordering.

## Setup

```bash
npm install
npm run init
npm start
```

See [ARCHITECTURE.md](../docs/superpowers/specs/2026-07-20-homepage-bookmarks-design.md) for design details.
EOF
cat README.md
```

- [ ] **Step 5: Run npm install**

```bash
npm install
```

Expected: `package-lock.json` created, node_modules/ populated.

- [ ] **Step 6: Commit**

```bash
git add package.json config.example.json .gitignore README.md
git commit -m "setup: initialize homepage-bookmarks project structure"
```

---

### Phase 2: Backend Core (Auth & Storage)

### Task 2: Implement storage layer for JSON files

**Files:**
- Create: `lib/storage.js`
- Create: `test/storage.test.js`

**Interfaces:**
- Produces:
  - `readJSON(filepath)` → Promise<object> (throws on file not found or parse error)
  - `writeJSON(filepath, data)` → Promise<void> (atomic write with temp file)
  - `ensureDir(dirpath)` → Promise<void> (create data dir if missing)

- [ ] **Step 1: Write failing tests for storage**

```bash
cat > test/storage.test.js << 'EOF'
import assert from 'assert';
import { readJSON, writeJSON, ensureDir } from '../lib/storage.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDir = path.join(__dirname, '..', 'data-test');

export async function testEnsureDir() {
  const testPath = path.join(testDir, 'subdir');
  if (fs.existsSync(testPath)) fs.rmSync(testPath, { recursive: true });
  
  await ensureDir(testPath);
  assert(fs.existsSync(testPath), 'Directory not created');
}

export async function testWriteAndReadJSON() {
  await ensureDir(testDir);
  const testFile = path.join(testDir, 'test.json');
  const testData = { name: 'test', count: 42 };
  
  await writeJSON(testFile, testData);
  const read = await readJSON(testFile);
  
  assert.deepStrictEqual(read, testData, 'Data mismatch');
}

export async function testReadJSONThrowsOnMissing() {
  const missing = path.join(testDir, 'missing.json');
  try {
    await readJSON(missing);
    assert.fail('Should have thrown');
  } catch (e) {
    assert(e.code === 'ENOENT', 'Wrong error');
  }
}

export async function testWriteJSONAtomic() {
  await ensureDir(testDir);
  const testFile = path.join(testDir, 'atomic.json');
  
  await writeJSON(testFile, { version: 1 });
  await writeJSON(testFile, { version: 2 });
  
  const final = await readJSON(testFile);
  assert.strictEqual(final.version, 2, 'Atomic write failed');
}

// Cleanup
if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
EOF
cat test/storage.test.js
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test -- test/storage.test.js
```

Expected: FAIL — `readJSON`, `writeJSON`, `ensureDir` not defined.

- [ ] **Step 3: Implement storage.js**

```bash
cat > lib/storage.js << 'EOF'
import fs from 'fs';
import path from 'path';

export async function ensureDir(dirpath) {
  return fs.promises.mkdir(dirpath, { recursive: true });
}

export async function readJSON(filepath) {
  const data = await fs.promises.readFile(filepath, 'utf-8');
  return JSON.parse(data);
}

export async function writeJSON(filepath, obj) {
  const tempFile = filepath + '.tmp';
  await fs.promises.writeFile(tempFile, JSON.stringify(obj, null, 2), 'utf-8');
  await fs.promises.rename(tempFile, filepath);
}
EOF
cat lib/storage.js
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npm test -- test/storage.test.js
```

Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/storage.js test/storage.test.js
git commit -m "feat: add JSON storage layer with atomic writes"
```

---

### Task 3: Implement auth library (bcrypt, session validation)

**Files:**
- Create: `lib/auth.js`
- Create: `test/auth.test.js`
- Create: `bin/init.js` (user creation script)

**Interfaces:**
- Produces:
  - `hashPassword(password)` → Promise<string> (bcrypt hash)
  - `verifyPassword(password, hash)` → Promise<boolean>
  - `signSession(username, secret)` → string (returns signed cookie value)
  - `verifySession(cookieValue, secret, expiryMs)` → object | null (returns {username, iat} or null if expired/invalid)
  - `createFirstAdmin(username, password, usersFilePath)` → Promise<void>

- [ ] **Step 1: Write failing tests for auth**

```bash
cat > test/auth.test.js << 'EOF'
import assert from 'assert';
import { hashPassword, verifyPassword, signSession, verifySession } from '../lib/auth.js';

export async function testHashAndVerifyPassword() {
  const pwd = 'mysecretpassword';
  const hash = await hashPassword(pwd);
  
  assert(hash.startsWith('$2b$'), 'Hash not bcrypt format');
  
  const match = await verifyPassword(pwd, hash);
  assert.strictEqual(match, true, 'Password verification failed');
  
  const noMatch = await verifyPassword('wrongpassword', hash);
  assert.strictEqual(noMatch, false, 'Wrong password should not match');
}

export async function testSignAndVerifySession() {
  const username = 'alice';
  const secret = 'test-secret-key-1234567890ab';
  
  const signed = signSession(username, secret);
  assert(typeof signed === 'string', 'Signed cookie not a string');
  
  const verified = verifySession(signed, secret, 604800000); // 7 days
  assert(verified !== null, 'Verification failed');
  assert.strictEqual(verified.username, username, 'Username mismatch');
}

export async function testSessionExpiryCheck() {
  const username = 'alice';
  const secret = 'test-secret-key-1234567890ab';
  
  const signed = signSession(username, secret);
  
  // Try to verify with very short expiry (should fail)
  const expired = verifySession(signed, secret, 1); // 1ms
  assert.strictEqual(expired, null, 'Should reject expired session');
}

export async function testSessionTamperingDetection() {
  const username = 'alice';
  const secret = 'test-secret-key-1234567890ab';
  
  const signed = signSession(username, secret);
  const tampered = signed.slice(0, -1) + 'x'; // change last char
  
  const result = verifySession(tampered, secret, 604800000);
  assert.strictEqual(result, null, 'Should reject tampered session');
}
EOF
cat test/auth.test.js
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test -- test/auth.test.js
```

Expected: FAIL — functions not defined.

- [ ] **Step 3: Implement auth.js**

```bash
cat > lib/auth.js << 'EOF'
import bcrypt from 'bcrypt';
import crypto from 'crypto';

export async function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

export function signSession(username, secret) {
  const now = Date.now();
  const payload = JSON.stringify({ username, iat: now });
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return Buffer.from(payload).toString('base64') + '.' + sig;
}

export function verifySession(cookieValue, secret, expiryMs) {
  try {
    const [payloadB64, sig] = cookieValue.split('.');
    if (!payloadB64 || !sig) return null;
    
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    const expected = crypto
      .createHmac('sha256', secret)
      .update(Buffer.from(payloadB64, 'base64').toString())
      .digest('hex');
    
    if (sig !== expected) return null;
    
    const age = Date.now() - payload.iat;
    if (age > expiryMs) return null;
    
    return { username: payload.username, iat: payload.iat };
  } catch (e) {
    return null;
  }
}
EOF
cat lib/auth.js
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npm test -- test/auth.test.js
```

Expected: PASS (4 tests).

- [ ] **Step 5: Create init.js script to set up first admin**

```bash
mkdir -p bin
cat > bin/init.js << 'EOF'
import readline from 'readline';
import { hashPassword } from '../lib/auth.js';
import { readJSON, writeJSON, ensureDir } from '../lib/storage.js';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(__dirname);
const config = JSON.parse(fs.readFileSync(path.join(projectRoot, 'config.json'), 'utf-8'));
const usersPath = path.join(projectRoot, config.dataDir, 'users.json');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function prompt(question) {
  return new Promise(resolve => {
    rl.question(question, resolve);
  });
}

async function main() {
  try {
    await ensureDir(path.dirname(usersPath));
    
    let users = {};
    if (fs.existsSync(usersPath)) {
      users = await readJSON(usersPath);
    }
    
    if (Object.keys(users).length > 0) {
      console.log('Users already exist. Skipping init.');
      rl.close();
      return;
    }
    
    const username = await prompt('Admin username: ');
    const password = await prompt('Admin password: ');
    
    const hash = await hashPassword(password);
    users[username] = {
      password: hash,
      created: new Date().toISOString()
    };
    
    await writeJSON(usersPath, users);
    console.log(`Admin user "${username}" created.`);
    
    rl.close();
  } catch (e) {
    console.error('Error:', e.message);
    rl.close();
    process.exit(1);
  }
}

main();
EOF
cat bin/init.js
```

- [ ] **Step 6: Create config.json from template**

```bash
cp config.example.json config.json
# Update sessionSecret with a random value
sed -i 's/change-me-to-a-random-32-char-string-xxxxxxxxxxxxxxxx/'"$(openssl rand -hex 16)"'/' config.json
cat config.json
```

- [ ] **Step 7: Commit**

```bash
git add lib/auth.js test/auth.test.js bin/init.js
git commit -m "feat: add auth library (bcrypt, session signing) and init script"
```

---

### Phase 3: API Endpoints

### Task 4: Set up Express server and middleware

**Files:**
- Create: `server.js`
- Create: `routes/api.js`

**Interfaces:**
- Produces: Express app listening on configured port with middleware (cookies, sessions, error handling)

- [ ] **Step 1: Create server.js**

```bash
cat > server.js << 'EOF'
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './routes/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));

const app = express();

app.use(express.json());
app.use(cookieParser(config.sessionSecret));
app.use(express.static('public'));

// Session middleware: validate and attach user to req
app.use((req, res, next) => {
  const sessionCookie = req.signedCookies.session;
  if (sessionCookie) {
    req.user = sessionCookie;
  }
  next();
});

// API routes
app.use('/api', apiRouter);

// Fallback: serve index.html for SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

const port = config.port || 3000;
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
EOF
cat server.js
```

- [ ] **Step 2: Create routes/api.js**

```bash
mkdir -p routes
cat > routes/api.js << 'EOF'
import express from 'express';

const router = express.Router();

// Middleware: require authentication
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

// Placeholder routes (will be implemented in later tasks)
router.post('/auth/login', (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

router.post('/auth/logout', (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

router.get('/auth/check', (req, res) => {
  if (req.user) {
    res.json({ username: req.user.username });
  } else {
    res.status(401).json({ error: 'Not authenticated' });
  }
});

router.get('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

router.post('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

export default router;
EOF
cat routes/api.js
```

- [ ] **Step 3: Test server starts**

```bash
timeout 3 npm start || true
```

Expected: Server starts and logs "Server running at http://localhost:3000" before timeout.

- [ ] **Step 4: Commit**

```bash
git add server.js routes/api.js
git commit -m "feat: set up Express server with middleware and placeholder routes"
```

---

### Task 5: Implement auth endpoints (login, logout, check)

**Files:**
- Create: `routes/auth.js`
- Modify: `routes/api.js`
- Create: `test/api.test.js`

**Interfaces:**
- Consumes: `lib/auth.js` (hashPassword, verifyPassword, signSession, verifySession), `lib/storage.js` (readJSON)
- Produces:
  - `POST /api/auth/login` → 200 { username } + session cookie OR 401 { error }
  - `POST /api/auth/logout` → 200 (clears cookie)
  - `GET /api/auth/check` → 200 { username } OR 401

- [ ] **Step 1: Write failing integration tests**

```bash
cat > test/api.test.js << 'EOF'
import assert from 'assert';
import express from 'express';
import cookieParser from 'cookie-parser';
import { hashPassword } from '../lib/auth.js';
import { writeJSON, ensureDir } from '../lib/storage.js';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDataDir = path.join(__dirname, '..', 'data-test-api');
const testSecret = 'test-secret-key-1234567890ab';

async function setupTestUsers() {
  await ensureDir(testDataDir);
  const usersPath = path.join(testDataDir, 'users.json');
  
  const hash = await hashPassword('password123');
  const users = {
    testuser: {
      password: hash,
      created: new Date().toISOString()
    }
  };
  
  await writeJSON(usersPath, users);
  return usersPath;
}

export async function testAuthCheckWithoutSession() {
  const usersPath = await setupTestUsers();
  const app = createTestApp(usersPath);
  
  const response = await makeRequest(app, 'GET', '/api/auth/check');
  assert.strictEqual(response.status, 401, 'Should return 401 without session');
}

function createTestApp(usersPath) {
  const app = express();
  app.use(express.json());
  app.use(cookieParser(testSecret));
  
  app.use((req, res, next) => {
    req.usersPath = usersPath;
    const sessionCookie = req.signedCookies.session;
    if (sessionCookie) {
      req.user = sessionCookie;
    }
    next();
  });
  
  app.get('/api/auth/check', (req, res) => {
    if (req.user) {
      res.json({ username: req.user.username });
    } else {
      res.status(401).json({ error: 'Not authenticated' });
    }
  });
  
  return app;
}

async function makeRequest(app, method, path, body = null) {
  return new Promise((resolve) => {
    const req = method === 'GET'
      ? app._request(method, path)
      : app._request(method, path, body);
    
    let status = 200;
    let data = {};
    const res = {
      status: (s) => { status = s; return res; },
      json: (d) => { data = d; return res; },
      end: () => {}
    };
    
    req.end((err) => {
      resolve({ status, data });
    });
  });
}

// Cleanup
if (fs.existsSync(testDataDir)) fs.rmSync(testDataDir, { recursive: true });
EOF
cat test/api.test.js
```

- [ ] **Step 2: Create routes/auth.js**

```bash
cat > routes/auth.js << 'EOF'
import express from 'express';
import { verifyPassword, signSession, verifySession } from '../lib/auth.js';
import { readJSON } from '../lib/storage.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf-8'));
const usersPath = path.join(__dirname, '..', config.dataDir, 'users.json');

const router = express.Router();

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: 'Missing username or password' });
    }
    
    const users = await readJSON(usersPath);
    const user = users[username];
    
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    const match = await verifyPassword(password, user.password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    const sessionData = signSession(username, config.sessionSecret);
    res.cookie('session', sessionData, {
      signed: true,
      httpOnly: true,
      maxAge: config.sessionExpiry,
      sameSite: 'strict'
    });
    
    res.json({ username });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/logout', (req, res) => {
  res.clearCookie('session');
  res.json({ message: 'Logged out' });
});

router.get('/check', (req, res) => {
  if (req.user) {
    res.json({ username: req.user.username });
  } else {
    res.status(401).json({ error: 'Not authenticated' });
  }
});

export default router;
EOF
cat routes/auth.js
```

- [ ] **Step 3: Update routes/api.js to use auth routes**

```bash
cat > routes/api.js << 'EOF'
import express from 'express';
import authRouter from './auth.js';

const router = express.Router();

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

router.use('/auth', authRouter);

router.get('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

router.post('/bookmarks', requireAuth, (req, res) => {
  res.status(501).json({ error: 'Not implemented' });
});

export default router;
EOF
cat routes/api.js
```

- [ ] **Step 4: Commit**

```bash
git add routes/auth.js routes/api.js test/api.test.js
git commit -m "feat: implement auth endpoints (login, logout, check)"
```

---

### Task 6: Implement bookmark logic library

**Files:**
- Create: `lib/bookmarks.js`
- Create: `test/bookmarks.test.js`

**Interfaces:**
- Produces:
  - `getAllVisible(bookmarks, username)` → array (shared + user's private bookmarks)
  - `search(bookmarks, query)` → array (filter by title/description, case-insensitive)
  - `filterByCategory(bookmarks, category)` → array
  - `filterByVisibility(bookmarks, username, visibility)` → array
  - `groupByCategory(bookmarks)` → object { categoryName: [bookmarks] }
  - `validateBookmark(bookmark)` → { valid: boolean, errors: [string] }

- [ ] **Step 1: Write failing tests**

```bash
cat > test/bookmarks.test.js << 'EOF'
import assert from 'assert';
import { getAllVisible, search, filterByCategory, groupByCategory, validateBookmark } from '../lib/bookmarks.js';
import { v4 as uuidv4 } from 'uuid';

function createBookmark(overrides = {}) {
  return {
    id: uuidv4(),
    owner: overrides.owner || 'alice',
    category: overrides.category || 'Monitoring',
    title: overrides.title || 'Prometheus',
    url: overrides.url || 'http://prometheus.local',
    description: overrides.description || 'Metrics',
    visibility: overrides.visibility || 'shared',
    favorite: overrides.favorite || false,
    position: overrides.position || 0,
    created: new Date().toISOString(),
    updated: new Date().toISOString()
  };
}

export function testGetAllVisibleShared() {
  const bookmarks = [
    createBookmark({ owner: 'alice', visibility: 'shared' }),
    createBookmark({ owner: 'bob', visibility: 'shared' })
  ];
  
  const result = getAllVisible(bookmarks, 'alice');
  assert.strictEqual(result.length, 2, 'Should see both shared bookmarks');
}

export function testGetAllVisiblePrivate() {
  const alicePrivate = createBookmark({ owner: 'alice', visibility: 'private' });
  const bobPrivate = createBookmark({ owner: 'bob', visibility: 'private' });
  const bookmarks = [alicePrivate, bobPrivate];
  
  const result = getAllVisible(bookmarks, 'alice');
  assert.strictEqual(result.length, 1, 'Should only see own private bookmarks');
  assert.strictEqual(result[0].owner, 'alice');
}

export function testSearch() {
  const bookmarks = [
    createBookmark({ title: 'Prometheus', description: 'Metrics' }),
    createBookmark({ title: 'Grafana', description: 'Dashboards' })
  ];
  
  const result = search(bookmarks, 'prom');
  assert.strictEqual(result.length, 1, 'Should find by title');
  assert.strictEqual(result[0].title, 'Prometheus');
}

export function testFilterByCategory() {
  const bookmarks = [
    createBookmark({ category: 'Monitoring' }),
    createBookmark({ category: 'Databases' }),
    createBookmark({ category: 'Monitoring' })
  ];
  
  const result = filterByCategory(bookmarks, 'Monitoring');
  assert.strictEqual(result.length, 2);
}

export function testGroupByCategory() {
  const bookmarks = [
    createBookmark({ category: 'Monitoring', title: 'Prom' }),
    createBookmark({ category: 'Databases', title: 'Postgres' }),
    createBookmark({ category: 'Monitoring', title: 'Grafana' })
  ];
  
  const result = groupByCategory(bookmarks);
  assert(result['Monitoring'], 'Monitoring category missing');
  assert.strictEqual(result['Monitoring'].length, 2);
  assert.strictEqual(result['Databases'].length, 1);
}

export function testValidateBookmarkValid() {
  const bookmark = {
    title: 'Test',
    url: 'http://example.com',
    category: 'Testing',
    visibility: 'shared'
  };
  
  const result = validateBookmark(bookmark);
  assert.strictEqual(result.valid, true);
  assert.strictEqual(result.errors.length, 0);
}

export function testValidateBookmarkInvalid() {
  const bookmark = {
    title: '',
    url: 'not-a-url',
    category: '',
    visibility: 'invalid'
  };
  
  const result = validateBookmark(bookmark);
  assert.strictEqual(result.valid, false);
  assert(result.errors.length > 0, 'Should have validation errors');
}
EOF
cat test/bookmarks.test.js
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test -- test/bookmarks.test.js
```

Expected: FAIL — functions not defined.

- [ ] **Step 3: Implement bookmarks.js**

```bash
cat > lib/bookmarks.js << 'EOF'
export function getAllVisible(bookmarks, username) {
  return bookmarks.filter(b => 
    b.visibility === 'shared' || b.owner === username
  );
}

export function search(bookmarks, query) {
  const q = query.toLowerCase();
  return bookmarks.filter(b =>
    b.title.toLowerCase().includes(q) ||
    b.description.toLowerCase().includes(q)
  );
}

export function filterByCategory(bookmarks, category) {
  return bookmarks.filter(b => b.category === category);
}

export function groupByCategory(bookmarks) {
  const groups = {};
  for (const b of bookmarks) {
    if (!groups[b.category]) groups[b.category] = [];
    groups[b.category].push(b);
  }
  return groups;
}

export function validateBookmark(bookmark) {
  const errors = [];
  
  if (!bookmark.title || bookmark.title.trim() === '') {
    errors.push('Title is required');
  }
  if (!bookmark.url || !isValidUrl(bookmark.url)) {
    errors.push('Valid URL is required');
  }
  if (!bookmark.category || bookmark.category.trim() === '') {
    errors.push('Category is required');
  }
  if (bookmark.visibility !== 'private' && bookmark.visibility !== 'shared') {
    errors.push('Visibility must be private or shared');
  }
  
  return {
    valid: errors.length === 0,
    errors
  };
}

function isValidUrl(url) {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}
EOF
cat lib/bookmarks.js
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npm test -- test/bookmarks.test.js
```

Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/bookmarks.js test/bookmarks.test.js
git commit -m "feat: implement bookmark filtering, search, grouping logic"
```

---

### Task 7: Implement bookmark CRUD endpoints

**Files:**
- Create: `routes/bookmarks.js`
- Modify: `routes/api.js`

**Interfaces:**
- Consumes: `lib/bookmarks.js` (getAllVisible, search, filterByCategory, validateBookmark), `lib/storage.js` (readJSON, writeJSON)
- Produces:
  - `GET /api/bookmarks?category=X&search=Y` → 200 { bookmarks: [...] }
  - `POST /api/bookmarks` → 201 { ...bookmark } OR 400/401
  - `PATCH /api/bookmarks/:id` → 200 { ...bookmark } OR 403/404/400
  - `DELETE /api/bookmarks/:id` → 204 OR 403/404
  - `PATCH /api/bookmarks/:id/favorite` → 200 { ...bookmark }

- [ ] **Step 1: Create routes/bookmarks.js**

```bash
cat > routes/bookmarks.js << 'EOF'
import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { readJSON, writeJSON } from '../lib/storage.js';
import { getAllVisible, search, filterByCategory, validateBookmark } from '../lib/bookmarks.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf-8'));
const bookmarksPath = path.join(__dirname, '..', config.dataDir, 'bookmarks.json');

const router = express.Router();

async function loadBookmarks() {
  try {
    return await readJSON(bookmarksPath);
  } catch (e) {
    if (e.code === 'ENOENT') {
      return { bookmarks: [], favorites: {} };
    }
    throw e;
  }
}

async function saveBookmarks(data) {
  await writeJSON(bookmarksPath, data);
}

router.get('/', async (req, res) => {
  try {
    const { category, search: searchQuery } = req.query;
    const data = await loadBookmarks();
    
    let bookmarks = getAllVisible(data.bookmarks, req.user.username);
    
    if (searchQuery) {
      bookmarks = search(bookmarks, searchQuery);
    }
    
    if (category) {
      bookmarks = filterByCategory(bookmarks, category);
    }
    
    // Merge favorite state
    const userFavorites = data.favorites[req.user.username] || [];
    bookmarks = bookmarks.map(b => ({
      ...b,
      favorite: userFavorites.includes(b.id)
    }));
    
    res.json({ bookmarks });
  } catch (e) {
    console.error('GET /bookmarks error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/', async (req, res) => {
  try {
    const { title, url, category, description, visibility } = req.body;
    
    const validation = validateBookmark({ title, url, category, description, visibility });
    if (!validation.valid) {
      return res.status(400).json({ errors: validation.errors });
    }
    
    const bookmark = {
      id: uuidv4(),
      owner: req.user.username,
      category,
      title,
      url,
      description: description || '',
      visibility,
      favorite: false,
      position: 0,
      created: new Date().toISOString(),
      updated: new Date().toISOString()
    };
    
    const data = await loadBookmarks();
    data.bookmarks.push(bookmark);
    await saveBookmarks(data);
    
    res.status(201).json(bookmark);
  } catch (e) {
    console.error('POST /bookmarks error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;
    
    const data = await loadBookmarks();
    const bookmark = data.bookmarks.find(b => b.id === id);
    
    if (!bookmark) {
      return res.status(404).json({ error: 'Bookmark not found' });
    }
    
    if (bookmark.owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    
    // Validate if category/visibility changed
    const updated = { ...bookmark, ...updates, updated: new Date().toISOString() };
    const validation = validateBookmark({
      title: updated.title,
      url: updated.url,
      category: updated.category,
      visibility: updated.visibility
    });
    
    if (!validation.valid) {
      return res.status(400).json({ errors: validation.errors });
    }
    
    Object.assign(bookmark, updates, { updated: new Date().toISOString() });
    await saveBookmarks(data);
    
    res.json(bookmark);
  } catch (e) {
    console.error('PATCH /bookmarks/:id error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const data = await loadBookmarks();
    const idx = data.bookmarks.findIndex(b => b.id === id);
    
    if (idx === -1) {
      return res.status(404).json({ error: 'Bookmark not found' });
    }
    
    if (data.bookmarks[idx].owner !== req.user.username) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    
    data.bookmarks.splice(idx, 1);
    if (data.favorites[req.user.username]) {
      const favIdx = data.favorites[req.user.username].indexOf(id);
      if (favIdx >= 0) {
        data.favorites[req.user.username].splice(favIdx, 1);
      }
    }
    
    await saveBookmarks(data);
    res.status(204).send();
  } catch (e) {
    console.error('DELETE /bookmarks/:id error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/:id/favorite', async (req, res) => {
  try {
    const { id } = req.params;
    const { favorite } = req.body;
    
    const data = await loadBookmarks();
    const bookmark = data.bookmarks.find(b => b.id === id);
    
    if (!bookmark) {
      return res.status(404).json({ error: 'Bookmark not found' });
    }
    
    const visible = getAllVisible([bookmark], req.user.username);
    if (visible.length === 0) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    
    if (!data.favorites[req.user.username]) {
      data.favorites[req.user.username] = [];
    }
    
    const favIdx = data.favorites[req.user.username].indexOf(id);
    if (favorite && favIdx === -1) {
      data.favorites[req.user.username].push(id);
    } else if (!favorite && favIdx >= 0) {
      data.favorites[req.user.username].splice(favIdx, 1);
    }
    
    await saveBookmarks(data);
    
    bookmark.favorite = favorite;
    res.json(bookmark);
  } catch (e) {
    console.error('PATCH /bookmarks/:id/favorite error:', e);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
EOF
cat routes/bookmarks.js
```

- [ ] **Step 2: Update routes/api.js**

```bash
cat > routes/api.js << 'EOF'
import express from 'express';
import authRouter from './auth.js';
import bookmarksRouter from './bookmarks.js';

const router = express.Router();

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

router.use('/auth', authRouter);
router.use('/bookmarks', requireAuth, bookmarksRouter);

export default router;
EOF
cat routes/api.js
```

- [ ] **Step 3: Test the endpoints manually**

```bash
timeout 5 npm start &
sleep 2

# Register first admin
npm run init << EOF
testadmin
testpass123
EOF

# Try login
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"testadmin","password":"testpass123"}' \
  -c cookies.txt

# Check auth
curl http://localhost:3000/api/auth/check -b cookies.txt

# Get bookmarks (should be empty)
curl http://localhost:3000/api/bookmarks -b cookies.txt

wait
```

Expected: Login succeeds, auth check shows testadmin, bookmarks returns empty array.

- [ ] **Step 4: Commit**

```bash
git add routes/bookmarks.js routes/api.js
git commit -m "feat: implement bookmark CRUD endpoints and favorites"
```

---

### Phase 4: Frontend UI

### Task 8: Implement icon generation library

**Files:**
- Create: `lib/icons.js`
- Create: `routes/icons.js` (optional, or inline in server.js)

**Interfaces:**
- Produces:
  - `generateIconSVG(text, seed)` → string (SVG markup)
  - Deterministic color based on seed (category name or site name hash)

- [ ] **Step 1: Create lib/icons.js**

```bash
cat > lib/icons.js << 'EOF'
const colors = [
  '#00ffff', // cyan
  '#ff00ff', // magenta
  '#00ff00', // green
  '#ffff00', // yellow
  '#ff0080', // hot pink
  '#00ff80', // spring green
  '#8000ff', // violet
  '#ffaa00'  // orange
];

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash);
}

export function generateIconSVG(text, seed = '') {
  const initials = text
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0].toUpperCase())
    .join('')
    .slice(0, 2);
  
  const colorHash = hashString(seed || text);
  const color = colors[colorHash % colors.length];
  
  const svg = `<svg width="40" height="40" xmlns="http://www.w3.org/2000/svg">
    <rect width="40" height="40" fill="#0f0f0f" stroke="${color}" stroke-width="2" rx="4"/>
    <text x="20" y="24" font-size="18" font-weight="bold" fill="${color}" text-anchor="middle" font-family="monospace">${initials}</text>
  </svg>`;
  
  return svg;
}

export function getIconDataURI(text, seed = '') {
  const svg = generateIconSVG(text, seed);
  const encoded = Buffer.from(svg).toString('base64');
  return `data:image/svg+xml;base64,${encoded}`;
}
EOF
cat lib/icons.js
```

- [ ] **Step 2: Add icon endpoint to server.js**

```bash
cat > server.js << 'EOF'
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './routes/api.js';
import { generateIconSVG } from './lib/icons.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));

const app = express();

app.use(express.json());
app.use(cookieParser(config.sessionSecret));
app.use(express.static('public'));

// Session middleware
app.use((req, res, next) => {
  const sessionCookie = req.signedCookies.session;
  if (sessionCookie) {
    req.user = sessionCookie;
  }
  next();
});

// Icon generation endpoint
app.get('/api/icons/generate', (req, res) => {
  const { text = 'B', seed = '' } = req.query;
  const svg = generateIconSVG(text, seed);
  res.type('image/svg+xml').send(svg);
});

// API routes
app.use('/api', apiRouter);

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

const port = config.port || 3000;
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
EOF
cat server.js
```

- [ ] **Step 3: Commit**

```bash
git add lib/icons.js server.js
git commit -m "feat: add icon generation with deterministic colors"
```

---

### Task 9: Build SPA frontend (HTML + CSS)

**Files:**
- Create: `public/index.html`
- Create: `public/styles.css`

**Interfaces:**
- Produces: SPA shell with forms for login, add bookmark, and container for bookmark grid

- [ ] **Step 1: Create public/index.html**

```bash
mkdir -p public
cat > public/index.html << 'EOF'
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Homepage Bookmarks</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div id="app">
    <!-- Login Screen -->
    <div id="loginScreen" class="screen active">
      <div class="login-container">
        <h1>Homepage</h1>
        <form id="loginForm">
          <input type="text" id="username" placeholder="Username" required>
          <input type="password" id="password" placeholder="Password" required>
          <button type="submit">Login</button>
          <div id="loginError" class="error"></div>
        </form>
      </div>
    </div>

    <!-- Dashboard -->
    <div id="dashboardScreen" class="screen">
      <header class="header">
        <h1>Bookmarks</h1>
        <input type="text" id="searchBar" placeholder="Search bookmarks...">
        <div class="header-right">
          <button id="addBookmarkBtn" class="btn-primary">+ Add Bookmark</button>
          <div class="user-menu">
            <span id="usernameDisplay"></span>
            <button id="logoutBtn">Logout</button>
          </div>
        </div>
      </header>

      <div class="main">
        <aside class="sidebar">
          <div id="categoryList"></div>
        </aside>

        <main class="content">
          <div id="bookmarkGrid" class="bookmark-grid"></div>
        </main>
      </div>
    </div>

    <!-- Add/Edit Bookmark Modal -->
    <div id="bookmarkModal" class="modal hidden">
      <div class="modal-content">
        <div class="modal-header">
          <h2 id="modalTitle">Add Bookmark</h2>
          <button class="close-btn">&times;</button>
        </div>
        <form id="bookmarkForm">
          <input type="text" id="bookmarkTitle" placeholder="Title" required>
          <input type="url" id="bookmarkUrl" placeholder="https://example.com" required>
          <select id="bookmarkCategory" required>
            <option value="">Select or type category...</option>
          </select>
          <textarea id="bookmarkDescription" placeholder="Description..."></textarea>
          <label class="checkbox">
            <input type="checkbox" id="bookmarkVisibility">
            <span>Shared (uncheck for private)</span>
          </label>
          <div class="modal-buttons">
            <button type="submit" class="btn-primary">Save</button>
            <button type="button" class="btn-secondary" id="cancelBtn">Cancel</button>
          </div>
          <div id="bookmarkError" class="error"></div>
        </form>
      </div>
    </div>
  </div>

  <script src="/app.js" type="module"></script>
</body>
</html>
EOF
cat public/index.html
```

- [ ] **Step 2: Create public/styles.css**

```bash
cat > public/styles.css << 'EOF'
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

:root {
  --bg-dark: #0f0f0f;
  --bg-darker: #0a0a0a;
  --text-primary: #e0e0e0;
  --text-secondary: #a0a0a0;
  --border: #333;
  --accent-cyan: #00ffff;
  --accent-magenta: #ff00ff;
  --accent-green: #00ff00;
  --accent-yellow: #ffff00;
}

body {
  background-color: var(--bg-dark);
  color: var(--text-primary);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  line-height: 1.6;
}

#app {
  min-height: 100vh;
}

/* Screen Management */
.screen {
  display: none;
}

.screen.active {
  display: block;
}

/* Login Screen */
#loginScreen {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
}

.login-container {
  width: 100%;
  max-width: 300px;
  text-align: center;
}

.login-container h1 {
  font-size: 2rem;
  margin-bottom: 2rem;
  background: linear-gradient(45deg, var(--accent-cyan), var(--accent-magenta));
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

#loginForm {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

input, select, textarea, button {
  padding: 0.75rem;
  background-color: var(--bg-darker);
  color: var(--text-primary);
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 1rem;
  font-family: inherit;
}

input:focus, select:focus, textarea:focus, button:focus {
  outline: none;
  border-color: var(--accent-cyan);
  box-shadow: 0 0 10px rgba(0, 255, 255, 0.3);
}

button {
  cursor: pointer;
  background-color: var(--bg-darker);
  border: 2px solid var(--accent-cyan);
  color: var(--accent-cyan);
  transition: all 0.2s;
}

button:hover {
  background-color: rgba(0, 255, 255, 0.1);
  box-shadow: 0 0 15px rgba(0, 255, 255, 0.5);
}

.btn-primary {
  border-color: var(--accent-cyan);
  color: var(--accent-cyan);
}

.btn-secondary {
  border-color: var(--text-secondary);
  color: var(--text-secondary);
}

.error {
  color: #ff3333;
  font-size: 0.875rem;
  margin-top: 0.5rem;
}

/* Dashboard Header */
.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1.5rem;
  border-bottom: 1px solid var(--border);
  gap: 1rem;
  flex-wrap: wrap;
}

.header h1 {
  font-size: 1.5rem;
  flex: 0 0 auto;
}

#searchBar {
  flex: 1;
  min-width: 200px;
  max-width: 400px;
}

.header-right {
  display: flex;
  gap: 1rem;
  align-items: center;
}

.user-menu {
  display: flex;
  gap: 1rem;
  align-items: center;
  font-size: 0.875rem;
}

/* Main Layout */
.main {
  display: flex;
  height: calc(100vh - 80px);
}

.sidebar {
  width: 250px;
  border-right: 1px solid var(--border);
  overflow-y: auto;
  padding: 1rem;
  background-color: var(--bg-darker);
}

.content {
  flex: 1;
  overflow-y: auto;
  padding: 2rem;
}

#categoryList {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.category-item {
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s;
  font-size: 0.875rem;
}

.category-item:hover,
.category-item.active {
  border-color: var(--accent-cyan);
  color: var(--accent-cyan);
}

/* Bookmark Grid */
.bookmark-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 1.5rem;
}

.bookmark-card {
  background-color: var(--bg-darker);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 1rem;
  transition: all 0.3s;
  cursor: pointer;
}

.bookmark-card:hover {
  border-color: var(--accent-cyan);
  box-shadow: 0 0 15px rgba(0, 255, 255, 0.2);
}

.bookmark-icon {
  width: 40px;
  height: 40px;
  margin-bottom: 0.5rem;
}

.bookmark-title {
  font-weight: bold;
  margin-bottom: 0.5rem;
  word-break: break-word;
}

.bookmark-url {
  font-size: 0.75rem;
  color: var(--text-secondary);
  word-break: break-all;
  margin-bottom: 0.5rem;
}

.bookmark-description {
  font-size: 0.875rem;
  color: var(--text-secondary);
  margin-bottom: 0.75rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bookmark-actions {
  display: flex;
  gap: 0.5rem;
  font-size: 0.875rem;
}

.bookmark-actions button {
  flex: 1;
  padding: 0.4rem;
  background-color: transparent;
  border: 1px solid var(--border);
}

.favorite-btn {
  border-color: var(--accent-yellow) !important;
  color: var(--accent-yellow) !important;
}

.favorite-btn.active {
  background-color: rgba(255, 255, 0, 0.2);
}

/* Modal */
.modal {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: rgba(0, 0, 0, 0.8);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
}

.modal.hidden {
  display: none;
}

.modal-content {
  background-color: var(--bg-dark);
  border: 2px solid var(--accent-cyan);
  border-radius: 8px;
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  overflow-y: auto;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1.5rem;
  border-bottom: 1px solid var(--border);
}

.close-btn {
  background: none;
  border: none;
  color: var(--text-primary);
  font-size: 1.5rem;
  cursor: pointer;
}

#bookmarkForm {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.5rem;
}

.checkbox {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
}

.checkbox input[type="checkbox"] {
  width: auto;
}

.modal-buttons {
  display: flex;
  gap: 1rem;
}

.modal-buttons button {
  flex: 1;
}

/* Responsive */
@media (max-width: 768px) {
  .main {
    flex-direction: column;
    height: auto;
  }

  .sidebar {
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border);
    display: flex;
    overflow-x: auto;
    height: auto;
    gap: 0.5rem;
  }

  #categoryList {
    flex-direction: row;
    width: 100%;
  }

  .category-item {
    white-space: nowrap;
  }

  .content {
    padding: 1rem;
  }

  .bookmark-grid {
    grid-template-columns: 1fr;
  }

  .header {
    flex-direction: column;
    align-items: stretch;
  }

  #searchBar {
    min-width: unset;
    max-width: unset;
  }

  .header-right {
    flex-direction: column;
  }
}
EOF
cat public/styles.css
```

- [ ] **Step 3: Create public/app.js (skeleton)**

```bash
cat > public/app.js << 'EOF'
// Client-side SPA logic
const loginScreen = document.getElementById('loginScreen');
const dashboardScreen = document.getElementById('dashboardScreen');
const loginForm = document.getElementById('loginForm');
const logoutBtn = document.getElementById('logoutBtn');
const bookmarkModal = document.getElementById('bookmarkModal');
const addBookmarkBtn = document.getElementById('addBookmarkBtn');
const bookmarkForm = document.getElementById('bookmarkForm');

let currentUser = null;

async function init() {
  // Check if already logged in
  const check = await fetch('/api/auth/check');
  if (check.ok) {
    const { username } = await check.json();
    currentUser = username;
    showDashboard();
  } else {
    showLogin();
  }
}

function showLogin() {
  loginScreen.classList.add('active');
  dashboardScreen.classList.remove('active');
}

async function showDashboard() {
  dashboardScreen.classList.add('active');
  loginScreen.classList.remove('active');
  document.getElementById('usernameDisplay').textContent = currentUser;
  await loadBookmarks();
  await loadCategories();
}

async function loadBookmarks() {
  const response = await fetch('/api/bookmarks');
  if (!response.ok) return;
  
  const { bookmarks } = await response.json();
  renderBookmarks(bookmarks);
}

async function loadCategories() {
  const response = await fetch('/api/bookmarks');
  const { bookmarks } = await response.json();
  
  const categories = [...new Set(bookmarks.map(b => b.category))];
  const categoryList = document.getElementById('categoryList');
  categoryList.innerHTML = '<div class="category-item active" data-category="">All</div>' +
    categories.map(c => `<div class="category-item" data-category="${c}">${c}</div>`).join('');
}

function renderBookmarks(bookmarks) {
  const grid = document.getElementById('bookmarkGrid');
  grid.innerHTML = bookmarks.map(b => `
    <div class="bookmark-card" draggable="true" data-id="${b.id}">
      <img src="/api/icons/generate?text=${b.title}&seed=${b.category}" class="bookmark-icon" alt="">
      <div class="bookmark-title">${b.title}</div>
      <div class="bookmark-url">${b.url}</div>
      <div class="bookmark-description">${b.description}</div>
      <div class="bookmark-actions">
        <button class="favorite-btn ${b.favorite ? 'active' : ''}">★</button>
        <button class="edit-btn">Edit</button>
        <button class="delete-btn">Delete</button>
      </div>
    </div>
  `).join('');
}

// Event Listeners
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('username').value;
  const password = document.getElementById('password').value;
  
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  
  if (res.ok) {
    const { username } = await res.json();
    currentUser = username;
    showDashboard();
  } else {
    document.getElementById('loginError').textContent = 'Invalid credentials';
  }
});

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  currentUser = null;
  showLogin();
});

addBookmarkBtn.addEventListener('click', () => {
  document.getElementById('modalTitle').textContent = 'Add Bookmark';
  bookmarkForm.reset();
  bookmarkModal.classList.remove('hidden');
});

bookmarkForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const bookmark = {
    title: document.getElementById('bookmarkTitle').value,
    url: document.getElementById('bookmarkUrl').value,
    category: document.getElementById('bookmarkCategory').value,
    description: document.getElementById('bookmarkDescription').value,
    visibility: document.getElementById('bookmarkVisibility').checked ? 'shared' : 'private'
  };
  
  const res = await fetch('/api/bookmarks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bookmark)
  });
  
  if (res.ok) {
    bookmarkModal.classList.add('hidden');
    await loadBookmarks();
    await loadCategories();
  } else {
    const { errors } = await res.json();
    document.getElementById('bookmarkError').textContent = errors.join(', ');
  }
});

document.querySelector('.close-btn').addEventListener('click', () => {
  bookmarkModal.classList.add('hidden');
});

document.getElementById('cancelBtn').addEventListener('click', () => {
  bookmarkModal.classList.add('hidden');
});

init();
EOF
cat public/app.js
```

- [ ] **Step 4: Commit**

```bash
git add public/index.html public/styles.css public/app.js
git commit -m "feat: build SPA frontend with login, dashboard, and bookmark cards"
```

---

### Phase 5: Advanced Features

### Task 10: Implement search, filtering, and category display

**Files:**
- Modify: `public/app.js`

**Interfaces:**
- Consumes: existing bookmark endpoints with query params (category, search)
- Produces: real-time search/filter UI updates

- [ ] **Step 1: Enhance app.js with search and filter logic**

```bash
cat > public/app.js << 'EOF'
const loginScreen = document.getElementById('loginScreen');
const dashboardScreen = document.getElementById('dashboardScreen');
const loginForm = document.getElementById('loginForm');
const logoutBtn = document.getElementById('logoutBtn');
const bookmarkModal = document.getElementById('bookmarkModal');
const addBookmarkBtn = document.getElementById('addBookmarkBtn');
const bookmarkForm = document.getElementById('bookmarkForm');
const searchBar = document.getElementById('searchBar');

let currentUser = null;
let allBookmarks = [];
let selectedCategory = '';

async function init() {
  const check = await fetch('/api/auth/check');
  if (check.ok) {
    const { username } = await check.json();
    currentUser = username;
    showDashboard();
  } else {
    showLogin();
  }
}

function showLogin() {
  loginScreen.classList.add('active');
  dashboardScreen.classList.remove('active');
}

async function showDashboard() {
  dashboardScreen.classList.add('active');
  loginScreen.classList.remove('active');
  document.getElementById('usernameDisplay').textContent = currentUser;
  await loadBookmarks();
  await loadCategories();
}

async function loadBookmarks(category = '', search = '') {
  let url = '/api/bookmarks';
  const params = new URLSearchParams();
  if (category) params.append('category', category);
  if (search) params.append('search', search);
  if (params.toString()) url += '?' + params.toString();
  
  const response = await fetch(url);
  if (!response.ok) return;
  
  const { bookmarks } = await response.json();
  allBookmarks = bookmarks;
  renderBookmarks(bookmarks);
}

async function loadCategories() {
  const response = await fetch('/api/bookmarks');
  const { bookmarks } = await response.json();
  
  const categories = [...new Set(bookmarks.map(b => b.category))].sort();
  const categoryList = document.getElementById('categoryList');
  categoryList.innerHTML = '<div class="category-item active" data-category="">All</div>' +
    categories.map(c => `<div class="category-item" data-category="${c}">${c}</div>`).join('');
  
  categoryList.addEventListener('click', async (e) => {
    if (e.target.classList.contains('category-item')) {
      document.querySelectorAll('.category-item').forEach(el => el.classList.remove('active'));
      e.target.classList.add('active');
      selectedCategory = e.target.dataset.category;
      await updateView();
    }
  });
}

async function updateView() {
  const search = searchBar.value;
  await loadBookmarks(selectedCategory, search);
}

function renderBookmarks(bookmarks) {
  const grid = document.getElementById('bookmarkGrid');
  
  if (bookmarks.length === 0) {
    grid.innerHTML = '<p style="grid-column: 1/-1; text-align: center; padding: 2rem;">No bookmarks found</p>';
    return;
  }
  
  grid.innerHTML = bookmarks.map(b => `
    <div class="bookmark-card" data-id="${b.id}">
      <img src="/api/icons/generate?text=${encodeURIComponent(b.title)}&seed=${encodeURIComponent(b.category)}" class="bookmark-icon" alt="">
      <div class="bookmark-title">${escape(b.title)}</div>
      <a href="${b.url}" class="bookmark-url" target="_blank">${escape(new URL(b.url).hostname)}</a>
      <div class="bookmark-description">${escape(b.description)}</div>
      <div class="bookmark-actions">
        <button class="favorite-btn ${b.favorite ? 'active' : ''}" data-id="${b.id}" data-favorite="${b.favorite}">★</button>
        ${b.owner === currentUser ? `<button class="edit-btn" data-id="${b.id}">Edit</button>` : ''}
        ${b.owner === currentUser ? `<button class="delete-btn" data-id="${b.id}">Delete</button>` : ''}
      </div>
    </div>
  `).join('');
  
  // Attach event listeners
  grid.querySelectorAll('.favorite-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const favorite = btn.dataset.favorite === 'false';
      await toggleFavorite(id, favorite, btn);
    });
  });
  
  grid.querySelectorAll('.edit-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await editBookmark(btn.dataset.id);
    });
  });
  
  grid.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (confirm('Delete this bookmark?')) {
        await deleteBookmark(btn.dataset.id);
      }
    });
  });
}

async function toggleFavorite(id, favorite, btn) {
  const res = await fetch(`/api/bookmarks/${id}/favorite`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ favorite })
  });
  
  if (res.ok) {
    btn.dataset.favorite = favorite;
    btn.classList.toggle('active');
  }
}

async function deleteBookmark(id) {
  const res = await fetch(`/api/bookmarks/${id}`, { method: 'DELETE' });
  if (res.ok) {
    await updateView();
    await loadCategories();
  }
}

async function editBookmark(id) {
  const bookmark = allBookmarks.find(b => b.id === id);
  if (!bookmark) return;
  
  document.getElementById('modalTitle').textContent = 'Edit Bookmark';
  document.getElementById('bookmarkTitle').value = bookmark.title;
  document.getElementById('bookmarkUrl').value = bookmark.url;
  document.getElementById('bookmarkCategory').value = bookmark.category;
  document.getElementById('bookmarkDescription').value = bookmark.description;
  document.getElementById('bookmarkVisibility').checked = bookmark.visibility === 'shared';
  
  bookmarkForm.dataset.id = id;
  bookmarkModal.classList.remove('hidden');
}

function escape(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Event Listeners
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('username').value;
  const password = document.getElementById('password').value;
  
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  
  if (res.ok) {
    const { username } = await res.json();
    currentUser = username;
    showDashboard();
  } else {
    document.getElementById('loginError').textContent = 'Invalid credentials';
  }
});

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  currentUser = null;
  showLogin();
});

searchBar.addEventListener('input', async () => {
  await updateView();
});

addBookmarkBtn.addEventListener('click', () => {
  delete bookmarkForm.dataset.id;
  document.getElementById('modalTitle').textContent = 'Add Bookmark';
  bookmarkForm.reset();
  bookmarkModal.classList.remove('hidden');
});

bookmarkForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const id = bookmarkForm.dataset.id;
  const bookmark = {
    title: document.getElementById('bookmarkTitle').value,
    url: document.getElementById('bookmarkUrl').value,
    category: document.getElementById('bookmarkCategory').value,
    description: document.getElementById('bookmarkDescription').value,
    visibility: document.getElementById('bookmarkVisibility').checked ? 'shared' : 'private'
  };
  
  let res;
  if (id) {
    res = await fetch(`/api/bookmarks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bookmark)
    });
  } else {
    res = await fetch('/api/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bookmark)
    });
  }
  
  if (res.ok) {
    bookmarkModal.classList.add('hidden');
    await updateView();
    await loadCategories();
  } else {
    const { errors } = await res.json();
    document.getElementById('bookmarkError').textContent = errors.join(', ');
  }
});

document.querySelector('.close-btn').addEventListener('click', () => {
  bookmarkModal.classList.add('hidden');
});

document.getElementById('cancelBtn').addEventListener('click', () => {
  bookmarkModal.classList.add('hidden');
});

init();
EOF
cat public/app.js
```

- [ ] **Step 2: Test search and filter**

```bash
npm start &
sleep 2
# Manual test in browser: http://localhost:3000
wait
```

- [ ] **Step 3: Commit**

```bash
git add public/app.js
git commit -m "feat: add search, filtering, edit/delete UI to bookmarks"
```

---

### Task 11: Implement drag-and-drop reordering

**Files:**
- Modify: `lib/bookmarks.js` (add reordering logic)
- Modify: `routes/bookmarks.js` (position update endpoint)
- Modify: `public/app.js` (drag-and-drop UI)

**Interfaces:**
- Consumes: existing `/api/bookmarks/:id` PATCH endpoint with position field
- Produces: visual drag-and-drop feedback, position persisted on drop

- [ ] **Step 1: Add reordering logic to lib/bookmarks.js**

```bash
cat > lib/bookmarks.js << 'EOF'
export function getAllVisible(bookmarks, username) {
  return bookmarks.filter(b => 
    b.visibility === 'shared' || b.owner === username
  );
}

export function search(bookmarks, query) {
  const q = query.toLowerCase();
  return bookmarks.filter(b =>
    b.title.toLowerCase().includes(q) ||
    b.description.toLowerCase().includes(q)
  );
}

export function filterByCategory(bookmarks, category) {
  return bookmarks.filter(b => b.category === category);
}

export function groupByCategory(bookmarks) {
  const groups = {};
  for (const b of bookmarks) {
    if (!groups[b.category]) groups[b.category] = [];
    groups[b.category].push(b);
  }
  return groups;
}

export function sortByPosition(bookmarks, favorites = []) {
  return bookmarks.sort((a, b) => {
    const aFav = favorites.includes(a.id);
    const bFav = favorites.includes(b.id);
    if (aFav && !bFav) return -1;
    if (!aFav && bFav) return 1;
    return a.position - b.position;
  });
}

export function validateBookmark(bookmark) {
  const errors = [];
  
  if (!bookmark.title || bookmark.title.trim() === '') {
    errors.push('Title is required');
  }
  if (!bookmark.url || !isValidUrl(bookmark.url)) {
    errors.push('Valid URL is required');
  }
  if (!bookmark.category || bookmark.category.trim() === '') {
    errors.push('Category is required');
  }
  if (bookmark.visibility !== 'private' && bookmark.visibility !== 'shared') {
    errors.push('Visibility must be private or shared');
  }
  
  return {
    valid: errors.length === 0,
    errors
  };
}

function isValidUrl(url) {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}
EOF
cat lib/bookmarks.js
```

- [ ] **Step 2: Add drag-and-drop to public/app.js**

```bash
cat >> public/app.js << 'EOF'

// Drag and drop
let draggedElement = null;

document.getElementById('bookmarkGrid').addEventListener('dragstart', (e) => {
  if (e.target.classList.contains('bookmark-card')) {
    draggedElement = e.target;
    e.target.style.opacity = '0.5';
    e.dataTransfer.effectAllowed = 'move';
  }
});

document.getElementById('bookmarkGrid').addEventListener('dragend', (e) => {
  if (draggedElement) {
    draggedElement.style.opacity = '1';
    draggedElement = null;
  }
});

document.getElementById('bookmarkGrid').addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
});

document.getElementById('bookmarkGrid').addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!draggedElement || e.target === draggedElement) return;
  
  const targetCard = e.target.closest('.bookmark-card');
  if (!targetCard) return;
  
  const draggedId = draggedElement.dataset.id;
  const targetId = targetCard.dataset.id;
  
  const draggedBookmark = allBookmarks.find(b => b.id === draggedId);
  const targetBookmark = allBookmarks.find(b => b.id === targetId);
  
  if (!draggedBookmark || !targetBookmark) return;
  if (draggedBookmark.owner !== currentUser || targetBookmark.owner !== currentUser) return;
  
  // Swap positions
  const temp = draggedBookmark.position;
  draggedBookmark.position = targetBookmark.position;
  targetBookmark.position = temp;
  
  // Persist to server
  await fetch(`/api/bookmarks/${draggedId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position: draggedBookmark.position })
  });
  
  await fetch(`/api/bookmarks/${targetId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position: targetBookmark.position })
  });
  
  await updateView();
});
EOF
```

- [ ] **Step 3: Test drag-and-drop**

```bash
npm start &
sleep 2
# Manual test: drag bookmarks and verify they reorder
wait
```

- [ ] **Step 4: Commit**

```bash
git add lib/bookmarks.js public/app.js
git commit -m "feat: add drag-and-drop reordering for bookmarks"
```

---

### Phase 6: Deployment & Finalization

### Task 12: Create Dockerfile and systemd service

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`
- Create: `systemd/homepage-bookmarks.service`

**Interfaces:**
- Produces: Container image and systemd service template for production deployment

- [ ] **Step 1: Create Dockerfile**

```bash
cat > Dockerfile << 'EOF'
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY . .

EXPOSE 3000

CMD ["npm", "start"]
EOF
cat Dockerfile
```

- [ ] **Step 2: Create .dockerignore**

```bash
cat > .dockerignore << 'EOF'
node_modules
npm-debug.log
data
config.json
.git
.env
*.md
test/
EOF
cat .dockerignore
```

- [ ] **Step 3: Create systemd service**

```bash
mkdir -p systemd
cat > systemd/homepage-bookmarks.service << 'EOF'
[Unit]
Description=Homepage Bookmarks
After=network.target

[Service]
Type=simple
User=homelab
WorkingDirectory=/opt/homepage-bookmarks
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
cat systemd/homepage-bookmarks.service
```

- [ ] **Step 4: Commit**

```bash
git add Dockerfile .dockerignore systemd/
git commit -m "deploy: add Docker and systemd service configuration"
```

---

### Task 13: Write deployment README and verify all features

**Files:**
- Modify: `README.md`

**Interfaces:**
- Produces: Complete deployment and usage documentation

- [ ] **Step 1: Update README.md**

```bash
cat > README.md << 'EOF'
# Homepage Bookmarks

A self-hosted bookmark dashboard for your homelab with dark/neon UI, multi-user authentication, and drag-and-drop reordering.

## Features

- **Multi-user auth**: Bcrypt passwords, stateless session cookies (7-day expiry)
- **Categories**: Auto-created, collapsible, drag-and-drop reorderable
- **Search & filter**: Real-time search across titles and descriptions
- **Favorites**: Star bookmarks; pinned to the top per user
- **Drag-and-drop**: Reorder bookmarks within categories
- **Private & shared**: Own private bookmarks or share with the team
- **Generated icons**: Neon SVG badges with deterministic colors
- **Mobile responsive**: 1-column mobile, 2-3 columns desktop
- **Dark/neon theme**: Cyan, magenta, green, yellow accents

## Quick Start

### Development

```bash
npm install
npm run init        # Create first admin account
npm start           # http://localhost:3000
```

### Docker

```bash
docker build -t homepage-bookmarks .

# First run: create admin
docker run --rm -it \
  -v "$PWD/config.json:/app/config.json" \
  -v "$PWD/data:/app/data" \
  homepage-bookmarks npm run init

# Then start
docker run -d --name bookmarks -p 3000:3000 \
  -v "$PWD/config.json:/app/config.json" \
  -v "$PWD/data:/app/data" \
  homepage-bookmarks
```

### Systemd

1. Copy `systemd/homepage-bookmarks.service` to `/etc/systemd/system/`
2. Create `/opt/homepage-bookmarks/` and populate with source
3. Create user: `useradd -r -d /opt/homepage-bookmarks homelab`
4. Install: `sudo systemctl enable --now homepage-bookmarks`

## Configuration

Copy `config.example.json` to `config.json` and customize:

```json
{
  "port": 3000,
  "sessionSecret": "use a random 32+ character string",
  "dataDir": "./data",
  "sessionExpiry": 604800000
}
```

## Data

- `data/users.json` — user accounts with bcrypt hashes
- `data/bookmarks.json` — all bookmarks with visibility, favorites, positions

Both are .gitignored and created on first run.

## API

- `POST /api/auth/login` — username + password → session cookie
- `POST /api/auth/logout` — clear session
- `GET /api/auth/check` — verify current session
- `GET /api/bookmarks?category=X&search=Y` — list visible bookmarks
- `POST /api/bookmarks` — create bookmark
- `PATCH /api/bookmarks/:id` — update bookmark (owner only)
- `DELETE /api/bookmarks/:id` — delete bookmark (owner only)
- `PATCH /api/bookmarks/:id/favorite` — toggle favorite (per user)
- `GET /api/icons/generate?text=X&seed=Y` — get icon SVG

## Testing

```bash
npm test
```

## Security

- Passwords hashed with bcrypt (10 rounds)
- Session cookies signed and httpOnly
- Ownership enforced; non-owners cannot edit/delete shared bookmarks
- Keep on LAN; not suitable for internet exposure without additional auth layer

## License

MIT
EOF
cat README.md
```

- [ ] **Step 2: Test complete workflow**

```bash
# Clear old data
rm -rf data config.json

# Copy config template
cp config.example.json config.json

# Generate random secret
sed -i 's/change-me-to-a-random-32-char-string-xxxxxxxxxxxxxxxx/'"$(openssl rand -hex 16)"'/' config.json

# Run init
npm run init << EOF
testuser
testpass123
EOF

# Start server
timeout 10 npm start &
sleep 3

# Test login
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser","password":"testpass123"}' \
  -c cookies.txt -s | jq .

# Test add bookmark
curl -X POST http://localhost:3000/api/bookmarks \
  -H "Content-Type: application/json" \
  -d '{
    "title":"Prometheus",
    "url":"http://prometheus.local:9090",
    "category":"Monitoring",
    "description":"Metrics",
    "visibility":"shared"
  }' \
  -b cookies.txt -s | jq .

# Test get bookmarks
curl http://localhost:3000/api/bookmarks -b cookies.txt -s | jq .

# Test search
curl "http://localhost:3000/api/bookmarks?search=prom" -b cookies.txt -s | jq .

# Test icon generation
curl "http://localhost:3000/api/icons/generate?text=Prometheus&seed=Monitoring" -s | head -c 100

wait
```

Expected: All API endpoints work, bookmarks created/retrieved, search works, icon SVG served.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: add comprehensive deployment and usage guide"
```

---

### Task 14: Final verification and cleanup

**Files:**
- Verify all tests pass
- Clean up any debugging code
- Final commit

- [ ] **Step 1: Run full test suite**

```bash
npm test
```

Expected: All tests PASS.

- [ ] **Step 2: Start server and spot-check UI**

```bash
npm start &
sleep 2

echo "Navigate to http://localhost:3000 in browser"
echo "- Login as testuser / testpass123"
echo "- Add bookmarks in different categories"
echo "- Test search, filter, favorite, edit, delete"
echo "- Drag-and-drop reorder bookmarks"
echo "- Verify responsive on mobile (F12 device emulator)"

# Keep server running for manual testing
```

- [ ] **Step 3: Final commit**

```bash
git add .
git commit -m "test: verify all features working end-to-end"
```

---

## Execution Summary

The plan above is organized into 14 tasks across 6 phases:

1. **Setup** (Task 1): Project init, dependencies
2. **Backend Core** (Tasks 2-3): Storage layer, auth (bcrypt, sessions)
3. **API** (Tasks 4-7): Express setup, auth endpoints, bookmark CRUD, favorites
4. **Frontend** (Tasks 8-10): Icons, HTML/CSS, search/filter UI
5. **Features** (Task 11): Drag-and-drop reordering
6. **Deployment** (Tasks 12-14): Docker, systemd, README, verification

Each task includes:
- Exact file paths
- Complete code (no placeholders)
- Test code when applicable
- Exact commands with expected output
- Frequent commits

**Next Step:** Choose execution method below.

EOF
```

- [ ] **Step 5: Commit the plan**

```bash
git add docs/superpowers/plans/2026-07-20-homepage-bookmarks-implementation.md
git commit -m "plan: add detailed implementation plan for homepage bookmarks"
```

---

Plan complete and saved to `docs/superpowers/plans/2026-07-20-homepage-bookmarks-implementation.md`.

**Two execution options:**

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration. Parallel execution where possible.

**2. Inline Execution** — Execute tasks sequentially in this session using the executing-plans skill, with checkpoints for review.

Which approach would you prefer?