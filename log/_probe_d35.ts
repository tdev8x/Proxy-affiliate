// D35 — serve-time urlHash integrity guard. Pure probe (no DB, Redis or env load). Run:
//   npx tsx --conditions=react-server log/_probe_d35.ts
import { hashDestinationUrl, isUrlHashIntact } from "@/lib/rotator/url-hash";

let total = 0;
let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

// (D1) intact — a plain https URL whose stored hash was computed from the same value.
{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({
    destinationUrl,
    urlHash: hashDestinationUrl(destinationUrl),
  });
  check("D1 intact", intact === true, `intact=${intact}`);
}

// (D2) canonical equivalence — destinationUrl differs from the hash source only by case and
// the default :443 port, which canonicalizeUrl normalises away.
{
  const destinationUrl = "https://x.test/a";
  const urlHash = hashDestinationUrl("HTTPS://X.TEST:443/a");
  const intact = isUrlHashIntact({ destinationUrl, urlHash });
  check("D2 canonical equivalence", intact === true, `intact=${intact}`);
}

// (D3) tampered destinationUrl — same stored hash, different path.
{
  const urlHash = hashDestinationUrl("https://example.com/a");
  const intact = isUrlHashIntact({
    destinationUrl: "https://example.com/b",
    urlHash,
  });
  check("D3 tampered destinationUrl", intact === false, `intact=${intact}`);
}

// (D4) tampered urlHash — valid 64-hex but the wrong value.
{
  const destinationUrl = "https://example.com/offer";
  const wrongHash = "0".repeat(64);
  const intact = isUrlHashIntact({ destinationUrl, urlHash: wrongHash });
  check("D4 tampered urlHash", intact === false, `intact=${intact}`);
}

// (D5) empty urlHash.
{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({ destinationUrl, urlHash: "" });
  check("D5 empty urlHash", intact === false, `intact=${intact}`);
}

// (D6) non-hex urlHash.
{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({ destinationUrl, urlHash: "zzz" });
  check("D6 non-hex urlHash", intact === false, `intact=${intact}`);
}

// (D7) non-http(s) destinationUrl — the hash computation throws; the guard must return false
// and must NOT throw.
{
  let threw = false;
  let intact = true;
  try {
    intact = isUrlHashIntact({
      destinationUrl: "javascript:alert(1)",
      urlHash: hashDestinationUrl("https://example.com/offer"),
    });
  } catch {
    threw = true;
  }
  check("D7 privileged scheme returns false without throwing", intact === false && !threw, `intact=${intact} threw=${threw}`);
}

// (D8) swapped pair — hash computed from URL B paired with destinationUrl A.
{
  const urlHash = hashDestinationUrl("https://b.test/other");
  const intact = isUrlHashIntact({
    destinationUrl: "https://a.test/offer",
    urlHash,
  });
  check("D8 swapped pair", intact === false, `intact=${intact}`);
}

console.log(`TOTAL=${total} FAILURES=${failures}`);
if (failures > 0) {
  process.exitCode = 1;
}
