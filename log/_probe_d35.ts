import { hashDestinationUrl, isUrlHashIntact } from "@/lib/rotator/url-hash";

let total = 0;
let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({
    destinationUrl,
    urlHash: hashDestinationUrl(destinationUrl),
  });
  check("D1 intact", intact === true, `intact=${intact}`);
}

{
  const destinationUrl = "https://x.test/a";
  const urlHash = hashDestinationUrl("HTTPS://X.TEST:443/a");
  const intact = isUrlHashIntact({ destinationUrl, urlHash });
  check("D2 canonical equivalence", intact === true, `intact=${intact}`);
}

{
  const urlHash = hashDestinationUrl("https://example.com/a");
  const intact = isUrlHashIntact({
    destinationUrl: "https://example.com/b",
    urlHash,
  });
  check("D3 tampered destinationUrl", intact === false, `intact=${intact}`);
}

{
  const destinationUrl = "https://example.com/offer";
  const wrongHash = "0".repeat(64);
  const intact = isUrlHashIntact({ destinationUrl, urlHash: wrongHash });
  check("D4 tampered urlHash", intact === false, `intact=${intact}`);
}

{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({ destinationUrl, urlHash: "" });
  check("D5 empty urlHash", intact === false, `intact=${intact}`);
}

{
  const destinationUrl = "https://example.com/offer";
  const intact = isUrlHashIntact({ destinationUrl, urlHash: "zzz" });
  check("D6 non-hex urlHash", intact === false, `intact=${intact}`);
}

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
