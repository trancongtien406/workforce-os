// Credential-leak prevention. Upstream's redactSecretsInText (shared/redact.ts) masks tokens, keys, JWTs and PEM blocks;
// this adds what an employee meets on a desktop: passwords and OTPs written as labelled values, and payment card numbers.
import { redactSecretsInText } from "../../shared/redact.ts";

const LABELLED = /\b(pass(?:word|wd|code)?|mật khẩu|mat khau|pin|otp|one[- ]time (?:code|password)|mã (?:otp|xác (?:thực|nhận))|2fa code|verification code|cvv|cvc|secret|api[_ -]?key|token)\b(\s*(?:is|là|:|=)\s*)("[^"]*"|'[^']*'|\S+)/giu;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export const SECRET_MASK = "[REDACTED]";

/** Text safe to store in memory, logs, audit and traces, or to send to a model. */
export function scrubForStorage(text: string): string {
  const upstream = redactSecretsInText(text);
  const labelled = upstream.replace(LABELLED, (_all, label: string, sep: string) => `${label}${sep}${SECRET_MASK}`);
  return labelled.replace(CARD, (match) => {
    const digits = match.replace(/[ -]/g, "");
    // A millisecond timestamp (13 digits starting with 1, unseparated) is not a card: no scheme issues those, and masking
    // one inside stored JSON (evidence `at`, event times) broke the JSON whenever the timestamp happened to pass Luhn.
    if (/^1\d{12}$/.test(match)) return match;
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? SECRET_MASK : match;
  });
}

export const holdsSecret = (text: string): boolean => scrubForStorage(text) !== text;

/** Refuses outright rather than scrubbing: for stores that must never hold a credential at all (memory, workflow params). */
export function assertNoSecrets(text: string, where: string): void {
  if (holdsSecret(text)) throw new Error(`${where} may not hold passwords, OTPs, card numbers or credentials`);
}
