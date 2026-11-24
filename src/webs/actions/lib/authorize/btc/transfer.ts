import Decimal from "decimal.js";
import { getBtcUtxos } from "@/queries/utxos";
import { getCurrentWallet } from "@/lib/wallet";
import { BtcWallet, Chain } from "@metalet/utxo-wallet-service";
import {
  broadcastBTCTx,
  fetchBtcTxHex,
  getBTCTRate,
} from "@/queries/transaction";
import { addMetaletSafeUtxo } from "@/wallet/wallet";
import {
  BTC_MIN_SPENDABLE_SATS,
  buildAndSignBtcSend,
} from "@/wallet/btcSendEngine";

interface TransferParameters {
  toAddress: string;
  satoshis: string | number;
  options?: { noBroadcast?: boolean; feeRate?: string | number };
}

export async function process(
  params: TransferParameters
): Promise<{ txId: string } | { txHex: string }> {
  const wallet = (await getCurrentWallet(Chain.BTC)) as BtcWallet;

  let feeRateRaw = params?.options?.feeRate;
  if (feeRateRaw === undefined || feeRateRaw === null || feeRateRaw === "") {
    const rateRes = await getBTCTRate();
    feeRateRaw =
      rateRes?.list?.find((item) => item.title === "Avg")?.feeRate ??
      rateRes?.list?.[1]?.feeRate;
  }

  const feeRate = Number(feeRateRaw);
  if (!Number.isFinite(feeRate) || feeRate < 1) {
    throw new Error("Invalid BTC feeRate");
  }

  const amountSatoshis = new Decimal(params.satoshis || 0).round().toNumber();
  if (amountSatoshis < BTC_MIN_SPENDABLE_SATS) {
    throw new Error(
      `Minimum BTC transfer amount is ${BTC_MIN_SPENDABLE_SATS} sats`
    );
  }

  const utxos = await getBtcUtxos(wallet.getAddress(), false);
  if (!utxos.length) {
    throw new Error(
      "Insufficient spendable BTC balance or waiting for confirmation"
    );
  }

  const built = await buildAndSignBtcSend({
    wallet,
    utxos,
    recipientAddress: params.toAddress,
    amountSatoshis,
    feeRate,
    fetchRawTx: fetchBtcTxHex,
  });

  if (params.options?.noBroadcast) {
    return { txHex: built.rawTx };
  }

  const txId = await broadcastBTCTx(built.rawTx);
  if (txId) {
    await addMetaletSafeUtxo(built.rawTx, txId);
  }
  return { txId };
}
