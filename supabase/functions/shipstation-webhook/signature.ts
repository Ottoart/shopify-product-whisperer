import { Buffer } from "node:buffer";
import { createPublicKey, verify } from "node:crypto";

const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const KEY_ID = /^[A-Za-z0-9._:-]{1,128}$/;

type Envelope = { keyId: string; signature: Uint8Array; timestamp: string };
type PublicKey = { kty: "RSA"; n: string; e: string };

export function readShipStationSignature(
  headers: Headers,
  now = Date.now(),
): { envelope: Envelope } | { status: 400 | 401 | 404 } {
  const keyId = headers.get("x-shipengine-rsa-sha256-key-id");
  const signature = headers.get("x-shipengine-rsa-sha256-signature");
  const timestamp = headers.get("x-shipengine-timestamp");
  if (!keyId || !signature || !timestamp) return { status: 404 };

  const sentAt = Date.parse(timestamp);
  if (
    timestamp.length > 40 || !Number.isFinite(sentAt) ||
    Math.abs(now - sentAt) > MAX_TIMESTAMP_SKEW_MS
  ) return { status: 400 };
  if (
    !KEY_ID.test(keyId) || signature.length > 1024 || !BASE64.test(signature)
  ) {
    return { status: 401 };
  }

  return {
    envelope: { keyId, signature: Buffer.from(signature, "base64"), timestamp },
  };
}

export function verifyShipStationSignature(
  body: Uint8Array,
  envelope: Envelope,
  publicKey: PublicKey,
): boolean {
  try {
    const key = createPublicKey({ key: publicKey, format: "jwk" });
    const payload = Buffer.concat([
      Buffer.from(`${envelope.timestamp}.`),
      body,
    ]);
    return verify("RSA-SHA256", payload, key, envelope.signature);
  } catch {
    return false;
  }
}
