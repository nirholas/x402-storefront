# Tutorial: from clone to first sale

This walks you from zero to a working x402 store: install → env → run →
first 402 → paid call → reading the artifact → mainnet.

## 1. Install

```bash
git clone https://github.com/nirholas/x402-storefront
cd x402-storefront
npm install
```

Requires Node `^22.20.0` or `>=24.5.0` (the `engines` range).

## 2. Configure

```bash
cp .env.example .env
```

`.env.example` ships with working defaults for **both payment rails**, so the
store runs immediately. Change these two to receive funds yourself:

```
# EVM (Base / Base Sepolia) USDC receive address
PAY_TO_ADDRESS=0x40252CFDF8B20Ed757D61ff157719F33Ec332402
# Solana USDC receive address
SOLANA_PAY_TO_ADDRESS=WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW
```

Every paid route offers both rails and the buyer picks. If you only want one,
delete the other address — that rail is dropped from the 402 challenge with a
warning, and the remaining rail keeps working.

Optionally set `SIGNING_SECRET` (artifact signatures) — a labeled dev secret is
used otherwise.

Your inventory lives in `config/catalog.json`. Each item has a `sku`, `type`
(`digital` | `physical`), `price` (e.g. `"$0.05"`), and for digital items an
`asset` path. Edit freely; paid routes are rebuilt from this file at startup.

## 3. Run the server

```bash
npm run dev
```

The startup banner lists both payment rails and every paid route with its price:

```
  Payment rails (USDC — the client picks):
    evm    eip155:84532                            USDC → 0x40252CFDF8B20Ed757D61ff157719F33Ec332402  via https://x402.org/facilitator
    solana solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 USDC → WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW  via https://x402.org/facilitator
```

The human checkout demo is at `http://localhost:4021/`.

## 4. Your first 402

```bash
curl -s http://localhost:4021/buy/art-payment-required \
  | jq '.accepts[] | {network, asset, payTo, amount}'
```

```json
{
  "network": "eip155:84532",
  "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
  "amount": "10000"
}
{
  "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
  "amount": "10000"
}
```

`HTTP/1.1 402 Payment Required` with an `accepts[]` array holding **one entry per
rail** — price in atomic USDC (6 decimals, so `10000` = $0.01), the CAIP-2
network (`eip155:84532` is Base Sepolia, `solana:EtWT…` is Solana Devnet), the
`payTo` address, and the USDC contract or mint. The same object comes base64 in
the `PAYMENT-REQUIRED` header, which is what x402 v2 clients read. This is the entire "checkout
page", and the client chooses which rail to settle on.

## 5. A paid call

### Base (EVM)

You need a wallet with Base Sepolia USDC (free from the
[Circle faucet](https://faucet.circle.com)). Base Sepolia ETH is **not** needed —
x402 uses gasless EIP-3009 transfers.

```bash
export PRIVATE_KEY=0xYourTestKey
npm run client
```

### Solana

Pick the Solana entry from `accepts[]` instead, sign an SPL USDC transfer to
its `payTo`, and send it in the same base64 `PAYMENT-SIGNATURE` header. With
`@x402/fetch`, register `ExactSvmScheme` from `@x402/svm/exact/client` for
`"solana:*"` and it does this for you; in a browser the drop-in payment modal at
`/` handles it with Phantom automatically. Both rails end at the same 200 and the
same signed artifact — only `PAYMENT-RESPONSE` differs, naming the network that
settled.

The payment is settled only after the route answers below 400, so an unknown
SKU (404) costs nothing.

`examples/agent-client.ts` browses the catalog, buys the $0.01 SVG, prints the
signed artifact and the decoded `PAYMENT-RESPONSE` settlement receipt,
downloads the asset, and verifies the signature.

## 6. Reading the artifact

Digital purchase (the interesting fields):

```json
{
  "payload": {
    "orderId": "ord_…",
    "downloadUrl": "/download/eyJ…",
    "downloadExpiresAt": "2026-08-07T13:00:00Z",
    "contentSha256": "…",
    "license": "single-purchaser …"
  },
  "signature": "…", "algorithm": "HMAC-SHA256"
}
```

- `downloadUrl` is free to fetch until `downloadExpiresAt` (default 1h,
  tune with `DOWNLOAD_TTL_SECONDS`).
- `contentSha256` lets the buyer verify the exact bytes.
- `signature` is HMAC-SHA256 over the canonical JSON of `payload` — check it
  at `GET /verify` or offline with the shared secret.

Physical purchases return a signed order confirmation with a fulfillment
record (`status: "accepted"`, shipping promise, ship-to details). Orders are
appended to `data/orders.json` for the merchant; once the payment settles the
order gets a `payment` field (network, transaction, payer), and an order whose
settlement fails is removed again. Fulfil only orders that carry `payment`.

## 7. Going to mainnet

```
NETWORK=base                     # Base mainnet; Solana follows to mainnet
# FACILITATOR_URL defaults to https://facilitator.payai.network on mainnet
SIGNING_SECRET=<long random string>
PUBLIC_BASE_URL=https://store.example.com
```

- One facilitator settles both rails. On mainnet it defaults to
  `https://facilitator.payai.network` (free, no key); a custom `FACILITATOR_URL`
  must list Base and Solana mainnet in its `/supported` response, or the rail it
  lacks is left out of the 402. The Solana fee payer is read from the
  facilitator, so there is nothing to configure for it.
- `PAY_TO_ADDRESS` and `SOLANA_PAY_TO_ADDRESS` now receive real USDC.
- `PUBLIC_BASE_URL` makes the `resource` field in your 402 quotes match your
  public URL — agents and facilitators check it.
- Put the server behind HTTPS; the `resource` URLs in your 402 quotes should be
  your public URL.

## Where to next

- [API reference](api.md)
- [For AI agents](agents.md) — discovery, MCP, listings
- [examples/curl.md](https://github.com/nirholas/x402-storefront/blob/main/examples/curl.md) — the raw wire flow
