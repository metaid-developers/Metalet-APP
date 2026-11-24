import { RootDataObject, RootDataObject2 } from '@/api/type/RootDataObject';
import { ToastView } from '@/constant/Widget';
import { isEmpty } from '@/utils/StringUtils';
import { getStorageCurrentWallet, getWalletNetwork, parseToSat, parseToSpace } from '@/utils/WalletUtils';
import { Chain } from '@metalet/utxo-wallet-service';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import bs58 from 'bs58';
import Decimal from 'decimal.js';

const DERIVATION_PATH = "m/44'/3'/0'/0/0"; // Dogecoin BIP44 path

/** Dogecoin Core standard dust threshold: 0.01 DOGE = 1,000,000 koinu */
export const DOGE_DUST_SATS = 1_000_000;

/** Default fee rate: 0.001 DOGE / byte (100,000 koinu/byte = 1 DOGE/KB) for universal relay acceptance */
export const DOGE_DEFAULT_FEE_RATE_SATS_PER_BYTE = 100_000;

export type DogeNetwork = 'livenet' | 'testnet';

export interface DogeUTXO {
  address: string;
  flag: string;
  height: number;
  outIndex: number;
  value: number; // integer koinu (1 DOGE = 1e8 koinu)
  txid: string;
}

export interface DogeBroadcastResult {
  TxId: string;
}

export interface DogeSignedTxResult {
  rawTx: string;
  feeSats: number;
  feeDoge: string;
  totalSats: number;
  totalDoge: string;
  amountSats: number;
  changeSats: number;
}

function normalizeDogeNet(net?: string | null): DogeNetwork {
  return net === 'testnet' ? 'testnet' : 'livenet';
}

function doubleSha256(data: Uint8Array): Uint8Array {
  return sha256(sha256(data));
}

export function generateDogeAddressFromPubKey(
  pubKey: Uint8Array | string,
  net: DogeNetwork = 'livenet'
): string {
  const pubBytes = typeof pubKey === 'string' ? hexToBytes(pubKey) : pubKey;
  const pubKeyHash = ripemd160(sha256(pubBytes));
  const version = net === 'testnet' ? 0x71 : 0x1e;
  const payload = new Uint8Array(21);
  payload[0] = version;
  payload.set(pubKeyHash, 1);
  const checksum = doubleSha256(payload).slice(0, 4);
  const full = new Uint8Array(25);
  full.set(payload, 0);
  full.set(checksum, 21);
  return bs58.encode(full);
}

export function decodeDogeAddress(
  address: string,
  net: DogeNetwork = 'livenet'
): { type: 'p2pkh' | 'p2sh'; hash: Uint8Array; scriptPubKey: Uint8Array } {
  const trimmed = (address || '').trim();
  if (!trimmed) {
    throw new Error('Invalid Dogecoin address');
  }
  let decoded: Uint8Array;
  try {
    decoded = bs58.decode(trimmed);
  } catch {
    throw new Error('Invalid Dogecoin address');
  }
  if (decoded.length !== 25) {
    throw new Error('Invalid Dogecoin address length');
  }

  const payload = decoded.slice(0, 21);
  const checksum = decoded.slice(21, 25);
  const expectedChecksum = doubleSha256(payload).slice(0, 4);
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== expectedChecksum[i]) {
      throw new Error('Invalid Dogecoin address checksum');
    }
  }

  const version = payload[0];
  const hash = payload.slice(1, 21);
  const expectedP2pkh = net === 'testnet' ? 0x71 : 0x1e;
  const expectedP2sh = net === 'testnet' ? 0xc4 : 0x16;

  if (version === expectedP2pkh) {
    // OP_DUP OP_HASH160 PUSH20 <20B> OP_EQUALVERIFY OP_CHECKSIG
    const scriptPubKey = new Uint8Array(25);
    scriptPubKey[0] = 0x76;
    scriptPubKey[1] = 0xa9;
    scriptPubKey[2] = 0x14;
    scriptPubKey.set(hash, 3);
    scriptPubKey[23] = 0x88;
    scriptPubKey[24] = 0xac;
    return { type: 'p2pkh', hash, scriptPubKey };
  }

  if (version === expectedP2sh) {
    // OP_HASH160 PUSH20 <20B> OP_EQUAL
    const scriptPubKey = new Uint8Array(23);
    scriptPubKey[0] = 0xa9;
    scriptPubKey[1] = 0x14;
    scriptPubKey.set(hash, 2);
    scriptPubKey[22] = 0x87;
    return { type: 'p2sh', hash, scriptPubKey };
  }

  throw new Error('Dogecoin address network mismatch');
}

export function isValidDogeAddress(address: string, net: DogeNetwork = 'livenet'): boolean {
  try {
    decodeDogeAddress(address, net);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalize API UTXO value into integer koinu (1 DOGE = 1e8 koinu).
 * Metalet v4 `/doge/address/utxo-list` returns integer koinu; decimal strings (containing '.')
 * are converted via exact Decimal arithmetic. Small integer UTXOs (<= 0.01 DOGE) are never
 * erroneously multiplied by 1e8.
 */
export function normalizeToSatoshi(value: number | string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value);
  }
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return 0;
  try {
    if (trimmed.includes('.')) {
      const d = new Decimal(trimmed);
      if (d.lte(0)) return 0;
      return d.mul(1e8).round().toNumber();
    }
    const d = new Decimal(trimmed);
    if (d.lte(0)) return 0;
    return d.round().toNumber();
  } catch {
    return 0;
  }
}

export function estimateDogeFee(
  inputs: number,
  outputs: number,
  feeRateSatsPerByte: number = DOGE_DEFAULT_FEE_RATE_SATS_PER_BYTE
) {
  const txBytes = 10 + inputs * 148 + outputs * 34;
  const feeSats = Math.ceil(txBytes * feeRateSatsPerByte);
  const feeDoge = new Decimal(feeSats).div(1e8).toNumber();
  return {
    bytes: txBytes,
    feeSats,
    feeDoge,
  };
}

function encodeVarInt(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`Invalid varint: ${n}`);
  }
  if (n <= 0xfc) {
    return new Uint8Array([n]);
  }
  if (n <= 0xffff) {
    const out = new Uint8Array(3);
    out[0] = 0xfd;
    out[1] = n & 0xff;
    out[2] = (n >>> 8) & 0xff;
    return out;
  }
  if (n <= 0xffffffff) {
    const out = new Uint8Array(5);
    out[0] = 0xfe;
    out[1] = n & 0xff;
    out[2] = (n >>> 8) & 0xff;
    out[3] = (n >>> 16) & 0xff;
    out[4] = (n >>> 24) & 0xff;
    return out;
  }
  const out = new Uint8Array(9);
  out[0] = 0xff;
  let big = BigInt(n);
  for (let i = 0; i < 8; i++) {
    out[1 + i] = Number(big & 0xffn);
    big >>= 8n;
  }
  return out;
}

function encodeUint32LE(n: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = n & 0xff;
  out[1] = (n >>> 8) & 0xff;
  out[2] = (n >>> 16) & 0xff;
  out[3] = (n >>> 24) & 0xff;
  return out;
}

function encodeUint64LE(sats: number): Uint8Array {
  if (!Number.isSafeInteger(sats) || sats < 0) {
    throw new Error(`Invalid output amount: ${sats}`);
  }
  const out = new Uint8Array(8);
  let big = BigInt(sats);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(big & 0xffn);
    big >>= 8n;
  }
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const result = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.length;
  }
  return result;
}

export function serializeAndSignDogeP2PKHTx(params: {
  inputs: Array<{ txid: string; outIndex: number }>;
  outputs: Array<{ address: string; satoshis: number }>;
  publicKey: Uint8Array;
  privateKey: Uint8Array;
  net?: DogeNetwork;
}): string {
  const { inputs, outputs, publicKey, privateKey, net = 'livenet' } = params;
  if (!inputs.length) {
    throw new Error('No inputs provided');
  }
  if (!outputs.length) {
    throw new Error('No outputs provided');
  }

  const versionBytes = encodeUint32LE(1);
  const locktimeBytes = encodeUint32LE(0);
  const sighashAllLE = encodeUint32LE(1);

  const senderAddress = generateDogeAddressFromPubKey(publicKey, net);
  const senderScriptPubKey = decodeDogeAddress(senderAddress, net).scriptPubKey;

  const preparedInputs = inputs.map((inp) => {
    const cleanTxid = (inp.txid || '').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(cleanTxid)) {
      throw new Error(`Invalid input txid: ${cleanTxid}`);
    }
    const prevHashLE = Uint8Array.from(hexToBytes(cleanTxid)).reverse();
    const voutLE = encodeUint32LE(inp.outIndex);
    const sequenceLE = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    return { prevHashLE, voutLE, sequenceLE };
  });

  const serializedOutputs: Uint8Array[] = [encodeVarInt(outputs.length)];
  for (const out of outputs) {
    const { scriptPubKey } = decodeDogeAddress(out.address, net);
    serializedOutputs.push(
      encodeUint64LE(out.satoshis),
      encodeVarInt(scriptPubKey.length),
      scriptPubKey
    );
  }
  const outputsBlob = concatBytes(serializedOutputs);

  const scriptSigs: Uint8Array[] = [];
  for (let idx = 0; idx < preparedInputs.length; idx++) {
    const preimageParts: Uint8Array[] = [versionBytes, encodeVarInt(preparedInputs.length)];
    for (let j = 0; j < preparedInputs.length; j++) {
      const inp = preparedInputs[j];
      const subScript = j === idx ? senderScriptPubKey : new Uint8Array(0);
      preimageParts.push(
        inp.prevHashLE,
        inp.voutLE,
        encodeVarInt(subScript.length),
        subScript,
        inp.sequenceLE
      );
    }
    preimageParts.push(outputsBlob, locktimeBytes, sighashAllLE);
    const sighash = doubleSha256(concatBytes(preimageParts));
    const derSig = hexToBytes(secp256k1.sign(sighash, privateKey, { lowS: true }).toDERHex());
    const sigWithHashType = new Uint8Array(derSig.length + 1);
    sigWithHashType.set(derSig, 0);
    sigWithHashType[derSig.length] = 0x01; // SIGHASH_ALL

    const scriptSig = concatBytes([
      new Uint8Array([sigWithHashType.length]),
      sigWithHashType,
      new Uint8Array([publicKey.length]),
      publicKey,
    ]);
    scriptSigs.push(scriptSig);
  }

  const finalParts: Uint8Array[] = [versionBytes, encodeVarInt(preparedInputs.length)];
  for (let i = 0; i < preparedInputs.length; i++) {
    const inp = preparedInputs[i];
    const scriptSig = scriptSigs[i];
    finalParts.push(
      inp.prevHashLE,
      inp.voutLE,
      encodeVarInt(scriptSig.length),
      scriptSig,
      inp.sequenceLE
    );
  }
  finalParts.push(outputsBlob, locktimeBytes);
  return bytesToHex(concatBytes(finalParts));
}

function sortDogeUtxos(utxos: DogeUTXO[]): DogeUTXO[] {
  return [...utxos]
    .filter((u) => (u.value || 0) > 0)
    .sort((a, b) => {
      const aConfirmed = (a.height || 0) > 0 ? 0 : 1;
      const bConfirmed = (b.height || 0) > 0 ? 0 : 1;
      if (aConfirmed !== bConfirmed) return aConfirmed - bConfirmed;
      return (b.value || 0) - (a.value || 0);
    });
}

export class DogeCoinWallet {
  mnemonic: string;
  privateKey: Buffer;
  publicKey: Buffer;
  address: string = '';

  constructor(mnemonic: string) {
    this.mnemonic = mnemonic;
    const seed = mnemonicToSeedSync(mnemonic);
    const root = HDKey.fromMasterSeed(seed);
    const child = root.derive(DERIVATION_PATH);

    this.privateKey = Buffer.from(child.privateKey!);
    this.publicKey = Buffer.from(child.publicKey!);
    this.address = generateDogeAddressFromPubKey(this.publicKey, 'livenet');
  }

  async getNetwork(): Promise<DogeNetwork> {
    const net = await getWalletNetwork(Chain.BTC);
    return normalizeDogeNet(net);
  }

  async getAddress(): Promise<string> {
    const net = await this.getNetwork();
    const address = generateDogeAddressFromPubKey(this.publicKey, net);
    this.address = address;
    return address;
  }

  async getUTXOs(): Promise<DogeUTXO[]> {
    const net = await this.getNetwork();
    const address = await this.getAddress();
    const allUtxos: DogeUTXO[] = [];
    const seen = new Set<string>();
    let flag = '';

    for (let page = 0; page < 50; page++) {
      const flagParam = flag ? `&flag=${encodeURIComponent(flag)}` : '';
      const url = `https://www.metalet.space/wallet-api/v4/doge/address/utxo-list?net=${net}&address=${encodeURIComponent(address)}${flagParam}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to fetch DOGE UTXOs (${res.status})`);
      }
      const data: RootDataObject2 = await res.json();
      const list = (data?.data?.list || []) as DogeUTXO[];
      if (!list.length) break;

      for (const u of list) {
        const key = `${u.txid}:${u.outIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const normalizedValue = normalizeToSatoshi(u.value);
        if (normalizedValue > 0) {
          allUtxos.push({
            ...u,
            value: normalizedValue,
          });
        }
      }

      const nextFlag = list[list.length - 1]?.flag;
      if (!nextFlag || nextFlag === flag) break;
      flag = nextFlag;
    }

    return allUtxos;
  }

  async getBalance(): Promise<number> {
    const utxos = await this.getUTXOs();
    return utxos.reduce((sum, u) => sum + (u.value || 0), 0);
  }

  async calculateMaxSendable(utxosInput?: DogeUTXO[]): Promise<{
    maxSats: number;
    maxDoge: string;
    feeSats: number;
    feeDoge: string;
    spendableUtxos: DogeUTXO[];
  }> {
    const utxos = sortDogeUtxos(utxosInput ?? (await this.getUTXOs()));
    const inputCost = 148 * DOGE_DEFAULT_FEE_RATE_SATS_PER_BYTE;
    const effective = utxos.filter((u) => u.value > inputCost);
    if (!effective.length) {
      return {
        maxSats: 0,
        maxDoge: '0',
        feeSats: 0,
        feeDoge: '0',
        spendableUtxos: [],
      };
    }

    const totalInput = effective.reduce((sum, u) => sum + u.value, 0);
    const { feeSats } = estimateDogeFee(effective.length, 1);
    const maxSats = totalInput - feeSats;
    if (maxSats < DOGE_DUST_SATS) {
      return {
        maxSats: 0,
        maxDoge: '0',
        feeSats,
        feeDoge: parseToSpace(String(feeSats)),
        spendableUtxos: effective,
      };
    }

    const maxDoge = new Decimal(maxSats).div(1e8).toFixed(8).replace(/\.?0+$/, '');
    return {
      maxSats,
      maxDoge,
      feeSats,
      feeDoge: parseToSpace(String(feeSats)),
      spendableUtxos: effective,
    };
  }

  async buildAndSignTxDetailed(
    targetAddress: string,
    amountSats: number,
    options?: { isMax?: boolean; utxos?: DogeUTXO[] }
  ): Promise<DogeSignedTxResult> {
    const net = await this.getNetwork();
    const selfAddress = await this.getAddress();
    const recipient = (targetAddress || '').trim();

    if (!isValidDogeAddress(recipient, net)) {
      throw new Error('Invalid Dogecoin recipient address');
    }

    const utxos = sortDogeUtxos(options?.utxos ?? (await this.getUTXOs()));
    if (!utxos.length) {
      throw new Error('Insufficient balance');
    }

    if (options?.isMax) {
      const maxInfo = await this.calculateMaxSendable(utxos);
      if (maxInfo.maxSats < DOGE_DUST_SATS) {
        throw new Error('Insufficient balance to cover Dogecoin network fee');
      }
      const rawTx = serializeAndSignDogeP2PKHTx({
        inputs: maxInfo.spendableUtxos.map((u) => ({ txid: u.txid, outIndex: u.outIndex })),
        outputs: [{ address: recipient, satoshis: maxInfo.maxSats }],
        publicKey: this.publicKey,
        privateKey: this.privateKey,
        net,
      });
      const totalSats = maxInfo.maxSats + maxInfo.feeSats;
      return {
        rawTx,
        feeSats: maxInfo.feeSats,
        feeDoge: parseToSpace(String(maxInfo.feeSats)),
        totalSats,
        totalDoge: parseToSpace(String(totalSats)),
        amountSats: maxInfo.maxSats,
        changeSats: 0,
      };
    }

    if (!Number.isSafeInteger(amountSats) || amountSats < DOGE_DUST_SATS) {
      throw new Error('Minimum send amount is 0.01 DOGE');
    }

    const selected: DogeUTXO[] = [];
    let inputSum = 0;

    for (const u of utxos) {
      selected.push(u);
      inputSum += u.value;
      const fee2Out = estimateDogeFee(selected.length, 2).feeSats;
      if (inputSum >= amountSats + fee2Out) {
        break;
      }
    }

    const fee1Out = estimateDogeFee(selected.length, 1).feeSats;
    const fee2Out = estimateDogeFee(selected.length, 2).feeSats;

    if (inputSum < amountSats + fee1Out) {
      throw new Error('Insufficient balance');
    }

    const outputs: Array<{ address: string; satoshis: number }> = [
      { address: recipient, satoshis: amountSats },
    ];
    let finalFeeSats: number;
    let changeSats = 0;

    const candidateChange = inputSum - amountSats - fee2Out;
    if (candidateChange >= DOGE_DUST_SATS) {
      changeSats = candidateChange;
      finalFeeSats = fee2Out;
      outputs.push({ address: selfAddress, satoshis: changeSats });
    } else {
      // Absorb sub-dust remainder into miner fee as a 1-output transaction
      finalFeeSats = inputSum - amountSats;
    }

    const rawTx = serializeAndSignDogeP2PKHTx({
      inputs: selected.map((u) => ({ txid: u.txid, outIndex: u.outIndex })),
      outputs,
      publicKey: this.publicKey,
      privateKey: this.privateKey,
      net,
    });

    const totalSats = amountSats + finalFeeSats;
    return {
      rawTx,
      feeSats: finalFeeSats,
      feeDoge: parseToSpace(String(finalFeeSats)),
      totalSats,
      totalDoge: parseToSpace(String(totalSats)),
      amountSats,
      changeSats,
    };
  }

  /** Backward-compatible helper accepting DOGE decimal number or string */
  async buildAndSignTx(targetAddress: string, amountDoge: number | string): Promise<string> {
    const amountSats = parseToSat(String(amountDoge));
    const res = await this.buildAndSignTxDetailed(targetAddress, amountSats);
    return res.rawTx;
  }

  async broadcastTx(txHex: string): Promise<string | null> {
    try {
      const net = await this.getNetwork();
      const res = await fetch('https://www.metalet.space/wallet-api/v4/doge/tx/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawTx: txHex, net }),
      });
      const data: RootDataObject = await res.json();
      const result = (data?.data || {}) as DogeBroadcastResult;
      if (isEmpty(result?.TxId)) {
        ToastView({ text: data?.message || 'Broadcast failed', type: 'error' });
        return null;
      }
      return result.TxId;
    } catch (err: any) {
      ToastView({ text: err?.message || 'Broadcast failed', type: 'error' });
      return null;
    }
  }
}

export async function getDogeCoinWallet() {
  const mnemonic = (await getStorageCurrentWallet()).mnemonic;
  if (!mnemonic) throw new Error('No mnemonic');
  return new DogeCoinWallet(mnemonic);
}
