# Momma API

REST API for the Momma store, built with Node.js, Express and Firestore.

- Firebase ID tokens checked on every order request
- Prices read from the database, never from the app
- Stock tracking: an order can never take more than there is, and cancelling puts it back
- Push notifications: new orders for admins, status changes for customers
- Delivery fees by area, and free delivery over an amount, set by the admin
- Coupons with limits, once per customer, returned when an order is cancelled
- Safe retries: the same request never creates two orders
- Error reports from the app and the server, grouped, with personal details removed
- Input validation, rate limiting and one error format
- Tests that run without touching the real database

## Endpoints

| Method | Path | Sign in | Purpose |
|---|---|---|---|
| GET | `/health` | no | Is the server up |
| GET | `/products` | no | All products |
| POST | `/orders` | yes | Place an order |
| POST | `/orders/:id/cancel` | yes | Cancel, before it ships |
| POST | `/orders/:id/rating` | yes | Rate, after delivery |
| POST | `/orders/:id/status` | admin | Change the status |
| POST | `/coupons/check` | user | See what a coupon gives |
| POST | `/errors` | no | Report an app error |
| POST | `/account/delete` | user | Delete the account and its personal data |

Errors look like `{ "error": { "code": "price_changed", "message": "..." } }`.

---

## التشغيل

1. من Firebase Console: ‏Project settings ثم Service accounts ثم Generate new private key.
2. سمّي الملف `service-account.json` وحطه بمجلد `momma_api`.
3. بالـ Terminal:

```bash
npm.cmd install
npm.cmd test
npm.cmd run dev
```

4. افتح `http://localhost:3000/health` بالمتصفح.

**ملف `service-account.json` سري.** بيعطي صلاحية كاملة على مشروعك. لا تبعته لحدا ولا ترفعه على GitHub (ملف `.gitignore` بيستثنيه). إذا انكشف، احذف المفتاح من Google Cloud Console واعمل غيره.

## ترتيب الملفات، وكيف تقرأه

1. `src/server.js`: تشغيل السيرفر.
2. `src/app.js`: كل الـ routes.
3. `src/auth.js`: التحقق من هوية المستخدم.
4. `src/validation.js`: فحص البيانات اللي بتوصل.
5. `src/store.js`: منطق الطلبات والأسعار.
6. `src/errors.js`: شكل الأخطاء.
7. `test/api.test.js`: الفحوصات.
