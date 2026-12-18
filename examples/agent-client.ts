/**
 * Full agent flow against x402-classes:
 *   1. read the free manifest + schedule (the timetable costs nothing)
 *   2. pick a session with seats left
 *   3. pay $0.05 to enroll — the seat, ICS invite and signed QR pass come back
 *      in the same 200 response
 *   4. print the artifact + settlement receipt
 *   5. validate the pass through the free /verify endpoint
 *
 * Usage:
 *   PRIVATE_KEY=0x... BASE_URL=http://localhost:4023 npx tsx examples/agent-client.ts
 *
 * The wallet needs Base Sepolia USDC — faucet: https://faucet.circle.com
 *
 * ── Which rail? ────────────────────────────────────────────────────────────
 * Every 402 from this server (x402 v2) carries BOTH rails in `accepts`, in the
 * base64 `PAYMENT-REQUIRED` header and in the JSON body:
 *   [0] network "eip155:84532" (Base Sepolia) | "eip155:8453" (Base)
 *       USDC via EIP-3009 transferWithAuthorization
 *   [1] network "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" (Devnet) | "solana:5eykt4Us…" (mainnet)
 *       USDC via SPL transferChecked
 * The official `@x402/fetch` client (used below) signs for whichever rail it
 * has a signer registered for and retries with `PAYMENT-SIGNATURE`. The Solana
 * alternative is at the bottom of this file.
 */
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { writeFileSync } from "node:fs";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4023";
const pk = process.env.PRIVATE_KEY;
if (!pk) {
  console.error("Set PRIVATE_KEY to a funded Base Sepolia key (https://faucet.circle.com)");
  process.exit(1);
}

const account = privateKeyToAccount(pk as `0x${string}`);
const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
const payFetch = wrapFetchWithPayment(fetch, client);

function receipt(res: Response): unknown {
  const header = res.headers.get("PAYMENT-RESPONSE");
  return header ? decodePaymentResponseHeader(header) : null;
}

// 1. free discovery — no payment needed to see what's on
const manifest = await fetch(`${BASE_URL}/.well-known/x402`).then((r) => r.json());
console.log("Manifest:", manifest.name, "-", manifest.description);
console.log("Rails:", manifest.payment.rails.map((r: { network: string }) => r.network).join(" | "), "\n");

const schedule = await fetch(`${BASE_URL}/schedule?days=7`).then((r) => r.json());
console.log(`${schedule.studio.name} — ${schedule.sessions.length} sessions in the next 7 days`);
console.log(`Seat price: ${schedule.passPolicy.seatPrice}\n`);

// 2. pick the first session that still has room and is still open
const session = schedule.sessions.find(
  (s: { seatsLeft: number; enrollmentOpen: boolean }) => s.seatsLeft > 0 && s.enrollmentOpen,
);
if (!session) throw new Error("nothing bookable in that window — widen the search");
console.log(
  `Enrolling in ${session.name} (${session.classId}) — ${session.date} ${session.time}, ${session.seatsLeft} seats left\n`,
);

// 3. paid enrollment
const res = await payFetch(`${BASE_URL}/enroll/${encodeURIComponent(session.classId)}`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-payer-address": account.address },
  body: JSON.stringify({ name: "Agent Ada", email: "agent@example.com" }),
});
if (!res.ok) throw new Error(`enrollment failed: ${res.status} ${await res.text()}`);
const ticket = await res.json();

// 4. the purchased artifact
console.log("=== ENROLLMENT ARTIFACT ===");
console.log(
  JSON.stringify(
    {
      ...ticket,
      ics: `${ticket.ics.slice(0, 40)}...`,
      pass: { ...ticket.pass, qrSvgDataUri: `${ticket.pass.qrSvgDataUri.slice(0, 48)}...` },
    },
    null,
    2,
  ),
);
console.log("\nPAYMENT-RESPONSE settlement receipt:");
console.log(receipt(res));

console.log(`\nSeat ${ticket.seatNumber} of ${session.capacity}. Pass expires ${ticket.pass.expiresAt}.`);

// Save the two things worth keeping: the calendar invite and the QR image.
writeFileSync(`${ticket.passId}.ics`, Buffer.from(ticket.ics, "base64"));
writeFileSync(
  `${ticket.passId}.svg`,
  Buffer.from(ticket.pass.qrSvgDataUri.split(",")[1], "base64"),
);
console.log(`Wrote ${ticket.passId}.ics and ${ticket.passId}.svg`);

// 5. free verification — what the door does when it scans the QR
const check = await fetch(ticket.pass.verifyUrl).then((r) => r.json());
console.log("\n=== PASS VERIFICATION (free) ===");
console.log(JSON.stringify({ valid: check.valid, status: check.status, payload: check.payload }, null, 2));

// Tampering is detected: flip the last byte of the signature.
const forged = ticket.pass.token.slice(0, -2) + (ticket.pass.token.endsWith("ff") ? "00" : "ff");
const forgedCheck = await fetch(`${BASE_URL}/verify/${forged}`).then((r) => r.json());
console.log("\nForged pass:", forgedCheck.valid, "-", forgedCheck.reason);

// ─────────────────────────────────────────────────────────────────────────────
// Paying on the SOLANA rail instead
// ─────────────────────────────────────────────────────────────────────────────
//
// The same 402 also carries a Solana entry, for example on Devnet:
//
//   { scheme: "exact",
//     network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     amount: "50000",                                            // 0.05 USDC, 6dp
//     asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",      // USDC mint
//     payTo: "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     extra: { feePayer: "<the facilitator's fee payer>" } }
//
// Register the official SVM scheme next to (or instead of) the EVM one; the
// client picks whichever rail it has a signer for. The facilitator's fee payer
// covers the SOL network fee, so the buyer needs USDC only. One facilitator
// verifies and settles both rails.
//
//   import { ExactSvmScheme } from "@x402/svm/exact/client";
//   import { createKeyPairSignerFromBytes } from "@solana/kit";
//   import { base58 } from "@scure/base";
//
//   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
//   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
//   const payFetch = wrapFetchWithPayment(fetch, client);
//
// Browser clients can reuse the checkout helper this server mounts at
// `POST /api/x402-checkout?action=prepare` (build the transaction) and
// `?action=encode` (wrap the signed transaction into the payment header).
// The 200 body and the `PAYMENT-RESPONSE` receipt are identical in shape on
// both rails — only `network` and the transaction identifier differ.
//
// ── Raw dual-rail 402, for reference ────────────────────────────────────────
//
//   $ curl -s -X POST http://localhost:4023/enroll/vinyasa-am@2026-08-10 \
//       | jq '.accepts[] | {network, payTo, asset}'
//   { "network": "eip155:84532",
//     "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
//     "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }
//   { "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" }
