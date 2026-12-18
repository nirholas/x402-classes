# For AI agents

x402-classes is built agent-first: no signup, no API key, no OAuth dance. The
timetable is free to read, so an agent can plan without spending anything; if it
then decides to commit, one $0.05 payment buys a seat and returns the ticket.

## Discovery

Two machine-readable entry points, both free:

1. **`GET /.well-known/x402`** — the x402 manifest: the paid resource, its price,
   both `accepts` rails, output schema, plus every free route. This is the format
   indexed by [x402scan.com](https://x402scan.com), the x402 Bazaar, and
   [agentic.market](https://agentic.market).
2. **[`skill.md`](https://github.com/nirholas/x402-classes/blob/main/skill.md)**
   (repo root) — a prose+schema skill file (the agentres.dev pattern) an LLM can
   read directly to learn endpoints, prices, request shapes, and error codes.

Recommended agent bootstrap: fetch `/.well-known/x402`, feed `skill.md` into
context, read `GET /schedule` (free), then enroll.

## Protocol version

This service speaks **x402 v2**. An unpaid request returns 402 with the
`PaymentRequired` object `{ x402Version: 2, error, resource, accepts: [...], extensions }`
in the base64 `PAYMENT-REQUIRED` header and as the JSON body. Networks are
CAIP-2 ids (`eip155:84532`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), and
`extensions.bazaar` says how to call the route (`info.input`) and what comes
back (`info.output`), generated from `openapi.json` so the two can never drift.

v1 clients (`x402-fetch`, `x402-axios` 1.x) send an `X-PAYMENT` header with a
v1 payload; this server answers that with a 402 asking for `PAYMENT-SIGNATURE`.
Use a v2 client such as `@x402/fetch`.

## Class ids

Recurring classes are expanded into sessions. A session's `classId` is
`<templateId>@<YYYY-MM-DD>` — e.g. `vinyasa-am@2026-08-10`. Never construct one
by hand; take it from `/schedule`, which also tells you `seatsLeft` and
`enrollmentOpen`.

## Two payment rails

The paid route answers an unpaid request with a `402` whose `accepts` array holds
**both** rails. Your agent picks whichever it can settle:

| Rail | `network` | Asset | payTo | How the client signs |
|---|---|---|---|---|
| EVM | `eip155:84532` Base Sepolia (default) / `eip155:8453` Base | USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (Base Sepolia) | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` | EIP-3009 `transferWithAuthorization` — pure client-side signature |
| Solana | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` Devnet (default) / `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` mainnet | USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Devnet) | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` | SPL `transferChecked`, signed as a serialized transaction; `extra.feePayer` pays the SOL fee |

Solana follows the EVM side: Devnet next to Base Sepolia, mainnet next to Base
(`NETWORK=base`). One facilitator verifies and settles both rails:
`https://x402.org/facilitator` on testnets and `https://facilitator.payai.network`
on mainnet unless `FACILITATOR_URL` is set; a rail the facilitator cannot settle
is left out of `accepts`. The `PAYMENT-RESPONSE` receipt names the network the
payment actually settled on. Ignore the entry you can't pay; the server
does not care which one you choose.

Settlement is deferred until the handler returns `2xx`, so an enrollment that
fails (`409 CLASS_FULL`) costs your agent nothing.

## Paying

Any x402 v2 client works. With `@x402/fetch` (EVM rail):

```ts
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client().register("eip155:*", new ExactEvmScheme(privateKeyToAccount(KEY)));
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(`${BASE}/enroll/${classId}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Agent Ada" }),
});
const ticket = await res.json();                          // seat + pass + ics
const receipt = decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE")!); // on-chain receipt
```

The client handles the 402 → sign → retry loop automatically. Cap spend with
`client.onBeforePaymentCreation`, which sees `selectedRequirements.amount` before
anything is signed (see [`examples/mcp-tool.md`](https://github.com/nirholas/x402-classes/blob/main/examples/mcp-tool.md)).

On the **Solana rail**, register `ExactSvmScheme` from `@x402/svm/exact/client`
for `"solana:*"` on the same `x402Client`. By hand: pick the `accepts[]` entry
whose `network` starts with `solana:`, build an SPL `transferChecked` to its
`payTo` for `amount` atomic units of the `asset` mint (USDC, 6 decimals) with
`extra.feePayer` as fee payer, sign it, and send the base64 x402 v2
`PaymentPayload` in `PAYMENT-SIGNATURE`. Browser agents can reuse the checkout helper this
server mounts at `POST /api/x402-checkout?action=prepare` (build) and
`?action=encode` (wrap) — see
[`examples/agent-client.ts`](https://github.com/nirholas/x402-classes/blob/main/examples/agent-client.ts).

## What you get back (and should persist)

| Field | Why it matters |
|---|---|
| `passId` | canonical reference |
| `pass.token` | **the ticket** — a self-contained signed credential; anyone holding it can enter |
| `pass.qrSvgDataUri` | a QR of `pass.verifyUrl`, ready to render or save; derived from the token |
| `pass.expiresAt` | when the class ends and the pass stops validating |
| `seatNumber` | what the holder should sit in |
| `classDetails` | where and when to show up |
| `ics` | base64 calendar invite — attach to the user's calendar |
| `signature` | studio HMAC over the artifact — keep for dispute evidence |
| `PAYMENT-RESPONSE` header | settlement receipt `{ success, transaction, network, payer }` — your proof of payment, on either rail |

Treat `pass.token` like a bearer ticket: it grants entry, so don't log it into
shared transcripts.

## Enrollment policy for agents

- `GET /schedule` and `GET /classes/:classId` are free. Read one immediately
  before paying — seat counts move.
- On `409 CLASS_FULL`, choose another session from the schedule rather than
  retrying the same one.
- On `409 ENROLLMENT_CLOSED`, the cutoff has passed; there is no way in.
- Idempotency: enrolling twice buys two seats. Record `passId` before retrying
  network failures.
- **Seats are non-refundable** once the pass is issued — read `passPolicy` from
  the free `/schedule` before spending. This differs from the refundable-hold
  repos elsewhere in the suite.

## MCP integration

Expose the service as Claude tools (`get_schedule`, `enroll_in_class`,
`verify_pass`) with the wrapper in
[`examples/mcp-tool.md`](https://github.com/nirholas/x402-classes/blob/main/examples/mcp-tool.md),
including a `claude_desktop_config.json` snippet. Because the QR is returned as an
SVG data URI, an assistant can display it inline or write it to a file the user
scans at the door.

## Listing your deployment

Running a public instance? Get discovered:

- **x402scan.com** — indexes services exposing `/.well-known/x402`; submit your
  base URL.
- **x402 Bazaar** — the facilitator-side discovery list; keep the manifest's
  resource description and output schema accurate so listings are useful.
- **agentic.market** — agent-service marketplace; list the base URL and point at
  `skill.md`.

Set `PUBLIC_BASE_URL` so pass QR codes resolve to your public origin, and keep the
manifest served over HTTPS — indexers and agents will refuse plaintext payment
endpoints.

## Contact

**nichxbt@gmail.com**
