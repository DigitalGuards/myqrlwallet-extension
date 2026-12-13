import { V3_CHAIN_ID } from "./releaseProfile";
import { areAddressesEquivalent } from "@/utilities/addressUtil";

/**
 * Swap escrow contracts the wallet recognises, keyed by chain id (hex).
 * The approval screen explains an escrow call in plain language only when
 * the request goes to an address listed here. Function names such as
 * `refund` or `withdraw` are generic, so any contract can imitate them; the
 * pinned address is what makes the explanation trustworthy.
 *
 * Source of the entry: `qrlHtlc` in `config/protocol-v2.json` of the public
 * DigitalGuards/QuantaSwap repository, the HTLCv3 escrow compiled with
 * Hyperion 0.4.0 for the 512-bit network (chain 3151910). The RC1 Testnet
 * (chain 32382) holds the same contract at the same address with identical
 * code (checked with qrl_getCode on 12 Dec 2026).
 * A redeploy or a mainnet deployment needs a new entry. An address that is
 * missing from this list gets the plain "unknown contract call" view. There
 * is no mainnet entry.
 */
export type KnownSwapEscrow = { address: string; name: string };

const KNOWN_SWAP_ESCROWS: ReadonlyMap<string, readonly KnownSwapEscrow[]> =
  new Map([
    [
      V3_CHAIN_ID,
      [
        {
          address:
            "QcAC6eAf38fce69AbEDbfF7788024e8dA08645f605a05A0097863eFd5b30bE4D3455672e9Fc34741A7A69A64a99Aa2ef426850e8f1A47037ecBB9789B0235552d",
          name: "QuantaSwap",
        },
      ],
    ],
  ]);

export const knownSwapEscrow = (
  chainId: unknown,
  address: unknown,
): KnownSwapEscrow | undefined => {
  if (typeof chainId !== "string") return undefined;
  return KNOWN_SWAP_ESCROWS.get(chainId.toLowerCase())?.find((entry) =>
    areAddressesEquivalent(entry.address, address),
  );
};
