import Decimal from "decimal.js";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "@bitcoinerlab/secp256k1";
import {
  BtcHotWallet,
  BtcWallet,
  Psbt,
  ScriptType,
  Transaction,
  initEccLib,
} from "@metalet/utxo-wallet-sdk";
import { UTXO } from "@/queries/utxos";

// Ensure ECC backend is initialized for both top-level bitcoinjs-lib and SDK Psbt (required for Taproot P2TR).
let eccReady = false;
export function ensureBtcEccInitialized(): void {
  if (eccReady) return;
  try {
    initEccLib();
  } catch {
    // ignore if already initialized
  }
  try {
    bitcoin.initEccLib(ecc);
  } catch {
    // ignore if already initialized
  }
  eccReady = true;
}

/**
 * Minimum spendable UTXO, minimum BTC send output, and minimum BTC change output (in satoshis).
 * Aligned with metalet-service `btcMinSpendableSatoshi = 1000`:
 * - UTXOs < 1000 sats are inscription/MRC20/PIN carriers and must never be spent as BTC gas.
 * - Any BTC output or change output < 1000 sats would be frozen by that rule, so change < 1000 sats
 *   must never be created.
 */
export const BTC_MIN_SPENDABLE_SATS = 1000;

export class BtcInsufficientFundsError extends Error {
  readonly code = "BTC_INSUFFICIENT_FUNDS";
  readonly requestedSatoshis: number;
  readonly maxSatoshis: number;
  readonly estimatedFee: number;
  readonly spendableSatoshis: number;

  constructor(params: {
    message?: string;
    requestedSatoshis: number;
    maxSatoshis: number;
    estimatedFee: number;
    spendableSatoshis: number;
  }) {
    super(params.message || "Insufficient funds");
    this.name = "BtcInsufficientFundsError";
    this.requestedSatoshis = params.requestedSatoshis;
    this.maxSatoshis = params.maxSatoshis;
    this.estimatedFee = params.estimatedFee;
    this.spendableSatoshis = params.spendableSatoshis;
  }
}

export function isValidBtcAddress(
  address: string,
  network: bitcoin.Network
): boolean {
  if (!address || typeof address !== "string") return false;
  const trimmed = address.trim();
  if (!trimmed) return false;
  ensureBtcEccInitialized();
  try {
    bitcoin.address.toOutputScript(trimmed, network);
    return true;
  } catch {
    return false;
  }
}

function varintBytes(n: number): number {
  if (n < 0xfd) return 1;
  if (n <= 0xffff) return 3;
  if (n <= 0xffffffff) return 5;
  return 9;
}

function isSegwitScriptType(scriptType: ScriptType | string): boolean {
  return (
    scriptType === ScriptType.P2WPKH ||
    scriptType === ScriptType.P2SH_P2WPKH ||
    scriptType === ScriptType.P2TR ||
    scriptType === "P2WPKH" ||
    scriptType === "P2SH-P2WPKH" ||
    scriptType === "P2TR"
  );
}

/**
 * Worst-case BIP-141 Weight Units per input (using 72-byte high-R DER ECDSA sig where applicable).
 */
export function getInputWeightUnits(scriptType: ScriptType | string): number {
  switch (scriptType) {
    case ScriptType.P2PKH:
    case "P2PKH":
      // (36 outpoint + 1 len + 107 scriptSig + 4 sequence) * 4 = 148 * 4 = 592 WU
      return 592;
    case ScriptType.P2SH_P2WPKH:
    case "P2SH-P2WPKH":
      // (36 + 1 + 23 redeemScript + 4) * 4 + (1 count + 73 sig + 34 pubkey) = 256 + 108 = 364 WU (91 vB)
      return 364;
    case ScriptType.P2WPKH:
    case "P2WPKH":
      // (36 + 1 + 0 + 4) * 4 + 108 = 164 + 108 = 272 WU (68 vB)
      return 272;
    case ScriptType.P2TR:
    case "P2TR":
      // (36 + 1 + 0 + 4) * 4 + (1 count + 1 len + 64 schnorr) = 164 + 66 = 230 WU (57.5 vB)
      return 230;
    default:
      return 592;
  }
}

export function getInputVBytes(scriptType: ScriptType | string): number {
  return getInputWeightUnits(scriptType) / 4;
}

/**
 * Output byte size (`8 value + varint(scriptLen) + scriptLen`).
 * Falls back to 43 bytes (Taproot/P2WSH upper bound) when address is not yet entered or invalid.
 */
export function getOutputBytesForAddress(
  address: string | undefined,
  network: bitcoin.Network
): number {
  if (address && typeof address === "string" && address.trim()) {
    ensureBtcEccInitialized();
    try {
      const script = bitcoin.address.toOutputScript(address.trim(), network);
      return 8 + varintBytes(script.length) + script.length;
    } catch {
      // fall through to conservative upper bound
    }
  }
  // 8 + 1 + 34 (Taproot / P2WSH) = 43 bytes
  return 43;
}

/**
 * Exact upper-bound BIP-141 virtualSize (`ceil(weight / 4)`).
 */
export function estimateBtcTxVSize(
  inputCount: number,
  scriptType: ScriptType | string,
  outputByteLengths: number[]
): number {
  if (inputCount <= 0) return 0;
  const segwit = isSegwitScriptType(scriptType);
  const baseHeaderBytes =
    4 + varintBytes(inputCount) + varintBytes(outputByteLengths.length) + 4;
  const outputsBytes = outputByteLengths.reduce((acc, b) => acc + b, 0);
  const headerAndOutputsWU =
    (baseHeaderBytes + outputsBytes) * 4 + (segwit ? 2 : 0);
  const inputsWU = inputCount * getInputWeightUnits(scriptType);
  return Math.ceil((headerAndOutputsWU + inputsWU) / 4);
}

export function calculateRequiredFeeSats(
  vsize: number,
  feeRate: number
): number {
  if (vsize <= 0 || feeRate <= 0) return 0;
  return new Decimal(vsize).mul(feeRate).ceil().toNumber();
}

export function filterSpendableBtcUtxos(utxos: UTXO[]): UTXO[] {
  if (!Array.isArray(utxos)) return [];
  return utxos.filter(
    (u) =>
      u &&
      typeof u.satoshis === "number" &&
      Number.isFinite(u.satoshis) &&
      u.satoshis >= BTC_MIN_SPENDABLE_SATS &&
      (!u.inscriptions || u.inscriptions.length === 0)
  );
}

export interface MaxBtcSendPlan {
  maxSatoshis: number;
  estimatedFee: number;
  spendableSatoshis: number;
  selectedUtxos: UTXO[];
}

/**
 * Computes the exact maximum net BTC (in satoshis) sendable in a 1-output sweep transaction,
 * automatically excluding UTXOs whose marginal input fee exceeds their value.
 */
export function calculateMaxBtcSend(params: {
  utxos: UTXO[];
  feeRate: number;
  scriptType: ScriptType | string;
  network: bitcoin.Network;
  recipientAddress?: string;
}): MaxBtcSendPlan {
  const { utxos, feeRate, scriptType, network, recipientAddress } = params;
  const spendable = filterSpendableBtcUtxos(utxos);
  const spendableSatoshis = spendable.reduce((sum, u) => sum + u.satoshis, 0);

  if (spendable.length === 0 || !(feeRate > 0)) {
    return {
      maxSatoshis: 0,
      estimatedFee: 0,
      spendableSatoshis,
      selectedUtxos: [],
    };
  }

  const outBytes = getOutputBytesForAddress(recipientAddress, network);
  const marginalInputFee = new Decimal(getInputVBytes(scriptType))
    .mul(feeRate)
    .ceil()
    .toNumber();

  // Include all spendable UTXOs that contribute positive net value after their own input fee.
  let selected = spendable.filter((u) => u.satoshis > marginalInputFee);
  if (selected.length === 0) {
    // Fallback to the single largest UTXO to report accurate fee even when feeRate is extreme.
    const largest = [...spendable].sort((a, b) => b.satoshis - a.satoshis)[0];
    selected = [largest];
  }

  const totalSelected = selected.reduce((sum, u) => sum + u.satoshis, 0);
  const sweepVSize = estimateBtcTxVSize(selected.length, scriptType, [outBytes]);
  const sweepFee = calculateRequiredFeeSats(sweepVSize, feeRate);
  const netMax = totalSelected - sweepFee;

  if (netMax < BTC_MIN_SPENDABLE_SATS) {
    return {
      maxSatoshis: 0,
      estimatedFee: sweepFee,
      spendableSatoshis,
      selectedUtxos: [],
    };
  }

  return {
    maxSatoshis: netMax,
    estimatedFee: sweepFee,
    spendableSatoshis,
    selectedUtxos: selected,
  };
}

export interface BtcCoinSelectionPlan {
  selectedUtxos: UTXO[];
  totalInputSatoshis: number;
  amountSatoshis: number;
  hasChange: boolean;
  changeSatoshis: number;
  feeSatoshis: number;
}

/**
 * Selects optimal UTXOs and determines 1-output vs 2-output structure:
 * - Never creates a change output < 1000 sats (prevents frozen dust UTXOs).
 * - Never charges 2-output fee when sweeping or when 1-output satisfies the target cleanly.
 * - Prefers single confirmed UTXO when sufficient; otherwise accumulates confirmed-first, largest-first.
 */
export function selectBtcUtxosForAmount(params: {
  utxos: UTXO[];
  amountSatoshis: number;
  feeRate: number;
  scriptType: ScriptType | string;
  network: bitcoin.Network;
  recipientAddress: string;
  changeAddress: string;
}): BtcCoinSelectionPlan {
  const {
    utxos,
    amountSatoshis,
    feeRate,
    scriptType,
    network,
    recipientAddress,
    changeAddress,
  } = params;

  if (!Number.isInteger(amountSatoshis) || amountSatoshis < BTC_MIN_SPENDABLE_SATS) {
    throw new Error(
      `Minimum send amount is ${BTC_MIN_SPENDABLE_SATS} sats (0.00001 BTC)`
    );
  }
  if (!(feeRate > 0) || !Number.isFinite(feeRate)) {
    throw new Error("Invalid fee rate");
  }

  const spendable = filterSpendableBtcUtxos(utxos);
  const recipientOutBytes = getOutputBytesForAddress(recipientAddress, network);
  const changeOutBytes = getOutputBytesForAddress(changeAddress, network);

  const fee1Out = (nIn: number) =>
    calculateRequiredFeeSats(
      estimateBtcTxVSize(nIn, scriptType, [recipientOutBytes]),
      feeRate
    );
  const fee2Out = (nIn: number) =>
    calculateRequiredFeeSats(
      estimateBtcTxVSize(nIn, scriptType, [recipientOutBytes, changeOutBytes]),
      feeRate
    );

  // 1. Check if a single confirmed UTXO can fund the payment cleanly without fragmenting larger UTXOs.
  const confirmedAsc = spendable
    .filter((u) => u.confirmed)
    .sort((a, b) => a.satoshis - b.satoshis);

  const f1Single = fee1Out(1);
  const f2Single = fee2Out(1);

  // 1a. Exact or cheaper-than-change single confirmed UTXO (changeless 1-output, zero frozen change).
  const changelessMatch = confirmedAsc.find(
    (u) =>
      u.satoshis >= amountSatoshis + f1Single &&
      u.satoshis - amountSatoshis <= f2Single
  );
  if (changelessMatch) {
    return {
      selectedUtxos: [changelessMatch],
      totalInputSatoshis: changelessMatch.satoshis,
      amountSatoshis,
      hasChange: false,
      changeSatoshis: 0,
      feeSatoshis: changelessMatch.satoshis - amountSatoshis,
    };
  }

  // 1b. Smallest single confirmed UTXO leaving >= 1000 sats spendable change.
  const singleWithChange = confirmedAsc.find(
    (u) => u.satoshis >= amountSatoshis + f2Single + BTC_MIN_SPENDABLE_SATS
  );
  if (singleWithChange) {
    const changeSatoshis =
      singleWithChange.satoshis - amountSatoshis - f2Single;
    return {
      selectedUtxos: [singleWithChange],
      totalInputSatoshis: singleWithChange.satoshis,
      amountSatoshis,
      hasChange: true,
      changeSatoshis,
      feeSatoshis: f2Single,
    };
  }

  // 2. Multi-input accumulation: preserve tier order from getBtcUtxos (confirmed -> safe -> unconfirmed, largest-first),
  //    filtering to positive-effective-value UTXOs so tiny UTXOs at high fee rates don't shrink max sendable.
  const marginalInputFee = new Decimal(getInputVBytes(scriptType))
    .mul(feeRate)
    .ceil()
    .toNumber();
  const changeExtraFee = new Decimal(changeOutBytes).mul(feeRate).ceil().toNumber();

  const candidates = spendable.filter((u) => u.satoshis > marginalInputFee);
  const pool =
    candidates.length > 0
      ? candidates
      : spendable.slice(0, 1);

  const selected: UTXO[] = [];
  let totalIn = 0;

  for (let i = 0; i < pool.length; i++) {
    const u = pool[i];
    selected.push(u);
    totalIn += u.satoshis;

    const f1 = fee1Out(selected.length);
    const f2 = fee2Out(selected.length);

    if (totalIn >= amountSatoshis + f2 + BTC_MIN_SPENDABLE_SATS) {
      return {
        selectedUtxos: selected,
        totalInputSatoshis: totalIn,
        amountSatoshis,
        hasChange: true,
        changeSatoshis: totalIn - amountSatoshis - f2,
        feeSatoshis: f2,
      };
    }

    if (totalIn >= amountSatoshis + f1) {
      const excessOverMinFee = totalIn - amountSatoshis - f1;
      const hasMoreCandidates = i + 1 < pool.length;
      const worthAddingInputForChange =
        hasMoreCandidates &&
        excessOverMinFee > marginalInputFee + changeExtraFee &&
        totalIn + pool[i + 1].satoshis >=
          amountSatoshis + fee2Out(selected.length + 1) + BTC_MIN_SPENDABLE_SATS;

      if (!worthAddingInputForChange) {
        return {
          selectedUtxos: selected,
          totalInputSatoshis: totalIn,
          amountSatoshis,
          hasChange: false,
          changeSatoshis: 0,
          feeSatoshis: totalIn - amountSatoshis,
        };
      }
    }
  }

  const maxPlan = calculateMaxBtcSend({
    utxos: spendable,
    feeRate,
    scriptType,
    network,
    recipientAddress,
  });

  throw new BtcInsufficientFundsError({
    message:
      maxPlan.maxSatoshis >= BTC_MIN_SPENDABLE_SATS
        ? `Insufficient balance after miner fee (max sendable: ${maxPlan.maxSatoshis} sats)`
        : "Insufficient funds",
    requestedSatoshis: amountSatoshis,
    maxSatoshis: maxPlan.maxSatoshis,
    estimatedFee: maxPlan.estimatedFee,
    spendableSatoshis: maxPlan.spendableSatoshis,
  });
}

function buildPsbtInputData(
  utxo: UTXO,
  wallet: BtcWallet | BtcHotWallet
): Parameters<Psbt["addInput"]>[0] {
  const scriptType = wallet.getScriptType();
  const payment = wallet.getPayment();
  const pubKey = wallet.getPublicKey();

  const input: any = {
    hash: utxo.txId,
    index: utxo.outputIndex,
  };

  if (
    scriptType === ScriptType.P2WPKH ||
    scriptType === ScriptType.P2SH_P2WPKH
  ) {
    input.witnessUtxo = {
      script: payment.output!,
      value: utxo.satoshis,
    };
  }

  if (scriptType === ScriptType.P2SH_P2WPKH && payment.redeem?.output) {
    input.redeemScript = payment.redeem.output;
  }

  if (scriptType === ScriptType.P2TR) {
    input.tapInternalKey =
      pubKey.length === 33 ? pubKey.subarray(1) : pubKey;
    input.witnessUtxo = {
      script: payment.output!,
      value: utxo.satoshis,
    };
  }

  if (scriptType === ScriptType.P2PKH) {
    if (!utxo.rawTx) {
      throw new Error(
        `Legacy P2PKH input ${utxo.txId}:${utxo.outputIndex} is missing rawTx`
      );
    }
    input.nonWitnessUtxo = Transaction.fromHex(utxo.rawTx).toBuffer();
  }

  return input;
}

export interface BuiltBtcSendResult {
  txId: string;
  rawTx: string;
  psbtHex: string;
  fee: number;
  totalSpent: number;
  changeSatoshis: number;
  selectedUtxos: UTXO[];
  txInputs: { address: string; value: number }[];
  txOutputs: { address: string; value: number }[];
}

/**
 * End-to-end BTC send builder & signer:
 * - Validates recipient address for current BTC network
 * - Selects optimal inputs with 1000-sat minimum change protection
 * - Lazily populates rawTx only for selected inputs when P2PKH
 * - Signs PSBT and refines 2-output change if actual DER signature is 1 byte shorter
 */
export async function buildAndSignBtcSend(params: {
  wallet: BtcWallet;
  utxos: UTXO[];
  recipientAddress: string;
  amountSatoshis: number;
  feeRate: number;
  changeAddress?: string;
  fetchRawTx?: (txId: string) => Promise<string>;
}): Promise<BuiltBtcSendResult> {
  ensureBtcEccInitialized();
  const {
    wallet,
    utxos,
    amountSatoshis,
    feeRate,
    fetchRawTx,
  } = params;
  const recipientAddress = params.recipientAddress.trim();
  const changeAddress = (params.changeAddress || wallet.getAddress()).trim();
  const network = wallet.getNetwork();
  const scriptType = wallet.getScriptType();

  if (!isValidBtcAddress(recipientAddress, network)) {
    throw new Error("Invalid BTC recipient address");
  }
  if (!isValidBtcAddress(changeAddress, network)) {
    throw new Error("Invalid BTC change address");
  }

  const plan = selectBtcUtxosForAmount({
    utxos,
    amountSatoshis,
    feeRate,
    scriptType,
    network,
    recipientAddress,
    changeAddress,
  });

  // Lazily fetch rawTx ONLY for selected inputs when P2PKH is used.
  if (scriptType === ScriptType.P2PKH) {
    const missingTxIds = Array.from(
      new Set(
        plan.selectedUtxos.filter((u) => !u.rawTx).map((u) => u.txId)
      )
    );
    if (missingTxIds.length > 0) {
      if (!fetchRawTx) {
        throw new Error("fetchRawTx is required for Legacy P2PKH inputs");
      }
      const rawMap = new Map<string, string>();
      await Promise.all(
        missingTxIds.map(async (txId) => {
          const hex = await fetchRawTx(txId);
          rawMap.set(txId, hex);
        })
      );
      for (const u of plan.selectedUtxos) {
        if (!u.rawTx) {
          u.rawTx = rawMap.get(u.txId);
        }
      }
    }
  }

  const signer = wallet.getSigner();
  const assembleAndSign = (changeSats: number, includeChange: boolean) => {
    const psbt = new Psbt({ network });
    for (const u of plan.selectedUtxos) {
      psbt.addInput(buildPsbtInputData(u, wallet));
    }
    psbt.addOutput({
      address: recipientAddress,
      value: amountSatoshis,
    });
    if (includeChange && changeSats >= BTC_MIN_SPENDABLE_SATS) {
      psbt.addOutput({
        address: changeAddress,
        value: changeSats,
      });
    }
    psbt.signAllInputs(signer).finalizeAllInputs();
    const tx = psbt.extractTransaction();
    return { psbt, tx };
  };

  let { psbt, tx } = assembleAndSign(plan.changeSatoshis, plan.hasChange);
  let finalChange = plan.hasChange ? plan.changeSatoshis : 0;

  // If 2-output transaction signed slightly smaller than upper-bound DER sig, return saved sats to change.
  if (plan.hasChange) {
    const exactFee = calculateRequiredFeeSats(tx.virtualSize(), feeRate);
    const refinedChange = plan.totalInputSatoshis - amountSatoshis - exactFee;
    if (
      refinedChange > finalChange &&
      refinedChange >= BTC_MIN_SPENDABLE_SATS
    ) {
      const refined = assembleAndSign(refinedChange, true);
      const refinedReqFee = calculateRequiredFeeSats(
        refined.tx.virtualSize(),
        feeRate
      );
      if (
        plan.totalInputSatoshis - amountSatoshis - refinedChange >=
        refinedReqFee
      ) {
        psbt = refined.psbt;
        tx = refined.tx;
        finalChange = refinedChange;
      }
    }
  }

  const outputsSum = psbt.txOutputs.reduce(
    (sum, o) => sum + Number(o.value),
    0
  );
  const actualFee = plan.totalInputSatoshis - outputsSum;

  return {
    txId: tx.getId(),
    rawTx: tx.toHex(),
    psbtHex: psbt.toHex(),
    fee: actualFee,
    totalSpent: amountSatoshis + actualFee,
    changeSatoshis: finalChange,
    selectedUtxos: plan.selectedUtxos,
    txInputs: plan.selectedUtxos.map((u) => ({
      address: wallet.getAddress(),
      value: u.satoshis,
    })),
    txOutputs: psbt.txOutputs.map((o) => ({
      address: o.address || "",
      value: Number(o.value),
    })),
  };
}
