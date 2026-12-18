# API reference

Base URL: your deployment (default `http://localhost:4023`). Machine-readable
spec: [`openapi.json`](https://github.com/nirholas/x402-classes/blob/main/openapi.json).
Only one route is paid — the seat. Everything else, including the whole
timetable, is free. The paid route returns `402 Payment Required` until called
with a valid `PAYMENT-SIGNATURE` header, and its successful response carries an
`PAYMENT-RESPONSE` settlement receipt header.

## Class ids

Recurring templates in `config/classes.json` are expanded into concrete
sessions. A session's `classId` is `<templateId>@<YYYY-MM-DD>`, e.g.
`vinyasa-am@2026-08-10`.

---

## GET /schedule — free

The class calendar with live seat counts.

| Param | Type | Notes |
|---|---|---|
| `class` | string | Template id (e.g. `vinyasa-am`). Omit for every class. |
| `date` | `YYYY-MM-DD` | Restrict to one day. |
| `days` | integer | Days to scan when no `date` is given. Capped at `scheduleWindowDays`. |

**200**

```json
{
  "studio": { "name": "Studio 402", "timezone": "America/New_York", "address": "402 Payment Ave, Studio 2" },
  "passPolicy": { "seatPrice": "$0.05", "description": "…" },
  "enrollmentClosesMinutes": 15,
  "generatedAt": "2026-08-07T18:00:00.000Z",
  "classes": [
    { "id": "vinyasa-am", "name": "Morning Vinyasa", "instructor": "Ada Iyengar", "days": ["monday","wednesday","friday"], "time": "07:00", "durationMinutes": 60, "capacity": 18, "room": "Studio A" }
  ],
  "sessions": [
    {
      "classId": "vinyasa-am@2026-08-10",
      "templateId": "vinyasa-am",
      "name": "Morning Vinyasa",
      "instructor": "Ada Iyengar",
      "description": "60 minutes of breath-led flow…",
      "room": "Studio A",
      "date": "2026-08-10", "time": "07:00", "endsAt": "08:00",
      "durationMinutes": 60,
      "capacity": 18, "seatsTaken": 3, "seatsLeft": 15,
      "enrollmentOpen": true,
      "startsAt": "2026-08-10T07:00:00.000Z"
    }
  ]
}
```

`enrollmentOpen` is `false` once the class is full or the
`enrollmentClosesMinutes` cutoff has passed.

**Errors**: `404 UNKNOWN_CLASS`.

---

## POST /enroll/:classId — $0.05

Assigns the lowest free seat and returns the ticket in the same response.

**Body**

```json
{ "name": "Ada Lovelace", "email": "ada@example.com" }
```

`name` is required; `email` is optional. The payer wallet comes from the settled
payment (or the `X-Payer-Address` header) and is recorded on the enrollment.

**200 — the purchased artifact**

```json
{
  "passId": "pass_1a2b3c4d5e6f",
  "seatNumber": 4,
  "classDetails": {
    "classId": "vinyasa-am@2026-08-10",
    "name": "Morning Vinyasa",
    "instructor": "Ada Iyengar",
    "description": "60 minutes of breath-led flow…",
    "room": "Studio A",
    "date": "2026-08-10", "time": "07:00", "endsAt": "08:00",
    "durationMinutes": 60,
    "startsAt": "2026-08-10T07:00:00.000Z",
    "studio": "Studio 402",
    "address": "402 Payment Ave, Studio 2, New York, NY 10001"
  },
  "holder": { "name": "Ada Lovelace", "email": "ada@example.com" },
  "seatsLeftAfter": 14,
  "passPolicy": { "seatPrice": "$0.05", "description": "…" },
  "pass": {
    "token": "<base64url payload>.<hex HMAC>",
    "verifyUrl": "https://studio.example.com/verify/<token>",
    "verifyEndpoint": "GET /verify/<token>",
    "expiresAt": "2026-08-10T08:00:00.000Z",
    "qrSvgDataUri": "data:image/svg+xml;base64,PD94bWw…"
  },
  "ics": "QkVHSU46VkNBTEVOREFS… (base64 .ics)",
  "issuedAt": "2026-08-07T18:00:01.000Z",
  "signature": "hex HMAC-SHA256"
}
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `INVALID_NAME` | `name` missing or not a string |
| 402 | — | payment missing/invalid |
| 404 | `UNKNOWN_CLASS` | no such session — check `/schedule` |
| 409 | `CLASS_FULL` | every seat is sold |
| 409 | `CLASS_STARTED` | the class has already begun |
| 409 | `ENROLLMENT_CLOSED` | inside the `enrollmentClosesMinutes` cutoff |

None of the `4xx` cases charge the caller: settlement is deferred until the
handler returns `2xx`.

---

## GET /verify/:token — free

What the door does when it scans the QR.

**200** — valid pass:

```json
{
  "valid": true,
  "payload": { "passId": "pass_…", "classId": "vinyasa-am@2026-08-10", "seatNumber": 4, "holder": "Ada Lovelace", "startsAt": "…", "expiresAt": "…", "studio": "Studio 402" },
  "status": "valid",
  "session": { "classId": "…", "seatsLeft": 14, "…": "…" },
  "checkedAt": "2026-08-10T06:58:00.000Z"
}
```

**400** — rejected, with the reason:

| `reason` | Cause |
|---|---|
| `malformed token` | not `payload.signature` |
| `payload is not valid JSON` | corrupt token |
| `signature does not match — pass was altered or forged` | HMAC mismatch |
| `pass expired` | past `expiresAt` (the class has ended) |
| `signature is good but this pass is not on the roster…` | valid HMAC, no enrollment record |

## POST /check-in/:token — free

Same validation, then marks the pass `checked-in` and records `checkedInAt`.
A second scan returns `alreadyCheckedIn: true`, so double entry is visible rather
than silent.

---

## Free routes

| Route | Returns |
|---|---|
| `GET /schedule` | the calendar with live seat counts |
| `GET /classes/:classId` | one session with capacity, `seatsTaken`, `seatsLeft`, `enrollmentOpen` |
| `GET /roster/:classId` | seats sold: seat number, holder name, check-in status |
| `GET /verify/:token` | pass validation |
| `POST /check-in/:token` | pass validation + mark used |
| `GET /info` | studio profile, pass policy, prices, payment rails |
| `GET /health` | liveness |
| `GET /.well-known/x402` | x402 discovery manifest (resources, prices, schemas, both rails) |

---

## 402 response shape

The paid route answers an unpaid request with a `402` whose `accepts` array
carries **both payment rails**. Pick one, sign it, retry with `PAYMENT-SIGNATURE`.

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4023/enroll/vinyasa-am@2026-08-10",
    "description": "Enroll in one class session…",
    "mimeType": "application/json"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "50000",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 300,
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "50000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 300,
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

The same object is sent base64-encoded in the `PAYMENT-REQUIRED` header.

| Field | Meaning |
|---|---|
| `network` | CAIP-2 id. `eip155:84532` (Base Sepolia) / `eip155:8453` (Base) = EVM rail; `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Solana Devnet) / `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (Solana) = SVM rail |
| `amount` | price in atomic USDC units (6 decimals) |
| `asset` | USDC contract address (EVM) or SPL mint (Solana) |
| `payTo` | merchant receive address on that network |
| `extra` | EVM: the EIP-712 domain to sign against. Solana: `feePayer`, the facilitator account that pays the SOL fee. |

Configure the rails with `NETWORK` / `PAY_TO_ADDRESS` (EVM) and
`SOLANA_NETWORK` / `SOLANA_PAY_TO_ADDRESS` (Solana). Solana follows `NETWORK`
unless set: Devnet next to Base Sepolia, mainnet next to Base. One facilitator
(`FACILITATOR_URL`; default `https://x402.org/facilitator` on testnets,
`https://facilitator.payai.network` on mainnet) verifies and settles both rails.
Drop an address, or use a facilitator that does not settle a network, and that
rail is omitted from every challenge.

## Settlement receipt

A successful paid call returns `PAYMENT-RESPONSE`: base64 JSON of
`{ success, transaction, network, payer }`. `network` tells you which rail
settled. Settlement is deferred until the handler returns `2xx` — an error
response (e.g. `409 CLASS_FULL`) never moves funds.

## Contact

**nichxbt@gmail.com** · [issues](https://github.com/nirholas/x402-classes/issues)
