/**
 * Structured payment method types, validation, and deep link generation.
 * Shared between server (API validation) and client (deep link rendering).
 */

export const PAYMENT_METHOD_TYPES = ["phone", "mbway", "revolut_tag", "revolut_link", "iban", "cash", "other"] as const;
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];

export interface PaymentMethod {
  type: PaymentMethodType;
  value: string;
  label?: string;
}

/**
 * ISO 13616 IBAN lengths by country. The registry is fixed: an IBAN's country
 * determines its exact length, and a missing country is not a valid IBAN.
 */
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26,
  IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18,
  NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24,
  SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28,
  TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

/** Strip spaces and upper-case: the stored form of an IBAN. */
export function normalizeIban(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/** Validate an IBAN: country length plus the ISO 13616 mod-97 checksum. */
export function validateIban(value: string): string | null {
  const iban = normalizeIban(value);
  if (!/^[A-Z]{2}/.test(iban)) return "IBAN must start with a two-letter country code.";
  const country = iban.slice(0, 2);
  const expected = IBAN_LENGTHS[country];
  if (!expected) return `Unsupported IBAN country: ${country}.`;
  if (iban.length !== expected) return `IBAN for ${country} must be ${expected} characters.`;
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(iban)) {
    return "IBAN must be two letters, two check digits, then letters and digits.";
  }
  // Move the country code and check digits to the end, then mod 97. Letters
  // become 10-35 (A=10 … Z=35); the check passes when the remainder is 1.
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1 ? null : "IBAN checksum is invalid.";
}

/** Validate a single payment method. Returns an error string or null if valid. */
export function validatePaymentMethod(m: unknown): string | null {
  if (!m || typeof m !== "object") return "Invalid payment method.";
  const { type, value } = m as Record<string, unknown>;
  if (!type || !PAYMENT_METHOD_TYPES.includes(type as PaymentMethodType)) {
    return `Invalid type. Must be one of: ${PAYMENT_METHOD_TYPES.join(", ")}`;
  }
  if (!value || typeof value !== "string" || !value.trim()) {
    return "Value is required.";
  }
  const v = (value as string).trim();
  switch (type as PaymentMethodType) {
    case "phone":
    case "mbway": {
      // Allow digits, spaces, dashes, plus sign. Must have at least 6 digits.
      const digits = v.replace(/[^0-9]/g, "");
      if (digits.length < 6 || digits.length > 15) return "Phone number must have 6-15 digits.";
      break;
    }
    case "revolut_tag": {
      // Revolut usernames: alphanumeric, dots, underscores, hyphens. Strip leading @.
      const tag = v.replace(/^@/, "");
      if (!/^[a-zA-Z0-9._-]{1,50}$/.test(tag)) return "Invalid Revolut tag.";
      break;
    }
    case "revolut_link": {
      // Must be a revolut.me or rev.money URL
      if (!/^https?:\/\/(revolut\.me|rev\.money)\//i.test(v)) {
        return "Must be a revolut.me or rev.money link.";
      }
      break;
    }
    case "iban": {
      const err = validateIban(v);
      if (err) return err;
      break;
    }
    case "cash":
    case "other":
      // Free text — any non-empty value is valid
      break;
  }
  return null;
}

/** Validate an array of payment methods. Returns first error or null. */
export function validatePaymentMethods(methods: unknown): string | null {
  if (!Array.isArray(methods)) return "paymentMethods must be an array.";
  if (methods.length > 10) return "Maximum 10 payment methods.";
  for (const m of methods) {
    const err = validatePaymentMethod(m);
    if (err) return err;
  }
  return null;
}

/** Normalize a payment method value (trim, strip @ from revolut tags, etc.) */
export function normalizePaymentMethod(m: PaymentMethod): PaymentMethod {
  const value = m.value.trim();
  switch (m.type) {
    case "revolut_tag":
      return { ...m, value: value.replace(/^@/, ""), label: m.label?.trim() };
    case "phone":
    case "mbway":
      return { ...m, value: value.replace(/\s+/g, ""), label: m.label?.trim() };
    case "iban":
      return { ...m, value: normalizeIban(value), label: m.label?.trim() };
    default:
      return { ...m, value, label: m.label?.trim() };
  }
}

/** Parse and normalize payment methods from a JSON string or array. Returns [] on invalid input. */
export function parsePaymentMethods(raw: string | PaymentMethod[] | null | undefined): PaymentMethod[] {
  if (!raw) return [];
  try {
    const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((m: unknown) => validatePaymentMethod(m) === null)
      .map((m: PaymentMethod) => normalizePaymentMethod(m));
  } catch {
    return [];
  }
}

/**
 * The temporary override wins when it carries a value; an empty string (or
 * null/undefined) falls back to the base template. One precedence for every
 * caller that resolves "effective" payment methods (the cost read model and the
 * game_payer_set webhook payload).
 */
export function effectivePaymentMethodsRaw(
  override: string | null | undefined,
  base: string | null | undefined,
): string | null {
  return override || base || null;
}

/**
 * Generate a deep link URL for a payment method.
 * @param method - The payment method
 * @param amount - Optional amount to pre-fill
 * @param currency - Optional currency code (default EUR)
 * @returns The deep link URL, or null if no deep link is available
 */
export function getDeepLink(
  method: PaymentMethod,
  amount?: number,
  currency?: string,
): string | null {
  switch (method.type) {
    case "phone":
      return `tel:${method.value}`;
    case "mbway":
      // MB Way has no public deep link scheme — return null, UI will show copy fallback
      return null;
    case "revolut_tag": {
      const base = `https://revolut.me/${method.value}`;
      if (amount && amount > 0) {
        const params = new URLSearchParams();
        // Revolut's wire format: a plain decimal, no symbol, no separator. This
        // is a transport value the provider parses, not money a person reads —
        // anything displayed goes through formatMoney.
        // eslint-disable-next-line no-restricted-syntax -- provider wire format, not a display
        params.set("amount", amount.toFixed(2));
        if (currency) params.set("currency", currency);
        return `${base}?${params.toString()}`;
      }
      return base;
    }
    case "revolut_link":
      return method.value;
    case "iban":
      // A bank transfer has no public URI — the UI shows the masked IBAN to copy.
      return null;
    case "cash":
    case "other":
      return null;
    default:
      return null;
  }
}

/** Get a display label for a payment method type. */
export function getMethodTypeLabel(type: PaymentMethodType): string {
  switch (type) {
    case "phone": return "Phone";
    case "mbway": return "MB Way";
    case "revolut_tag": return "Revolut";
    case "revolut_link": return "Revolut Link";
    case "iban": return "IBAN";
    case "cash": return "Cash";
    case "other": return "Other";
  }
}

/** Get a display value for a payment method (formatted for the user). */
export function getDisplayValue(method: PaymentMethod): string {
  switch (method.type) {
    case "revolut_tag":
      return `@${method.value}`;
    case "revolut_link": {
      // Show just the path part for cleaner display
      try {
        const url = new URL(method.value);
        return url.pathname.slice(1) || method.value;
      } catch {
        return method.value;
      }
    }
    case "iban": {
      // The owner sees the full value in their own settings; everywhere a payer
      // reads it, only the country/check prefix and last four digits show.
      const iban = normalizeIban(method.value);
      return `${iban.slice(0, 4)} •••• ${iban.slice(-4)}`;
    }
    default:
      return method.value;
  }
}

/**
 * Get a link to open the MB Way app based on the user's platform.
 * - Android: intent URI that opens the app or falls back to Play Store
 * - iOS: App Store link (opens the app if installed via universal links)
 * - Desktop/unknown: null (no app to open)
 */
export function getMbwayAppLink(userAgent: string | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.toLowerCase();
  if (/android/i.test(ua)) {
    // Intent URI that opens the MB Way app directly; falls back to Play Store if not installed
    const fallback = encodeURIComponent("https://play.google.com/store/apps/details?id=pt.sibs.android.mbway");
    return `intent://#Intent;package=pt.sibs.android.mbway;S.browser_fallback_url=${fallback};end`;
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    // Custom URL scheme to open the MB Way app directly on iOS
    return "mbway://";
  }
  return null;
}
