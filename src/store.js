import { ApiError } from './errors.js';

// منطق المتجر، معزول عن Express. بياخد db من برا، فبنقدر نفحصه بقاعدة بيانات وهمية.

export const SHIPPING_FEE = 5;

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
    const total = subtotal + SHIPPING_FEE;
    // المستخدم وافق على إجمالي معيّن. إذا تغيّر، لازم يشوف الجديد ويوافق.
    if (total !== input.expectedTotal) {
      throw new ApiError(409, 'price_changed', `The total is now ${total}.`);
    }

    const order = {
      userId: user.uid,
      number: `M-${input.requestId.slice(0, 6).toUpperCase()}`,
      date: now,
      items,
      shipping: SHIPPING_FEE,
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
    tx.set(userRef, { cart: [] }, { merge: true });
    return { created: true, order: toJson(input.requestId, order) };
  });
}

export function cancelOrder(db, user, id) {
  return updateOwnOrder(db, user, id, (order) => {
    if (order.status !== 'preparing') {
      throw new ApiError(409, 'not_cancellable', 'This order can no longer be cancelled.');
    }
    return { status: 'cancelled' };
  });
}

export function rateOrder(db, user, id, { rating, review }) {
  return updateOwnOrder(db, user, id, (order) => {
    if (order.status !== 'delivered' || order.rating !== null) {
      throw new ApiError(409, 'not_ratable', 'This order cannot be rated.');
    }
    return { rating, review };
  });
}

async function updateOwnOrder(db, user, id, change) {
  const ref = db.collection('orders').doc(id);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    // طلب شخص ثاني بيرجّع 404 مش 403، عشان ما نأكد إنه موجود.
    if (!doc.exists || doc.data().userId !== user.uid) {
      throw new ApiError(404, 'not_found', 'Order not found.');
    }
    const changes = change(doc.data());
    tx.update(ref, changes);
    return toJson(id, { ...doc.data(), ...changes });
  });
}

function toJson(id, order) {
  const { userId, ...rest } = order;
  const date = order.date.toDate ? order.date.toDate() : order.date;
  return { id, ...rest, date: date.toISOString() };
}
