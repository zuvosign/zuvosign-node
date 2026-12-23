// What to catch. The SDK already retries network errors, 429 and 5xx, with the same Idempotency-Key.
import { ZuvoSign, InvalidRequestError, PlanLimitError, RateLimitError, APIError } from "@zuvosign/sdk";

const zuvo = new ZuvoSign({ maxRetries: 5 });
try {
  await zuvo.envelopes.get("env_00000000000000000000000000000000");
} catch (e) {
  if (e instanceof InvalidRequestError && e.code === "resource_missing") console.log("No such envelope in this mode.");
  else if (e instanceof PlanLimitError) console.log(`A plan limit: ${e.message}`);
  else if (e instanceof RateLimitError) console.log(`Slow down; try again in ${e.retryAfter} seconds.`);
  else if (e instanceof APIError) console.log(`${e.message} (request ${e.requestId})`);
  else throw e;
}
