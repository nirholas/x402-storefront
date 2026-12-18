# API reference

Base URL: your deployment (default `http://localhost:4021`).
Machine-readable versions: [`openapi.json`](https://github.com/nirholas/x402-storefront/blob/main/openapi.json) ·
[`/.well-known/x402`](https://github.com/nirholas/x402-storefront/blob/main/public/.well-known/x402)

Paid routes speak x402 v2: an unpaid request returns **402** with the
`PaymentRequired` object in the base64 `PAYMENT-REQUIRED` header and as the
body, whose `accepts[]` array holds **one entry per payment rail**; retry with a
signed `PAYMENT-SIGNATURE` header to get **200**. The payment is verified, the
route runs, and the payment is settled only if the route answers below 400, so
an error answer costs nothing.

**Pay in USDC on Base or Solana — your client picks the rail.**

| Rail | Network (CAIP-2) | Asset | payTo |
| --- | --- | --- | --- |
| EVM | Base Sepolia `eip155:84532` (default) / Base `eip155:8453` | USDC `0x036CbD…F7e` (Base Sepolia) | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` |
| Solana | Solana Devnet `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (default) / mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | USDC `4zMMC9…DncDU` (Devnet) | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` |

Solana follows the EVM side (Devnet with Base Sepolia, mainnet with Base). One
facilitator settles both rails: `x402.org/facilitator` on testnets,
`facilitator.payai.network` on mainnet, unless `FACILITATOR_URL` is set.

Every 402 body looks like this (amounts are atomic USDC, 6 decimals):

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header required — pay in USDC on Base or Solana, your pick.",
  "resource": {
    "url": "http://localhost:4021/buy/art-payment-required",
    "description": "\"402 Payment Required\" wall art (SVG) — signed time-limited download URL + license, in-response",
    "mimeType": "application/json"
  },
  "accepts": [
    { "scheme": "exact", "network": "eip155:84532", "amount": "10000",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "maxTimeoutSeconds": 60,
      "extra": { "name": "USDC", "version": "2" } },
    { "scheme": "exact", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "amount": "10000",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "maxTimeoutSeconds": 60,
      "extra": { "feePayer": "<the facilitator's fee payer>" } }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

On success, `PAYMENT-RESPONSE` is the base64 x402 v2 `SettleResponse`:
`{ "success": true, "transaction", "network", "payer" }`.

---

## GET /catalog — free

Lists every item with price and buy route.

```json
{
  "store": { "name": "x402 Storefront", "merchantId": "x402-storefront-demo", "shipsTo": ["US","CA","GB","DE","JP"] },
  "payment": {
    "protocol": "x402", "x402Version": 2, "asset": "USDC",
    "note": "Pay in USDC on Base or Solana — your client picks the rail.",
    "rails": [
      { "rail": "evm", "network": "eip155:84532", "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402" },
      { "rail": "solana", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW" }
    ]
  },
  "items": [
    { "sku": "guide-agentic-commerce", "type": "digital", "name": "Field Guide to Agentic Commerce",
      "price": "$0.05", "buy": "GET /buy/guide-agentic-commerce", "license": "single-purchaser…" }
  ]
}
```

---

## GET /buy/:sku — paid, price per item

| Param | In | Notes |
| --- | --- | --- |
| `sku` | path | From `/catalog` |
| `name` | query | Physical items: ship-to name |
| `address` | query | Physical items: ship-to address |
| `country` | query | Physical items: ship-to country code |

**Digital 200** — signed download grant:

```json
{
  "payload": {
    "orderId": "ord_4f…", "sku": "art-payment-required", "item": "\"402 Payment Required\" wall art (SVG)",
    "kind": "digital",
    "downloadUrl": "/download/eyJza3Ui….sig",
    "downloadExpiresAt": "2026-08-07T13:00:00.000Z",
    "contentType": "image/svg+xml",
    "contentSha256": "9c2f…",
    "license": "personal display license",
    "purchasedAt": "2026-08-07T12:00:00.000Z"
  },
  "signature": "b1a4…", "algorithm": "HMAC-SHA256", "canonicalization": "sorted-keys-json"
}
```

**Physical 200** — signed order confirmation:

```json
{
  "payload": {
    "orderId": "ord_77…", "sku": "stickers-x402", "item": "x402 sticker pack", "kind": "physical",
    "fulfillment": {
      "status": "accepted", "promise": "ships within 5 business days",
      "shipTo": { "name": "Ada", "address": "1 Main St, Springfield", "country": "US" },
      "weightGrams": 20
    },
    "supportEmail": "merchant@example.com",
    "purchasedAt": "2026-08-07T12:00:00.000Z"
  },
  "signature": "e00c…", "algorithm": "HMAC-SHA256", "canonicalization": "sorted-keys-json"
}
```

**Errors**

| Status | Case |
| --- | --- |
| 402 | No/invalid payment — body carries `accepts[]` for both rails |
| 404 | Unknown SKU |

---

## GET /download/:token — free

Redeems the signed, time-limited token embedded in `downloadUrl`.
Responds with the raw bytes and the item's `Content-Type` /
`Content-Disposition: attachment`.

| Status | Case |
| --- | --- |
| 200 | Bytes delivered |
| 403 | Token expired or signature invalid |
| 404 | Asset removed from catalog |

---

## GET /verify?payload=&signature= — free

`payload` = URL-encoded JSON of the artifact's `payload` object,
`signature` = hex HMAC. Returns `{ "valid": true | false }`.
Offline check: HMAC-SHA256 over canonical JSON (recursively sorted keys, no
whitespace) with `SIGNING_SECRET`.

---

## GET /health — free

`{ "ok": true, "service": "x402-storefront", "rails": ["eip155:84532", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"] }`

## GET /.well-known/x402 — free

The x402 discovery manifest: every paid resource with price, both networks,
asset, an `accepts[]` preview of the live challenge, and the output schema.
Index-ready for x402scan.com, the x402 Bazaar, and agentic.market.

---

## POST /api/x402-checkout — free (browser Solana helper)

Used only by the drop-in payment modal on the demo page. `?action=prepare`
builds an unsigned SPL USDC transfer for the chosen accept; `?action=encode`
wraps the user-signed transaction into an `PAYMENT-SIGNATURE` envelope. It never holds a
key and cannot move funds. Returns 503 when
`@three-ws/x402-payment-modal` is not installed — the Base rail is unaffected.
