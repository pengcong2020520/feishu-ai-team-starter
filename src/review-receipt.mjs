import { z } from 'zod';

// Both review modes keep their existing wire format and persisted record keys.
// The model, Pi parser and SDK result checks use the same definition.
function receipt(list, key) {
  const text = z.string().trim().min(1);
  const contract = z.strictObject({
    passed: z.boolean(),
    summary: text.max(240),
    blockers: z.array(text.max(1000)).max(30),
    [list]: z.array(z.strictObject({ [key]: text, reason: text })).min(1).max(200),
  });
  const { $schema, ...schema } = z.toJSONSchema(contract, { target: 'draft-7' });
  function check(value, expected) {
    const result = contract.safeParse(value);
    if (!result.success) return null;
    const ids = result.data[list].map(row => row[key]);
    const unique = new Set(ids);
    if (unique.size !== ids.length) return null;
    if (expected && (expected.length !== ids.length || !expected.every(id => unique.has(id)))) return null;
    return result.data;
  }
  return { schema, check };
}

export const gateReceipt = receipt('evidence', 'artifact');
export const deliveryReceipt = receipt('artifacts', 'id');

// Zero-based half-open spans. Pi reads characters, SDK reads lines.
// Keep ranges for one reviewer attempt only. Overlaps cannot fill a gap.
export function readCoverage() {
  const ranges = new Map();
  return (file, offset, length, total) => {
    if (!file || ![offset, length, total].every(Number.isSafeInteger) ||
        offset < 0 || length <= 0 || offset + length > total) return false;
    const prior = ranges.get(file);
    const parts = prior?.total === total ? prior.parts : [];
    parts.push([offset, offset + length]);
    ranges.set(file, { parts, total });
    let end = 0;
    for (const [start, stop] of parts.sort((a, b) => a[0] - b[0])) {
      if (start > end) break;
      end = Math.max(end, stop);
    }
    return end === total;
  };
}
