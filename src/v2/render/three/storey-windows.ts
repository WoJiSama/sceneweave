/** Proportions are relative to the first row of upper windows. The facade
 * seed chooses the order of the two sparse rows and the two closer rows.
 * Never use total height or world position here — adding a floor or moving
 * the house must leave the existing bays in place. */
const rows = [
  { fewer: false, width: 1, height: 1 },
  { fewer: true, width: 1.14, height: 1.1 },
  { fewer: false, width: .76, height: 1.06 },
  { fewer: true, width: .9, height: .78 },
  { fewer: false, width: .84, height: .81 },
]

export function upperWindowRow(seed: number, edge: number, storey: number) {
  if (storey <= 2) return rows[0]
  const pattern = (seed + edge) & 3
  const index = 1 + (storey - 3) % 4
  const swap = pattern & (index % 2 ? 1 : 2)
  return rows[swap ? (index > 2 ? index - 2 : index + 2) : index]
}
