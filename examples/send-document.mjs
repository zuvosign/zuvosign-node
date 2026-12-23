// Send a PDF for signature with one call. Run: ZUVOSIGN_API_KEY=zs_test_... node examples/send-document.mjs offer-letter.pdf
// In test mode an address with +sign before the @ signs by itself a moment later. Nothing is emailed.
import { ZuvoSign } from "@zuvosign/sdk";

const file = process.argv[2] ?? "offer-letter.pdf";
const zuvo = new ZuvoSign();

const envelope = await zuvo.envelopes.create({
  title: "Offer letter",
  message: "Please sign by Friday. Thank you!",
  files: file,
  recipients: [{ name: "Tomas Novak", email: "tomas.novak+sign@example.com" }],
  fields: [
    { recipient: 0, type: "signature", page: 1, x: 72, y: 120 },
    { recipient: 0, type: "date", page: 1, x: 300, y: 120 },
  ],
  external_id: "HR-2026-0042",
  send: true,
});

console.log(`${envelope.id} is ${envelope.status}`);
