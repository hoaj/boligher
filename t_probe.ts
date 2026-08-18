import { SQL } from "bun";
const sql = new SQL({ url: "postgresql://x:y@127.0.0.1:1/z", max: 1 });
const active: boolean | undefined = undefined;
const q = sql`UPDATE agents SET name = ${"n"}, active = ${active ?? sql`active`} WHERE id = ${"i"}`;
console.log("props:", Object.getOwnPropertyNames(q));
console.log("string:", String(q));
const proto = Object.getPrototypeOf(q);
console.log("proto:", Object.getOwnPropertyNames(proto));
