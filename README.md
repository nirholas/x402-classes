# x402-classes

x402-classes is a self-hosted TypeScript Express server that lets a studio or workshop host sell class seats for $0.05 each in USDC over x402 (HTTP 402) on Base or Solana, and returns the whole ticket (seat number, class details, a calendar invite and a signed QR pass) in the paid response. The timetable, roster and pass checks are free.

You describe your timetable in `config/classes.json`. The repo ships with a demo studio ("Studio 402", four invented recurring classes at a made-up address), so edit that file before selling anything. Enrollments are saved to `data/enrollments.json` on the server's disk; there is no database.

## Install and run

Needs Node `^22.20.0 || >=24.5.0`.

```bash
git clone https://github.com/nirholas/x402-classes && cd x402-classes
npm install
cp .env.example .env     # then set SIGNING_SECRET
npm run dev              # http://localhost:4023
```

Read the free timetable, then try the paid route unpaid to get the `402` challenge:

```bash
curl -s http://localhost:4023/schedule | head -c 600
curl -i -X POST http://localhost:4023/enroll/vinyasa-am@2026-12-14 \
  -H 'Content-Type: application/json' -d '{"name":"Ada"}'
```

The full paid flow (schedule, enroll, verify, forged-pass rejection) from a Base Sepolia wallet holding test USDC ([faucet](https://faucet.circle.com)):

```bash
PRIVATE_KEY=0x... npm run client
```

## Payment requirements

`POST /enroll/:classId` costs `$0.05` (50000 atomic USDC). The unpaid response is `402` with the x402 v2 `PaymentRequired` object in the base64 `PAYMENT-REQUIRED` header and as the JSON body: `x402Version: 2`, a `resource` object, and one `accepts` entry per rail (scheme `exact`, CAIP-2 `network`, `amount`, `maxTimeoutSeconds: 300`). Pay by retrying with `PAYMENT-SIGNATURE`; the receipt comes back in `PAYMENT-RESPONSE`. A v1 `X-PAYMENT` payload gets a 402 asking for `PAYMENT-SIGNATURE`. Read from `src/payments.ts` and `src/x402.ts`:

| Rail | Network (default) | Override |
|---|---|---|
| EVM | `eip155:84532` (Base Sepolia, testnet) | `NETWORK=base` for `eip155:8453` (Base) |
| Solana | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Solana Devnet, follows `NETWORK`) | `SOLANA_NETWORK` (`devnet`, `mainnet-beta` or a CAIP-2 id) |

Both rails default to testnets: Solana follows the Base side unless `SOLANA_NETWORK` is set (Devnet next to Base Sepolia, mainnet next to Base). One facilitator verifies and settles both rails: `https://x402.org/facilitator` on testnets and `https://facilitator.payai.network` on mainnet unless `FACILITATOR_URL` is set. At startup the server reads the facilitator's `/supported` list and leaves out any rail it cannot settle; the Solana entry carries the facilitator's `extra.feePayer`, so buyers need USDC but no SOL. `payTo` defaults to the suite's public receive addresses (`PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS`); the server prints a note at startup while both are defaults.

This paywall settles last (the x402 v2 default): it verifies the payment, runs the handler, and settles only if the handler answered `2xx`. A full class, a closed enrollment or an unknown class id is therefore never charged. If settlement fails after a seat was assigned, the seat is released.

## API

| Route | Price | What it does |
|---|---|---|
| `POST /enroll/:classId` | $0.05 | Body `{name, email?}`. Assigns the lowest free seat and returns `passId`, `seatNumber`, `classDetails`, `pass` (`token`, `verifyUrl`, `qrSvgDataUri`, `expiresAt`), `ics` (base64), `signature` |
| `GET /schedule` | free | Sessions for the next `scheduleWindowDays` (14 in the demo config) with `seatsLeft`; query `class`, `date`, `days` |
| `GET /classes/:classId` | free | One session |
| `GET /roster/:classId` | free | Seat number, holder name and status per seat; no email |
| `GET /verify/:token` | free | Checks a pass signature, expiry and that it is still on the roster |
| `POST /check-in/:token` | free | Marks a valid pass as used; a repeat reports `alreadyCheckedIn` |
| `GET /info`, `GET /health`, `GET /.well-known/x402` | free | Studio and pass policy, liveness, discovery manifest |

Class ids are `<templateId>@<YYYY-MM-DD>`, for example `vinyasa-am@2026-12-14`; take them from `/schedule`. Field reference: [docs/api.md](docs/api.md), [skill.md](skill.md), [openapi.json](openapi.json).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4023` | Listen port |
| `SIGNING_SECRET` | public dev string | HMAC key for passes and receipts; set it before selling |
| `CLASSES_CONFIG` | `config/classes.json` | Studio, classes, capacities, enrollment cutoff, pass policy |
| `DATA_DIR` | `data` | Where `enrollments.json` is written |
| `PUBLIC_BASE_URL` | request host | Origin used in QR verify URLs and the 402 `resource` |
| `PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS` | suite public receive addresses | Where fees are paid |
| `NETWORK`, `SOLANA_NETWORK` | `base-sepolia`; Solana follows (`devnet` with Base Sepolia, mainnet with Base) | Payment networks (v1 names or CAIP-2 ids; sent to buyers as CAIP-2) |
| `FACILITATOR_URL` | x402.org on testnets, PayAI on mainnet | One facilitator for both rails |
| `SOLANA_RPC_URL`, `SOLANA_DEVNET_RPC_URL` | public Solana mainnet / Devnet RPC | RPCs the browser checkout uses to build the Solana transfer |

## FAQ

### What is x402-classes?

A booking server for fitness studios, dance schools and workshop hosts. An agent or a person reads the free timetable, pays $0.05 for one seat in a session, and gets a QR pass back immediately, with no account and no card on file.

### Am I charged if the class is full or enrollment is closed?

No. The payment is verified first but settled only after the handler returns `2xx`, so `409 CLASS_FULL`, `409 ENROLLMENT_CLOSED`, `409 CLASS_STARTED`, `404 UNKNOWN_CLASS` and `400 INVALID_NAME` do not move money. Enrollment closes `enrollmentClosesMinutes` (15 in the demo config) before the start. A settlement failure also releases the seat.

### How does the QR pass work?

The pass token is `base64url(canonical JSON)` plus `.` plus an HMAC-SHA256 of that payload. The payload holds the pass id, class id, seat, holder name, start and expiry times and studio name. `GET /verify/:token` checks the signature, that the pass has not expired (it expires when the class ends) and that it is still on the roster. A scanner that holds `SIGNING_SECRET` can check the signature offline.

### Is `SIGNING_SECRET` important?

Yes. If it is unset the server uses a public development string compiled into `src/sign.ts`, and anyone who has read the repo can mint a signature that passes. Note that `.env.example` contains a placeholder value, not a secret: replace it. `GET /verify` also requires the pass id to be on the roster, which limits what a forged signature can do, but do not rely on that.

### Who can check a pass in?

Anyone holding the token. `POST /check-in/:token` is free and unauthenticated, so treat the QR as a bearer ticket and do not publish it.

### Does it handle refunds, waitlists or cancellations?

No. Seats are non-refundable once issued (the `passPolicy` text says so), and there is no waitlist or cancel route. The only seat release is the automatic rollback when settlement fails.

### What time zone are classes in?

The server's. Start times are built from `config` dates and times in the server's local zone, and `studio.timezone` is only displayed. Run the process in the studio's time zone.

### Can I run more than one instance?

Not safely. Enrollments live in one JSON file loaded into memory at start, so two instances would sell the same seat.

### Which networks do I pay on, and which are real money?

USDC on Base or Solana. Both default to testnets (Base Sepolia and Solana Devnet), so a first run moves no real money; `NETWORK=base` switches both to mainnet. The default `payTo` addresses belong to the suite, not to you, so set your own before charging anyone.

### Does it have a test suite?

No. `npm run build` type-checks with `tsc`, and `npm run client` runs the paid flow against a running server.

## More

Agent-facing docs: [skill.md](skill.md), `GET /.well-known/x402` on a running server, [examples/mcp-tool.md](examples/mcp-tool.md), [examples/curl.md](examples/curl.md). The demo page at `public/index.html` is a browser checkout using the optional `@three-ws/x402-payment-modal` package (Phantom, Solflare or Backpack on Solana, MetaMask on Base); the Solana browser path mounts a helper at `/api/x402-checkout` and is skipped if the package is missing. Docs site: [nirholas.github.io/x402-classes](https://nirholas.github.io/x402-classes/) ([tutorial](https://nirholas.github.io/x402-classes/tutorial.md), [API](https://nirholas.github.io/x402-classes/api.md), [agents](https://nirholas.github.io/x402-classes/agents.md)). Part of the [x402 Suite](https://github.com/nirholas/x402-suite). Contact: nichxbt@gmail.com.

## License

[Apache-2.0](LICENSE)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-classes&type=Date)](https://www.star-history.com/#nirholas/x402-classes&Date)

<!-- three.ws:growth -->
## Support the project

If x402-classes saves you time, **[star it on GitHub](https://github.com/nirholas/x402-classes)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-classes%3A%20Class%20and%20session%20booking%20server%3A%20fitness%20studios%20and%20workshop%20hosts%20sell%20seats%20per-class%20via%20x402&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-classes) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-classes%3A%20Class%20and%20session%20booking%20server%3A%20fitness%20studios%20and%20workshop%20hosts%20sell%20seats%20per-class%20via%20x402%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-classes) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-classes) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-classes&t=x402-classes%3A%20Class%20and%20session%20booking%20server%3A%20fitness%20studios%20and%20workshop%20hosts%20sell%20seats%20per-class%20via%20x402) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-classes&title=x402-classes%3A%20Class%20and%20session%20booking%20server%3A%20fitness%20studios%20and%20workshop%20hosts%20sell%20seats%20per-class%20via%20x402)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-classes` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-classes/issues) or [start a discussion](https://github.com/nirholas/x402-classes/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-classes)](https://github.com/nirholas/x402-classes/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
