import { migrate } from "../db/pg";
import { extractPending } from "../extract-listings";

/** Standalone re-extraction — used after a SCHEMA_VERSION bump. */
await migrate();
const { ok, failed } = await extractPending();
console.log(`\n${ok} extracted, ${failed} failed`);
process.exit(failed > 0 && ok === 0 ? 1 : 0);
