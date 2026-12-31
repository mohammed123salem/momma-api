// خطأ معروف إله رقم HTTP ورمز ثابت. التطبيق بيترجم الرمز لرسالة.
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// كل الأخطاء بتوصل لهون، وبتطلع بنفس الشكل: { error: { code, message } }
// onUnexpected: بتنندى بس للأخطاء اللي ما توقعناها.
// أربع معاملات لازم، هيك Express بيعرف إنها دالة أخطاء.
export const createErrorHandler = (onUnexpected) => (error, req, res, next) => {
  if (res.headersSent) return next(error);

  if (error instanceof ApiError) {
    return res
      .status(error.status)
      .json({ error: { code: error.code, message: error.message } });
  }
  // JSON مكتوب غلط أو حجمه كبير.
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return res
      .status(400)
      .json({ error: { code: 'invalid_request', message: 'Request body is not valid.' } });
  }
  // خطأ مش متوقع: التفاصيل بتضل بالسيرفر، وما بنورجيها للمستخدم.
  console.error(error);
  onUnexpected(error, req);
  return res
    .status(500)
    .json({ error: { code: 'server_error', message: 'Something went wrong.' } });
};
