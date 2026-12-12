// A Next.js App Router page carries its data as "flight" rows in inline scripts,
// self.__next_f.push([1,"…"]). Joined, they are rows `<hex id>:<JSON>\n`, or
// `<hex id>:T<hex byte length>,<text>` for a long string, which the JSON then names as "$<hex id>".

const PUSH = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

/** The page's flight rows by id: a text row's text, or a JSON row's JSON source. */
export function flightRows(html: string): Map<string, { text: string } | { json: string }> {
  let joined = "";
  for (const m of html.matchAll(PUSH)) joined += JSON.parse(m[1]!) as string;
  const bytes = new TextEncoder().encode(joined);
  const decode = (from: number, to: number) => new TextDecoder().decode(bytes.subarray(from, to));
  const rows = new Map<string, { text: string } | { json: string }>();
  let at = 0;
  while (at < bytes.length) {
    const colon = bytes.indexOf(0x3a, at); // ':'
    if (colon < 0) break;
    const id = decode(at, colon).trim();
    if (bytes[colon + 1] === 0x54) {
      // 'T': a text row of a stated byte length.
      const comma = bytes.indexOf(0x2c, colon); // ','
      const end = comma + 1 + parseInt(decode(colon + 2, comma), 16);
      rows.set(id, { text: decode(comma + 1, end) });
      at = end;
    } else {
      const newline = bytes.indexOf(0x0a, colon);
      const end = newline < 0 ? bytes.length : newline;
      rows.set(id, { json: decode(colon + 1, end) });
      at = end + 1;
    }
  }
  return rows;
}

/**
 * The first object the page's flight data holds under `key`, with each "$<id>" string
 * replaced by the row it names and "$$…" unescaped; null when no row holds it.
 */
export function flightValue(html: string, key: string): unknown {
  const rows = flightRows(html);
  const resolve = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v.startsWith("$$")) return v.slice(1);
      const ref = /^\$([0-9a-f]+)$/.exec(v);
      const row = ref ? rows.get(ref[1]!) : undefined;
      if (!row) return v;
      return "text" in row ? row.text : resolve(JSON.parse(row.json));
    }
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
    return v;
  };
  const find = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return undefined;
    if (!Array.isArray(v) && key in v) return (v as Record<string, unknown>)[key];
    for (const x of Object.values(v)) {
      const hit = find(x);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  for (const row of rows.values()) {
    if (!("json" in row) || !row.json.includes(`"${key}"`)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.json);
    } catch {
      continue;
    }
    const hit = find(parsed);
    if (hit !== undefined) return resolve(hit);
  }
  return null;
}
