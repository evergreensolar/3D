// Password age for people who sign in with a password (not from PVERP): change it every 7 days; after 10 days the
// password no longer works and "Forgot password" (a code by WhatsApp / email) sets a new one.
// Pure functions, so tests can check the rules without a database.

export const PASSWORD_CHANGE_DAYS = 7;
export const PASSWORD_EXPIRE_DAYS = 10;
const DAY = 86_400_000;

export type PasswordState = "OK" | "CHANGE" | "EXPIRED";
type Who = { passwordChangedAt: Date | null; mustChangePassword?: boolean; createdAt: Date; passwordHash?: string };

/** Accounts without a usable password (site engineers "!otp-only", PVERP-only "!sso…") have no password to age. */
export const hasPassword = (u: { passwordHash?: string }) => !u.passwordHash?.startsWith("!");

/** Days since the password was last set (the account's creation date when it was never recorded). */
export const passwordAgeDays = (u: Who, now = new Date()) => (now.getTime() - (u.passwordChangedAt ?? u.createdAt).getTime()) / DAY;

/** OK · CHANGE (due: 7 days old, or an admin set it) · EXPIRED (10 days old: the password no longer signs in). */
export function passwordState(u: Who, now = new Date()): PasswordState {
  if (!hasPassword(u)) return "OK";
  const age = passwordAgeDays(u, now);
  if (age >= PASSWORD_EXPIRE_DAYS) return "EXPIRED";
  if (u.mustChangePassword || age >= PASSWORD_CHANGE_DAYS) return "CHANGE";
  return "OK";
}

/** Whole days left before the password stops working (0 when it already has). */
export const daysUntilExpiry = (u: Who, now = new Date()) => Math.max(0, Math.ceil(PASSWORD_EXPIRE_DAYS - passwordAgeDays(u, now)));

/** Rules for a new password. Returns an error message, or null when it is fine. */
export function newPasswordProblem(pw: string, o: { email?: string; name?: string } = {}): string | null {
  if (pw.length < 8) return "The new password must be at least 8 characters.";
  if (pw.length > 100) return "The new password is too long (100 characters at most).";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Use letters and at least one number.";
  const low = pw.toLowerCase();
  const local = o.email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 3 && low.includes(local)) return "Do not use your email in the password.";
  if (/^(password|evergreen|solar|12345678|qwerty)/.test(low)) return "That password is too easy to guess.";
  return null;
}

/** A random password an admin can hand over (12 characters, no look-alike letters, always letters + digits). */
export function generatePassword(randomInt: (max: number) => number, length = 12): string {
  const lower = "abcdefghjkmnpqrstuvwxyz", upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", digits = "23456789", sym = "@#$%&*!?";
  const all = lower + upper + digits;
  const pick = (s: string) => s[randomInt(s.length)];
  const out = [pick(lower), pick(upper), pick(digits), pick(digits), pick(sym)];
  while (out.length < length) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) { const j = randomInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out.join("");
}
