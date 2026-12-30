import { existsSync, readFileSync } from 'node:fs';
import { applicationDefault, cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

// الاتصال بـ Firebase بصلاحية السيرفر.
// هاي الصلاحية بتتجاوز قواعد Firestore، فالتحقق كله صار مسؤولية الكود هون.
const keyFile = new URL('../service-account.json', import.meta.url);

function credential() {
  // على الاستضافة: المفتاح بيكون بمتغير بيئة بدل ملف.
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  }
  if (existsSync(keyFile)) {
    return cert(JSON.parse(readFileSync(keyFile, 'utf8')));
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) return applicationDefault();
  throw new Error(
    'service-account.json is missing. Put it in the momma_api folder. See README.md.',
  );
}

initializeApp({ credential: credential() });

export const db = getFirestore();
export const auth = getAuth();
export const messaging = getMessaging();
