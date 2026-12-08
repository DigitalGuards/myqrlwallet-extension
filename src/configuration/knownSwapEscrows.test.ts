import { describe, expect, it } from "vitest";
import { knownSwapEscrow } from "./knownSwapEscrows";

const QS =
  "QcAC6eAf38fce69AbEDbfF7788024e8dA08645f605a05A0097863eFd5b30bE4D3455672e9Fc34741A7A69A64a99Aa2ef426850e8f1A47037ecBB9789B0235552d";

describe("knownSwapEscrow", () => {
  it("finds the pinned contract on its chain", () => {
    expect(knownSwapEscrow("0x301826", QS)?.name).toBe("QuantaSwap");
  });

  it("matches the chain id case-insensitively", () => {
    expect(knownSwapEscrow("0X301826", QS)?.name).toBe("QuantaSwap");
  });

  it("matches the address case-insensitively", () => {
    expect(
      knownSwapEscrow("0x301826", `Q${QS.slice(1).toLowerCase()}`)?.name,
    ).toBe("QuantaSwap");
  });

  it("rejects another chain, another address and bad input", () => {
    expect(knownSwapEscrow("0x1", QS)).toBeUndefined();
    expect(knownSwapEscrow("0x301826", `Q${"12".repeat(64)}`)).toBeUndefined();
    expect(knownSwapEscrow(undefined, QS)).toBeUndefined();
    expect(knownSwapEscrow("0x301826", undefined)).toBeUndefined();
  });
});
