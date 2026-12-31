import { createHash } from 'node:crypto';

// تقارير الأخطاء: errors/{id}
//
// نفس الخطأ من 100 جهاز بيصير مستند واحد وعدّاده 100، مش 100 مستند.
// وما بنحفظ مين المستخدم، ولا أي إيميل أو رقم ممكن يكون جوا نص الخطأ.

const hideEmails = (text) => text.replace(/[^\s@<>()"']+@[^\s@<>()"']+\.\w+/g, '[email]');

const hidePersonal = (text) =>
  hideEmails(text)
    // معرّفات المستخدمين والطلبات: طويلة وفيها أرقام.
    .replace(/(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}/g, '[id]')
    // أرقام الهواتف، بالأرقام الإنجليزية أو العربية.
    .replace(/\+?[\d٠-٩][\d٠-٩ -]{5,}[\d٠-٩]/g, '[number]');

// نفس النسخة ونفس الرسالة ونفس السطر يعني نفس الخطأ.
function reportId({ platform, version, message, stack }) {
  const text = [platform, version, message.replace(/\d+/g, '#'), stack.split('\n')[0]].join('|');
  return createHash('sha256').update(text).digest('hex').slice(0, 20);
}

export async function saveReport(db, input, now = new Date()) {
  const report = {
    ...input,
    message: hidePersonal(input.message),
    where: hidePersonal(input.where),
    stack: hideEmails(input.stack),
  };
  const id = reportId(report);
  const ref = db.collection('errors').doc(id);
  const isNew = await db.runTransaction(async (tx) => {
    const old = (await tx.get(ref)).data();
    if (old) tx.update(ref, { count: old.count + 1, lastSeen: now });
    else tx.set(ref, { ...report, count: 1, firstSeen: now, lastSeen: now });
    return !old;
  });
  return { id, message: report.message, isNew };
}
