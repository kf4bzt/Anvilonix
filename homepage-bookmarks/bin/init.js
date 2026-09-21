#!/usr/bin/env node

import readline from 'readline';
import path from 'path';
import { fileURLToPath } from 'url';
import { hashPassword } from '../lib/auth.js';
import { readJSON, writeJSON } from '../lib/storage.js';
import fs from 'fs/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '../data');
const usersFile = path.join(dataDir, 'users.json');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function prompt(question) {
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      resolve(answer);
    });
  });
}

// Was a hand-rolled raw-mode reader for asterisk-masked input; its
// control-character detection was broken (misfired on ordinary keystrokes,
// exiting the process immediately) and doubly fragile through any nested
// pty/exec layer (docker exec, ssh, etc.). Plain rl.question() — same as the
// username prompt — trades masking for something that actually works
// everywhere.
function promptPassword(question) {
  return prompt(question);
}

async function main() {
  try {
    // Check if users.json already exists
    try {
      await fs.stat(usersFile);
      console.log('users.json already exists. Skipping initialization.');
      rl.close();
      process.exit(0);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
      // File doesn't exist, continue with initialization
    }

    console.log('Homepage Bookmarks - First Run Setup');
    console.log('====================================');
    console.log('');

    // Prompt for username
    let username = '';
    while (!username) {
      username = await prompt('Enter admin username: ');
      if (!username) {
        console.log('Username cannot be empty.');
      }
    }

    // Prompt for password
    let password = '';
    while (!password) {
      password = await promptPassword('Enter password (visible, not masked): ');
      if (!password) {
        console.log('Password cannot be empty.');
      }
    }

    // Confirm password
    let confirmed = false;
    while (!confirmed) {
      const confirmPassword = await promptPassword('Confirm password: ');
      if (confirmPassword === password) {
        confirmed = true;
      } else {
        console.log('Passwords do not match. Please try again.');
      }
    }

    console.log('Hashing password...');

    // Hash the password
    const passwordHash = await hashPassword(password);

    // Create users object
    const users = {
      [username]: {
        password: passwordHash,
        created: new Date().toISOString()
      }
    };

    // Write users.json
    await writeJSON(usersFile, users);

    console.log('');
    console.log('Admin account created successfully!');
    console.log(`Username: ${username}`);
    console.log(`Users file: ${usersFile}`);
    console.log('');
    console.log('You can now start the server with: npm start');

    rl.close();
    process.exit(0);
  } catch (err) {
    console.error('Error during initialization:', err.message);
    rl.close();
    process.exit(1);
  }
}

main();
