import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { readWebhookBody } from "../_shared/webhook-body.ts";
import {
  readShipStationSignature,
  verifyShipStationSignature,
} from "./signature.ts";

const JWKS_URL = "https://api.shipengine.com/jwks";
const KEY_TTL_MS = 60 * 60 * 1000;
const UNKNOWN_KEY_REFRESH_MS = 60 * 1000;

type ProviderKey = { kid: string; kty: "RSA"; n: string; e: string };
let keyCache:
  | { keys: ProviderKey[]; refreshedAt: number; etag: string | null }
  | undefined;
let keyRequest: Promise<void> | undefined;

async function refreshKeys(): Promise<void> {
  const response = await fetch(JWKS_URL, {
    headers: keyCache?.etag ? { "If-None-Match": keyCache.etag } : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });

  if (response.status === 304 && keyCache) {
    keyCache.refreshedAt = Date.now();
    return;
  }
  if (!response.ok) throw new Error("ShipStation signing keys unavailable");

  const result = await response.json();
  if (!Array.isArray(result?.keys)) throw new Error("Invalid ShipStation JWKS");
  const keys = result.keys.filter((
    key: Record<string, unknown> | null,
  ): key is ProviderKey =>
    key?.kty === "RSA" && typeof key.kid === "string" &&
    typeof key.n === "string" &&
    typeof key.e === "string" && (key.use === undefined || key.use === "sig") &&
    (key.alg === undefined || key.alg === "RS256")
  );
  keyCache = {
    keys,
    refreshedAt: Date.now(),
    etag: response.headers.get("etag"),
  };
}

async function getPublicKey(keyId: string): Promise<ProviderKey | undefined> {
  const age = keyCache ? Date.now() - keyCache.refreshedAt : Infinity;
  const cached = keyCache?.keys.find((key) => key.kid === keyId);
  if (age < KEY_TTL_MS && (cached || age < UNKNOWN_KEY_REFRESH_MS)) {
    return cached;
  }

  keyRequest ??= refreshKeys().finally(() => {
    keyRequest = undefined;
  });
  await keyRequest;
  return keyCache?.keys.find((key) => key.kid === keyId);
}

serve(async (request) => {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  // Classic ShipStation v1 deliveries have no documented signing scheme.
  // Authenticate only deliveries using the ShipStation API (formerly ShipEngine) headers.
  const parsed = readShipStationSignature(request.headers);
  if ("status" in parsed) return new Response(null, { status: parsed.status });

  try {
    const body = await readWebhookBody(request);
    if (body === null) return new Response(null, { status: 413 });

    const key = await getPublicKey(parsed.envelope.keyId);
    if (!key || !verifyShipStationSignature(body, parsed.envelope, key)) {
      return new Response(null, { status: 401 });
    }

    try {
      const event = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      );
      if (typeof event?.resource_type !== "string") {
        return new Response(null, { status: 400 });
      }
    } catch {
      return new Response(null, { status: 400 });
    }

    // This endpoint acknowledges verified deliveries. It does not fetch their resource URLs.
    return new Response(null, { status: 204 });
  } catch {
    console.error("ShipStation webhook processing failed");
    return new Response(null, { status: 503 });
  }
});
