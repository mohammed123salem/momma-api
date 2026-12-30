import { ApiError } from './errors.js';

// Middleware: دالة بتشتغل قبل الـ route.
// بتتأكد من توكن Firebase، وبتحط بيانات المستخدم بـ req.user.
//
// التوكن موقّع من Google، فما حدا بيقدر يزوّره أو يدّعي إنه مستخدم ثاني.
export function requireUser(auth) {
  return async (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new ApiError(401, 'unauthenticated', 'Sign in first.');

    let user;
    try {
      user = await auth.verifyIdToken(token);
    } catch (error) {
      // auth/... يعني التوكن نفسه فيه مشكلة. غير هيك المشكلة من السيرفر.
      const code = String(error.code);
      if (!code.startsWith('auth/') || code === 'auth/internal-error') throw error;
      throw new ApiError(401, 'unauthenticated', 'Your session has ended. Sign in again.');
    }
    if (!user.email_verified) {
      throw new ApiError(403, 'email_not_verified', 'Confirm your email first.');
    }
    req.user = user;
    next();
  };
}
