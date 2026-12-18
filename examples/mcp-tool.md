# Exposing x402-storefront as an MCP tool for Claude

Any MCP server can wrap this store so Claude (or another MCP client) can buy
items with a funded wallet. The pattern: one tool per operation, `@x402/fetch`
(x402 v2) for payment, artifact returned as the tool result.

The store is dual-rail — every 402 quotes USDC on **Base** and on **Solana**.
The example below registers the EVM scheme, so it pays on Base; register
`ExactSvmScheme` from `@x402/svm/exact/client` for `"solana:*"` on the same
`x402Client` if your agent's wallet holds USDC there instead. Nothing else
about the tools changes: same routes, same prices, same artifacts.

## Minimal MCP server (TypeScript)

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.STOREFRONT_URL ?? "http://localhost:4021";
const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`)),
);
const payFetch = wrapFetchWithPayment(fetch, client);

const server = new McpServer({ name: "x402-storefront", version: "0.1.0" });

server.tool("browse_catalog", "List items and prices (free)", {}, async () => {
  const r = await fetch(`${BASE_URL}/catalog`);
  return { content: [{ type: "text", text: await r.text() }] };
});

server.tool(
  "buy_item",
  "Buy an item by SKU; pays USDC via x402 and returns the signed artifact",
  {
    sku: z.string(),
    name: z.string().optional(),
    address: z.string().optional(),
    country: z.string().optional(),
  },
  async ({ sku, name, address, country }) => {
    const qs = new URLSearchParams();
    if (name) qs.set("name", name);
    if (address) qs.set("address", address);
    if (country) qs.set("country", country);
    const r = await payFetch(`${BASE_URL}/buy/${sku}?${qs}`);
    return { content: [{ type: "text", text: await r.text() }] };
  },
);

await server.connect(new StdioServerTransport());
```

## claude_desktop_config.json

```json
{
  "mcpServers": {
    "x402-storefront": {
      "command": "npx",
      "args": ["tsx", "/path/to/mcp-server.ts"],
      "env": {
        "STOREFRONT_URL": "http://localhost:4021",
        "PRIVATE_KEY": "0x… funded Base Sepolia key"
      }
    }
  }
}
```

## Checking which rails a deployment accepts

Give the agent a free tool so it can budget before it spends:

```ts
server.tool("payment_rails", "Which chains this store accepts USDC on (free)", {}, async () => {
  const r = await fetch(`${BASE_URL}/catalog`);
  const { payment } = await r.json();
  return { content: [{ type: "text", text: JSON.stringify(payment.rails, null, 2) }] };
});
```

```json
[
  { "rail": "evm",    "network": "eip155:84532", "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402" },
  { "rail": "solana", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW" }
]
```

## Spending safety

Cap per-call spend with a hook that runs before every payment is signed; it
reads the requirement's `amount` (atomic USDC units), since v2 receipts carry
no amount. This one refuses anything above $0.25:

```ts
client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
  if (BigInt(selectedRequirements.amount) > 250_000n) {
    return { abort: true, reason: "price above the $0.25 per-call cap" };
  }
});
```

(`@x402/fetch` also refuses any single payment above $1 by default; see
`client.setSpendControls`.) For budgets, per-merchant caps, and approval
thresholds, see the x402-agent-wallet pattern in the
[x402 Suite](https://github.com/nirholas/x402-suite).
