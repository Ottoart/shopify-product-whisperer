import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.50.3";
import { Buffer } from "node:buffer";
import { readWebhookBody } from "../_shared/webhook-body.ts";
import { readEbaySignature, verifyEbayNotification } from "./signature.ts";

const TOPIC = "MARKETPLACE_ACCOUNT_DELETION";
const KEY_TTL_MS = 60 * 60 * 1000;
const verificationToken = Deno.env.get("EBAY_VERIFICATION_TOKEN");
const supabaseUrl = Deno.env.get("SUPABASE_URL");
const callbackEndpoint = Deno.env.get("EBAY_WEBHOOK_ENDPOINT") ??
  (supabaseUrl &&
    new URL("/functions/v1/ebay-webhook-handler", supabaseUrl).href);
const clientId = Deno.env.get("EBAY_CLIENT_ID") ?? Deno.env.get("EBAY_APP_ID");
const clientSecret = Deno.env.get("EBAY_CLIENT_SECRET");
const environment = Deno.env.get("EBAY_ENVIRONMENT") ?? "production";
const ebayApi = environment.toLowerCase() === "sandbox"
  ? "https://api.sandbox.ebay.com"
  : environment.toLowerCase() === "production"
  ? "https://api.ebay.com"
  : undefined;

type EbayKey = { key: string; algorithm: string; digest: string };
const publicKeys = new Map<string, { value: EbayKey; expiresAt: number }>();
let accessToken: { value: string; expiresAt: number } | undefined;
let tokenRequest: Promise<string> | undefined;

async function getApplicationToken(): Promise<string> {
  if (accessToken && accessToken.expiresAt > Date.now()) {
    return accessToken.value;
  }
  if (!clientId || !clientSecret || !ebayApi) {
    throw new Error("eBay API credentials unavailable");
  }

  tokenRequest ??= (async () => {
    const basic = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString(
      "base64",
    );
    const response = await fetch(`${ebayApi}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "https://api.ebay.com/oauth/api_scope",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("eBay token request failed");
    const token = await response.json();
    if (
      typeof token.access_token !== "string" || !token.access_token ||
      typeof token.expires_in !== "number" || !Number.isFinite(token.expires_in)
    ) {
      throw new Error("Invalid eBay token response");
    }
    accessToken = {
      value: token.access_token,
      expiresAt: Date.now() + (token.expires_in - 30) * 1000,
    };
    return accessToken.value;
  })().finally(() => {
    tokenRequest = undefined;
  });
  return await tokenRequest;
}

async function getPublicKey(keyId: string): Promise<EbayKey | null> {
  const cached = publicKeys.get(keyId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const token = await getApplicationToken();
  const response = await fetch(
    `${ebayApi}/commerce/notification/v1/public_key/${
      encodeURIComponent(keyId)
    }`,
    {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("eBay key request failed");
  const value = await response.json() as EbayKey;
  if (
    typeof value?.key !== "string" || value.key.length > 2048 ||
    value.algorithm !== "ECDSA" || !["SHA1", "SHA256"].includes(value.digest)
  ) {
    return null;
  }
  if (publicKeys.size >= 32) {
    const oldest = publicKeys.keys().next().value;
    if (oldest !== undefined) publicKeys.delete(oldest);
  }
  publicKeys.set(keyId, { value, expiresAt: Date.now() + KEY_TTL_MS });
  return value;
}

serve(async (request) => {
  try {
    if (request.method === "GET") {
      const challenge = new URL(request.url).searchParams.get("challenge_code");
      if (!challenge || challenge.length > 1024) {
        return new Response(null, { status: 400 });
      }
      if (!verificationToken || !callbackEndpoint) {
        return new Response(null, { status: 503 });
      }

      const data = new TextEncoder().encode(
        challenge + verificationToken + callbackEndpoint,
      );
      const digest = await crypto.subtle.digest("SHA-256", data);
      return Response.json({
        challengeResponse: Buffer.from(digest).toString("hex"),
      });
    }

    if (request.method !== "POST") {
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, POST" },
      });
    }

    const signature = readEbaySignature(
      request.headers.get("x-ebay-signature"),
    );
    if (!signature) return new Response(null, { status: 412 });

    const body = await readWebhookBody(request);
    if (body === null) return new Response(null, { status: 413 });

    const key = await getPublicKey(signature.keyId);
    const event = key && verifyEbayNotification(body, signature, key);
    if (!event) return new Response(null, { status: 412 });

    // This endpoint owns account-deletion notifications only.
    if (event?.metadata?.topic !== TOPIC) {
      return new Response(null, { status: 204 });
    }

    const notificationId = event.notification?.notificationId;
    const userId = event.notification?.data?.userId;
    if (
      typeof notificationId !== "string" || !notificationId ||
      notificationId.length > 256 ||
      typeof userId !== "string" || !userId || userId.length > 256
    ) {
      return new Response(null, { status: 400 });
    }

    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) return new Response(null, { status: 503 });
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const now = new Date().toISOString();
    const { error } = await supabase.from("marketplace_configurations")
      .update({
        is_active: false,
        deleted_at: now,
        deletion_reason: TOPIC,
        updated_at: now,
      })
      .eq("platform", "ebay").eq("external_user_id", userId).is(
        "deleted_at",
        null,
      );
    if (error) {
      console.error("eBay account deletion update failed");
      return new Response(null, { status: 503 });
    }

    const { error: auditError } = await supabase.from("webhook_events").insert({
      platform: "ebay",
      event_type: TOPIC,
      notification_id: notificationId,
      payload: {},
      processed_at: now,
    });
    if (auditError) console.error("eBay webhook audit insert failed");
    return new Response(null, { status: 204 });
  } catch {
    console.error("eBay webhook processing failed");
    return new Response(null, { status: 503 });
  }
});
