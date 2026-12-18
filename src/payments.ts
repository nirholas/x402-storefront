/**
 * Dual-rail x402 v2 paywall: pay in USDC on **Base (EVM)** or **Solana**.
 * The client picks the rail; the 402 challenge advertises both.
 *
 * Flow:
 *   1. No `PAYMENT-SIGNATURE` header → 402 with the x402 v2 `PaymentRequired`
 *      object in the `PAYMENT-REQUIRED` header (base64) and as the JSON body.
 *      `accepts` holds one `exact` USDC requirement per enabled rail (CAIP-2
 *      networks); the route's request/response schema rides along as the
 *      Bazaar discovery extension (`extensions.bazaar`).
 *   2. `PAYMENT-SIGNATURE` present  → decode the v2 `PaymentPayload`, match its
 *      `accepted` requirement and verify it with the facilitator.
 *   3. Verified                     → the route handler runs. The payment is
 *      settled only if the handler answered below 400, so an unknown SKU (404)
 *      costs the buyer nothing. The receipt goes back in `PAYMENT-RESPONSE`.
 *      A handler that records something (an order) registers what to do once
 *      the payment settles or fails to, with `onPaymentOutcome()`.
 *   4. Anything else                → 402 again with the reason. A rail whose
 *      address is missing or malformed, or that the facilitator cannot settle,
 *      is dropped from `accepts`, never a crash.
 *
 * The protocol details (headers, CAIP-2, asset addresses, the Solana fee payer,
 * the Bazaar extension) live in `./x402.ts`, built on the official `@x402/*`
 * packages, so x402 v2 clients such as `@x402/fetch` work against it unchanged.
 *
 * This file is intentionally identical in shape across the x402 suite: an agent
 * that can pay one of these services can pay all of them.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import * as x402 from "./x402.js";
import type { Network } from "./x402.js";

export { DEFAULT_EVM_PAY_TO, DEFAULT_SOLANA_PAY_TO, X402_VERSION } from "./x402.js";

/** One paid route. Keys look like `"GET /search"` or `"GET /buy/:sku"`. */
export interface RouteSpec {
  /** Human price, e.g. `"$0.005"`. Converted to USDC atomic units (6 decimals). */
  price: string;
  /** Shown in the 402 challenge and in discovery listings. */
  description: string;
  mimeType?: string;
  /**
   * Route schema `{ input, output }`, published as the x402 v2 Bazaar
   * discovery extension (`extensions.bazaar`) in the 402 challenge.
   */
  outputSchema?: Record<string, unknown>;
  maxTimeoutSeconds?: number;
}

/**
 * A route's terms, either fixed or resolved per request.
 *
 * The resolver form exists so that a route whose price depends on the URL — the
 * storefront's `GET /buy/:sku` — can still answer **every** request with a 402
 * before anything else looks at it. The x402scan discovery spec requires that:
 * a probe must reach a payment challenge rather than a 404, or the route cannot
 * be registered. Resolvers therefore must not throw and must not 404; quote an
 * unknown resource instead of rejecting it.
 */
export type RouteEntry = RouteSpec | ((req: Request) => RouteSpec);

export type RoutePrices = Record<string, RouteEntry>;

export interface RailConfig {
  id: "evm" | "solana";
  /** CAIP-2 network id, e.g. `eip155:84532` or `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`. */
  network: Network;
  payTo: string;
  /** One facilitator settles both rails (see `FACILITATOR_URL` in `.env.example`). */
  facilitatorUrl: string;
}

/** Settlement details kept on `res.locals.x402` for the route handler. */
export interface PaymentReceipt {
  success: true;
  rail: "evm" | "solana";
  network: string;
  /** Empty until settlement: this paywall settles after the route succeeds. */
  transaction: string;
  payer: string | null;
  /** USDC atomic units (6 decimals). */
  amount: string;
  asset: "USDC";
}

/** What a handler wants done once the payment for its answer settles, or does not. */
export interface PaymentOutcomeHooks {
  /** The payment settled; `transaction` is the on-chain id. */
  settled?: (settlement: { network: string; transaction: string; payer: string | null }) => void;
  /** Settlement failed or the answer was an error: undo what the handler recorded. */
  notSettled?: (reason: string) => void;
}

/**
 * Register work to run after settlement. The paywall settles only once the
 * handler has answered, so anything the handler persists for a paid request
 * (the storefront's order record) must be undone if settlement then fails.
 */
export function onPaymentOutcome(res: Response, hooks: PaymentOutcomeHooks): void {
  const list = (res.locals.x402Outcome ??= []) as PaymentOutcomeHooks[];
  list.push(hooks);
}

type SettledInfo = Parameters<NonNullable<PaymentOutcomeHooks["settled"]>>[0];

function runOutcome(res: Response, run: (hooks: PaymentOutcomeHooks) => void): void {
  for (const hooks of (res.locals.x402Outcome ?? []) as PaymentOutcomeHooks[]) {
    try {
      run(hooks);
    } catch (err) {
      console.error("[x402] payment outcome hook failed:", err);
    }
  }
}

/**
 * The browser checkout on the landing page uses `@three-ws/x402-payment-modal`
 * 1.2.x, which builds an x402 v2 `PaymentPayload` but still sends it in the
 * `X-PAYMENT` header (and reads the receipt from `X-PAYMENT-RESPONSE`). Accept
 * exactly that case by moving it to `PAYMENT-SIGNATURE`; a v1 payload in
 * `X-PAYMENT` still gets the upgrade error. Returns true when it did.
 */
function adoptV2PayloadFromLegacyHeader(req: Request): boolean {
  if (req.header("payment-signature")) return false;
  const legacy = req.header("x-payment");
  if (!legacy) return false;
  try {
    const p = JSON.parse(Buffer.from(legacy, "base64").toString("utf8")) as Record<string, unknown>;
    if (p?.x402Version === 2 && p.accepted && p.payload) {
      req.headers["payment-signature"] = legacy;
      return true;
    }
  } catch {
    // not base64 JSON: readPayment answers with the upgrade error
  }
  return false;
}

const env = (key: string, fallback = ""): string => (process.env[key] ?? fallback).trim();

/**
 * The enabled rails from the environment. A rail with a missing or malformed
 * address is dropped with a warning (by `./x402.ts`): the service keeps selling
 * over whatever rail remains rather than failing to boot. Solana follows the
 * EVM network (Devnet with Base Sepolia, mainnet with Base) unless
 * `SOLANA_NETWORK` is set.
 */
export function buildRails(): RailConfig[] {
  const out: RailConfig[] = x402.configuredRailList().map((r) => ({
    id: r.rail,
    network: r.network,
    payTo: r.payTo,
    facilitatorUrl: x402.facilitatorUrl(),
  }));

  if (out.length === 0) {
    console.warn("[x402] No payment rails enabled — every paid route will answer 402 forever.");
  }
  if (!env("PAY_TO_ADDRESS") || !env("SOLANA_PAY_TO_ADDRESS")) {
    console.log(
      "[x402] Using suite default payTo — set PAY_TO_ADDRESS / SOLANA_PAY_TO_ADDRESS to receive funds yourself.",
    );
  }
  return out;
}

/** `"GET /buy/:sku"` → a method + path matcher. */
function compile(key: string): { method: string; test: (path: string) => boolean } {
  const [rawMethod, rawPath = "/"] = key.trim().split(/\s+/);
  const source =
    "^" +
    rawPath
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/:[A-Za-z0-9_]+/g, "[^/]+")
      .replace(/\*/g, ".*") +
    "/?$";
  const re = new RegExp(source);
  return { method: rawMethod.toUpperCase(), test: (p) => re.test(p) };
}

/** Absolute URL of the resource being purchased — goes into the challenge. */
function resourceUrl(req: Request): string {
  const base = env("PUBLIC_BASE_URL") || `${req.protocol}://${req.get("host") ?? "localhost"}`;
  return `${base.replace(/\/$/, "")}${req.originalUrl.split("?")[0]}`;
}

/**
 * The paywall. Mount once with the whole route map; routes absent from the map
 * are free.
 *
 * ```ts
 * app.use(paywall({ "GET /search": { price: "$0.005", description: "Flight offers" } }));
 * ```
 */
export function paywall(
  routePrices: RoutePrices,
  rails: RailConfig[] = buildRails(),
): RequestHandler {
  const compiled = Object.entries(routePrices).map(([key, route]) => ({
    route,
    ...compile(key),
  }));
  const networks = new Set<string>(rails.map((r) => r.network));
  const payTo: Partial<Record<RailConfig["id"], string>> = {};
  for (const r of rails) payTo[r.id] = r.payTo;

  return async function x402Paywall(req: Request, res: Response, next: NextFunction) {
    const match = compiled.find((c) => c.method === req.method.toUpperCase() && c.test(req.path));
    if (!match) return next(); // free route

    // Resolve per-request terms before anything else touches the request, so a
    // discovery probe always meets a 402 rather than a validation error.
    const route = typeof match.route === "function" ? match.route(req) : match.route;

    // Let browser clients read the challenge and the receipt.
    // (X-PAYMENT-RESPONSE: the receipt copy for the browser payment modal.)
    res.setHeader(
      "Access-Control-Expose-Headers",
      [...x402.X402_CORS.exposeHeaders, "X-PAYMENT-RESPONSE"].join(", "),
    );

    const resource: x402.ResourceDescription = {
      url: resourceUrl(req),
      description: route.description,
      mimeType: route.mimeType ?? "application/json",
    };

    let accepts: x402.PaymentRequirements[];
    try {
      accepts = (
        await x402.buildAccepts({
          price: route.price,
          payTo,
          maxTimeoutSeconds: route.maxTimeoutSeconds ?? 60,
        })
      ).filter((a) => networks.has(a.network));
    } catch (err) {
      res.status(503).json({
        error: "facilitator_unavailable",
        message: `Cannot reach the x402 facilitator: ${(err as Error).message}`,
      });
      return;
    }

    const extensions = x402.bazaarExtension(
      route.outputSchema as Parameters<typeof x402.bazaarExtension>[0],
    );
    const challenge = async (error: string): Promise<void> =>
      x402.sendPaymentRequired(res, await x402.paymentRequired(accepts, resource, error, extensions));

    const legacyHeader = adoptV2PayloadFromLegacyHeader(req);
    const payment = x402.readPayment(req);
    if (payment.status === "none") {
      return challenge("PAYMENT-SIGNATURE header required — pay in USDC on Base or Solana, your pick.");
    }
    if (payment.status === "invalid") return challenge(payment.error);

    const selected = x402.matchRequirement(accepts, payment.payload);
    if (!selected) {
      return challenge(
        `No accepted requirements match network "${payment.payload.accepted.network}" / scheme "${payment.payload.accepted.scheme}".`,
      );
    }

    try {
      const verification = await x402.verifyPayment(payment.payload, selected);
      if (!verification.isValid) {
        return challenge(`Payment invalid: ${verification.invalidReason ?? "unknown reason"}`);
      }

      const receipt: PaymentReceipt = {
        success: true,
        rail: x402.isSolana(selected.network) ? "solana" : "evm",
        network: selected.network,
        transaction: "",
        payer: verification.payer ?? null,
        amount: selected.amount,
        asset: "USDC",
      };
      res.locals.x402 = receipt;
      // Settle only once the handler has answered below 400, so an unknown SKU
      // is never charged. The purchase artifact is held back until settlement
      // succeeds; the order the handler recorded is marked paid, or removed
      // through its `onPaymentOutcome` hook if settlement fails.
      x402.settleOnSuccess(res, payment.payload, selected, {
        onSettled: (s) => {
          receipt.transaction = s.transaction;
          receipt.payer = s.payer ?? receipt.payer;
          // The browser modal reads its receipt from the old header name.
          const settled = res.getHeader("PAYMENT-RESPONSE");
          if (legacyHeader && settled) res.setHeader("X-PAYMENT-RESPONSE", settled);
          const info: SettledInfo = { network: s.network, transaction: s.transaction, payer: receipt.payer };
          runOutcome(res, (h) => h.settled?.(info));
        },
        onNotSettled: (reason) => runOutcome(res, (h) => h.notSettled?.(reason)),
      });
    } catch (err) {
      return challenge(`Facilitator error: ${(err as Error).message}`);
    }

    return next();
  };
}

/** One line per rail, for the startup banner. */
export function describeRails(rails: RailConfig[]): string[] {
  return rails.map(
    (r) =>
      `${r.id.padEnd(7)}${String(r.network).padEnd(40)}USDC → ${r.payTo}  via ${r.facilitatorUrl}`,
  );
}
