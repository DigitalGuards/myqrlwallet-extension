import { describe, expect, it } from "vitest";
import { getExplorerApiBase } from "./assetDiscoveryConfig";

describe("explorer API lookup", () => {
  it.each(["0x7e7e", "0X7E7E"])("resolves the known chain %s", (chainId) => {
    expect(getExplorerApiBase(chainId)).toBe("https://shorscan.com");
  });

  it.each([
    undefined,
    null,
    42,
    {},
    [],
    "",
    "0x539",
    "constructor",
    "__proto__",
  ])("skips discovery for an unknown or malformed chain: %j", (chainId) => {
    expect(getExplorerApiBase(chainId)).toBeUndefined();
  });
});
