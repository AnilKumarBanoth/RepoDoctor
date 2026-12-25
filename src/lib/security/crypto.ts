import crypto from "node:crypto";

const AES_ALGO = "aes-256-gcm";
const IV_LENGTH = 12;

export function parseEncryptionKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const base64Buf = Buffer.from(trimmed, "base64");
  if (base64Buf.length === 32) {
    return base64Buf;
  }
  throw new Error(
    "TOKEN_ENCRYPTION_KEY must be 32 bytes (64 hex characters or 44-char base64)."
  );
}

export function encryptSecret(plaintext: string, rawKey: string): string {
  const key = parseEncryptionKey(rawKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Format: v1:<iv_b64>:<tag_b64>:<cipher_b64>
  return [
    "v1",
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

export function decryptSecret(payload: string, rawKey: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted token payload format.");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = parseEncryptionKey(rawKey);
  const iv = Buffer.from(ivB64, "base64url");
  const authTag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(dataB64, "base64url");

  if (iv.length !== IV_LENGTH || authTag.length !== 16) {
    throw new Error("Corrupted encryption metadata.");
  }

  const decipher = crypto.createDecipheriv(AES_ALGO, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export function signPayload(data: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySignedPayload<T>(token: string, secret: string): T | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;

  const body = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!body || !providedSig) return null;

  const expectedSig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}
