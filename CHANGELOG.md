# Changes

## 0.2.0 (23 Dec 2026)

The first version of `@zuvosign/sdk`:

* `ZuvoSign` client for every route of API version 2026-12-17, typed from the OpenAPI document.
* ESM and CommonJS builds, no runtime dependencies (Node 18.17 or newer).
* Retries on network errors, 429 and 5xx with backoff, honouring `Retry-After`; an `Idempotency-Key` on every write.
* Files from a path, bytes, a Blob or a stream; `listAll` for every page; `verifyWebhook` for webhook signatures.
* The `zuvosign` command line tool.
* While the events feed is not open for an account, `events.list` throws an `InvalidRequestError` with the code `events_feed_off` and a plain message, instead of a bare 404.
