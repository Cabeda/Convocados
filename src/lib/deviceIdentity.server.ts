/**
 * Anonymous device identity: a random id in an HMAC-signed, HttpOnly cookie.
 * It lets a signed-out visitor follow an Event without an account. Only the
 * server can mint or accept an id, so a client cannot choose another device's.
 */
import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const DEVICE_COOKIE = "ev_device";
const MAX_AGE_SECONDS = 365 * 86400;
const ID_PATTERN = /^[a-f0-9]{32}$/;

function secret(): string {
  return process.env.DEVICE_COOKIE_SECRET ?? process.env.BETTER_AUTH_SECRET ?? "convocados-dev-device-cookie-secret";
}

function signature(deviceId: string): string {
  return createHmac("sha256", secret()).update(deviceId).digest("hex");
}

export function newDeviceId(): string {
  return randomBytes(16).toString("hex");
}

/** The cookie value: `<deviceId>.<HMAC(deviceId)>`. */
export function signDeviceId(deviceId: string): string {
  return `${deviceId}.${signature(deviceId)}`;
}

/** The device id a value names, or null when it was not signed by this server. */
export function verifyDeviceId(value: string | null | undefined): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [deviceId, provided] = parts;
  if (!ID_PATTERN.test(deviceId)) return null;
  const expected = signature(deviceId);
  if (provided.length !== expected.length) return null;
  try {
    return timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex")) ? deviceId : null;
  } catch {
    return null;
  }
}

/** The valid device id in a request's Cookie header, or null when absent/tampered. */
export function parseDeviceCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const pair = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${DEVICE_COOKIE}=`));
  if (!pair) return null;
  try {
    return verifyDeviceId(decodeURIComponent(pair.slice(DEVICE_COOKIE.length + 1)));
  } catch {
    return null;
  }
}

export function buildDeviceCookie(deviceId: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${DEVICE_COOKIE}=${encodeURIComponent(signDeviceId(deviceId))}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure}`;
}
