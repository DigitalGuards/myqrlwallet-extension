import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPLORER_TIMEOUT_MS } from "@/configuration/assetDiscoveryConfig";
import { fetchOnChainHistory, ON_CHAIN_PAGE_SIZE } from "./onChainHistory";

const ADDRESS = "Q6153d37Fa4DA7193E6219DCBd2bBe62Fa12905b1";
const CHAIN = "0x7e7e";

// One realistic row from the live zondscan aggregate endpoint.
const sampleRow = {
  ID: "6a4fb2f5158873a9b316331a",
  InOut: 0,
  TxType: "0x2",
  Address: "Qc1b1df9180b798534a67816da90f072e976bb4e4",
  From: `Q${"61".repeat(64)}`,
  To: `Q${"c1".repeat(64)}`,
  TxHash:
    "0xa0ac2873d4d76142bc4619473a9a639f1ce8e73ccd08ad2c0cbf175ce331bcc6880e3f8219e3973925460db9301c8a7c5a749ba112bf53d2cf147753d9a95aab",
  TimeStamp: "0x6a4fb2e4",
  Amount: "750.000000000000000000",
  PaidFees: "0.000052500000147000",
  BlockNumber: "143412",
  Status: "0x1",
};

// One realistic internal-transaction row (QuantaSwap HTLC claim payout)
// from the live aggregate endpoint after zondscan #162.
const sampleInternalRow = {
  Type: "CALL",
  CallType: "call",
  Hash: "0x421b1d9d4c41a6f1d699621dbd4980c78386a51910853f9f90d10ffcb710d8dacb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10aa",
  From: `Q${"94".repeat(64)}`,
  To: `Q${"79".repeat(64)}`,
  Input: "0x",
  Output: "0x",
  TraceAddress: [1],
  Value: 43.05396,
  Gas: "0x5fc7",
  GasUsed: "0x0",
  AddressFunctionIdentifier: "",
  AmountFunctionIdentifier: "0x0",
  BlockTimestamp: "0x6a5275c4",
};

const mockFetch = vi.fn();

const okResponse = (body: unknown) => ({
  ok: true,
  json: () => Promise.resolve(body),
});

describe("fetchOnChainHistory", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps explorer rows onto history entries", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [sampleRow],
        transactions_count: 82,
      }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

    expect(mockFetch).toHaveBeenCalledWith(
      `https://shorscan.com/api/address/aggregate/${ADDRESS}?page=1&limit=${ON_CHAIN_PAGE_SIZE}`,
      expect.anything(),
    );
    const init: unknown = mockFetch.mock.calls[0][1];
    expect(init).toHaveProperty("signal", expect.any(AbortSignal));
    expect(page.totalCount).toBe(82);
    expect(page.entries).toHaveLength(1);
    const entry = page.entries[0];
    expect(entry.transactionHash).toBe(sampleRow.TxHash);
    expect(entry.id).toBe(sampleRow.TxHash);
    expect(entry.from).toBe(sampleRow.From);
    expect(entry.to).toBe(sampleRow.To);
    expect(entry.amount).toBe(sampleRow.Amount);
    expect(entry.timestamp).toBe(parseInt("0x6a4fb2e4", 16) * 1000);
    expect(entry.paidFeesQrl).toBe(sampleRow.PaidFees);
    expect(entry.blockNumber).toBe("143412");
    expect(entry.status).toBe(true);
    expect(entry.receiptStatusVerified).toBe(true);
    expect(entry.isQrc20Token).toBe(false);
    expect(entry.tokenContractAddress).toBe("");
    expect(entry.tokenSymbol).toBe("Quanta");
    expect(entry.gasUsed).toBe("");
    expect(entry.effectiveGasPrice).toBe("");
    expect(entry.chainId).toBe(CHAIN);
  });

  it.each([
    [undefined, "unknown", false],
    ["0x0", "failed", true],
    ["0x1", "confirmed", true],
  ])(
    "only trusts explicit receipt status %s and preserves exact amounts",
    async (Status, pendingStatus, verified) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: [
            {
              ...sampleRow,
              Status,
              Amount: "9007199254740993.123456789012345678",
              PaidFees: undefined,
            },
          ],
          transactions_count: 1,
        }),
      );
      const { entries } = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
      expect(entries[0].amount).toBe("9007199254740993.123456789012345678");
      expect(entries[0].pendingStatus).toBe(pendingStatus);
      expect(entries[0].receiptStatusVerified).toBe(verified);
      expect(entries[0].paidFeesQrl).toBeUndefined();
    },
  );

  it("maps internal transactions onto distinct incoming entries", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [sampleRow],
        transactions_count: 82,
        internal_transactions_by_address: [sampleInternalRow],
        internal_transactions_count: 1,
      }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

    expect(page.entries).toHaveLength(2);
    const internal = page.entries[1];
    expect(internal.isInternal).toBe(true);
    expect(internal.transactionHash).toBe(sampleInternalRow.Hash);
    // Unique id so it survives dedup against the outer tx with the same hash.
    expect(internal.id).toBe(`${sampleInternalRow.Hash}-internal-1`);
    expect(internal.from).toBe(sampleInternalRow.From);
    expect(internal.to).toBe(sampleInternalRow.To);
    expect(internal.amount).toBe(43.05396);
    expect(internal.timestamp).toBe(parseInt("0x6a5275c4", 16) * 1000);
    expect(internal.paidFeesQrl).toBe("0");
    expect(internal.tokenSymbol).toBe("Quanta");
    expect(internal.status).toBe(true);
  });

  it("drives pagination with the larger of the two counts", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [sampleRow],
        transactions_count: 3,
        internal_transactions_by_address: [sampleInternalRow],
        internal_transactions_count: 40,
      }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page.totalCount).toBe(40);
  });

  it("tolerates a null internal transaction list (Go nil slice)", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [sampleRow],
        transactions_count: 1,
        internal_transactions_by_address: null,
        internal_transactions_count: 0,
      }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0].isInternal).toBeUndefined();
  });

  it("skips rows without a transaction hash", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [sampleRow, { ...sampleRow, TxHash: "" }],
        transactions_count: 2,
      }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page.entries).toHaveLength(1);
  });

  it("tolerates a null transaction list (Go nil slice)", async () => {
    mockFetch.mockResolvedValue(
      okResponse({ transactions_by_address: null, transactions_count: 0 }),
    );

    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page).toEqual({ entries: [], totalCount: 0, failed: false });
  });

  it.each([null, undefined, false, 42, "invalid", []])(
    "flags a malformed response envelope as failed: %j",
    async (body) => {
      mockFetch.mockResolvedValue(okResponse(body));

      expect(await fetchOnChainHistory(ADDRESS, CHAIN, 1)).toEqual({
        entries: [],
        totalCount: 0,
        failed: true,
      });
    },
  );

  it.each([undefined, null, {}, "invalid"])(
    "keeps the empty-list fallback for unavailable lists: %j",
    async (rows) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: rows,
          internal_transactions_by_address: rows,
        }),
      );

      expect(await fetchOnChainHistory(ADDRESS, CHAIN, 1)).toEqual({
        entries: [],
        totalCount: 0,
        failed: false,
      });
    },
  );

  it.each([
    null,
    42,
    "invalid",
    [],
    {},
    { ...sampleRow, TxHash: 42 },
    { ...sampleRow, From: {} },
    { ...sampleRow, To: false },
    { ...sampleRow, TimeStamp: 42 },
    { ...sampleRow, Amount: 750 },
    { ...sampleRow, PaidFees: 0.01 },
    { ...sampleRow, PaidFees: null },
    { ...sampleRow, BlockNumber: 143412 },
    { ...sampleRow, Status: true },
  ])(
    "skips malformed transactions and preserves valid entries: %j",
    async (row) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: [
            sampleRow,
            row,
            { ...sampleRow, TxHash: `0x${"5e".repeat(64)}` },
          ],
          transactions_count: 8,
          internal_transactions_by_address: [sampleInternalRow],
          internal_transactions_count: 4,
        }),
      );

      const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

      expect(page.failed).toBe(false);
      expect(page.totalCount).toBe(8);
      expect(page.entries.map((entry) => entry.id)).toEqual([
        sampleRow.TxHash,
        `0x${"5e".repeat(64)}`,
        `${sampleInternalRow.Hash}-internal-1`,
      ]);
    },
  );

  it.each([
    null,
    42,
    "invalid",
    [],
    {},
    { ...sampleInternalRow, Hash: 42 },
    { ...sampleInternalRow, Hash: "" },
    { ...sampleInternalRow, From: {} },
    { ...sampleInternalRow, To: false },
    { ...sampleInternalRow, BlockTimestamp: 42 },
    { ...sampleInternalRow, Value: "43.05396" },
    { ...sampleInternalRow, TraceAddress: {} },
    { ...sampleInternalRow, TraceAddress: "1" },
    { ...sampleInternalRow, TraceAddress: [0, "1"] },
    { ...sampleInternalRow, TraceAddress: [null] },
    { ...sampleInternalRow, TraceAddress: [{}] },
    { ...sampleInternalRow, TraceAddress: [-1] },
    { ...sampleInternalRow, TraceAddress: [1.5] },
    { ...sampleInternalRow, TraceAddress: [Number.POSITIVE_INFINITY] },
    { ...sampleInternalRow, TraceAddress: [Number.MAX_SAFE_INTEGER + 1] },
  ])(
    "skips malformed internal transactions and keeps valid entries: %j",
    async (row) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: [sampleRow],
          internal_transactions_by_address: [
            sampleInternalRow,
            row,
            { ...sampleInternalRow, TraceAddress: [0, 2] },
          ],
        }),
      );

      const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

      expect(page.failed).toBe(false);
      expect(page.totalCount).toBe(2);
      expect(page.entries.map((entry) => entry.id)).toEqual([
        sampleRow.TxHash,
        `${sampleInternalRow.Hash}-internal-1`,
        `${sampleInternalRow.Hash}-internal-0.2`,
      ]);
    },
  );

  it.each([undefined, null])(
    "keeps defaults for missing optional transaction fields: %s",
    async (missing) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: [
            {
              TxHash: sampleRow.TxHash,
              From: missing,
              To: missing,
              TimeStamp: missing,
              Amount: missing,
              BlockNumber: missing,
              Status: missing,
            },
          ],
          internal_transactions_by_address: [
            {
              Hash: sampleInternalRow.Hash.slice(2),
              From: missing,
              To: missing,
              BlockTimestamp: missing,
              Value: missing,
              TraceAddress: missing,
            },
          ],
        }),
      );

      const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

      expect(page.entries).toHaveLength(2);
      expect(page.entries[0]).toMatchObject({
        id: sampleRow.TxHash,
        from: "",
        to: "",
        timestamp: 0,
        amount: "0",
        blockNumber: "",
        status: false,
        pendingStatus: "unknown",
        receiptStatusVerified: false,
      });
      expect(page.entries[0].paidFeesQrl).toBeUndefined();
      expect(page.entries[1]).toMatchObject({
        id: `${sampleInternalRow.Hash}-internal-`,
        transactionHash: sampleInternalRow.Hash,
        from: "",
        to: "",
        timestamp: 0,
        amount: 0,
        paidFeesQrl: "0",
        isInternal: true,
      });
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "keeps the zero-value fallback for non-finite internal amounts: %s",
    async (Value) => {
      mockFetch.mockResolvedValue(
        okResponse({
          internal_transactions_by_address: [{ ...sampleInternalRow, Value }],
        }),
      );

      const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

      expect(page.failed).toBe(false);
      expect(page.entries).toHaveLength(1);
      expect(page.entries[0].amount).toBe(0);
    },
  );

  it.each([
    undefined,
    null,
    {},
    "82",
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    "uses the retained row counts for invalid pagination counts: %j",
    async (count) => {
      mockFetch.mockResolvedValue(
        okResponse({
          transactions_by_address: [sampleRow],
          transactions_count: count,
          internal_transactions_by_address: [
            sampleInternalRow,
            { ...sampleInternalRow, TraceAddress: [0, 2] },
          ],
          internal_transactions_count: count,
        }),
      );

      const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);

      expect(page.totalCount).toBe(2);
      expect(page.entries).toHaveLength(3);
    },
  );

  it("flags a JSON parsing failure as failed", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.reject(new SyntaxError("Invalid JSON")),
    });

    expect(await fetchOnChainHistory(ADDRESS, CHAIN, 1)).toEqual({
      entries: [],
      totalCount: 0,
      failed: true,
    });
  });

  it("returns an empty page for chains without an explorer", async () => {
    const page = await fetchOnChainHistory(ADDRESS, "0x1", 1);
    // No explorer configured is not an explorer failure.
    expect(page).toEqual({ entries: [], totalCount: 0, failed: false });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("flags an explorer HTTP error and a network failure as failed", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403 });
    expect(await fetchOnChainHistory(ADDRESS, CHAIN, 1)).toEqual({
      entries: [],
      totalCount: 0,
      failed: true,
    });

    mockFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await fetchOnChainHistory(ADDRESS, CHAIN, 1)).toEqual({
      entries: [],
      totalCount: 0,
      failed: true,
    });
  });

  it("gives up on an explorer that does not answer in time", async () => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(AbortSignal.abort());
    mockFetch.mockImplementation((_url: string, init: RequestInit) =>
      init.signal?.aborted
        ? Promise.reject(new DOMException("aborted", "TimeoutError"))
        : new Promise(() => {}),
    );
    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page).toEqual({ entries: [], totalCount: 0, failed: true });
    expect(timeout).toHaveBeenCalledWith(EXPLORER_TIMEOUT_MS);
    timeout.mockRestore();
  });

  it("reads at most one page from each list", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: Array.from({ length: 3000 }, (_unused, i) => ({
          ...sampleRow,
          TxHash: `0x${i.toString(16).padStart(128, "0")}`,
        })),
        transactions_count: 3000,
        internal_transactions_by_address: Array.from(
          { length: 3000 },
          (_unused, i) => ({
            ...sampleInternalRow,
            TraceAddress: [i],
          }),
        ),
        internal_transactions_count: 3000,
      }),
    );
    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page.entries).toHaveLength(2 * ON_CHAIN_PAGE_SIZE);
  });

  it("drops rows whose hash is not 32 bytes of hex", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [
          sampleRow,
          { ...sampleRow, TxHash: "x".repeat(3000) },
          { ...sampleRow, TxHash: "0x12" },
        ],
        transactions_count: 3,
      }),
    );
    const page = await fetchOnChainHistory(ADDRESS, CHAIN, 1);
    expect(page.entries.map((entry) => entry.transactionHash)).toEqual([
      sampleRow.TxHash,
    ]);
  });

  it("shows a party only when it is a QRL address", async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        transactions_by_address: [
          {
            ...sampleRow,
            From: `${"X".repeat(3000)}\u202E`,
            To: "Q\u0000evil",
          },
        ],
        transactions_count: 1,
      }),
    );
    const [entry] = (await fetchOnChainHistory(ADDRESS, CHAIN, 1)).entries;
    expect(entry.from).toBe("");
    expect(entry.to).toBe("");
  });
});
