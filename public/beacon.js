/* Cloudflare Web Analytics on boligher.hoaj.io. boligher.dk is proxied by
   Cloudflare, which injects the same cookieless beacon there itself (the CSP
   note in src/web/server.ts); *.hoaj.io is not proxied (its DNS is at
   one.com), so this adds it there, with the hoaj.io site's token. A page may
   carry only one beacon, hence the hostname check. */
if (location.hostname.endsWith(".hoaj.io")) {
  const s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.dataset.cfBeacon = JSON.stringify({ token: "61da34ccbf7548349f350077aaa6c5ab" });
  document.head.append(s);
}
