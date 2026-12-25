type LockRequest = (
  name: string,
  work: () => Promise<unknown>,
) => Promise<unknown>;

/** Give jsdom, which has no Web Locks, a stand-in for one test. */
export const stubWebLocks = (request: LockRequest): void => {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request },
  });
};

export const removeWebLocks = (): void => {
  Reflect.deleteProperty(navigator, "locks");
};
