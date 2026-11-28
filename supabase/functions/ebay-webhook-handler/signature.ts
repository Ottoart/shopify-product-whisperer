import { Buffer } from "node:buffer";
import { createPublicKey, verify } from "node:crypto";

type Digest = "SHA1" | "SHA256";
type Envelope = { keyId: string; signature: Uint8Array; digest: Digest };
type PublicKey = { key: string; algorithm: string; digest: string };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function readEbaySignature(header: string | null): Envelope | null {
  if (!header || header.length > 2048 || !BASE64.test(header)) return null;
  try {
    const value = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    if (
      typeof value?.kid !== "string" || !KEY_ID.test(value.kid) ||
      typeof value.signature !== "string" || !BASE64.test(value.signature) ||
      typeof value.alg !== "string" || value.alg.toUpperCase() !== "ECDSA" ||
      (value.digest !== "SHA1" && value.digest !== "SHA256")
    ) return null;
    return {
      keyId: value.kid,
      signature: Buffer.from(value.signature, "base64"),
      digest: value.digest,
    };
  } catch {
    return null;
  }
}

export function verifyEbaySignature(
  body: Uint8Array,
  envelope: Envelope,
  publicKey: PublicKey,
): boolean {
  if (
    typeof publicKey?.key !== "string" ||
    publicKey.algorithm !== "ECDSA" || publicKey.digest !== envelope.digest
  ) return false;

  try {
    const normalizedPem = publicKey.key
      .replace(/-----BEGIN PUBLIC KEY-----\s*/, "-----BEGIN PUBLIC KEY-----\n")
      .replace(/\s*-----END PUBLIC KEY-----/, "\n-----END PUBLIC KEY-----");
    const key = createPublicKey(normalizedPem);
    return key.asymmetricKeyType === "ec" &&
      verify(envelope.digest.toLowerCase(), body, key, envelope.signature);
  } catch {
    return false;
  }
}

type EbayNotification = {
  metadata?: { topic?: unknown };
  notification?: { notificationId?: unknown; data?: { userId?: unknown } };
};

export function verifyEbayNotification(
  body: Uint8Array,
  envelope: Envelope,
  publicKey: PublicKey,
): EbayNotification | null {
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return null;
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;

  // eBay's SDKs also verify the compact serialization of the parsed message.
  // Process the same parsed object whose serialization passed verification.
  if (!verifyEbaySignature(body, envelope, publicKey)) {
    const compactBody = Buffer.from(JSON.stringify(event));
    if (!verifyEbaySignature(compactBody, envelope, publicKey)) return null;
  }
  return event as EbayNotification;
}
