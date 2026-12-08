import { describe, expect, it } from "vitest";
import { keccak_256, keccak_512 } from "@noble/hashes/sha3";
import { utf8ToBytes } from "@noble/hashes/utils";
import {
  ERC_1155_INTERFACE_ID,
  ERC_721_ENUMERABLE_INTERFACE_ID,
  ERC_721_INTERFACE_ID,
} from "./nftToken";

// An ERC-165 interface id is the XOR of the selectors of the interface's
// functions. On QRL 2.0 a selector is the first four bytes of the Keccak-512
// hash of the signature.
const interfaceId = (
  hash: (input: Uint8Array) => Uint8Array,
  signatures: readonly string[],
): string => {
  const id = new Uint8Array(4);
  for (const signature of signatures) {
    const selector = hash(utf8ToBytes(signature)).slice(0, 4);
    for (let index = 0; index < 4; index += 1) id[index] ^= selector[index];
  }
  return `0x${Array.from(id, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

const ERC_721 = [
  "balanceOf(address)",
  "ownerOf(uint256)",
  "safeTransferFrom(address,address,uint256,bytes)",
  "safeTransferFrom(address,address,uint256)",
  "transferFrom(address,address,uint256)",
  "approve(address,uint256)",
  "setApprovalForAll(address,bool)",
  "getApproved(uint256)",
  "isApprovedForAll(address,address)",
] as const;
const ERC_721_ENUMERABLE = [
  "totalSupply()",
  "tokenOfOwnerByIndex(address,uint256)",
  "tokenByIndex(uint256)",
] as const;
const ERC_1155 = [
  "safeTransferFrom(address,address,uint256,uint256,bytes)",
  "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  "balanceOf(address,uint256)",
  "balanceOfBatch(address[],uint256[])",
  "setApprovalForAll(address,bool)",
  "isApprovedForAll(address,address)",
] as const;

describe("NFT interface ids", () => {
  it("reproduces the Ethereum ids with Keccak-256, so the lists are complete", () => {
    expect(interfaceId(keccak_256, ERC_721)).toBe("0x80ac58cd");
    expect(interfaceId(keccak_256, ERC_721_ENUMERABLE)).toBe("0x780e9d63");
    expect(interfaceId(keccak_256, ERC_1155)).toBe("0xd9b67a26");
  });

  it("uses the Keccak-512 ids a QRL 2.0 contract answers to", () => {
    expect(ERC_721_INTERFACE_ID).toBe(interfaceId(keccak_512, ERC_721));
    expect(ERC_721_ENUMERABLE_INTERFACE_ID).toBe(
      interfaceId(keccak_512, ERC_721_ENUMERABLE),
    );
    expect(ERC_1155_INTERFACE_ID).toBe(interfaceId(keccak_512, ERC_1155));
  });
});
