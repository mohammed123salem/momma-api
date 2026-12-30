// CORS: المتصفح ما بيسمح لموقع يحكي مع سيرفر على عنوان ثاني إلا إذا السيرفر وافق.
// هاي قائمة المواقع المسموحة. تطبيق الموبايل ما بيتأثر فيها، لأنه مش متصفح.
const allowed = new Set(
  (
    process.env.ALLOWED_ORIGINS ??
    'https://momma-app-2cff7.web.app,https://momma-app-2cff7.firebaseapp.com'
  ).split(','),
);
const localhost = /^http:\/\/localhost:\d+$/; // للتجربة على جهازك

export function cors(req, res, next) {
  const origin = req.get('origin');
  res.vary('Origin');
  if (origin && (allowed.has(origin) || localhost.test(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST');
    res.set('Access-Control-Max-Age', '3600');
  }
  // المتصفح بيبعت OPTIONS قبل الطلب الفعلي عشان يستأذن.
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}
