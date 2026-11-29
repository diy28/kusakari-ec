import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { ec, call, login, capture, prepareMember, productInput } from './business-helpers.js';
import { ADMIN_EMAIL, MANAGER_EMAIL, USER_EMAIL } from './test-accounts.js';

const evidence = 'artifacts/business/text-spaces';
// U+3000, the full-width space that trim() and @NotBlank keep.
const wide = String.fromCharCode(0x3000);
const invalid = { code: 'INVALID_INPUT', message: '入力内容・文字数・数値の範囲を確認してください。' };

/** @param {import('@playwright/test').APIResponse} response @param {string} label */
async function expectInvalid(response, label) {
  expect(response.status(), label).toBe(400);
  expect(await response.json(), label).toEqual(invalid);
}

/** @param {import('@playwright/test').APIRequestContext} request @param {Record<string,string>} input */
async function submitApplication(request, input) {
  const csrf = await call(request, '/auth/csrf').then((r) => r.json());
  return request.post(`${ec}/api/account/store-applications`, {
    headers: { [csrf.headerName]: csrf.token },
    multipart: {
      application: {
        name: 'application.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(input)),
      },
      document: { name: 'verification.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') },
    },
  });
}

// Follow-up to issue #128: required text typed by people is checked after removing surrounding spaces, full-width
// ones included, so a value of full-width spaces only is refused like an empty one and is never saved.
test('store, application, product and reason texts of full-width spaces only are refused', async ({ browser }) => {
  test.setTimeout(240000);
  await mkdir(evidence, { recursive: true });
  const ownerContext = await browser.newContext();
  const userContext = await browser.newContext();
  const adminContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const user = await userContext.newPage();
  const admin = await adminContext.newPage();
  const tag = randomUUID().slice(0, 8);
  try {
    prepareMember(await login(owner, MANAGER_EMAIL), 'SHOP_OWNER');
    /** @returns {Promise<Array<{id:number,name:string,address:string,hours:string}>>} */
    const stores = () => call(owner.request, '/seller/stores').then((r) => r.json());

    // Store: adding one on the screen with a name of full-width spaces shows the input error and adds nothing.
    const before = await stores();
    await owner.goto(`${ec}/seller/stores`);
    const form = owner.locator('form').filter({ has: owner.getByRole('button', { name: '店舗を作成' }) });
    await form.getByLabel('店舗名', { exact: true }).fill(wide.repeat(2));
    await form.getByLabel('所在地', { exact: true }).fill('東京都 空白検証');
    await form.getByLabel('営業時間', { exact: true }).fill('10:00-18:00');
    await form.getByRole('button', { name: '店舗を作成' }).click();
    await expect(owner.getByRole('alert')).toContainText(invalid.message);
    expect(await stores()).toEqual(before);

    // Surrounding full-width spaces are removed before the store is saved.
    const storeName = `空白検証 ${tag}`;
    await form.getByLabel('店舗名', { exact: true }).fill(`${wide}${storeName}${wide}`);
    await form.getByRole('button', { name: '店舗を作成' }).click();
    await expect(owner.getByRole('status')).toContainText('店舗を作成しました。');
    await owner.reload();
    await expect(owner.getByRole('cell', { name: storeName, exact: true })).toBeVisible();
    await capture(owner, `${evidence}/stores-reloaded.png`);
    const created = (await stores()).find((store) => store.name === storeName);
    expect(created).toBeTruthy();

    // Store edit and creation through the API: name, address and hours alike.
    const profile = await call(owner.request, `/stores/${created.id}`).then((r) => r.json());
    const storeInput = {
      revision: profile.revision,
      name: storeName,
      contact: '',
      email: '',
      address: '東京都 空白検証',
      hours: '10:00-18:00',
      story: '',
    };
    for (const key of ['name', 'address', 'hours']) {
      await expectInvalid(
        await call(owner.request, `/seller/stores/${created.id}`, 'PUT', { ...storeInput, [key]: wide }),
        `store edit ${key}`,
      );
      await expectInvalid(
        await call(owner.request, '/seller/stores', 'POST', { ...storeInput, revision: 0, [key]: ` ${wide}` }),
        `store creation ${key}`,
      );
    }
    const unchanged = (await stores()).find((store) => store.id === created.id);
    expect(unchanged).toMatchObject({ name: storeName, address: '東京都 空白検証', hours: '10:00-18:00' });

    // Product: the name and the description.
    const product = { ...productInput(), plantModelProfile: null, heightCm: null };
    for (const key of ['name', 'description']) {
      await expectInvalid(
        await call(owner.request, '/products', 'POST', { ...product, [key]: wide.repeat(3) }),
        `product ${key}`,
      );
    }
    const listed = await call(owner.request, '/seller/products?storeId=1').then((r) => r.json());
    expect(listed.some((/** @type {{sku:string}} */ item) => item.sku === product.sku)).toBe(false);

    // Application: the company, the contact and the address. An applicant without an application starts the test.
    const applicant = await login(user, USER_EMAIL);
    prepareMember(applicant, 'SHOP_OWNER_APPLICANT');
    const application = {
      company: `空白検証 ${tag}`,
      contact: '空白検証',
      email: USER_EMAIL,
      address: '東京都 空白検証',
      phone: '0312345678',
    };
    for (const key of ['company', 'contact', 'address'])
      await expectInvalid(await submitApplication(user.request, { ...application, [key]: wide }), `application ${key}`);
    expect(await call(user.request, '/account/store-applications').then((r) => r.json())).toEqual([]);

    // Reasons. The checks come before the order, store or organization is looked up, so ids that do not exist keep
    // these irreversible operations from touching data even if the check were missing.
    prepareMember(applicant, 'USER');
    await expectInvalid(
      await call(user.request, `/orders/${randomUUID()}/cancellation`, 'POST', { reason: wide }),
      'buyer cancellation',
    );
    prepareMember(await login(admin, ADMIN_EMAIL), 'ADMIN');
    await expectInvalid(
      await call(admin.request, '/operator/stores/999999999/order-cancellations', 'POST', { reason: wide }),
      'store order cancellations',
    );
    for (const action of ['stop-accepting', 'order-cancellations'])
      await expectInvalid(
        await call(admin.request, `/operator/organizations/999999999/${action}`, 'POST', { reason: wide }),
        `organization ${action}`,
      );

    // A warning needs a reason; full-width spaces only are treated as none.
    const warning = await call(admin.request, `/operator/stores/${created.id}/warning`, 'PUT', {
      warned: true,
      reason: wide.repeat(2),
    });
    expect(warning.status()).toBe(400);
    expect((await warning.json()).code).toBe('REASON_REQUIRED');
    const after = (await stores()).find((store) => store.id === created.id);
    expect(after?.warning ?? null).toBeNull();

    await writeFile(`${evidence}/stores.json`, JSON.stringify(await stores(), null, 2));
  } finally {
    await ownerContext.close();
    await userContext.close();
    await adminContext.close();
  }
});
