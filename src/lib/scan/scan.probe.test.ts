/**
 * Limits probe — conditions OUTSIDE the guaranteed envelope, to report where detection degrades.
 * Not part of `npm test` (skipped unless SCAN_PROBE=1):
 *   SCAN_PROBE=1 npx vitest run src/lib/scan/scan.probe.test.ts --reporter=verbose
 * Each condition modifies the seeded envelope variants (testing/envelope.ts) and reports pass counts.
 */
import { describe, it } from 'vitest';
import { runVariant, summarize, variantSpec, type VariantSpec } from './testing/envelope';

const PER = Number(process.env.SCAN_PROBE_N ?? 8);

const CONDITIONS: { name: string; mod: (s: VariantSpec, i: number) => VariantSpec }[] = [
  { name: '100 dpi', mod: (s) => ({ ...s, dpi: 100, damage: { ...s.damage, blurSigma: Math.min(s.damage.blurSigma, 0.8) } }) },
  { name: '75 dpi', mod: (s) => ({ ...s, dpi: 75, damage: { ...s.damage, blurSigma: Math.min(s.damage.blurSigma, 0.6) } }) },
  { name: 'blur σ 2 px @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, blurSigma: 2 } }) },
  { name: 'perspective 7%', mod: (s) => ({ ...s, damage: { ...s.damage, perspective: 0.07 } }) },
  { name: 'perspective 10%', mod: (s) => ({ ...s, damage: { ...s.damage, perspective: 0.1 } }) },
  { name: 'any rotation (i·47°)', mod: (s, i) => ({ ...s, damage: { ...s.damage, rotationDeg: (i * 47) % 360 } }) },
  { name: 'contrast 0.45', mod: (s) => ({ ...s, damage: { ...s.damage, contrast: 0.45 } }) },
  { name: 'uneven light 45%', mod: (s, i) => ({ ...s, damage: { ...s.damage, shading: 0.45, shadingAngle: i } }) },
  { name: 'noise σ 15', mod: (s) => ({ ...s, damage: { ...s.damage, noiseSigma: 15 } }) },
  { name: 'scale 0.6 (page small in frame) @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, scale: 0.6, blurSigma: Math.min(s.damage.blurSigma, 0.6) } }) },
  { name: 'blur σ 1.6 px @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, blurSigma: 1.6 } }) },
];

describe.skipIf(!process.env.SCAN_PROBE)('limits probe', () => {
  for (const c of CONDITIONS) {
    it(c.name, () => {
      const results = Array.from({ length: PER }, (_, i) => runVariant(c.mod(variantSpec(i), i)));
      console.log(`PROBE ${c.name}\n${summarize(results)}`);
    }, 600_000);
  }
});
