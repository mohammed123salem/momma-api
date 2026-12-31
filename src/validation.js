import { z } from 'zod';
import { ApiError } from './errors.js';

// شكل البيانات المقبولة. أي إشي بيجي من برا ما بنثق فيه قبل ما نفحصه.
// لاحظ: ما في حقل سعر ولا خصم. لو حدا بعتهم، بيتم تجاهله.
const couponCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{3,20}$/);

export const couponCheck = z.object({ code: couponCode });

// التطبيق بيقصّ النصوص الطويلة قبل ما يبعتها.
export const newReport = z.object({
  message: z.string().trim().min(1).max(500),
  stack: z.string().max(4000).default(''),
  where: z.string().max(200).default(''),
  platform: z.string().regex(/^[\w ()]{1,30}$/),
  version: z.string().regex(/^[\d.]{1,15}$/),
});

export const newOrder = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9]{20}$/),
  items: z
    .array(
      z.object({
        productId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
        size: z.string().min(1).max(20),
        quantity: z.number().int().min(1).max(9),
      }),
    )
    .min(1)
    .max(50),
  payment: z.enum(['cash', 'card']),
  address: z.string().trim().min(1).max(300),
  zoneId: z.string().regex(/^[A-Za-z0-9]{1,40}$/).optional(),
  coupon: couponCode.optional(),
  expectedTotal: z.number().int().nonnegative(),
});

export const newRating = z.object({
  rating: z.number().int().min(1).max(5),
  review: z.string().trim().max(1000).default(''),
});

export const newStatus = z.object({
  status: z.enum(['preparing', 'onTheWay', 'delivered', 'cancelled']),
});

export const orderId = z.string().regex(/^[A-Za-z0-9]{20}$/);

export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new ApiError(
    400,
    'invalid_request',
    `${issue.path.join('.') || 'body'}: ${issue.message}`,
  );
}
