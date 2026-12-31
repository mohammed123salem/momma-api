import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import { deleteAccount } from './account.js';
import { requireUser } from './auth.js';
import { cors } from './cors.js';
import { checkCoupon } from './coupons.js';
import { ApiError, createErrorHandler } from './errors.js';
import { createNotifier } from './notify.js';
import { saveReport } from './reports.js';
import { cancelOrder, createOrder, listProducts, rateOrder, setOrderStatus } from './store.js';
import { couponCheck, newOrder, newRating, newReport, newStatus, orderId, parse } from './validation.js';

// بناء التطبيق منفصل عن تشغيله، عشان الفحوصات تستخدمه بدون سيرفر حقيقي.
export function createApp({ db, auth, messaging }) {
  const app = express();
  const notify = createNotifier({ db, messaging });
  // على الاستضافة في proxy واحد قدامنا، وهيك بنعرف عنوان المستخدم الحقيقي.
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));

  app.use(helmet()); // ترويسات حماية جاهزة
  app.use(cors);
  app.use(express.json({ limit: '50kb' }));

  // للتأكد إن السيرفر شغال. افتحها بالمتصفح.
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // حد أقصى للطلبات من نفس العنوان بالدقيقة.
  const limitPerMinute = (limit, options) =>
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res, next) =>
        next(new ApiError(429, 'too_many_requests', 'Too many requests. Wait a minute.')),
      ...options,
    });
  app.use(limitPerMinute(100));

  app.get('/products', async (req, res) => {
    res.json({ products: await listProducts(db) });
  });

  // كل اللي تحت هالسطر بده تسجيل دخول.
  const orders = express.Router();
  orders.use(requireUser(auth));

  orders.post('/', async (req, res) => {
    const { created, order } = await createOrder(db, req.user, parse(newOrder, req.body));
    if (created) notify.toAdmins('newOrder', order); // إعادة المحاولة ما بتبعت مرتين
    res.status(created ? 201 : 200).json({ order });
  });

  orders.post('/:id/cancel', async (req, res) => {
    const id = parse(orderId, req.params.id);
    const order = await cancelOrder(db, req.user, id);
    notify.toAdmins('orderCancelled', order);
    res.json({ order });
  });

  orders.post('/:id/rating', async (req, res) => {
    const id = parse(orderId, req.params.id);
    res.json({ order: await rateOrder(db, req.user, id, parse(newRating, req.body)) });
  });

  orders.post('/:id/status', async (req, res) => {
    const id = parse(orderId, req.params.id);
    const { status } = parse(newStatus, req.body);
    const { order, userId, changed } = await setOrderStatus(db, req.user, id, status);
    if (changed) notify.toUser(userId, status, order);
    res.json({ order });
  });

  app.use('/orders', orders);

  // حد أقل، عشان ما حدا يجرّب أكواد كثيرة لحد ما يلاقي وحدة شغالة.
  app.post('/coupons/check', limitPerMinute(10), requireUser(auth), async (req, res) => {
    const { code } = parse(couponCheck, req.body);
    res.json({ coupon: await checkCoupon(db, req.user, code) });
  });

  // المدير بيوصله إشعار أول مرة بس، مش كل ما يتكرر نفس الخطأ.
  async function report(input) {
    const { id, message, isNew } = await saveReport(db, input);
    if (isNew) notify.toAdmins('newError', { id, message });
  }

  // بدون تسجيل دخول، لأن الخطأ ممكن يصير قبله. عشان هيك في حدّين:
  // 10 بالدقيقة من نفس العنوان، و200 باليوم من الكل.
  const dailyReports = limitPerMinute(200, {
    windowMs: 24 * 60 * 60_000,
    keyGenerator: () => 'all',
    standardHeaders: false,
  });
  app.post('/errors', limitPerMinute(10), dailyReports, async (req, res) => {
    await report(parse(newReport, req.body));
    res.status(201).json({ saved: true });
  });

  app.post('/account/delete', requireUser(auth), async (req, res) => {
    const cancelled = await deleteAccount(db, auth, req.user);
    for (const order of cancelled) notify.toAdmins('orderCancelled', order);
    res.json({ deleted: true });
  });

  app.use((req, res, next) => next(new ApiError(404, 'not_found', 'Route not found.')));
  app.use(
    createErrorHandler((error, req) => {
      const input = {
        message: String(error?.message || error).slice(0, 500),
        stack: String(error?.stack ?? '').slice(0, 4000),
        where: `${req.method} ${req.path}`.slice(0, 200),
        platform: 'server',
        version: '',
      };
      // إذا قاعدة البيانات هي المشكلة، الخطأ بيضل بسجل السيرفر.
      report(input).catch((failure) => console.error('Report failed:', failure));
    }),
  );
  return app;
}
