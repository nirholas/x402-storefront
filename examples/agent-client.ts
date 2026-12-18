/**
 * Agent client example: browse the catalog, pay for a digital item with x402,
 * verify the signature, and download the asset.
 *
 * This store is dual-rail — every 402 quotes USDC on **Base** and on **Solana**,
 * and the client picks. This example registers the official EVM scheme with
 * `@x402/fetch` (x402 v2), so it pays on Base; see the commented Solana section
 * at the bottom for the other rail, and examples/curl.md for the raw wire format.
 *
 * Usage:
 *   export PRIVATE_KEY=0x…                  # testnet wallet with Base Sepolia USDC
 *   export BASE_URL=http://localhost:4021   # optional
 *   npm run client
 *
 * Get testnet USDC on Base Sepolia from the Circle faucet: https://faucet.circle.com
 */
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4021";
const pk = process.env.PRIVATE_KEY;
if (!pk) {
  console.error("Set PRIVATE_KEY to a funded Base Sepolia wallet key (see https://faucet.circle.com)");
  process.exit(1);
}

const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(pk as `0x${string}`)),
);
const payFetch = wrapFetchWithPayment(fetch, client);

// 1. Free: browse the catalog
const catalog = await (await fetch(`${BASE_URL}/catalog`)).json();
console.log("Catalog:");
for (const item of catalog.items) {
  console.log(`  ${item.sku.padEnd(28)} ${String(item.price).padEnd(7)} ${item.type}`);
}

// 2. Look at the unpaid 402 first — both rails are quoted here.
const sku = "art-payment-required";
const unpaid = await fetch(`${BASE_URL}/buy/${sku}`);
const required = unpaid.headers.get("PAYMENT-REQUIRED");
if (unpaid.status === 402 && required) {
  console.log("\n402 quote — accepted rails:");
  for (const a of decodePaymentRequiredHeader(required).accepts) {
    console.log(`  ${a.network.padEnd(42)} ${a.amount.padStart(8)} atomic USDC → ${a.payTo}`);
  }
}

// 3. Paid: buy the cheapest digital item over the EVM rail.
console.log(`\nBuying ${sku} on the EVM rail …`);
const res = await payFetch(`${BASE_URL}/buy/${sku}`);
if (!res.ok) {
  console.error(`Purchase failed: ${res.status}`, await res.text());
  process.exit(1);
}
const artifact = await res.json();
console.log("\nSigned purchase artifact:");
console.log(JSON.stringify(artifact, null, 2));

// 4. The settlement receipt lives in the PAYMENT-RESPONSE header.
//    `network` names the chain that settled it (CAIP-2).
const receiptHeader = res.headers.get("PAYMENT-RESPONSE");
if (receiptHeader) {
  console.log("\nPAYMENT-RESPONSE (settlement receipt):");
  console.log(JSON.stringify(decodePaymentResponseHeader(receiptHeader), null, 2));
}

// 5. Free: redeem the signed time-limited download URL
const dl = await fetch(`${BASE_URL}${artifact.payload.downloadUrl}`);
console.log(`\nDownload: HTTP ${dl.status}, Content-Type ${dl.headers.get("content-type")}`);
const bytes = Buffer.from(await dl.arrayBuffer());
console.log(`Received ${bytes.length} bytes. First line: ${bytes.toString("utf8").split("\n")[0]}`);

// 6. Free: verify the artifact signature server-side
const verifyUrl = `${BASE_URL}/verify?payload=${encodeURIComponent(
  JSON.stringify(artifact.payload),
)}&signature=${artifact.signature}`;
const verdict = await (await fetch(verifyUrl)).json();
console.log(`\nSignature valid: ${verdict.valid}`);

// ————— Paying on the Solana rail instead —————
//
// Same routes, same prices, same artifacts — only the signer differs. Register
// the official SVM scheme next to (or instead of) the EVM one; the client picks
// whichever rail it has a signer for. The Solana entry in `accepts` looks like
// this on an unmodified server (Solana Devnet next to Base Sepolia):
//
//   {
//     "scheme": "exact",
//     "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     "amount": "10000",                                          // $0.01
//     "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",   // USDC mint
//     "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     "extra": { "feePayer": "<the facilitator's fee payer>" }
//   }
//
// The facilitator's fee payer covers the SOL network fee, so the buyer needs
// USDC only.
//
//   import { ExactSvmScheme } from "@x402/svm/exact/client";
//   import { createKeyPairSignerFromBytes } from "@solana/kit";
//   import { base58 } from "@scure/base";
//
//   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
//   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
//   const payFetch = wrapFetchWithPayment(fetch, client);
//   const res = await payFetch(`${BASE_URL}/buy/${sku}`);   // identical shape to the EVM path
