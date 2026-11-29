import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { ec, call, login, capture, prepareMember } from './business-helpers.js';
import { ADMIN_EMAIL } from './test-accounts.js';

const evidence = 'artifacts/business/category-name';
// U+3000, the full-width space that trim() and @NotBlank used to keep.
const wide = String.fromCharCode(0x3000);
const invalid = { code: 'INVALID_INPUT', message: '入力内容・文字数・数値の範囲を確認してください。' };

// Issue #128: a category name made only of spaces is refused, full-width spaces (U+3000) included (EC-A07 5a),
// and the 30-character limit applies to the name after its surrounding spaces are removed.
test('category names are checked after removing half- and full-width spaces', async ({ browser }) => {
  await mkdir(evidence, { recursive: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  /** @type {string[]} */ const created = [];
  try {
    prepareMember(await login(page, ADMIN_EMAIL), 'ADMIN');
    const tag = randomUUID().replaceAll('-', '');
    /** @returns {Promise<string[]>} */
    const listed = () => call(page.request, '/categories').then((r) => r.json());
    /** @param {string} previous @param {string} name */
    const save = (previous, name) => call(page.request, '/operator/categories', 'PUT', { previous, name });
    const before = await listed();

    // EC-A07 5a on the screen: a name of full-width spaces only is not added and the input error is shown.
    await page.goto(`${ec}/operator/categories`);
    const nameInput = page.getByLabel('カテゴリ名');
    const saveButton = page.getByRole('button', { name: '保存', exact: true });
    await nameInput.fill(wide.repeat(2));
    await saveButton.click();
    await expect(page.getByRole('alert')).toContainText(invalid.message);
    expect(await listed()).toEqual(before);

    // Surrounding full-width spaces are removed before saving.
    const padded = `前後${tag.slice(0, 8)}`;
    created.push(padded);
    await nameInput.fill(`${wide}${padded}${wide}`);
    await saveButton.click();
    await expect(page.getByRole('status')).toContainText('保存しました。');
    await page.reload();
    await expect(page.locator('section').filter({ has: page.getByText(padded, { exact: true }) })).toHaveCount(1);
    await capture(page, `${evidence}/categories-reloaded.png`);
    expect(await listed()).toContain(padded);

    // The API refuses half-width and full-width spaces alike, for an addition and for an edit (EC-A08).
    for (const [previous, name] of [
      ['', ' '],
      ['', wide],
      ['', ` ${wide}\t`],
      [padded, wide],
    ]) {
      const refused = await save(previous, name);
      expect(refused.status(), JSON.stringify(name)).toBe(400);
      expect(await refused.json()).toEqual(invalid);
    }

    // 30 characters after removing the spaces are accepted, 31 are not.
    const thirty = `境界${tag}`.slice(0, 30);
    const thirtyOne = `境界${tag}`.slice(0, 31);
    expect([thirty.length, thirtyOne.length]).toEqual([30, 31]);
    created.push(thirty);
    const accepted = await save('', `${wide}${thirty}${wide}`);
    expect(accepted.status(), await accepted.text()).toBe(200);
    const tooLong = await save('', `${wide}${thirtyOne}${wide}`);
    expect(tooLong.status()).toBe(400);
    expect(await tooLong.json()).toEqual(invalid);

    const persisted = await listed();
    expect(persisted).toContain(padded);
    expect(persisted).toContain(thirty);
    for (const name of [wide, wide.repeat(2), `${wide}${padded}${wide}`, `${wide}${thirty}${wide}`, thirtyOne])
      expect(persisted).not.toContain(name);
    await writeFile(`${evidence}/categories.json`, JSON.stringify(persisted, null, 2));
  } finally {
    for (const name of created) await call(page.request, `/operator/categories/${encodeURIComponent(name)}`, 'DELETE');
    await context.close();
  }
});
