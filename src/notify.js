// الإشعارات. كل جهاز وافق على الإشعارات إله مستند: devices/{token} = { userId, lang }
//
// الإشعار إضافة مش أساس: إذا فشل، الطلب بيضل ناجح، والخطأ بينطبع بس.

const isArabic = (lang) => lang === 'ar';
// \u200E بتخلي الدولار والرقم بترتيبهم جوا النص العربي.
const money = (amount) => `\u200E$${amount}`;

// كل نص بيرجع [العنوان، التفاصيل] بلغة الجهاز.
const texts = {
  newOrder: (order, lang) =>
    isArabic(lang)
      ? ['طلب جديد', `الطلب ${order.number} بقيمة ${money(order.total)}`]
      : ['New order', `Order ${order.number} for ${money(order.total)}`],
  newError: ({ message }, lang) =>
    isArabic(lang)
      ? ['خطأ جديد في التطبيق', message.slice(0, 120)]
      : ['New error in the app', message.slice(0, 120)],
  orderCancelled: (order, lang) =>
    isArabic(lang)
      ? ['ألغى زبون طلبه', `الطلب ${order.number}. لا تجهّزه.`]
      : ['A customer cancelled', `Order ${order.number}. No need to prepare it.`],
  preparing: (order, lang) =>
    isArabic(lang)
      ? ['نجهّز طلبك', `الطلب ${order.number} قيد التجهيز.`]
      : ['Preparing your order', `We are getting order ${order.number} ready.`],
  onTheWay: (order, lang) =>
    isArabic(lang)
      ? ['طلبك في الطريق', `خرج الطلب ${order.number} للتوصيل.`]
      : ['Your order is on the way', `Order ${order.number} is out for delivery.`],
  delivered: (order, lang) =>
    isArabic(lang)
      ? ['تم توصيل طلبك', 'هل أعجبك؟ قيّمه من صفحة الطلبات.']
      : ['Your order is delivered', 'How was it? Rate it from Orders.'],
  cancelled: (order, lang) =>
    isArabic(lang)
      ? ['أُلغي طلبك', `أُلغي الطلب ${order.number}.`]
      : ['Your order is cancelled', `Order ${order.number} was cancelled.`],
};

export function createNotifier({ db, messaging }) {
  async function send(userIds, kind, order) {
    // Firestore بيقبل 30 قيمة بالكثير بشرط in.
    const devices = [];
    for (let i = 0; i < userIds.length; i += 30) {
      const found = await db
        .collection('devices')
        .where('userId', 'in', userIds.slice(i, i + 30))
        .get();
      devices.push(...found.docs);
    }
    if (devices.length === 0) return;

    const messages = devices.map((device) => {
      const [title, body] = texts[kind](order, device.data().lang);
      return {
        token: device.id,
        notification: { title, body },
        data: { orderId: order.id },
        android: { priority: 'high', notification: { tag: order.id } },
        webpush: { headers: { Urgency: 'high', TTL: '86400' } },
      };
    });

    // 500 رسالة بالكثير بكل مرة.
    for (let i = 0; i < messages.length; i += 500) {
      const batch = messages.slice(i, i + 500);
      const { responses } = await messaging.sendEach(batch);
      for (const [index, { error }] of responses.entries()) {
        if (!error) continue;
        // الجهاز شال التطبيق أو سحب الإذن، فبنحذفه.
        if (error.code === 'messaging/registration-token-not-registered') {
          await db.collection('devices').doc(batch[index].token).delete();
        } else {
          console.error('Notification failed:', error.code);
        }
      }
    }
  }

  // ما بنرجّع Promise عن قصد: الزبون ما بيستنى الإشعار.
  const inBackground = (work) => {
    work().catch((error) => console.error('Notification failed:', error));
  };

  return {
    toAdmins: (kind, order) =>
      inBackground(async () => {
        const admins = await db.collection('admins').get();
        if (admins.docs.length === 0) return;
        await send(admins.docs.map((doc) => doc.id), kind, order);
      }),
    toUser: (userId, kind, order) => inBackground(() => send([userId], kind, order)),
  };
}
