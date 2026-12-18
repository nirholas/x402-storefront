# For AI agents

How an autonomous agent discovers this store, pays, and what it gets back.

## Discovery

Two artifacts are published for machines:

1. **[`skill.md`](https://github.com/nirholas/x402-storefront/blob/main/skill.md)** (repo root, also servable at `{BASE_URL}/skill.md`) —
   plain-language instructions an LLM can read directly: endpoints, prices,
   params, response schemas, error codes.
2. **`{BASE_URL}/.well-known/x402`** — the machine-readable price sheet
   (`x402Version: 2`, the live payment rails, `resources[]` with price/networks/asset/input+output schemas).
   Each resource carries an `accepts[]` array listing **both rails**, so a
   budgeting agent knows before it spends whether it can pay from its Base
   balance, its Solana balance, or either.
   Registries like [x402scan.com](https://x402scan.com), the **x402 Bazaar**,
   and [agentic.market](https://agentic.market) index this format — submit your
   deployment URL there so agents can find your store without prior knowledge.

`openapi.json` (OpenAPI 3.1, includes the 402 response schema) completes the
trio for codegen-style clients.

Every 402 also carries the x402 Bazaar discovery extension (`extensions.bazaar`)
with two halves: `input` describes how to build the request (method, path and query parameters)
and `output` is the JSON Schema of the 200 body you get once you have paid.
Both are generated from `openapi.json`, so an agent can call `/buy/:sku`
correctly from the 402 challenge alone, without fetching anything else first.

## Protocol version

This service speaks **x402 v2**: `x402Version: 2` in every challenge, the
challenge in the `PAYMENT-REQUIRED` header (base64, same object as the body),
the payment in `PAYMENT-SIGNATURE`, the receipt in `PAYMENT-RESPONSE`, and
CAIP-2 network ids (`eip155:84532`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`).
A v1 client that sends `X-PAYMENT` gets a 402 telling it to upgrade. Use a v2
client such as `@x402/fetch`. (The browser payment modal on the demo page,
`@three-ws/x402-payment-modal` 1.2.x, builds a v2 payload but sends it in
`X-PAYMENT`; the store accepts a v2 payload there.)

## Paying — two rails, your pick

Every paid route answers an unpaid request with a 402 whose `accepts[]` array
holds one payment-requirements object per rail:

| Rail | Network (default, CAIP-2) | Asset | payTo |
| --- | --- | --- | --- |
| EVM | Base Sepolia `eip155:84532` (or Base `eip155:8453`) | USDC | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` |
| Solana | Solana Devnet `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (or mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) | USDC | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` |

One facilitator settles both rails: `x402.org/facilitator` on testnets,
`facilitator.payai.network` on mainnet, unless the operator sets
`FACILITATOR_URL`. Match on `network`, sign for that chain, and retry with
`PAYMENT-SIGNATURE`. The price, the route, and the returned artifact are
identical either way. The payment is settled only if the route answers below
400, so a bad parameter or an upstream error costs nothing.

### EVM with `@x402/fetch`

```ts
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`)),
);
// Refuse anything over $0.10 (100000 atomic units) before it is signed.
client.onBeforePaymentCreation(async ({ selectedRequirements }) =>
  BigInt(selectedRequirements.amount) > 100_000n ? { abort: true, reason: "over cap" } : undefined,
);
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(
  "https://store.example.com/buy/guide-agentic-commerce",
);
const artifact = await res.json();          // signed purchase, delivered now
```

The wrapper handles 402 → sign EIP-3009 USDC authorization → retry with
`PAYMENT-SIGNATURE`.

### Solana

Register the official SVM scheme on the same client; it builds the SPL USDC
transfer for the Solana `accepts` entry, with the facilitator's
`extra.feePayer` paying the SOL network fee, so the caller needs only USDC:

```ts
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { base58 } from "@scure/base";

const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
const payFetch = wrapFetchWithPayment(fetch, client);
const artifact = await (await payFetch(url)).json();
```

## What you get back

- **Digital**: `payload.downloadUrl` (free fetch, valid until
  `payload.downloadExpiresAt`), `contentSha256` for integrity, and a license
  string. The purchase is complete the moment the 200 arrives — nothing to poll.
- **Physical**: a signed order confirmation with a fulfillment record. Keep
  `orderId` + `signature`; the merchant's `supportEmail` is in the payload.
- Both are HMAC-SHA256-signed over canonical JSON — verify at `GET /verify` or
  offline.
- The USDC settlement receipt is in the `PAYMENT-RESPONSE` response header —
  base64 JSON with `success`, `transaction`, `network` (CAIP-2) and `payer`.
  Decode with `decodePaymentResponseHeader` from `@x402/core/http`, or
  `JSON.parse(atob(header))`.

## MCP integration

To give Claude these abilities as tools (`browse_catalog`, `buy_item`), see
[`examples/mcp-tool.md`](https://github.com/nirholas/x402-storefront/blob/main/examples/mcp-tool.md) —
a complete MCP server plus `claude_desktop_config.json` entry.

## Operator checklist for agent traffic

- Keep `/.well-known/x402` accurate — agents budget from it before paying, and
  it must list both rails if you accept both.
- Keep both `PAY_TO_ADDRESS` and `SOLANA_PAY_TO_ADDRESS` set unless you mean to
  turn a rail off; dropping one halves the wallets that can buy from you.
- Don't rotate `SIGNING_SECRET` casually; outstanding download tokens die with it.
- List the deployment on x402scan.com / x402 Bazaar / agentic.market.
- Digital assets should be idempotent: same SKU, same bytes, same `contentSha256`.

Questions or listing help: **nichxbt@gmail.com**
