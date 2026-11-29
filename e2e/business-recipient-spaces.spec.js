import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { ec, call, login, capture, prepareMember, productInput, add, checkout } from './business-helpers.js';
import { MANAGER_EMAIL, USER_EMAIL } from './test-accounts.js';

const evidence = 'artifacts/business/recipient-spaces';
// U+3000, the full-width space that trim() keeps.
const wide = String.fromCharCode(0x3000);

// Follow-up to issue #128: the recipient name is optional, so a name of full-width spaces only is saved as no name
// (shown as 未入力) instead of an invisible one, both in the account's pickup contact and in an order.
test('a recipient name of full-width spaces only is saved as no name', async ({ browser }) => {
  test.setTimeout(180000);
  await mkdir(evidence, { recursive: true });
  const buyerContext = await browser.newContext();
  const sellerContext = await browser.newContext();
  const buyer = await buyerContext.newPage();
  const seller = await sellerContext.newPage();
  /** @type {{recipientName:string,recipientPhone:string,contactEmail:string}|null} */
  let savedContact = null;
  try {
    prepareMember(await login(seller, MANAGER_EMAIL), 'SELLER');
    prepareMember(await login(buyer, USER_EMAIL), 'USER');
    savedContact = await call(buyer.request, '/account/pickup-contact').then((r) => r.json());

    // The account's pickup contact through the API (its screen already removes the spaces before sending).
    const contact = { recipientName: wide.repeat(2), recipientPhone: '', contactEmail: '' };
    const saved = await call(buyer.request, '/account/pickup-contact', 'PUT', contact);
    expect(saved.status(), await saved.text()).toBe(200);
    expect((await saved.json()).recipientName).toBe('');
    expect((await call(buyer.request, '/account/pickup-contact').then((r) => r.json())).recipientName).toBe('');

    // An order placed with that contact has no recipient name.
    const created = await call(seller.request, '/products', 'POST', { ...productInput(), plantModelProfile: null });
    expect(created.status(), await created.text()).toBe(200);
    const product = await created.json();
    await add(buyer.request, product.id);
    const { order } = await checkout(buyer.request);
    expect(order.details.recipientName).toBe('');

    /** @returns {Promise<string>} */
    const recipientOfOrder = async () => {
      /** @type {Array<{id:string,details:{recipientName:string}}>} */
      const orders = await call(buyer.request, '/orders').then((r) => r.json());
      return orders.find((item) => item.id === order.id)?.details.recipientName ?? 'missing';
    };

    // The order's 受取連絡先を編集 sends the typed text as it is.
    await buyer.goto(`${ec}/purchases`);
    const card = buyer.getByTestId(`order-${order.id}`);
    const head = card.locator('.order-card-head');
    const openEditor = async () => {
      if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
      await card.getByText('受取連絡先を編集', { exact: true }).click();
    };
    await openEditor();
    const name = card.getByLabel('受取人氏名', { exact: true });
    await name.fill(wide.repeat(3));
    await card.getByRole('button', { name: '連絡先を保存', exact: true }).click();
    await expect.poll(recipientOfOrder).toBe('');

    // The store sees 未入力 rather than a blank name.
    await seller.goto(`${ec}/seller/orders`);
    const pickup = seller.getByTestId(`order-${order.id}`);
    await expect(pickup.locator('.pickup-recipient dd').first()).toHaveText('未入力');
    await capture(seller, `${evidence}/seller-order-no-name.png`, pickup);

    // Surrounding full-width spaces are removed from a real name.
    await buyer.reload();
    await openEditor();
    await name.fill(`${wide}山田 花子${wide}`);
    await card.getByRole('button', { name: '連絡先を保存', exact: true }).click();
    await expect.poll(recipientOfOrder).toBe('山田 花子');
    await seller.reload();
    await expect(pickup.locator('.pickup-recipient dd').first()).toHaveText('山田 花子');
    await capture(seller, `${evidence}/seller-order-reloaded.png`, pickup);

    await writeFile(
      `${evidence}/orders.json`,
      JSON.stringify(
        (await call(buyer.request, '/orders').then((r) => r.json())).filter(
          (/** @type {{id:string}} */ item) => item.id === order.id,
        ),
        null,
        2,
      ),
    );
  } finally {
    if (savedContact) await call(buyer.request, '/account/pickup-contact', 'PUT', savedContact);
    await buyerContext.close();
    await sellerContext.close();
  }
});
