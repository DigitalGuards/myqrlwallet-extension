/**
 * Some stored values are read whole, changed and written back by writers
 * that run on their own: gallery loads, a password change in one window, a
 * new account that the service worker encrypts. A storage lock runs those
 * changes one at a time: through a promise chain inside one page or worker,
 * and through a Web Lock across all of them where the browser has them.
 * Each writer re-reads inside the lock, so no write starts from a stale
 * copy.
 *
 * A lock is not re-entrant. Work inside it must not ask for the same lock
 * again, and must not wait for a message handler that does.
 */
const createStorageLock = (name: string) => {
  let writes: Promise<void> = Promise.resolve();
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const previous = writes;
    let release: () => void = () => undefined;
    writes = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await ("locks" in navigator
        ? navigator.locks.request(name, work)
        : work());
    } finally {
      release();
    }
  };
};

/** The NFT collections blob. */
export const withNftCollectionsLock = createStorageLock(
  "myqrlwallet-nft-collections",
);

/**
 * The keystore list and the password it is encrypted under. A password
 * change holds this lock until the service worker has the new password (or
 * is locked), so whoever takes it next sees a list and a password that
 * belong together.
 */
export const withKeystoresLock = createStorageLock("myqrlwallet-keystores");
