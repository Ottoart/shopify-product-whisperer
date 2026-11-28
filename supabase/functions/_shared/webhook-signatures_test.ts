import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { deepEqual, equal, ok } from "node:assert/strict";
import { test } from "node:test";
import {
  readEbaySignature,
  verifyEbayNotification,
  verifyEbaySignature,
} from "../ebay-webhook-handler/signature.ts";
import {
  readShipStationSignature,
  verifyShipStationSignature,
} from "../shipstation-webhook/signature.ts";
import { readWebhookBody } from "./webhook-body.ts";

test("eBay accepts an ECDSA signature only for the original message and trusted key digest", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const body = Buffer.from(
    '{"metadata":{"topic":"MARKETPLACE_ACCOUNT_DELETION"}}',
  );
  const key = {
    key: publicKey.export({ type: "spki", format: "pem" }).toString(),
    algorithm: "ECDSA",
  };

  for (const digest of ["SHA1", "SHA256"]) {
    const header = Buffer.from(JSON.stringify({
      kid: "test-key",
      alg: "ecdsa",
      digest,
      signature: sign(digest, body, privateKey).toString("base64"),
    })).toString("base64");
    const envelope = readEbaySignature(header);
    ok(envelope);
    equal(verifyEbaySignature(body, envelope, { ...key, digest }), true);
    deepEqual(
      verifyEbayNotification(
        Buffer.concat([body, Buffer.from(" ")]),
        envelope,
        { ...key, digest },
      ),
      {
        metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION" },
      },
    );
    equal(
      verifyEbayNotification(
        Buffer.from('{"metadata":{"topic":"OTHER"}}'),
        envelope,
        { ...key, digest },
      ),
      null,
    );

    equal(
      verifyEbaySignature(Buffer.concat([body, Buffer.from(" ")]), envelope, {
        ...key,
        digest,
      }),
      false,
    );
    equal(
      verifyEbaySignature(body, envelope, { ...key, digest: "NONE" }),
      false,
    );
  }
});

test("eBay rejects missing and malformed signature envelopes", () => {
  equal(readEbaySignature(null), null);
  equal(readEbaySignature("not a signature"), null);
  const malformed = Buffer.from(JSON.stringify({
    kid: "../invalid",
    alg: "ECDSA",
    digest: "SHA256",
    signature: "AAAA",
  })).toString("base64");
  equal(readEbaySignature(malformed), null);
});

test("ShipStation verifies the raw payload and signed timestamp together", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const now = Date.parse("2026-11-28T18:00:00Z");
  const timestamp = new Date(now).toISOString();
  const body = Buffer.from('{"resource_type":"SHIP_NOTIFY"}');
  const signature = sign(
    "RSA-SHA256",
    Buffer.concat([Buffer.from(`${timestamp}.`), body]),
    privateKey,
  );
  const headers = new Headers({
    "x-shipengine-rsa-sha256-key-id": "test-key",
    "x-shipengine-rsa-sha256-signature": signature.toString("base64"),
    "x-shipengine-timestamp": timestamp,
  });
  const result = readShipStationSignature(headers, now);
  ok("envelope" in result);
  const jwk = publicKey.export({ format: "jwk" });
  ok(jwk.n && jwk.e);
  const key = { kty: "RSA" as const, n: jwk.n, e: jwk.e };
  equal(verifyShipStationSignature(body, result.envelope, key), true);
  equal(
    verifyShipStationSignature(Buffer.from("{}"), result.envelope, key),
    false,
  );
  equal(
    verifyShipStationSignature(body, {
      ...result.envelope,
      timestamp: new Date(now + 1).toISOString(),
    }, key),
    false,
  );
  deepEqual(readShipStationSignature(headers, now + 301_000), { status: 400 });
  deepEqual(readShipStationSignature(headers, now - 301_000), { status: 400 });

  headers.set("x-shipengine-rsa-sha256-signature", "invalid!");
  deepEqual(readShipStationSignature(headers, now), { status: 401 });
});

test("ShipStation rejects missing and undocumented signature headers", () => {
  deepEqual(readShipStationSignature(new Headers()), { status: 404 });
  deepEqual(
    readShipStationSignature(new Headers({ "x-ss-signature": "pretend" })),
    { status: 404 },
  );
});

test("webhook reader preserves exact bytes and enforces the maximum stream size", async () => {
  const body = new Uint8Array([1, 2, 3]);
  const req = new Request("https://example.test/webhook", {
    method: "POST",
    body,
  });
  deepEqual(await readWebhookBody(req), body);
  const oversized = new Request("https://example.test/webhook", {
    method: "POST",
    body: new Uint8Array(256 * 1024 + 1),
  });
  equal(await readWebhookBody(oversized), null);
});
