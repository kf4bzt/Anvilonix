#!/usr/bin/env node
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createUserStore } from '../lib/userStore.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function main() {
  const usersPath = process.env.USERS_PATH || join(__dirname, '..', 'data', 'users.json');
  const store = createUserStore(usersPath);

  const rl = createInterface({ input: process.stdin, output: process.stdout });

  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║   Anvilonix Deploy — Initial Admin Setup   ║');
  console.log('╚══════════════════════════════════════════╝\n');

  const username = await rl.question('Admin username: ');
  const password = await rl.question('Admin password: ');
  const confirm = await rl.question('Confirm password: ');

  if (password !== confirm) {
    console.error('Passwords do not match.');
    process.exit(1);
  }
  if (!username || !password) {
    console.error('Username and password are required.');
    process.exit(1);
  }

  try {
    await store.addUser(username, password, 'admin');
    console.log(`\n✓ Admin user "${username}" created at ${usersPath}`);
    console.log('You can now start the server with: npm start\n');
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  } finally {
    rl.close();
  }
}

main();