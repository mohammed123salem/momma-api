import { ApiError } from './errors.js';

// كوبونات الخصم: coupons/{CODE}
//   type: percent أو amount، و value: النسبة أو المبلغ
//   minSubtotal: أقل مجموع للطلب، maxUses و expires: null يعني بدون حد
//   used: كم مرة انستخدم. السيرفر بس بيغيّره.
//
// couponUses/{CODE_uid}: مين استخدم أي كوبون، لأن كل زبون إله مرة وحدة.

const couponRef = (db, code) => db.collection('coupons').doc(code);
const useRef = (db, code, uid) => db.collection('couponUses').doc(`${code}_${uid}`);

const invalid = () => new ApiError(409, 'coupon_invalid', 'This code is not valid.');

// reader: معاملة (transaction) أو قراءة عادية، الاثنين إلهم نفس الشكل.
async function readCoupon(db, reader, user, code, now) {
  const coupon = (await reader.get(couponRef(db, code))).data();
  if (!coupon?.active) throw invalid();
  const expires = coupon.expires?.toDate ? coupon.expires.toDate() : coupon.expires;
  if (expires && now > expires) throw invalid();
  // هاي قبل العدد: الزبون اللي استخدمه لازم يعرف السبب الحقيقي.
  if ((await reader.get(useRef(db, code, user.uid))).exists) {
    throw new ApiError(409, 'coupon_used', 'You have already used this code.');
  }
  if (coupon.maxUses != null && coupon.used >= coupon.maxUses) throw invalid();
  return coupon;
}

// قبل الطلب: التطبيق بيسأل إذا الكود شغال، عشان يعرض الخصم.
export async function checkCoupon(db, user, code, now = new Date()) {
  const reader = { get: (ref) => ref.get() };
  const { type, value, minSubtotal } = await readCoupon(db, reader, user, code, now);
  return { code, type, value, minSubtotal };
}

// وقت الطلب: بتتأكد من كل إشي من جديد، وبترجع الخصم ودالة بتسجّل الاستخدام.
// القراءة لازم تكون قبل أي كتابة، فالتسجيل بيستنى.
export async function useCoupon(db, tx, user, code, subtotal, now) {
  if (!code) return { discount: 0, save() {} };
  const coupon = await readCoupon(db, tx, user, code, now);
  if (subtotal < coupon.minSubtotal) {
    throw new ApiError(409, 'coupon_min', `This code needs ${coupon.minSubtotal} or more.`);
  }
  return {
    discount: discountOf(coupon, subtotal),
    save() {
      tx.update(couponRef(db, code), { used: coupon.used + 1 });
      tx.set(useRef(db, code, user.uid), { userId: user.uid });
    },
  };
}

// نفس الحساب بالتطبيق (lib/models/coupon.dart). أرقام صحيحة بس، فما في كسور تختلف.
function discountOf({ type, value }, subtotal) {
  const amount = type === 'percent' ? Math.floor((subtotal * value + 50) / 100) : value;
  return Math.min(amount, subtotal);
}

// إلغاء الطلب بيرجّع الكوبون للزبون، والرجوع عن الإلغاء بيسجّله من جديد.
export async function moveCoupon(db, tx, order, isCancelled) {
  if (!order.coupon || order.userId === 'deleted') return () => {};
  const coupon = (await tx.get(couponRef(db, order.coupon))).data();
  return () => {
    const use = useRef(db, order.coupon, order.userId);
    if (isCancelled) tx.delete(use);
    else tx.set(use, { userId: order.userId });
    // المدير ممكن يكون حذف الكوبون.
    if (coupon) {
      const used = coupon.used + (isCancelled ? -1 : 1);
      tx.update(couponRef(db, order.coupon), { used: Math.max(0, used) });
    }
  };
}
