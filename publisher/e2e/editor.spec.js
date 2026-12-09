import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const prices = JSON.parse(await readFile(new URL('../../data/prices.json', import.meta.url)));
const catalog = JSON.parse(await readFile(new URL('../catalog.json', import.meta.url)));
const sha = 'a'.repeat(40);
async function setup(page, mode = 'success') {
  const posts = []; let current = { ...prices };
  await page.route('https://editor.test/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/session') return mode === 'anonymous' ? reply({ error: 'Please sign in to continue.' },401) : reply({ email: 'time2dive3@gmail.com', csrf: 'csrf' });
    if (path === '/api/prices' && req.method() === 'GET') return reply({ sha, prices: current, catalog });
    if (path === '/api/prices') {
      posts.push(req.postDataJSON());
      expect(req.headers()['x-csrf-token']).toBe('csrf');
      if (mode === 'conflict') return reply({ error: 'Prices changed since you opened the editor.' },409);
      current = posts[0].prices; return reply({ prices: current, sha: 'b'.repeat(40), commit: 'c'.repeat(40) });
    }
    if (path === '/api/status') return reply({ state: 'published' });
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!['index.html','style.css','editor.js'].includes(file)) return route.fulfill({status:404,body:''});
    return route.fulfill({ contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html', body: await readFile(new URL('../public/' + file, import.meta.url), 'utf8') });
  });
  await page.goto('https://editor.test/');
  return posts;
}
test('edit, review, cancel and publish only changed prices', async ({ page }) => {
  const posts = await setup(page);
  await expect(page.locator('#price-visual')).toHaveValue('15.00');
  await expect(page.locator('input')).toHaveCount(catalog.length);
  await page.locator('#price-visual').fill('17.50');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await expect(page.locator('#changes')).toContainText('Visual inspection: $15.00 → $17.50');
  await expect(page.locator('#price-visual')).toBeDisabled();
  expect(posts).toHaveLength(0);
  await page.getByRole('button', { name: 'Back to editing' }).click();
  await expect(page.locator('#price-visual')).toBeEnabled();
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Publish prices' }).click();
  await expect(page.locator('#deployment')).toContainText('Published successfully');
  expect(posts).toHaveLength(1);
  expect(posts[0]).toEqual({ sha, prices: { ...prices, visual: 1750 } });
  await expect(page.locator('#count')).toHaveText('No changes');
});
test('conflicts require reloading before another publish', async ({ page }) => {
  const posts = await setup(page, 'conflict');
  await page.locator('#price-visual').fill('19');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Publish prices' }).click();
  await expect(page.locator('#status')).toContainText('Reload saved prices');
  await expect(page.locator('#review')).toBeDisabled();
  expect(posts).toHaveLength(1);
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#reload').click();
  await expect(page.locator('#price-visual')).toHaveValue('15.00');
  await expect(page.locator('#review')).toBeEnabled();
});
test('mobile layout fits screen and invalid prices cannot be reviewed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const posts = await setup(page);
  await expect(page.locator('#price-visual')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#price-visual').fill('-4');
  await page.locator('#review').click();
  await expect(page.locator('#confirmation')).toBeHidden();
  expect(posts).toHaveLength(0);
});
test('anonymous visitor sees login, no editable prices', async ({ page }) => {
  await setup(page, 'anonymous');
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.locator('#editor')).toBeHidden();
});
test('desktop editor screenshot', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await setup(page); await expect(page.locator('#price-visual')).toBeVisible();
  await page.screenshot({ path: 'test-results/editor-desktop.png', fullPage: true });
});

test('manual status checks show feedback while awaiting the response', async ({ page }) => {
  await setup(page);
  let checks = 0, release;
  await page.route('https://editor.test/api/status?*', async route => {
    checks++;
    if (checks > 1) await new Promise(resolve => { release = resolve; });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ state: checks === 1 ? 'pending' : 'published' }) });
  });
  await page.locator('#price-visual').fill('15.01');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Publish prices' }).click();
  await expect(page.locator('#deployment')).toContainText('Last checked at');
  await page.locator('#check').click();
  await expect(page.locator('#check')).toHaveText('Checking…');
  await expect(page.locator('#check')).toBeDisabled();
  await expect(page.locator('#deployment')).toContainText('Checking the website');
  await expect.poll(() => !!release).toBe(true);
  release();
  await expect(page.locator('#deployment')).toContainText('Published successfully');
  await expect(page.locator('#check')).toBeHidden();
});
