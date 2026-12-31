import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

import { createApp } from '../src/app.js';
import { FakeDb } from './fake-db.js';

// شغّل الفحوصات بالأمر: npm test
// بتستخدم قاعدة بيانات وهمية بالذاكرة، فما بتلمس متجرك الحقيقي.

const ID = 'Abcdefghij0123456789';
const users = {
  sara: { uid: 'sara', email_verified: true },
  omar: { uid: 'omar', email_verified: true },
  unverified: { uid: 'new', email_verified: false },
};
let deletedUsers = [];
const auth = {
  async deleteUser(uid) {
    if (deletedUsers.includes(uid)) {
      throw Object.assign(new Error('gone'), { code: 'auth/user-not-found' });
    }
    deletedUsers.push(uid);
  },
  async verifyIdToken(token) {
    if (users[token]) return users[token];
    throw Object.assign(new Error('bad token'), { code: 'auth/argument-error' });
  },
};

// بتحفظ الإشعارات بدل ما تبعتها.
let sent = [];
const messaging = {
  async sendEach(messages) {
    sent.push(...messages);
    return {
      responses: messages.map(({ token }) =>
        token === 'gone'
          ? { error: { code: 'messaging/registration-token-not-registered' } }
          : {},
      ),
    };
  },
};
// الإشعار بينبعت بعد الرد، فبنستناه شوي.
const notifications = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  const result = sent.map((m) => `${m.token}: ${m.notification.title}`);
  sent = [];
  return result;
};

const db = new FakeDb();
let server;
let base;

before(async () => {
  server = createApp({ db, auth, messaging }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

beforeEach(() => {
  sent = [];
  deletedUsers = [];
  db.data = {
    products: {
      dress: { name: 'Dress', nameAr: 'فستان', price: 64, sizes: ['S', 'M'], order: 1 },
      tee: { name: 'Tee', nameAr: 'قميص', price: 28, sizes: ['L'], order: 0 },
    },
    users: { sara: { name: 'Sara', phone: '1', cart: [{ product: 'dress' }] } },
    orders: {},
  };
});

async function call(method, path, { token, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

const order = (changes = {}) => ({
  requestId: ID,
  items: [
    { productId: 'dress', size: 'M', quantity: 1 },
    { productId: 'tee', size: 'L', quantity: 2 },
  ],
  payment: 'cash',
  address: '12 Sample Street',
  expectedTotal: 125, // 64 + 28 * 2 + 5
  ...changes,
});
const place = (changes, token = 'sara') =>
  call('POST', '/orders', { token, body: order(changes) });

test('products come sorted and need no sign in', async () => {
  const { status, json } = await call('GET', '/products');
  assert.equal(status, 200);
  assert.deepEqual(json.products.map((p) => p.id), ['tee', 'dress']);
});

test('orders need a valid, verified user', async () => {
  assert.equal((await call('POST', '/orders', { body: order() })).status, 401);
  assert.equal((await place({}, 'forged')).status, 401);
  assert.equal((await place({}, 'unverified')).json.error.code, 'email_not_verified');
});

test('the server sets the price and empties the cart', async () => {
  const { status, json } = await place();
  assert.equal(status, 201);
  assert.equal(json.order.total, 125);
  assert.equal(json.order.customer, 'Sara');
  assert.equal(json.order.userId, undefined);
  assert.deepEqual(db.data.users.sara, { name: 'Sara', phone: '1', cart: [] });
});

test('a price sent by the app is ignored', async () => {
  const items = [{ productId: 'dress', size: 'M', quantity: 1, price: 1 }];
  const cheap = await place({ items, expectedTotal: 6 });
  assert.equal(cheap.status, 409);
  assert.equal(cheap.json.error.code, 'price_changed');
  assert.deepEqual(db.data.orders, {});
  const fair = await place({ items, expectedTotal: 69 });
  assert.equal(fair.json.order.items[0].price, 64);
});

test('retrying the same request makes one order', async () => {
  assert.equal((await place()).status, 201);
  assert.equal((await place()).status, 200);
  assert.equal(Object.keys(db.data.orders).length, 1);
  assert.equal((await place({}, 'omar')).json.error.code, 'conflict');
});

test('bad input is refused', async () => {
  const item = { productId: 'dress', size: 'M', quantity: 1 };
  for (const changes of [
    { items: [] },
    { items: [{ ...item, quantity: 0 }] },
    { items: [{ ...item, quantity: 1.5 }] },
    { items: [{ ...item, quantity: -3 }] },
    { items: [{ ...item, size: 'XXL' }] },
    { items: [{ ...item, productId: '../users/omar' }] },
    { address: '   ' },
    { payment: 'gold' },
    { requestId: 'short' },
  ]) {
    assert.equal((await place(changes)).status, 400, JSON.stringify(changes));
  }
  const gone = await place({ items: [{ ...item, productId: 'hat' }] });
  assert.equal(gone.json.error.code, 'product_gone');
});

test('only the owner cancels, and only before delivery', async () => {
  await place();
  const cancel = (token) => call('POST', `/orders/${ID}/cancel`, { token });
  assert.equal((await cancel('omar')).status, 404);
  db.data.orders[ID].status = 'onTheWay';
  assert.equal((await cancel('sara')).json.error.code, 'not_cancellable');
  db.data.orders[ID].status = 'preparing';
  assert.equal((await cancel('sara')).json.order.status, 'cancelled');
});

test('an order is rated once, after delivery', async () => {
  await place();
  const rate = (rating) =>
    call('POST', `/orders/${ID}/rating`, { token: 'sara', body: { rating, review: ' ok ' } });
  assert.equal((await rate(5)).json.error.code, 'not_ratable');
  db.data.orders[ID].status = 'delivered';
  assert.equal((await rate(6)).status, 400);
  assert.equal((await rate(5)).json.order.review, 'ok');
  assert.equal((await rate(1)).status, 409);
});

test('an order takes from stock, and never more than there is', async () => {
  db.data.products.dress.stock = { S: 9, M: 3 }; // tee بدون مخزون، يعني بدون حد
  assert.equal((await place()).status, 201);
  assert.equal((await place()).status, 200); // إعادة المحاولة ما بتخصم مرتين
  assert.deepEqual(db.data.products.dress.stock, { S: 9, M: 2 });
  assert.equal(db.data.products.tee.stock, undefined);

  // نفس المقاس بسطرين: لازم ينجمعوا.
  const line = { productId: 'dress', size: 'M', quantity: 2 };
  const requestId = ID.replace('A', 'B');
  const tooMany = await place({ requestId, items: [line, { ...line, quantity: 1 }], expectedTotal: 197 });
  assert.equal(tooMany.status, 409);
  assert.equal(tooMany.json.error.code, 'out_of_stock');
  assert.equal(db.data.orders[requestId], undefined);
  assert.equal(db.data.products.dress.stock.M, 2);

  assert.equal((await place({ requestId, items: [line], expectedTotal: 133 })).status, 201);
  assert.equal(db.data.products.dress.stock.M, 0);
});

test('delivery is priced by area', async () => {
  db.data.settings = {
    delivery: {
      zones: [
        { id: 'gaza', name: 'Gaza', nameAr: 'غزة', fee: 3 },
        { id: 'rafah', name: 'Rafah', nameAr: 'رفح', fee: 8 },
      ],
      freeOver: null,
    },
  };
  // بدون منطقة، أو منطقة مش موجودة: ما منخمّن السعر.
  assert.equal((await place()).json.error.code, 'choose_zone');
  assert.equal((await place({ zoneId: 'mars' })).json.error.code, 'choose_zone');
  assert.equal((await place({ zoneId: 'a/b' })).status, 400);
  // الزبون اختار البعيدة وبعت سعر القريبة.
  assert.equal((await place({ zoneId: 'rafah', expectedTotal: 123 })).json.error.code, 'price_changed');
  assert.deepEqual(db.data.orders, {});

  const { json } = await place({ zoneId: 'rafah', expectedTotal: 128 }); // 120 + 8
  assert.equal(json.order.shipping, 8);
  assert.deepEqual(json.order.zone, { id: 'rafah', name: 'Rafah', nameAr: 'رفح' });

  // حذف الحساب بيمسح المنطقة كمان.
  await call('POST', '/account/delete', { token: 'sara' });
  assert.equal(db.data.orders[ID].zone, null);
});

test('delivery is free from the chosen amount', async () => {
  db.data.settings = { delivery: { zones: [], freeOver: 121 } };
  assert.equal((await place()).json.order.shipping, 5); // 120 أقل من الحد
  db.data.settings.delivery.freeOver = 120;
  const { json } = await place({ requestId: ID.replace('A', 'B'), expectedTotal: 120 });
  assert.equal(json.order.shipping, 0);
});

test('a coupon takes money off, once per customer', async () => {
  db.data.coupons = {
    SAVE10: { type: 'percent', value: 10, minSubtotal: 100, maxUses: 2, used: 0, expires: null, active: true },
  };
  db.data.admins = { omar: {} };
  const check = (code, token = 'sara') => call('POST', '/coupons/check', { token, body: { code } });
  const second = ID.replace('A', 'B');
  const withCoupon = { coupon: 'save10 ', expectedTotal: 113 }; // 120 - 12 + 5
  const { SAVE10 } = db.data.coupons;

  const { json } = await check(' save10');
  assert.deepEqual(json.coupon, { code: 'SAVE10', type: 'percent', value: 10, minSubtotal: 100 });
  // الخصم من السيرفر، مش من التطبيق.
  assert.equal((await place({ ...withCoupon, expectedTotal: 1, discount: 124 })).json.error.code, 'price_changed');
  assert.equal(SAVE10.used, 0);

  const placed = (await place(withCoupon)).json.order;
  assert.deepEqual([placed.coupon, placed.discount, placed.total], ['SAVE10', 12, 113]);
  assert.equal((await place(withCoupon)).status, 200); // إعادة محاولة
  assert.equal(SAVE10.used, 1);
  assert.equal((await check('SAVE10')).json.error.code, 'coupon_used');
  assert.equal((await place({ ...withCoupon, requestId: second })).json.error.code, 'coupon_used');

  // الإلغاء بيرجّعه، والرجوع عن الإلغاء بياخده من جديد.
  const set = (status) => call('POST', `/orders/${ID}/status`, { token: 'omar', body: { status } });
  await set('cancelled');
  assert.equal(SAVE10.used, 0);
  assert.equal((await check('SAVE10')).status, 200);
  await set('preparing');
  assert.equal(SAVE10.used, 1);
  assert.equal((await check('SAVE10')).json.error.code, 'coupon_used');

  // حذف الحساب بيمسح سجل الاستخدام كمان.
  await call('POST', '/account/delete', { token: 'sara' });
  assert.deepEqual(db.data.couponUses, {});
});

test('coupons that should not work do not', async () => {
  const base = { type: 'amount', value: 200, minSubtotal: 0, maxUses: null, used: 0, expires: null, active: true };
  db.data.coupons = {
    BIG: base,
    OFF: { ...base, active: false },
    OLD: { ...base, expires: new Date(Date.now() - 1000) },
    FULL: { ...base, maxUses: 3, used: 3 },
    RICH: { ...base, minSubtotal: 121 },
  };
  for (const code of ['OFF', 'OLD', 'FULL', 'NOPE']) {
    const { json } = await place({ coupon: code });
    assert.equal(json.error.code, 'coupon_invalid', code);
  }
  assert.equal((await place({ coupon: 'RICH' })).json.error.code, 'coupon_min');
  assert.equal((await place({ coupon: 'a/b' })).status, 400);
  assert.deepEqual(db.data.orders, {});
  // خصم أكبر من السعر: المنتجات مجانية، والتوصيل بيضل.
  const { json } = await place({ coupon: 'BIG', expectedTotal: 5 });
  assert.equal(json.order.discount, 120);
});

test('cancelling puts the items back once', async () => {
  db.data.products.dress.stock = { M: 3 };
  await place();
  db.data.products.tee.stock = { L: 5 }; // انضاف بعد الطلب، فما لازم يزيد
  const cancel = () => call('POST', `/orders/${ID}/cancel`, { token: 'sara' });
  assert.equal((await cancel()).status, 200);
  assert.equal((await cancel()).status, 409);
  assert.equal(db.data.products.dress.stock.M, 3);
  assert.equal(db.data.products.tee.stock.L, 5);
});

test('cancelling works after a product is deleted', async () => {
  db.data.products.dress.stock = { M: 3 };
  await place();
  delete db.data.products.dress;
  const { json } = await call('POST', `/orders/${ID}/cancel`, { token: 'sara' });
  assert.equal(json.order.status, 'cancelled');
});

test('only admins set the status, and stock follows', async () => {
  db.data.admins = { omar: {} };
  db.data.products.dress.stock = { M: 1 };
  await place();
  const set = (status, token = 'omar') =>
    call('POST', `/orders/${ID}/status`, { token, body: { status } });
  const stock = () => db.data.products.dress.stock.M;

  assert.equal((await set('delivered', 'sara')).json.error.code, 'forbidden');
  assert.equal((await set('lost')).status, 400);
  assert.equal((await set('onTheWay')).json.order.status, 'onTheWay');
  assert.equal(stock(), 0);
  await set('cancelled');
  await set('cancelled');
  assert.equal(stock(), 1);
  await set('preparing');
  assert.equal(stock(), 0);
  await set('cancelled');
  db.data.products.dress.stock.M = 0; // انباعت لحدا ثاني
  assert.equal((await set('preparing')).json.error.code, 'out_of_stock');
  assert.equal(db.data.orders[ID].status, 'cancelled');
  const missing = await call('POST', `/orders/${ID.replace('A', 'Z')}/status`, {
    token: 'omar',
    body: { status: 'delivered' },
  });
  assert.equal(missing.status, 404);
});

test('each side is told what matters, in its own language', async () => {
  db.data.admins = { omar: {} };
  db.data.devices = {
    omarPhone: { userId: 'omar', lang: 'ar' },
    saraPhone: { userId: 'sara', lang: 'en' },
    gone: { userId: 'sara', lang: 'en' },
  };
  const set = (status) =>
    call('POST', `/orders/${ID}/status`, { token: 'omar', body: { status } });

  await place();
  await place(); // إعادة محاولة
  assert.match(sent[0]?.notification.body ?? '', /M-ABCDEF.*\$125/);
  assert.deepEqual(await notifications(), ['omarPhone: طلب جديد']);

  await set('onTheWay');
  assert.deepEqual(await notifications(), [
    'saraPhone: Your order is on the way',
    'gone: Your order is on the way',
  ]);
  assert.equal(db.data.devices.gone, undefined); // جهاز ميت، انحذف

  await set('onTheWay'); // نفس الحالة، ما في داعي لإشعار
  assert.deepEqual(await notifications(), []);

  await set('preparing');
  await notifications();
  await call('POST', `/orders/${ID}/cancel`, { token: 'sara' });
  assert.deepEqual(await notifications(), ['omarPhone: ألغى زبون طلبه']);
});

test('an order succeeds even when notifications fail', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(messaging, 'sendEach', async () => {
    throw new Error('FCM is down');
  });
  db.data.admins = { omar: {} };
  db.data.devices = { omarPhone: { userId: 'omar', lang: 'ar' } };
  assert.equal((await place()).status, 201);
  await notifications();
  assert.equal(console.error.mock.callCount(), 1);
});

test('error reports are grouped, cleaned, and shown to the admin once', async () => {
  db.data.admins = { omar: {} };
  db.data.devices = { omarPhone: { userId: 'omar', lang: 'ar' } };
  const report = {
    message: 'Bad state 12 for sara@mail.com, 0599 123 456, users/Abcdefghij0123456789xyz',
    stack: '#0 PaymentScreen (sara@mail.com)\n#1 main',
    where: 'build',
    platform: 'web (iOS)',
    version: '3.7.0',
  };
  const send = (changes) => call('POST', '/errors', { body: { ...report, ...changes } });

  assert.equal((await send()).status, 201); // بدون تسجيل دخول
  await send({ message: report.message.replace('12', '13') });
  assert.deepEqual(await notifications(), ['omarPhone: خطأ جديد في التطبيق']);
  const saved = Object.values(db.data.errors);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].count, 2);
  assert.equal(saved[0].message, 'Bad state 12 for [email], [number], users/[id]');
  assert.doesNotMatch(saved[0].stack, /sara/);

  await send({ version: '3.7.1' }); // رجع بنسخة ثانية، فهو تقرير جديد
  assert.equal(Object.keys(db.data.errors).length, 2);
  for (const bad of [{ message: '' }, { stack: 'x'.repeat(4001) }, { version: '<b>' }]) {
    assert.equal((await send(bad)).status, 400);
  }
});

test('an unexpected server error is reported, and hidden from the customer', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(db, 'collection', function (name) {
    if (name === 'products') throw new Error('secret detail');
    return FakeDb.prototype.collection.call(this, name);
  });
  const { status, json } = await call('GET', '/products');
  assert.equal(status, 500);
  assert.doesNotMatch(JSON.stringify(json), /secret/);
  await notifications();
  const [saved] = Object.values(db.data.errors);
  assert.deepEqual([saved.message, saved.where, saved.platform], ['secret detail', 'GET /products', 'server']);
});

test('deleting an account removes the person and keeps the sale', async () => {
  const remove = () => call('POST', '/account/delete', { token: 'sara' });
  const other = ID.replace('A', 'B');
  db.data.admins = { omar: {} };
  db.data.devices = {
    saraPhone: { userId: 'sara', lang: 'en' },
    omarPhone: { userId: 'omar', lang: 'en' },
  };
  db.data.users.omar = { name: 'Omar', phone: '2' };
  db.data.products.dress.stock = { M: 5 };

  await place(); // رح يتوصّل
  await place({ requestId: other }); // لسا قيد التجهيز
  await place({ requestId: ID.replace('A', 'C') }, 'omar');
  db.data.orders[ID].status = 'onTheWay';
  assert.equal((await remove()).json.error.code, 'order_on_the_way');
  assert.equal(db.data.orders[other].status, 'preparing'); // ما انلمس إشي
  assert.ok(db.data.users.sara);

  Object.assign(db.data.orders[ID], { status: 'delivered', rating: 5, review: 'I am Sara' });
  await notifications();
  assert.equal((await remove()).status, 200);

  assert.deepEqual(deletedUsers, ['sara']);
  assert.equal(db.data.users.sara, undefined);
  assert.deepEqual(Object.keys(db.data.devices), ['omarPhone']);
  const saved = [db.data.orders[ID], db.data.orders[other]];
  assert.doesNotMatch(JSON.stringify(saved), /sara|Sample Street/i);
  assert.deepEqual(saved.map((o) => [o.status, o.total]), [['delivered', 125], ['cancelled', 125]]);
  assert.equal(db.data.products.dress.stock.M, 3); // رجعت قطعة الطلب الملغي بس
  assert.deepEqual(await notifications(), ['omarPhone: A customer cancelled']);
  assert.equal(db.data.orders[ID.replace('A', 'C')].customer, 'Omar'); // طلبات غيرها زي ما هي

  assert.equal((await remove()).status, 200); // إعادة المحاولة ما بتخرب إشي
});

test('admins and strangers cannot delete accounts', async () => {
  db.data.admins = { omar: {} };
  const remove = (token) => call('POST', '/account/delete', { token });
  assert.equal((await remove('omar')).json.error.code, 'admin_account');
  assert.equal((await remove()).status, 401);
  assert.deepEqual(deletedUsers, []);
});

test('unknown routes and broken JSON give clean errors', async () => {
  assert.equal((await call('GET', '/nope')).json.error.code, 'not_found');
  const response = await fetch(`${base}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  });
  assert.equal(response.status, 400);
});

test('only our website may call the API from a browser', async () => {
  const ask = (origin) =>
    fetch(`${base}/orders`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
  const site = 'https://momma-app-2cff7.web.app';
  const ours = await ask(site);
  assert.equal(ours.status, 204);
  assert.equal(ours.headers.get('access-control-allow-origin'), site);
  assert.match(ours.headers.get('access-control-allow-headers'), /Authorization/);
  for (const other of ['https://evil.example', `${site}.evil.example`, 'http://localhost.evil.example:80']) {
    assert.equal((await ask(other)).headers.get('access-control-allow-origin'), null, other);
  }
  // الأخطاء كمان لازم يقدر الموقع يقرأها.
  const refused = await fetch(`${base}/orders`, { method: 'POST', headers: { origin: site } });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get('access-control-allow-origin'), site);
});
