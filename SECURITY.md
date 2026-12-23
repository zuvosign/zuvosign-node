# Security

Please report a security problem in this package or in the ZuvoSign API to hello@zuvosign.com with the word
"Security" in the subject. Do not open a public issue for it. We answer within a few working days.

Good to know when you use the SDK:

* Keep your API key in an environment variable or a secret store, never in code or in a browser. The API refuses
  calls from browsers.
* The SDK sends your key only over https (plain http only to localhost, for tests).
* Check every webhook with `verifyWebhook` before you act on it, and pass the raw body as it arrived.
