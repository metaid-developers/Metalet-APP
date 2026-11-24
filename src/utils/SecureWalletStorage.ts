import AsyncStorage from "@react-native-async-storage/async-storage";
import CryptoJS from "crypto-js";
import * as ExpoCrypto from "expo-crypto";
import { requireOptionalNativeModule } from "expo-modules-core";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha256";
import { hmac } from "@noble/hashes/hmac";

const ENC_PREFIX = "enc:v1:";
const PWD_PREFIX = "pwd:v1:";
const MASTER_KEY_STORAGE_NAME = "metalet_master_key_v1";
const FALLBACK_WRAPPED_KEY = "__metalet_ks_wrap_v1__";
const SECURE_PWD_KEY = "metalet_wallet_pwd_v1";
const PWD_LOCKOUT_KEY = "__metalet_pwd_lock_v1__";
const LEGACY_PWD_KEY = "wallet_password";
const WALLETS_STORAGE_KEY = "wallets";
const PBKDF2_ITERATIONS = 10000;

interface NativeSecureStoreModule {
  getValueWithKeyAsync?: (key: string, options?: Record<string, unknown>) => Promise<string | null>;
  setValueWithKeyAsync?: (value: string, key: string, options?: Record<string, unknown>) => Promise<void>;
  deleteValueWithKeyAsync?: (key: string, options?: Record<string, unknown>) => Promise<void>;
}

export interface PasswordVerifyResult {
  status: "ok" | "unset" | "invalid" | "locked";
  remainingSeconds?: number;
  attemptsLeft?: number;
}

interface LockoutState {
  failedCount: number;
  lockUntil: number;
}

let cachedMasterKey: Uint8Array | null = null;
let masterKeyPromise: Promise<Uint8Array> | null = null;
let nativeSecureStoreChecked = false;
let nativeSecureStoreRef: NativeSecureStoreModule | null = null;

function getNativeSecureStore(): NativeSecureStoreModule | null {
  if (!nativeSecureStoreChecked) {
    nativeSecureStoreChecked = true;
    try {
      const mod = requireOptionalNativeModule<NativeSecureStoreModule>("ExpoSecureStore");
      if (mod && typeof mod.getValueWithKeyAsync === "function" && typeof mod.setValueWithKeyAsync === "function") {
        nativeSecureStoreRef = mod;
      }
    } catch {
      nativeSecureStoreRef = null;
    }
  }
  return nativeSecureStoreRef;
}

async function secureGetItem(key: string): Promise<string | null> {
  const store = getNativeSecureStore();
  if (!store || !store.getValueWithKeyAsync) return null;
  try {
    return await store.getValueWithKeyAsync(key, {});
  } catch {
    return null;
  }
}

async function secureSetItem(key: string, value: string): Promise<boolean> {
  const store = getNativeSecureStore();
  if (!store || !store.setValueWithKeyAsync) return false;
  try {
    await store.setValueWithKeyAsync(value, key, {});
    return true;
  } catch {
    return false;
  }
}

function getRandomBytesSafe(length: number): Uint8Array {
  try {
    if (ExpoCrypto && typeof ExpoCrypto.getRandomBytes === "function") {
      return ExpoCrypto.getRandomBytes(length);
    }
  } catch {
    // Fallback for non-native test runtimes
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const out = new Uint8Array(length);
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  // Node test fallback
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeCrypto = require("crypto");
  return new Uint8Array(nodeCrypto.randomBytes(length));
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Invalid hex input");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function utf8ToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function maskFallbackKey(rawKey: Uint8Array): string {
  const mask = sha256(utf8ToBytes("metalet-device-keystore-wrap-v1"));
  const out = new Uint8Array(rawKey.length);
  for (let i = 0; i < rawKey.length; i++) {
    out[i] = rawKey[i] ^ mask[i % mask.length];
  }
  return bytesToHex(out);
}

function unmaskFallbackKey(wrappedHex: string): Uint8Array {
  const wrapped = hexToBytes(wrappedHex);
  const mask = sha256(utf8ToBytes("metalet-device-keystore-wrap-v1"));
  const out = new Uint8Array(wrapped.length);
  for (let i = 0; i < wrapped.length; i++) {
    out[i] = wrapped[i] ^ mask[i % mask.length];
  }
  return out;
}

async function getOrCreateMasterKey(): Promise<Uint8Array> {
  if (cachedMasterKey) return cachedMasterKey;
  if (masterKeyPromise) return masterKeyPromise;

  masterKeyPromise = (async () => {
    try {
      const hardwareHex = await secureGetItem(MASTER_KEY_STORAGE_NAME);
      if (hardwareHex && /^[0-9a-fA-F]{64}$/.test(hardwareHex)) {
        cachedMasterKey = hexToBytes(hardwareHex);
        return cachedMasterKey;
      }

      const fallbackWrapped = await AsyncStorage.getItem(FALLBACK_WRAPPED_KEY);
      if (fallbackWrapped && /^[0-9a-fA-F]{64}$/.test(fallbackWrapped)) {
        const recovered = unmaskFallbackKey(fallbackWrapped);
        const migratedToHardware = await secureSetItem(
          MASTER_KEY_STORAGE_NAME,
          bytesToHex(recovered)
        );
        if (migratedToHardware) {
          await AsyncStorage.removeItem(FALLBACK_WRAPPED_KEY);
        }
        cachedMasterKey = recovered;
        return cachedMasterKey;
      }

      const freshKey = getRandomBytesSafe(32);
      const savedToHardware = await secureSetItem(
        MASTER_KEY_STORAGE_NAME,
        bytesToHex(freshKey)
      );
      if (!savedToHardware) {
        await AsyncStorage.setItem(FALLBACK_WRAPPED_KEY, maskFallbackKey(freshKey));
      }
      cachedMasterKey = freshKey;
      return cachedMasterKey;
    } finally {
      masterKeyPromise = null;
    }
  })();

  return masterKeyPromise;
}

function deriveSubkeys(masterKey: Uint8Array): { encKeyHex: string; macKey: Uint8Array } {
  const encKey = hmac(sha256, masterKey, utf8ToBytes("metalet-wallet-enc-v1"));
  const macKey = hmac(sha256, masterKey, utf8ToBytes("metalet-wallet-mac-v1"));
  return { encKeyHex: bytesToHex(encKey), macKey };
}

export function isEncryptedPayload(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

export async function encryptSensitiveField(plaintext: string): Promise<string> {
  if (
    typeof plaintext !== "string" ||
    plaintext.length === 0 ||
    plaintext === "1" ||
    plaintext.startsWith(ENC_PREFIX)
  ) {
    return plaintext;
  }

  const masterKey = await getOrCreateMasterKey();
  const { encKeyHex, macKey } = deriveSubkeys(masterKey);
  const ivHex = bytesToHex(getRandomBytesSafe(16));

  const encrypted = CryptoJS.AES.encrypt(
    CryptoJS.enc.Utf8.parse(plaintext),
    CryptoJS.enc.Hex.parse(encKeyHex),
    {
      iv: CryptoJS.enc.Hex.parse(ivHex),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    }
  );

  const cipherHex = encrypted.ciphertext.toString(CryptoJS.enc.Hex);
  const macInput = `${ENC_PREFIX}${ivHex}:${cipherHex}`;
  const macHex = bytesToHex(hmac(sha256, macKey, utf8ToBytes(macInput)));
  return `${macInput}:${macHex}`;
}

export async function decryptSensitiveField(payload: string): Promise<string> {
  if (
    typeof payload !== "string" ||
    payload.length === 0 ||
    payload === "1" ||
    !payload.startsWith(ENC_PREFIX)
  ) {
    return payload;
  }

  const body = payload.slice(ENC_PREFIX.length);
  const parts = body.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted wallet payload");
  }
  const [ivHex, cipherHex, macHex] = parts;
  if (
    ivHex.length !== 32 ||
    macHex.length !== 64 ||
    cipherHex.length === 0 ||
    cipherHex.length % 32 !== 0
  ) {
    throw new Error("Invalid encrypted wallet parameters");
  }

  const masterKey = await getOrCreateMasterKey();
  const { encKeyHex, macKey } = deriveSubkeys(masterKey);
  const macInput = `${ENC_PREFIX}${ivHex}:${cipherHex}`;
  const expectedMacHex = bytesToHex(hmac(sha256, macKey, utf8ToBytes(macInput)));
  if (!constantTimeEqualHex(expectedMacHex, macHex.toLowerCase())) {
    throw new Error("Encrypted wallet integrity verification failed");
  }

  const cipherParams = CryptoJS.lib.CipherParams.create({
    ciphertext: CryptoJS.enc.Hex.parse(cipherHex),
  });
  const decrypted = CryptoJS.AES.decrypt(
    cipherParams,
    CryptoJS.enc.Hex.parse(encKeyHex),
    {
      iv: CryptoJS.enc.Hex.parse(ivHex),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    }
  );

  const utf8 = decrypted.toString(CryptoJS.enc.Utf8);
  if (!utf8) {
    throw new Error("Failed to decode decrypted wallet secret");
  }
  return utf8;
}

function walletItemNeedsEncryption(item: any): boolean {
  if (!item || typeof item !== "object") return false;
  const hasPlainMnemonic =
    typeof item.mnemonic === "string" &&
    item.mnemonic.length > 0 &&
    item.mnemonic !== "1" &&
    !item.mnemonic.startsWith(ENC_PREFIX);
  const hasPlainSeed =
    typeof item.seed === "string" &&
    item.seed.length > 0 &&
    !item.seed.startsWith(ENC_PREFIX);
  return hasPlainMnemonic || hasPlainSeed;
}

export async function serializeEncryptedWallets(walletsInput: unknown): Promise<string> {
  let list: any = walletsInput;
  if (typeof walletsInput === "string") {
    try {
      list = JSON.parse(walletsInput);
    } catch {
      return walletsInput;
    }
  }
  if (!Array.isArray(list)) {
    return JSON.stringify(list);
  }

  const encryptedList = await Promise.all(
    list.map(async (item) => {
      if (!item || typeof item !== "object") return item;
      const cloned = { ...item };
      if (typeof cloned.mnemonic === "string" && cloned.mnemonic.length > 0 && cloned.mnemonic !== "1") {
        cloned.mnemonic = await encryptSensitiveField(cloned.mnemonic);
      }
      if (typeof cloned.seed === "string" && cloned.seed.length > 0) {
        cloned.seed = await encryptSensitiveField(cloned.seed);
      }
      return cloned;
    })
  );

  return JSON.stringify(encryptedList);
}

export async function deserializeAndMigrateWallets<T = any>(
  rawJson: string | null | undefined
): Promise<T | null> {
  if (rawJson === null || rawJson === undefined) {
    return null;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return rawJson as unknown as T;
  }

  if (!Array.isArray(parsed)) {
    return parsed as T;
  }

  let needsMigration = false;
  const decryptedList = await Promise.all(
    parsed.map(async (item) => {
      if (!item || typeof item !== "object") return item;
      if (walletItemNeedsEncryption(item)) {
        needsMigration = true;
      }
      const cloned = { ...item };
      if (typeof cloned.mnemonic === "string" && cloned.mnemonic.startsWith(ENC_PREFIX)) {
        cloned.mnemonic = await decryptSensitiveField(cloned.mnemonic);
      }
      if (typeof cloned.seed === "string" && cloned.seed.startsWith(ENC_PREFIX)) {
        cloned.seed = await decryptSensitiveField(cloned.seed);
      }
      return cloned;
    })
  );

  if (needsMigration) {
    try {
      const migratedJson = await serializeEncryptedWallets(decryptedList);
      await AsyncStorage.setItem(WALLETS_STORAGE_KEY, migratedJson);
    } catch {
      // Keep decrypted list usable even if background persistence fails
    }
  }

  return decryptedList as unknown as T;
}

export function isHashedPasswordRecord(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PWD_PREFIX);
}

function normalizeStoredString(raw: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (typeof parsed === "number") return String(parsed);
  } catch {
    // Raw string stored directly
  }
  return raw;
}

export function hashPasswordPin(pin: string, saltBytes?: Uint8Array, iterations = PBKDF2_ITERATIONS): string {
  const salt = saltBytes ?? getRandomBytesSafe(16);
  const dk = pbkdf2(sha256, utf8ToBytes(pin), salt, {
    c: iterations,
    dkLen: 32,
  });
  return `${PWD_PREFIX}${bytesToHex(salt)}:${iterations}:${bytesToHex(dk)}`;
}

function verifyPasswordRecord(pin: string, record: string): boolean {
  if (!record.startsWith(PWD_PREFIX)) return false;
  const parts = record.slice(PWD_PREFIX.length).split(":");
  if (parts.length !== 3) return false;
  const [saltHex, iterStr, expectedHashHex] = parts;
  const iterations = parseInt(iterStr, 10);
  if (!Number.isFinite(iterations) || iterations < 1000 || expectedHashHex.length !== 64) {
    return false;
  }
  const salt = hexToBytes(saltHex);
  const actualRecord = hashPasswordPin(pin, salt, iterations);
  const actualHashHex = actualRecord.split(":").pop() || "";
  return constantTimeEqualHex(actualHashHex, expectedHashHex.toLowerCase());
}

async function getLockoutState(): Promise<LockoutState> {
  const raw =
    (await secureGetItem(PWD_LOCKOUT_KEY)) ??
    (await AsyncStorage.getItem(PWD_LOCKOUT_KEY));
  if (!raw) return { failedCount: 0, lockUntil: 0 };
  try {
    const parsed = JSON.parse(raw);
    return {
      failedCount: Number(parsed.failedCount) || 0,
      lockUntil: Number(parsed.lockUntil) || 0,
    };
  } catch {
    return { failedCount: 0, lockUntil: 0 };
  }
}

async function setLockoutState(state: LockoutState): Promise<void> {
  const payload = JSON.stringify(state);
  await secureSetItem(PWD_LOCKOUT_KEY, payload);
  await AsyncStorage.setItem(PWD_LOCKOUT_KEY, payload);
}

async function readAndMigratePasswordRecord(): Promise<string | null> {
  const secureRecord = await secureGetItem(SECURE_PWD_KEY);
  if (secureRecord && isHashedPasswordRecord(secureRecord)) {
    const legacyRaw = await AsyncStorage.getItem(LEGACY_PWD_KEY);
    const legacyNorm = normalizeStoredString(legacyRaw);
    if (!legacyNorm || !isHashedPasswordRecord(legacyNorm)) {
      await AsyncStorage.setItem(LEGACY_PWD_KEY, secureRecord);
    }
    return secureRecord;
  }

  const rawAsync = await AsyncStorage.getItem(LEGACY_PWD_KEY);
  const normalized = normalizeStoredString(rawAsync);
  if (!normalized) {
    return null;
  }

  if (isHashedPasswordRecord(normalized)) {
    await secureSetItem(SECURE_PWD_KEY, normalized);
    return normalized;
  }

  // Seamless migration from legacy plaintext PIN
  const hashed = hashPasswordPin(normalized);
  await secureSetItem(SECURE_PWD_KEY, hashed);
  await AsyncStorage.setItem(LEGACY_PWD_KEY, hashed);
  return hashed;
}

export async function hasWalletPasswordSet(): Promise<boolean> {
  const record = await readAndMigratePasswordRecord();
  return Boolean(record);
}

export async function setSecureWalletPassword(pinOrRecord: string): Promise<string> {
  let record: string;
  if (isHashedPasswordRecord(pinOrRecord)) {
    record = pinOrRecord;
  } else {
    const cleaned = String(pinOrRecord).trim();
    if (!/^\d{6}$/.test(cleaned)) {
      throw new Error("Password must be 6 digits");
    }
    record = hashPasswordPin(cleaned);
  }

  await secureSetItem(SECURE_PWD_KEY, record);
  await AsyncStorage.setItem(LEGACY_PWD_KEY, record);
  await setLockoutState({ failedCount: 0, lockUntil: 0 });
  return record;
}

export async function verifyWalletPasswordWithRateLimit(
  pin: string
): Promise<PasswordVerifyResult> {
  const lockState = await getLockoutState();
  const now = Date.now();
  if (lockState.lockUntil > now) {
    return {
      status: "locked",
      remainingSeconds: Math.max(1, Math.ceil((lockState.lockUntil - now) / 1000)),
    };
  }

  const record = await readAndMigratePasswordRecord();
  if (!record) {
    return { status: "unset" };
  }

  if (verifyPasswordRecord(String(pin), record)) {
    if (lockState.failedCount > 0 || lockState.lockUntil > 0) {
      await setLockoutState({ failedCount: 0, lockUntil: 0 });
    }
    return { status: "ok" };
  }

  const failedCount = lockState.failedCount + 1;
  let cooldownMs = 0;
  if (failedCount >= 10) {
    cooldownMs = 300_000;
  } else if (failedCount >= 8) {
    cooldownMs = 120_000;
  } else if (failedCount >= 5) {
    cooldownMs = 30_000;
  }

  const lockUntil = cooldownMs > 0 ? now + cooldownMs : 0;
  await setLockoutState({ failedCount, lockUntil });

  if (cooldownMs > 0) {
    return {
      status: "locked",
      remainingSeconds: Math.ceil(cooldownMs / 1000),
    };
  }

  return {
    status: "invalid",
    attemptsLeft: Math.max(0, 5 - failedCount),
  };
}

export async function ensureSecurityMigration(): Promise<void> {
  try {
    await readAndMigratePasswordRecord();
    const rawWallets = await AsyncStorage.getItem(WALLETS_STORAGE_KEY);
    if (rawWallets) {
      await deserializeAndMigrateWallets(rawWallets);
    }
  } catch {
    // Non-fatal on startup
  }
}

export function __resetSecureStorageCacheForTests(): void {
  cachedMasterKey = null;
  masterKeyPromise = null;
  nativeSecureStoreChecked = false;
  nativeSecureStoreRef = null;
}
