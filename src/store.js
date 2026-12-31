import { moveCoupon, useCoupon } from './coupons.js';
import { quoteDelivery } from './delivery.js';
import { ApiError } from './errors.js';

// منطق المتجر، معزول عن Express. بياخد db من برا، فبنقدر نفحصه بقاعدة بيانات وهمية.

export async function listProducts(db) {
  const result = await db.collection('products').orderBy('order').get();
  return result.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

export async function createOrder(db, user, input, now = new Date()) {
  // رقم الطلب جاي من التطبيق. لو النت قطع والتطبيق أعاد المحاولة،
  // بيبعت نفس الرقم، فبنرجّع نفس الطلب بدل ما نعمل طلبين.
  const orderRef = db.collection('orders').doc(input.requestId);
  const userRef = db.collection('users').doc(user.uid);

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(orderRef);
    if (existing.exists) {
      if (existing.data().userId !== user.uid) {
        throw new ApiError(409, 'conflict', 'This order number is already used.');
      }
      return { created: false, order: toJson(existing.id, existing.data()) };
    }

    const profile = (await tx.get(userRef)).data() ?? {};
    const settings = (await tx.get(db.collection('settings').doc('delivery'))).data();

    // نفس المنتج بمقاسين بيتقرأ مرة وحدة.
    const products = new Map();
    for (const id of new Set(input.items.map((item) => item.productId))) {
      const doc = await tx.get(db.collection('products').doc(id));
      if (!doc.exists) {
        throw new ApiError(409, 'product_gone', `Product ${id} is no longer sold.`);
      }
      products.set(id, doc.data());
    }

    const items = input.items.map((item) => {
      const product = products.get(item.productId);
      if (!product.sizes?.includes(item.size)) {
        throw new ApiError(400, 'invalid_size', `Size ${item.size} is not available.`);
      }
      return {
        // بنتذكر إذا القطعة انخصمت من المخزون، عشان نرجّعها لو انلغى الطلب.
        stocked: product.stock?.[item.size] !== undefined,
        product: item.productId,
        name: product.name,
        nameAr: product.nameAr ?? product.name,
        imageUrl: product.imageUrl ?? '',
        price: product.price, // السعر من قاعدة البيانات، مش من التطبيق
        size: item.size,
        quantity: item.quantity,
      };
    });

    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const { fee, zone } = quoteDelivery(settings, input.zoneId, subtotal);
    // التوصيل المجاني على المجموع قبل الخصم، عشان الكوبون ما يخسّر الزبون إياه.
    const coupon = await useCoupon(db, tx, user, input.coupon, subtotal, now);
    const total = subtotal - coupon.discount + fee;
    // المستخدم وافق على إجمالي معيّن. إذا تغيّر، لازم يشوف الجديد ويوافق.
    if (total !== input.expectedTotal) {
      throw new ApiError(409, 'price_changed', `The total is now ${total}.`);
    }

    const stock = moveStock(products, items, -1);

    const order = {
      userId: user.uid,
      number: `M-${input.requestId.slice(0, 6).toUpperCase()}`,
      date: now,
      items,
      shipping: fee,
      zone,
      coupon: input.coupon ?? null,
      discount: coupon.discount,
      total,
      payment: input.payment,
      address: input.address,
      customer: profile.name ?? '',
      phone: profile.phone ?? '',
      status: 'preparing',
      rating: null,
      review: '',
    };
    tx.set(orderRef, order);
    writeStock(db, tx, stock);
    coupon.save();
    tx.set(userRef, { cart: [] }, { merge: true });
    return { created: true, order: toJson(input.requestId, order) };
  });
}

export function cancelOrder(db, user, id) {
  return changeOrder(db, id, async (tx, order) => {
    checkOwner(order, user);
    if (order.status !== 'preparing') {
      throw new ApiError(409, 'not_cancellable', 'This order can no longer be cancelled.');
    }
    return changeStatus(db, tx, order, 'cancelled');
  });
}

export function rateOrder(db, user, id, { rating, review }) {
  return changeOrder(db, id, async (tx, order) => {
    checkOwner(order, user);
    if (order.status !== 'delivered' || order.rating !== null) {
      throw new ApiError(409, 'not_ratable', 'This order cannot be rated.');
    }
    return { changes: { rating, review } };
  });
}

// للمدير بس. لازم يمر من السيرفر، لأن الإلغاء بيرجّع القطع للمخزون.
// بترجع كمان مين صاحب الطلب وهل الحالة تغيرت فعلًا، عشان الإشعار.
export async function setOrderStatus(db, user, id, status) {
  let result;
  const order = await changeOrder(db, id, async (tx, order) => {
    const admin = await tx.get(db.collection('admins').doc(user.uid));
    if (!admin.exists) throw new ApiError(403, 'forbidden', 'Only admins can do this.');
    if (!order) throw notFound();
    result = { userId: order.userId, changed: order.status !== status };
    return changeStatus(db, tx, order, status);
  });
  return { order, ...result };
}

// عند حذف الحساب: بنمسح بيانات صاحب الطلب، وبنلغيه إذا لسا ما طلع.
export async function wipeOrder(db, user, id, onTheWay) {
  let cancelled = false;
  const order = await changeOrder(db, id, async (tx, order) => {
    checkOwner(order, user);
    // ممكن الحالة تغيرت من بعد ما فحصناها.
    if (order.status === 'onTheWay') throw onTheWay();
    cancelled = order.status === 'preparing';
    const { changes, stock, saveCoupon } = cancelled
      ? await changeStatus(db, tx, order, 'cancelled')
      : { changes: {} };
    return {
      changes: {
        ...changes,
        userId: 'deleted',
        customer: '',
        phone: '',
        address: '',
        zone: null,
        review: '',
      },
      stock,
      saveCoupon,
    };
  });
  return { cancelled, order };
}

// ---------- المخزون ----------
// شكله بالمنتج: stock: { S: 5, M: 0 }. المقاس اللي مش مكتوب ما إله حد.

// direction: ‏1- بيخصم من المخزون، و 1 بيرجّع عليه.
// ما بتكتب إشي، بس بترجع المخزون الجديد لكل منتج تغيّر.
function moveStock(products, items, direction) {
  const result = new Map();
  for (const item of items) {
    if (!item.stocked) continue;
    const stock = result.get(item.product) ?? { ...products.get(item.product)?.stock };
    // المدير حذف المنتج أو شال الحد عن المقاس، فما في إشي نعدّله.
    if (stock[item.size] === undefined) continue;
    stock[item.size] += direction * item.quantity;
    if (stock[item.size] < 0) {
      throw new ApiError(409, 'out_of_stock', `Not enough of ${item.product}, size ${item.size}.`);
    }
    result.set(item.product, stock);
  }
  return result;
}

function writeStock(db, tx, changed) {
  for (const [id, stock] of changed) {
    tx.update(db.collection('products').doc(id), { stock });
  }
}

// الإلغاء بيرجّع القطع، والرجوع عن الإلغاء بيخصمها من جديد.
async function changeStatus(db, tx, order, status) {
  const wasCancelled = order.status === 'cancelled';
  const isCancelled = status === 'cancelled';
  if (wasCancelled === isCancelled) return { changes: { status } };

  const products = new Map();
  for (const id of new Set(order.items.map((item) => item.product))) {
    const doc = await tx.get(db.collection('products').doc(id));
    if (doc.exists) products.set(id, doc.data());
  }
  return {
    changes: { status },
    stock: moveStock(products, order.items, isCancelled ? 1 : -1),
    saveCoupon: await moveCoupon(db, tx, order, isCancelled),
  };
}

// ---------- مساعدات ----------

const notFound = () => new ApiError(404, 'not_found', 'Order not found.');

// طلب شخص ثاني بيرجّع 404 مش 403، عشان ما نأكد إنه موجود.
function checkOwner(order, user) {
  if (!order || order.userId !== user.uid) throw notFound();
}

async function changeOrder(db, id, decide) {
  const ref = db.collection('orders').doc(id);
  return db.runTransaction(async (tx) => {
    const order = (await tx.get(ref)).data();
    const { changes, stock = new Map(), saveCoupon = () => {} } = await decide(tx, order);
    tx.update(ref, changes);
    writeStock(db, tx, stock);
    saveCoupon();
    return toJson(id, { ...order, ...changes });
  });
}

function toJson(id, order) {
  const { userId, ...rest } = order;
  const date = order.date.toDate ? order.date.toDate() : order.date;
  return { id, ...rest, date: date.toISOString() };
}
