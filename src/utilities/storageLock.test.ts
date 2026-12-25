import { afterEach, describe, expect, it } from "vitest";
import { removeWebLocks, stubWebLocks } from "./__mocks__/webLocks";
import { withKeystoresLock, withNftCollectionsLock } from "./storageLock";

describe("storage locks", () => {
  afterEach(removeWebLocks);

  it("runs one change at a time, in the order they were asked for", async () => {
    const events: string[] = [];
    const change = (name: string) => () => {
      events.push(`${name} starts`);
      return new Promise<string>((resolve) => {
        setTimeout(() => {
          events.push(`${name} ends`);
          resolve(name);
        }, 5);
      });
    };

    const results = await Promise.all([
      withKeystoresLock(change("first")),
      withKeystoresLock(change("second")),
    ]);

    expect(results).toEqual(["first", "second"]);
    expect(events).toEqual([
      "first starts",
      "first ends",
      "second starts",
      "second ends",
    ]);
  });

  it("goes on after a change that failed", async () => {
    await expect(
      withKeystoresLock(() => Promise.reject(new Error("Write failed"))),
    ).rejects.toThrow("Write failed");
    await expect(
      withKeystoresLock(() => Promise.resolve("next")),
    ).resolves.toBe("next");
  });

  it("asks the browser for one lock per list", async () => {
    const names: string[] = [];
    stubWebLocks((name, work) => {
      names.push(name);
      return work();
    });

    await withKeystoresLock(() => Promise.resolve());
    await withNftCollectionsLock(() => Promise.resolve());

    expect(names).toEqual([
      "myqrlwallet-keystores",
      "myqrlwallet-nft-collections",
    ]);
  });
});
