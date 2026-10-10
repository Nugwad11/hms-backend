/**
 * Derives the expected fixture table in `src/modules/nursing/domain/ews.test.ts`
 * by executing the REFERENCE implementation in `hms-frontend/lib/ews.ts`.
 *
 * The port in `ews.ts` must be a verbatim reimplementation (ADR-013), so its test
 * has to assert against the reference's own output — not against expectations a
 * human worked out by addition, which is exactly the kind of arithmetic that
 * silently drifts. Run this whenever a threshold is questioned:
 *
 *     npx tsx scripts/derive-ews-fixtures.ts
 *
 * The reference is loaded through a runtime `import()` of a computed specifier on
 * purpose: `hms-frontend` is a sibling project outside this tsconfig's `rootDir`,
 * so a static import would drag its sources into the backend's typecheck. The
 * parameter shape below is the contract under test, restated locally.
 */
import type { EwsVitals } from "../src/modules/nursing/domain/ews.js";

interface ReferenceBand {
  score: number;
  level: 0 | 1 | 2 | 3;
  label: string;
}

const referenceUrl = new URL("../../hms-frontend/lib/ews.ts", import.meta.url).href;
const reference = (await import(referenceUrl)) as {
  ewsFrom: (reading: EwsVitals) => ReferenceBand;
};

/** Kept in the same order, and with the same names, as the test's FIXTURES table. */
const FIXTURES: Array<{ name: string; vitals: EwsVitals }> = [
  { name: "all normal", vitals: { respiratoryRate: 16, oxygenSaturation: 98, temperature: 36.8, systolic: 120, pulse: 78, avpu: "A" } },
  { name: "borderline RR", vitals: { respiratoryRate: 11, oxygenSaturation: 96, temperature: 37.0, systolic: 118, pulse: 82, avpu: "A" } },
  { name: "raised SpO2 band", vitals: { respiratoryRate: 20, oxygenSaturation: 94, temperature: 37.2, systolic: 115, pulse: 88, avpu: "A" } },
  { name: "tachycardic", vitals: { respiratoryRate: 22, oxygenSaturation: 94, temperature: 37.4, systolic: 128, pulse: 96, avpu: "A" } },
  { name: "hypothermic", vitals: { respiratoryRate: 14, oxygenSaturation: 97, temperature: 35.4, systolic: 112, pulse: 74, avpu: "A" } },
  { name: "low systolic", vitals: { respiratoryRate: 18, oxygenSaturation: 96, temperature: 36.9, systolic: 95, pulse: 80, avpu: "A" } },
  { name: "bradycardic", vitals: { respiratoryRate: 12, oxygenSaturation: 96, temperature: 36.9, systolic: 118, pulse: 44, avpu: "A" } },
  { name: "reduced consciousness", vitals: { respiratoryRate: 18, oxygenSaturation: 97, temperature: 36.9, systolic: 120, pulse: 80, avpu: "V" } },
  { name: "febrile", vitals: { respiratoryRate: 20, oxygenSaturation: 97, temperature: 38.7, systolic: 122, pulse: 100, avpu: "A" } },
  { name: "hypoxic and tachycardic", vitals: { respiratoryRate: 23, oxygenSaturation: 93, temperature: 38.4, systolic: 104, pulse: 112, avpu: "V" } },
  { name: "clinical emergency", vitals: { respiratoryRate: 26, oxygenSaturation: 88, temperature: 39.4, systolic: 84, pulse: 134, avpu: "U" } },
  { name: "extreme bradycardia and hypoxia", vitals: { respiratoryRate: 7, oxygenSaturation: 90, temperature: 34.6, systolic: 88, pulse: 38, avpu: "P" } },
];

for (const { name, vitals } of FIXTURES) {
  const band = reference.ewsFrom(vitals);
  console.log(
    `  { name: "${name}", vitals: ${JSON.stringify(vitals)}, expected: ${band.score} },` +
      `  // level ${band.level}, "${band.label}"`,
  );
}
console.log(`\n${FIXTURES.length} fixtures`);