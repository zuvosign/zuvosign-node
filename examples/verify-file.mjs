// Check a signed PDF or .p7m file, as the public Verify tool does.
import { ZuvoSign } from "@zuvosign/sdk";

const zuvo = new ZuvoSign();
const result = await zuvo.verify(process.argv[2] ?? "signed-contract.pdf");
console.log(`Overall: ${result.overall}`);
