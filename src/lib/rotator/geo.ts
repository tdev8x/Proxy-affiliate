// ISO 3166-1 alpha-2. The proxy's XX (unknown) and T1 (Tor) are not countries.
export const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT " +
  "JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO " +
  "MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY " +
  "QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO " +
  "TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");
const codes = new Set(COUNTRY_CODES);

export function normalizeCountry(raw: unknown): string | null {
  if (typeof raw !== "string" || !/^[a-zA-Z]{2}$/.test(raw.trim())) return null;
  const code = raw.trim().toUpperCase();
  return codes.has(code) ? code : null;
}

type GeoMode = "OFF" | "PREFER_LOCAL" | "STRICT_LOCAL";

// Apply only after mandatory eligibility filters, before the weighted platform draw.
export function geoPool<T extends { countryCode: string | null }>(
  links: T[], mode: GeoMode, visitorCountry: string,
): T[] {
  if (mode === "OFF") return links;
  const country = normalizeCountry(visitorCountry);
  const local = country ? links.filter(link => link.countryCode === country) : [];
  if (local.length || mode === "STRICT_LOCAL") return local;
  return links.filter(link => link.countryCode === null);
}
