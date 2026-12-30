import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import { requireUser } from './auth.js';
import { cors } from './cors.js';
import { ApiError, errorHandler } from './errors.js';
import { cancelOrder, createOrder, listProducts, rateOrder, setOrderStatus } from './store.js';
import { newOrder, newRating, newStatus, orderId, parse } from './validation.js';

// بناء التطبيق منفصل عن تشغيله، عشان الفحوصات تستخدمه بدون سيرفر حقيقي.
export function createApp({ db, auth }) {
  const app = express();
  // على الاستضافة في proxy واحد قدامنا، وهيك بنعرف عنوان المستخدم الحقيقي.
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));

  app.use(helmet()); // ترويسات حماية جاهزة
  app.use(cors);
  app.use(express.json({ limit: '50kb' }));

  // للتأكد إن السيرفر شغال. افتحها بالمتصفح.
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // حد أقصى للطلبات من نفس العنوان بالدقيقة.
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 100,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res, next) =>
        next(new ApiError(429, 'too_many_requests', 'Too many requests. Wait a minute.')),
    }),
  );

  app.get('/products', async (req, res) => {
    res.json({ products: await listProducts(db) });
  });

  // كل اللي تحت هالسطر بده تسجيل دخول.
  const orders = express.Router();
  orders.use(requireUser(auth));

  orders.post('/', async (req, res) => {
    const { created, order } = await createOrder(db, req.user, parse(newOrder, req.body));
    res.status(created ? 201 : 200).json({ order });
  });

  orders.post('/:id/cancel', async (req, res) => {
    const id = parse(orderId, req.params.id);
    res.json({ order: await cancelOrder(db, req.user, id) });
  });

  orders.post('/:id/rating', async (req, res) => {
    const id = parse(orderId, req.params.id);
    res.json({ order: await rateOrder(db, req.user, id, parse(newRating, req.body)) });
  });

  orders.post('/:id/status', async (req, res) => {
    const id = parse(orderId, req.params.id);
    const { status } = parse(newStatus, req.body);
    res.json({ order: await setOrderStatus(db, req.user, id, status) });
  });

  app.use('/orders', orders);

  app.use((req, res, next) => next(new ApiError(404, 'not_found', 'Route not found.')));
  app.use(errorHandler);
  return app;
}
