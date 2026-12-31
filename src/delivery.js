import { ApiError } from './errors.js';

// سعر التوصيل. المدير بيحددهم من التطبيق، وبينحفظوا بـ settings/delivery:
//   zones: [{ id, name, nameAr, fee }]
//   freeOver: التوصيل مجاني من هالمبلغ وفوق، أو null إذا مش مفعّل
export const DEFAULT_FEE = 5; // إذا المدير لسا ما أضاف مناطق

export function quoteDelivery(settings, zoneId, subtotal) {
  const zones = settings?.zones ?? [];
  const zone = zones.find((item) => item.id === zoneId);
  if (zones.length > 0 && !zone) {
    // المنطقة انحذفت، أو التطبيق فاتح من قبل ما تنضاف المناطق.
    throw new ApiError(409, 'choose_zone', 'Choose a delivery area.');
  }
  const freeOver = settings?.freeOver ?? null;
  const isFree = freeOver !== null && subtotal >= freeOver;
  return {
    fee: isFree ? 0 : (zone?.fee ?? DEFAULT_FEE),
    // نسخة من الاسم: الطلب القديم ما بيتغير لو المدير عدّل المنطقة.
    zone: zone ? { id: zone.id, name: zone.name, nameAr: zone.nameAr } : null,
  };
}
