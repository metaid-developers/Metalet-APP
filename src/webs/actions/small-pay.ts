import { createStorage } from "@/utils/AsyncStorageUtil";
import {
  AutoPayment24HLimit,
  AutoPaymentAmountKey,
  AutoPaymentHistoryKey,
  AutoPaymentListKey,
  EnabledAutoPaymentKey,
} from "./auto-payment";
import { smallPayTransactions } from "@/lib/crypto";
import { clearChunkData, getChunkData } from "./lib/query/storage-chunk";

export type SigningTransaction = {
  txComposer: string;
  message?: string;
};

export type PayTransactionsParams = {
  transactions: SigningTransaction[];
  hasMetaid?: boolean;
  feeb?: number;
};

export type PayParams = {
  transactions?: SigningTransaction[];
  hasMetaid?: boolean;
  feeb?: number;
  useChunk?: boolean;
  chunkKey?: string;
};

// Serialize SmallPay executions so concurrent postMessages cannot race the 24h quota or double-select UTXOs.
let smallPayQueue: Promise<unknown> = Promise.resolve();

function runSmallPayExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = smallPayQueue.then(fn, fn);
  smallPayQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function process(params: any, host: string) {
  return runSmallPayExclusive(async () => {
    if (!host) {
      return {
        status: "error",
        message: "Invalid requesting host",
      };
    }

    const storage = createStorage();
    const isEnabled = await storage.get(EnabledAutoPaymentKey, {
      defaultValue: true,
    });
    if (!isEnabled) {
      return {
        status: "error",
        message: "Auto payment is not enabled",
      };
    }

    const list: { logo?: string; host: string }[] = await storage.get(
      AutoPaymentListKey,
      { defaultValue: [] }
    );
    const normalizedHost = String(host || "").trim().toLowerCase();
    const autoPaymentList = Array.isArray(list) ? list : [];
    if (
      !autoPaymentList.some(
        (item) => String(item?.host || "").trim().toLowerCase() === normalizedHost
      )
    ) {
      return {
        status: "error",
        message: "Auto payment not approved for this host",
      };
    }

    const now = Date.now();
    let autoPaymentHistory: { cost: number; timestamp: number }[] =
      await storage.get(AutoPaymentHistoryKey, {
        defaultValue: [],
      });
    autoPaymentHistory = (Array.isArray(autoPaymentHistory) ? autoPaymentHistory : []).filter(
      (item) =>
        item &&
        typeof item.cost === "number" &&
        item.cost > 0 &&
        item.timestamp > now - 24 * 60 * 60 * 1000
    );

    const totalCost = autoPaymentHistory.reduce(
      (acc, item) => acc + item.cost,
      0
    );
    const remaining24HBudget = AutoPayment24HLimit - totalCost;
    if (remaining24HBudget <= 0) {
      return {
        status: "error",
        message: `Auto payment limit reached for the last 24 hours: ${totalCost} sats`,
      };
    }

    try {
      const configuredMaxRaw = await storage.get(AutoPaymentAmountKey, {
        defaultValue: 10000,
      });
      const configuredMax = Number(configuredMaxRaw);
      const safeSingleMax =
        Number.isFinite(configuredMax) && configuredMax > 0
          ? configuredMax
          : 10000;
      const effectiveMaxBudget = Math.min(safeSingleMax, remaining24HBudget);

      let _params: PayTransactionsParams;
      if (params?.useChunk && params?.chunkKey) {
        const chunkData = await getChunkData(params.chunkKey);
        if (!chunkData) {
          return {
            status: "error",
            message: "Chunk data not found",
          };
        }
        _params = JSON.parse(chunkData) as PayTransactionsParams;
      } else {
        _params = {
          transactions: params?.transactions || [],
          hasMetaid: params?.hasMetaid,
          feeb: params?.feeb,
        };
      }

      const toPayTransactions = _params.transactions;
      const { payedTransactions, cost } = await smallPayTransactions(
        toPayTransactions,
        _params.hasMetaid,
        _params.feeb,
        effectiveMaxBudget,
        { password: "" }
      );

      if (params?.useChunk && params?.chunkKey) {
        await clearChunkData();
      }
      await storage.set(AutoPaymentHistoryKey, [
        ...autoPaymentHistory,
        { cost: Number(cost) || 0, timestamp: Date.now() },
      ]);
      return { payedTransactions };
    } catch (error) {
      return {
        status: "error",
        message:
          error instanceof Error
            ? error.message
            : "Unknown error occurred during small payment",
      };
    }
  });
}
