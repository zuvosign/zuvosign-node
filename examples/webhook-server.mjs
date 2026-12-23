// A webhook receiver with nothing but Node. Set ZUVOSIGN_WEBHOOK_SECRET to the endpoint's secret (whsec_...).
// Check the signature on the raw body first, answer 2xx quickly, and ignore an event id you have already handled.
import http from "node:http";
import { verifyWebhook, SignatureVerificationError } from "@zuvosign/sdk";

const secret = process.env.ZUVOSIGN_WEBHOOK_SECRET;
const handled = new Set();

http
  .createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/zuvosign/webhooks") return res.writeHead(404).end();
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let event;
    try {
      event = verifyWebhook(Buffer.concat(chunks), req.headers, secret);
    } catch (e) {
      if (e instanceof SignatureVerificationError) return res.writeHead(400).end(e.message);
      throw e;
    }
    res.writeHead(200).end("ok");
    if (handled.has(event.id)) return;
    handled.add(event.id);
    if (event.type === "envelope.completed") console.log(`Signed by everyone: ${event.data.envelope.id}`);
    if (event.type === "envelope.declined") console.log(`Declined: ${event.data.envelope.id}`);
  })
  .listen(3000, () => console.log("Listening on http://localhost:3000/zuvosign/webhooks"));
