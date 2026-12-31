import { ApiError } from './errors.js';
import { wipeOrder } from './store.js';

// حذف الحساب نهائيًا.
//
// الطلبات نفسها بتضل عند المتجر (المنتجات والأسعار)، بس بدون أي إشي بيدل على صاحبها.
// حساب الدخول بينحذف آخر واحد: لو صار خطأ بالنص، المستخدم بيقدر يعيد المحاولة.
//
// بترجع الطلبات اللي انلغت، عشان نخبّر المدير ما يجهّزها.
export async function deleteAccount(db, auth, user) {
  // لو المدير الوحيد حذف حسابه، ما حدا بيقدر يدير المتجر.
  const admin = await db.collection('admins').doc(user.uid).get();
  if (admin.exists) {
    throw new ApiError(403, 'admin_account', 'Remove the admin role first.');
  }

  const mine = (name) => db.collection(name).where('userId', 'in', [user.uid]).get();

  const orders = await mine('orders');
  // بنفحص الكل قبل ما نلمس أي طلب.
  if (orders.docs.some((doc) => doc.data().status === 'onTheWay')) throw onTheWay();

  const cancelled = [];
  for (const { id } of orders.docs) {
    const result = await wipeOrder(db, user, id, onTheWay);
    if (result.cancelled) cancelled.push(result.order);
  }

  for (const name of ['devices', 'couponUses']) {
    for (const { id } of (await mine(name)).docs) {
      await db.collection(name).doc(id).delete();
    }
  }
  await db.collection('users').doc(user.uid).delete();

  try {
    await auth.deleteUser(user.uid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error; // محذوف من محاولة سابقة
  }
  return cancelled;
}

// المندوب معه العنوان والهاتف، فبنستنى لحد ما يوصل الطلب.
const onTheWay = () =>
  new ApiError(409, 'order_on_the_way', 'Wait until your order is delivered.');
