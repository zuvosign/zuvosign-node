// Every completed envelope of this month, and its signed PDF saved next to this script.
import { ZuvoSign } from "@zuvosign/sdk";

const zuvo = new ZuvoSign();
const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();

for await (const envelope of zuvo.envelopes.listAll({ status: "completed", created_after: since })) {
  const saved = await zuvo.envelopes.downloadTo(envelope.id, `${envelope.id}-signed.pdf`, { file: "signed", overwrite: true });
  console.log(`${envelope.title}: ${saved}`);
}
