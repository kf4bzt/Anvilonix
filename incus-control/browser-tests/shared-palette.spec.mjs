import { test, expect } from '@playwright/test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep, extname } from 'node:path';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const frontends = [
  { app: 'incus-control', path: '/', primary: 'primary', healthy: 'status-pill running', alias: '--primary' },
  { app: 'anvilonix-backups', path: '/', primary: 'primary', healthy: 'status-pill success', alias: '--primary' },
  { app: 'anvilonix-dashboard', path: '/', primary: 'primary', healthy: 'pill good', alias: '--mint' },
  { app: 'anvilonix-dashboard', path: '/workspace/index.html', primary: 'primary', healthy: 'pill good', alias: '--mint' },
  { app: 'anvilonix-deploy', path: '/', primary: 'btn-deploy', healthy: 'status-badge status-deployed', alias: '--cyan' },
  { app: 'anvilonix-monitoring', path: '/', healthy: 'badge', alias: '--blue', aliasColor: '#3b82f6' },
  { app: 'anvilonix-site', path: '/', alias: '--cyan' },
];

for (const frontend of frontends) {
  test(`shared palette loads and resolves in ${frontend.app}${frontend.path}`, async ({ page }) => {
    const publicDir = resolve(repo, frontend.app, 'public');
    // Serve actual HTML/CSS with application scripts suppressed: this checks each
    // standalone image's asset paths and cascade without requiring infrastructure.
    const server = http.createServer(async (req, res) => {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(publicDir, pathname === '/' ? 'index.html' : pathname.slice(1));
      if (!file.startsWith(publicDir + sep)) { res.writeHead(403); res.end(); return; }
      const extension = extname(file);
      if (extension === '.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(); return; }
      try {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': extension === '.css' ? 'text/css' : extension === '.html' ? 'text/html' : 'application/octet-stream' });
        res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const assets = [];
    page.on('response', response => { if (response.url().endsWith('/anvilonix-palette.css')) assets.push(response.status()); });
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}${frontend.path}`);
      const expected = { canvas:'#060913', surface:'#0e1528', elevated:'#17223f', border:'#23335c', primary:'#00f0ff', ai:'#a855f7', 'ai-secondary':'#ec4899', infrastructure:'#3b82f6', success:'#00e676', warning:'#ffab00', danger:'#ff1744' };
      const actual = await page.evaluate(keys => {
        const style = getComputedStyle(document.body);
        return Object.fromEntries(keys.map(key => [key, style.getPropertyValue('--anvilonix-' + key).trim()]));
      }, Object.keys(expected));
      expect(actual).toEqual(expected);
      expect(assets).toEqual([200]);
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(6, 9, 19)');
      expect(await page.evaluate(alias => getComputedStyle(document.body).getPropertyValue(alias).trim(), frontend.alias)).toBe(frontend.aliasColor || '#00f0ff');
      if (frontend.primary) {
        await page.evaluate(className => { const el = document.createElement('button'); el.id = 'palette-action-probe'; el.className = className; el.textContent = 'Action'; document.body.append(el); }, frontend.primary);
        await expect(page.locator('#palette-action-probe')).toHaveCSS('background-color', 'rgb(0, 240, 255)');
        await expect(page.locator('#palette-action-probe')).toHaveCSS('color', 'rgb(6, 9, 19)');
      }
      if (frontend.healthy) {
        await page.evaluate(className => { const el = document.createElement('span'); el.id = 'palette-status-probe'; el.className = className; el.textContent = 'Healthy'; document.body.append(el); }, frontend.healthy);
        await expect(page.locator('#palette-status-probe')).toHaveCSS('color', 'rgb(0, 230, 118)');
        await expect(page.locator('#palette-status-probe')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      }
    } finally {
      await page.close(); server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
