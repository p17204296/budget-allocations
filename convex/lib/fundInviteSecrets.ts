import { sha256 } from "@oslojs/crypto/sha2";

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newInviteToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export function digestSecret(value: string) {
  return hex(sha256(new TextEncoder().encode(value)));
}

export function inviteTokenDigest(token: string) {
  return /^[a-f0-9]{64}$/.test(token) ? digestSecret(token) : null;
}

export function inviteCodeDigest(token: string, code: string) {
  return digestSecret(`${token}:${code}`);
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}
