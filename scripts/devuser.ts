/**
 * A logged-in session for local development, so the saved-search surfaces can be
 * exercised without a mail round trip. Prints the cookie to paste into a browser.
 * Refuses anything but a localhost database.
 */
import { sql } from "../src/db/pg";
import { createHash, randomBytes } from "node:crypto";

if (!process.env.DATABASE_URL?.includes("localhost")) {
  throw new Error("devuser.ts refuses to run against anything but a localhost DATABASE_URL");
}

const id = "dev-user";
await sql`
  INSERT INTO users (id, name, email, email_verified, lang, role)
  VALUES (${id}, ${"Dev Bruger"}, ${"dev@eksempel.dk"}, true, ${"da"}, ${"lejer"})
  ON CONFLICT (id) DO UPDATE SET email_verified = true, lang = 'da'`;

const raw = randomBytes(32).toString("base64url");
await sql`
  INSERT INTO sessions (token_hash, user_id, expires_at)
  VALUES (${createHash("sha256").update(raw).digest("hex")}, ${id}, now() + interval '30 days')`;

console.log(`boligher_session=${raw}`);
process.exit(0);
