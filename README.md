# ZuvoSign for Node.js

The official client for the [ZuvoSign API](https://zuvosign.com/developers): send documents for signature, follow
them with webhooks, download the signed files and check signed PDFs. Typed from the API's own OpenAPI document,
with no runtime dependencies.

ZuvoSign gives solo businesses and freelancers free unlimited eSign (fair use applies), and gives developers an
eSignature API. Signers need no account.

```bash
npm install @zuvosign/sdk
```

Node 18.17 or newer. ESM and CommonJS both work.

## First request

Make a test key in ZuvoSign under **Developers** (it starts with `zs_test_`; test mode is free with any account and
never emails anyone). Give it the Download files permission too if you want to get the signed PDF. Put it in the
environment:

```bash
export ZUVOSIGN_API_KEY="zs_test_..."
```

```js
import { ZuvoSign } from "@zuvosign/sdk";

const zuvo = new ZuvoSign(); // reads ZUVOSIGN_API_KEY

const envelope = await zuvo.envelopes.create({
  title: "Offer letter",
  files: "offer-letter.pdf",
  recipients: [{ name: "Tomas Novak", email: "tomas.novak+sign@example.com" }],
  fields: [{ recipient: 0, type: "signature", page: 1, x: 72, y: 120 }],
  send: true,
});

console.log(envelope.id, envelope.status); // env_... sent
```

In test mode, an address with `+sign` before the @ signs by itself a moment later (`+decline` declines, `+bounce`
bounces). With CommonJS: `const { ZuvoSign } = require("@zuvosign/sdk");`.

## Files

A file can be a path, a `file:` URL, a Buffer or Uint8Array, a Blob or File, a Node stream, or `{ data, name }`:

```js
import fs from "node:fs";

await zuvo.envelopes.create({ title: "Lease", files: ["lease.pdf", fs.createReadStream("annex.pdf")] });
await zuvo.envelopes.addDocument("env_...", { data: pdfBytes, name: "house-rules.pdf" });
```

Up to 10 files of 50 MB each in one call. The SDK never fetches web addresses for you.

## Reading and pages

```js
const one = await zuvo.envelopes.get("env_...");
const page = await zuvo.envelopes.list({ status: "sent", limit: 25 }); // one page

for await (const e of zuvo.envelopes.listAll({ status: "completed" })) {
  await zuvo.envelopes.downloadTo(e.id, `${e.id}.pdf`); // will not replace a file unless { overwrite: true }
}
```

`download(id, { file })` gives the bytes: `signed` (the default), `original`, `audit_trail` or `zip`.

## Errors

Every error is a `ZuvoSignError`. Answers from the API are an `APIError` subclass by type, with the HTTP status at the
start of the message:

```js
import { InvalidRequestError, PlanLimitError, RateLimitError, APIError } from "@zuvosign/sdk";

try {
  await zuvo.envelopes.get("env_00000000000000000000000000000000");
} catch (e) {
  if (e instanceof InvalidRequestError && e.code === "resource_missing") {
    // "[404] No envelope has that id."
  } else if (e instanceof RateLimitError) {
    console.log(`wait ${e.retryAfter} seconds`);
  } else if (e instanceof APIError) {
    console.log(e.status, e.code, e.param, e.requestId);
  }
}
```

| Class | When |
|---|---|
| `InvalidRequestError` | 400, 404, 409, 413, 415, 422: something in the request; `param` names it |
| `AuthenticationError` | 401: the key is missing, wrong, revoked or expired |
| `PermissionError` | 403: a scope, a network, a paused application |
| `PlanLimitError` | 402 and plan limits |
| `RateLimitError` | 429: wait for `retryAfter` |
| `IdempotencyError` | 409: an Idempotency-Key used with another request |
| `ServerError` | 5xx |
| `ConnectionError`, `TimeoutError` | no answer after the retries |
| `ConfigurationError` | the SDK was set up wrongly; nothing was sent |

## Retries and idempotency

The SDK tries again on network errors, 429 and 5xx (3 times by default), waiting for `Retry-After` when the API
gives it and backing off otherwise. Every write carries an `Idempotency-Key`, the same on every try, so a retry
never sends a document twice. Give your own key to make a write safe across restarts of your program:

```js
const zuvo = new ZuvoSign({ maxRetries: 5, timeoutMs: 30_000 });
await zuvo.envelopes.send("env_...", { idempotencyKey: `send-order-${order.id}` });
console.log(zuvo.lastResponse?.replayed); // true when the API gave the stored answer
```

## Webhooks

Add an endpoint once (keep its secret, it is shown once), then check every delivery on the raw body:

```js
const ep = await zuvo.webhookEndpoints.create({ url: "https://example.com/zuvosign/webhooks", events: ["envelope.completed", "envelope.declined"] });
// store ep.secret in your secret store
```

```js
import express from "express";
import { verifyWebhook, SignatureVerificationError } from "@zuvosign/sdk";

const app = express();
app.post("/zuvosign/webhooks", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.headers, process.env.ZUVOSIGN_WEBHOOK_SECRET);
  } catch (e) {
    if (e instanceof SignatureVerificationError) return res.status(400).send(e.message);
    throw e;
  }
  res.sendStatus(200); // answer within 10 seconds; do slow work after
  if (event.type === "envelope.completed") {
    // event.data.envelope.id, event.data.envelope.external_id
  }
});
```

`verifyWebhook` refuses a changed body, a wrong secret and a delivery signed more than 5 minutes ago, and accepts
either secret while one rolls. Events can arrive twice: ignore an `event.id` you have already handled. Missed some?
`for await (const e of zuvo.events.listAll({ after: lastSequence }))` catches up. The events feed is opened account by
account: until it is open for yours, `events.list` throws an `InvalidRequestError` with the code `events_feed_off`, and
webhooks still deliver every event.

## The command line

```bash
export ZUVOSIGN_API_KEY="zs_test_..."
npx zuvosign send contract.pdf --to "Ana Silva <ana.silva+sign@example.com>" --title "Supply contract"
npx zuvosign status env_...
npx zuvosign list --status completed
npx zuvosign download env_... --out contract-signed.pdf
npx zuvosign verify contract-signed.pdf
npx zuvosign whoami
```

`send` places a signature box and a date for each signer at the bottom of the last page, then sends (`--draft` keeps
it as a draft). The key is read from the environment only, so it never lands in your shell history. Add `--json` for
the whole answer.

## Everything else

Every route has a method: `envelopes` (create, list, get, update, delete, addDocument, removeDocument, setFields,
useFormFields, send, schedule, void, remind, correct, events, download, embeddedSigning), `recipients` (add, update,
remove, replace), `templates` (list, get, create, send, bulkSend, createShareLink), `verify(file)`, `events`,
`webhookEndpoints` (create, list, get, update, delete, rollSecret, test, deliveries, resendDelivery), `testMode`
(mail, clock, deleteData), `usage`, `team`, `contacts`, `brand`. For a route newer than your version of the SDK:
`zuvo.request("POST", "/v1/...", { body })`.

Options: `apiKey` (default `ZUVOSIGN_API_KEY`), `baseUrl`, `maxRetries`, `timeoutMs`, `apiVersion` (sent as
`ZuvoSign-Version`), `fetch`.

Guides and the full reference: [zuvosign.com/developers](https://zuvosign.com/developers). Examples are in the
`examples` folder. A security problem? See [SECURITY.md](SECURITY.md).

ZuvoSign gives a simple electronic signature with an audit trail. Some documents still need ink, a notary or a
qualified signature in some countries.

MIT licence.
