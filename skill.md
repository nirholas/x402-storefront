# x402-storefront — agent skill

Self-hosted store with x402 checkout. Digital goods are delivered in the paid
response as a signed, time-limited download URL plus license; physical goods
return a signed order confirmation and fulfillment record. Browse the catalog
for free, then pay per item with USDC over the x402 protocol — no account, no
API key, no checkout session.

**Base URL**: `{BASE_URL}` (e.g. `http://localhost:4021` when self-hosted)

Machine-readable price sheet: `{BASE_URL}/.well-known/x402`

## Endpoints

### GET /catalog — free
Returns the store, both payment rails, and every item with its price and buy route.

Response (excerpt):
```json
{
  "store": { "name": "x402 Storefront", "shipsTo": ["US", "CA", "GB", "DE", "JP"] },
  "items": [
    { "sku": "guide-agentic-commerce", "type": "digital", "price": "$0.05", "buy": "GET /buy/guide-agentic-commerce" },
    { "sku": "stickers-x402", "type": "physical", "price": "$0.10", "buy": "GET /buy/stickers-x402" }
  ]
}
```

### GET /buy/:sku — priced per item (see /catalog or /.well-known/x402)
Pays for and returns the item in one call.

Query params (physical items only): `name`, `address`, `country` — shipping details.

Digital response:
```json
{
  "payload": {
    "orderId": "ord_…", "sku": "guide-agentic-commerce", "kind": "digital",
    "downloadUrl": "/download/<signed-token>",
    "downloadExpiresAt": "2026-08-07T13:00:00.000Z",
    "contentType": "text/markdown",
    "contentSha256": "…",
    "license": "single-purchaser, non-transferable, unlimited personal/agent use",
    "purchasedAt": "2026-08-07T12:00:00.000Z"
  },
  "signature": "hex…", "algorithm": "HMAC-SHA256", "canonicalization": "sorted-keys-json"
}
```
Fetch `downloadUrl` (free, no payment) before `downloadExpiresAt` to get the bytes.
Verify integrity with `contentSha256`.

Physical response:
```json
{
  "payload": {
    "orderId": "ord_…", "sku": "stickers-x402", "kind": "physical",
    "fulfillment": {
      "status": "accepted",
      "promise": "ships within 5 business days",
      "shipTo": { "name": "Ada", "address": "1 Main St", "country": "US" },
      "weightGrams": 20
    },
    "supportEmail": "merchant@example.com",
    "purchasedAt": "…"
  },
  "signature": "hex…", "algorithm": "HMAC-SHA256"
}
```
The signed confirmation is your receipt-of-action; keep `orderId` + `signature`.

### GET /download/:token — free
Redeems a signed download token from a digital purchase. Returns the raw asset
bytes with correct `Content-Type`. 403 if the token is expired or tampered.

### GET /verify?payload=<json>&signature=<hex> — free
Returns `{ "valid": true|false }` for any signed artifact from this store.
Offline alternative: HMAC-SHA256 over canonical JSON (keys sorted recursively,
no whitespace) with the store's `SIGNING_SECRET`.

## Payment

**Pay in USDC on Base or Solana — your client picks the rail.**

- Protocol: **x402 v2** (HTTP 402 with a `PAYMENT-REQUIRED` header → signed USDC authorization → retry with `PAYMENT-SIGNATURE`)
- Asset: **USDC** on both rails
- Facilitator: one facilitator settles both rails. Default `https://x402.org/facilitator`
  on testnets and `https://facilitator.payai.network` on mainnet (override:
  `FACILITATOR_URL`)

| Rail | Network (CAIP-2) | payTo |
| --- | --- | --- |
| EVM | Base Sepolia `eip155:84532` (default) or Base `eip155:8453` via `NETWORK=base` | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` |
| Solana | Solana Devnet `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (default) or Solana mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`; follows `NETWORK` unless `SOLANA_NETWORK` is set | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` |

The first unpaid request returns `402` with the x402 v2 `PaymentRequired`
object in the base64 `PAYMENT-REQUIRED` header and as the body. Its `accepts[]`
array holds **one entry per rail**. Pick either, sign for that network, and
retry with `PAYMENT-SIGNATURE: <base64 payload>`:

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header required — pay in USDC on Base or Solana, your pick.",
  "resource": { "url": "http://localhost:4021/buy/art-payment-required", "description": "\"402 Payment Required\" wall art (SVG) — signed time-limited download URL + license, in-response", "mimeType": "application/json" },
  "accepts": [
    { "scheme": "exact", "network": "eip155:84532", "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402", "amount": "10000",
      "maxTimeoutSeconds": 60, "extra": { "name": "USDC", "version": "2" } },
    { "scheme": "exact", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW", "amount": "10000",
      "maxTimeoutSeconds": 60, "extra": { "feePayer": "<the facilitator's fee payer>" } }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

`amount` is atomic USDC (6 decimals): `10000` = $0.01. The payment is verified,
the route runs, and the payment is settled only if the route answers below 400.
The settlement receipt (`success`, `transaction`, `network`, `payer`) arrives in
the `PAYMENT-RESPONSE` response header.

## Errors

| Status | Meaning |
| --- | --- |
| 402 | Payment required / invalid payment — body contains `accepts[]` requirements |
| 403 | Download token expired or tampered |
| 404 | Unknown SKU or asset |
| 400 | Malformed verify request |

Discovery: this file (skill.md at repo root) + [`/.well-known/x402`]({BASE_URL}/.well-known/x402) + `openapi.json`.

Contact: nichxbt@gmail.com
