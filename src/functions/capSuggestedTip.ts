/**
 * Upper limit on the tip the wallet takes from the node's suggestion.
 *
 * The node suggests what recent transactions paid, so on a quiet chain one
 * sender with a large fixed tip sets the suggestion for everybody, and a
 * hostile or broken node can suggest anything. The tip is paid in full, so the
 * preset tiers follow the suggestion only up to this limit. The numbers are the
 * web wallet's (`feePolicy.ts` in the frontend repository).
 *
 * Amounts are in planck. 1 Gplanck is 1e9 planck.
 */
const GPLANCK = 1_000_000_000n;

/** A preset tier never tips more than this many times the base fee. */
export const MAX_TIP_OVER_BASE_FEE = 20n;

/** The tip limit never drops below this, for a chain with a base fee near zero. */
export const MIN_TIP_ALLOWANCE = 50n * GPLANCK;

/** No preset tier tips more than this, whatever the base fee. */
export const ABSOLUTE_MAX_PRIORITY_FEE_PER_GAS = 1_000n * GPLANCK;

/** The highest preset tier ("aggressive") pays this many times the suggestion. */
export const MAX_TIP_LEVEL_MULTIPLIER = 2n;

/**
 * Lower a suggestion that the highest tier could not pay within the limit. It
 * is capped before the tier multiplier, so the tiers keep different prices. It
 * only ever lowers. Fees typed in the advanced tier never pass through here.
 */
export function capSuggestedTip(
  suggestedTip: bigint,
  baseFeePerGas: bigint,
): bigint {
  const relative = baseFeePerGas * MAX_TIP_OVER_BASE_FEE;
  const allowance = relative > MIN_TIP_ALLOWANCE ? relative : MIN_TIP_ALLOWANCE;
  const highest =
    allowance < ABSOLUTE_MAX_PRIORITY_FEE_PER_GAS
      ? allowance
      : ABSOLUTE_MAX_PRIORITY_FEE_PER_GAS;
  const cap = highest / MAX_TIP_LEVEL_MULTIPLIER;
  return suggestedTip > cap ? cap : suggestedTip;
}
