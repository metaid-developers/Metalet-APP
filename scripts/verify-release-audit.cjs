global.Buffer = require('buffer').Buffer;
const assert = require('assert');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const repoRoot = path.resolve(__dirname, '..');

// In-memory backing stores for RN AsyncStorage & optional ExpoSecureStore
const asyncStore = new Map();
const hardwareSecureStore = new Map();
let hardwareSecureStoreEnabled = false;
const capturedToasts = [];
let mockSmallPayTxCost = 3000;

const mockAsyncStorage = {
  async getItem(key) {
    return asyncStore.has(key) ? asyncStore.get(key) : null;
  },
  async setItem(key, value) {
    asyncStore.set(key, String(value));
  },
  async removeItem(key) {
    asyncStore.delete(key);
  },
  async clear() {
    asyncStore.clear();
  },
};

const mockExpoCrypto = {
  getRandomBytes(len) {
    return new Uint8Array(crypto.randomBytes(len));
  },
};

const mockExpoModulesCore = {
  requireOptionalNativeModule(name) {
    if (name === 'ExpoSecureStore' && hardwareSecureStoreEnabled) {
      return {
        async getValueWithKeyAsync(key) {
          return hardwareSecureStore.has(key) ? hardwareSecureStore.get(key) : null;
        },
        async setValueWithKeyAsync(value, key) {
          hardwareSecureStore.set(key, String(value));
        },
        async deleteValueWithKeyAsync(key) {
          hardwareSecureStore.delete(key);
        },
      };
    }
    return null;
  },
};

const mockWidget = {
  ToastView(opts) {
    capturedToasts.push(opts);
  },
};

const mockReactNative = {
  Platform: { OS: 'ios' },
  Linking: {
    canOpenURL: async () => true,
    openURL: async () => true,
  },
};

const mockLibCrypto = {
  async smallPayTransactions(txs, _hasMetaid, _feeb, maxBudget) {
    // Simulate async signing latency where race conditions previously occurred
    await new Promise((r) => setTimeout(r, 15));
    if (mockSmallPayTxCost > maxBudget) {
      throw new Error(`Cost ${mockSmallPayTxCost} exceeds allowed budget ${maxBudget}`);
    }
    return {
      payedTransactions: txs.map((t, i) => ({ ...t, signed: true, index: i })),
      cost: mockSmallPayTxCost,
    };
  },
};

const fs = require('fs');
const ts = require('typescript');

function compileTsExtension(mod, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
    },
  });
  mod._compile(outputText, filename);
}

require.extensions['.ts'] = compileTsExtension;
require.extensions['.tsx'] = compileTsExtension;

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const mapped = path.join(repoRoot, 'src', request.slice(2));
    return originalResolveFilename.call(this, mapped, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === '@react-native-async-storage/async-storage') return mockAsyncStorage;
  if (request === 'expo-crypto') return mockExpoCrypto;
  if (request === 'expo-modules-core') return mockExpoModulesCore;
  if (request === 'react-native') return mockReactNative;
  if (request === 'react-native-safe-area-context') return { SafeAreaView: () => null };
  if (request.includes('/components/icons/')) return { default: () => null };
  if (request.endsWith('/constant/Widget') || request === '@/constant/Widget') return mockWidget;
  if (request.endsWith('/lib/crypto') || request === '@/lib/crypto') return mockLibCrypto;
  return originalLoad.apply(this, arguments);
};

const networkModule = require(path.join(repoRoot, 'src/lib/network.ts'));
networkModule.setNetwork('livenet');

const SecureWalletStorage = require(path.join(repoRoot, 'src/utils/SecureWalletStorage.ts'));
const AsyncStorageUtilModule = require(path.join(repoRoot, 'src/utils/AsyncStorageUtil.tsx'));
const WalletUtils = require(path.join(repoRoot, 'src/utils/WalletUtils.ts'));
const btcSendEngine = require(path.join(repoRoot, 'src/wallet/btcSendEngine.ts'));
const DogeModule = require(path.join(repoRoot, 'src/wallet/DogeCoinWallet.ts'));
const urlSecurity = require(path.join(repoRoot, 'src/webs/utils/urlSecurity.ts'));
const dappBridge = require(path.join(repoRoot, 'src/webs/utils/dappBridge.ts'));
const componentAModule = require(path.join(repoRoot, 'src/webs/components/ComponentA.tsx'));
const psbtDetailModule = require(path.join(repoRoot, 'src/webs/commons/PsbtDetail.tsx'));
const ecdhAction = require(path.join(repoRoot, 'src/webs/actions/common/ecdh.ts'));
const smallPayAction = require(path.join(repoRoot, 'src/webs/actions/small-pay.ts'));
const autoPaymentConsts = require(path.join(repoRoot, 'src/webs/actions/auto-payment.ts'));
const autoPaymentStatusAction = require(path.join(repoRoot, 'src/webs/actions/auto-payment-status.ts'));

const bitcoin = require('bitcoinjs-lib');
const { BtcWallet, AddressType, CoinType } = require('@metalet/utxo-wallet-sdk');
const { secp256k1 } = require('@noble/curves/secp256k1');
const { sha256 } = require('@noble/hashes/sha256');
const { hexToBytes, bytesToHex } = require('@noble/hashes/utils');
const { ec: EC } = require('elliptic');

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function runAll() {
  console.log('=== 1. SecureWalletStorage: Encryption, Migration & PIN Lockout ===');

  await test('Encrypts & decrypts mnemonics/seeds and detects HMAC tampering', async () => {
    asyncStore.clear();
    hardwareSecureStore.clear();
    hardwareSecureStoreEnabled = false;
    SecureWalletStorage.__resetSecureStorageCacheForTests();

    const cipher = await SecureWalletStorage.encryptSensitiveField(TEST_MNEMONIC);
    assert(cipher.startsWith('enc:v1:'), 'Expected enc:v1: prefix');
    assert(!cipher.includes('abandon'), 'Ciphertext must not leak mnemonic words');

    const plain = await SecureWalletStorage.decryptSensitiveField(cipher);
    assert.strictEqual(plain, TEST_MNEMONIC);

    // Cold/observer sentinel "1" must pass through unencrypted
    assert.strictEqual(await SecureWalletStorage.encryptSensitiveField('1'), '1');
    assert.strictEqual(await SecureWalletStorage.decryptSensitiveField('1'), '1');

    // Flip 1 hex char in ciphertext and verify HMAC rejects before AES decrypt
    const parts = cipher.split(':');
    const flippedHexChar = parts[3][0] === 'a' ? 'b' : 'a';
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${flippedHexChar}${parts[3].slice(1)}:${parts[4]}`;
    await assert.rejects(
      () => SecureWalletStorage.decryptSensitiveField(tampered),
      /integrity verification failed/i
    );
  });

  await test('Auto-migrates legacy plaintext wallets & promotes fallback key to ExpoSecureStore', async () => {
    asyncStore.clear();
    hardwareSecureStore.clear();
    hardwareSecureStoreEnabled = false;
    SecureWalletStorage.__resetSecureStorageCacheForTests();

    const legacyWallets = [
      {
        id: 'w1',
        name: 'Hot Wallet',
        mnemonic: TEST_MNEMONIC,
        seed: 'deadbeefcafebabe',
        mvcTypes: [10001],
      },
      {
        id: 'w2',
        name: 'Cold Observer',
        mnemonic: '1',
        mvcTypes: [10001],
      },
    ];
    await mockAsyncStorage.setItem('wallets', JSON.stringify(legacyWallets));

    const loaded = await AsyncStorageUtilModule.AsyncStorageUtil.getItem('wallets');
    assert.strictEqual(loaded.length, 2);
    assert.strictEqual(loaded[0].mnemonic, TEST_MNEMONIC);
    assert.strictEqual(loaded[0].seed, 'deadbeefcafebabe');
    assert.strictEqual(loaded[1].mnemonic, '1');

    // Underlying AsyncStorage must now hold encrypted ciphertext, not plaintext
    const rawAtRest = await mockAsyncStorage.getItem('wallets');
    assert(!rawAtRest.includes('abandon'), 'At-rest storage still contained plaintext mnemonic');
    assert(!rawAtRest.includes('deadbeefcafebabe'), 'At-rest storage still contained plaintext seed');
    const parsedAtRest = JSON.parse(rawAtRest);
    assert(parsedAtRest[0].mnemonic.startsWith('enc:v1:'));
    assert(parsedAtRest[0].seed.startsWith('enc:v1:'));
    assert.strictEqual(parsedAtRest[1].mnemonic, '1');

    // Simulate app upgrade where native ExpoSecureStore becomes available
    hardwareSecureStoreEnabled = true;
    SecureWalletStorage.__resetSecureStorageCacheForTests();
    const loadedAfterUpgrade = await AsyncStorageUtilModule.AsyncStorageUtil.getItem('wallets');
    assert.strictEqual(loadedAfterUpgrade[0].mnemonic, TEST_MNEMONIC);
    assert(
      hardwareSecureStore.has('metalet_master_key_v1'),
      'Master key should be promoted to ExpoSecureStore'
    );
    assert(
      !asyncStore.has('__metalet_ks_wrap_v1__'),
      'Fallback wrapped key should be removed after promotion'
    );
  });

  await test('Migrates legacy plaintext PIN, rejects 199333 backdoor, and enforces lockout cooldown', async () => {
    asyncStore.clear();
    hardwareSecureStore.clear();
    hardwareSecureStoreEnabled = true;
    SecureWalletStorage.__resetSecureStorageCacheForTests();

    // Simulate legacy plaintext PIN in AsyncStorage
    await mockAsyncStorage.setItem('wallet_password', '852963');

    // Backdoor "199333" must be rejected as an invalid attempt
    const backdoorAttempt = await SecureWalletStorage.verifyWalletPasswordWithRateLimit('199333');
    assert.strictEqual(backdoorAttempt.status, 'invalid');
    assert.strictEqual(backdoorAttempt.attemptsLeft, 4);

    // Confirm legacy PIN was migrated to PBKDF2 hash at rest
    const migratedRecord = await mockAsyncStorage.getItem('wallet_password');
    assert(migratedRecord.startsWith('pwd:v1:'), 'Legacy PIN was not hashed');
    assert(!migratedRecord.includes('852963'));

    // Correct PIN succeeds and resets failed counter
    const okRes = await SecureWalletStorage.verifyWalletPasswordWithRateLimit('852963');
    assert.strictEqual(okRes.status, 'ok');

    // Trigger 5 consecutive failures -> 30s lockout
    for (let i = 1; i <= 4; i++) {
      const r = await SecureWalletStorage.verifyWalletPasswordWithRateLimit('000000');
      assert.strictEqual(r.status, 'invalid');
      assert.strictEqual(r.attemptsLeft, 5 - i);
    }
    const fifth = await SecureWalletStorage.verifyWalletPasswordWithRateLimit('000000');
    assert.strictEqual(fifth.status, 'locked');
    assert(fifth.remainingSeconds >= 29 && fifth.remainingSeconds <= 30);

    // Even the correct PIN must remain blocked while locked
    const blockedCorrect = await SecureWalletStorage.verifyWalletPasswordWithRateLimit('852963');
    assert.strictEqual(blockedCorrect.status, 'locked');
  });

  console.log('\n=== 2. WalletUtils: Decimal-Exact Amount Conversions ===');

  await test('Eliminates IEEE-754 float truncation in parseToSat / parseToSpace / caculateToSatDecimal', async () => {
    // Previously Math.floor(0.00029 * 1e8) === 28999!
    assert.strictEqual(WalletUtils.parseToSat('0.00029'), 29000);
    assert.strictEqual(WalletUtils.parseToSat('0.29'), 29000000);
    assert.strictEqual(WalletUtils.parseToSat('0.00001'), 1000);
    assert.strictEqual(WalletUtils.parseToSat('1.00000001'), 100000001);
    assert.strictEqual(WalletUtils.parseToSpace('29000'), '0.00029000');
    assert.strictEqual(WalletUtils.caculateToSatDecimal('1.1', 8), '110000000');
    assert.strictEqual(WalletUtils.formatToDecimal('110000000', 8), '1.1');
  });

  console.log('\n=== 3. btcSendEngine: Fee Math, 1000-Sat Boundary, Sweep & 4-Script Signing ===');

  const dummyTxHexForP2pkh = (() => {
    const legacyWallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.Legacy,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const tx = new bitcoin.Transaction();
    tx.version = 2;
    tx.addInput(Buffer.alloc(32, 0x11), 0);
    tx.addOutput(Buffer.from(legacyWallet.getPayment().output), 100000);
    return { txId: tx.getId(), rawTx: tx.toHex(), address: legacyWallet.getAddress() };
  })();

  await test('Enforces strict 1000-sat UTXO filter & inscription exclusion', async () => {
    const rawUtxos = [
      { txId: 'a'.repeat(64), outputIndex: 0, satoshis: 546, confirmed: true },
      { txId: 'b'.repeat(64), outputIndex: 0, satoshis: 999, confirmed: true },
      { txId: 'c'.repeat(64), outputIndex: 0, satoshis: 1000, confirmed: true },
      {
        txId: 'd'.repeat(64),
        outputIndex: 0,
        satoshis: 10000,
        confirmed: true,
        inscriptions: [{ inscriptionId: 'insc1' }],
      },
    ];
    const filtered = btcSendEngine.filterSpendableBtcUtxos(rawUtxos);
    assert.strictEqual(filtered.length, 1);
    assert.strictEqual(filtered[0].satoshis, 1000);
  });

  await test('100,000 sat single UTXO: Max sweep uses 1-output fee & manual 100,000 throws exact Max guidance', async () => {
    const wallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.NativeSegwit,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const recipient = wallet.getAddress();
    const utxos = [{ txId: '1'.repeat(64), outputIndex: 0, satoshis: 100000, confirmed: true }];

    const maxPlan = btcSendEngine.calculateMaxBtcSend({
      utxos,
      feeRate: 10,
      scriptType: wallet.getScriptType(),
      network: bitcoin.networks.bitcoin,
      recipientAddress: recipient,
    });

    // 1-in-1-out P2WPKH -> P2WPKH: vsize = 110 vB -> fee = 1100 sats -> max = 98,900 sats
    assert.strictEqual(maxPlan.estimatedFee, 1100);
    assert.strictEqual(maxPlan.maxSatoshis, 98900);

    // Manually requesting 100,000 sats must throw BtcInsufficientFundsError with exact maxSatoshis = 98900
    let caughtErr = null;
    try {
      btcSendEngine.selectBtcUtxosForAmount({
        utxos,
        amountSatoshis: 100000,
        feeRate: 10,
        scriptType: wallet.getScriptType(),
        network: bitcoin.networks.bitcoin,
        recipientAddress: recipient,
        changeAddress: recipient,
      });
    } catch (err) {
      caughtErr = err;
    }
    assert(caughtErr instanceof btcSendEngine.BtcInsufficientFundsError);
    assert.strictEqual(caughtErr.maxSatoshis, 98900);
    assert.strictEqual(caughtErr.estimatedFee, 1100);

    // Sweeping 98,900 sats builds & signs a 1-output transaction with zero change
    const built = await btcSendEngine.buildAndSignBtcSend({
      wallet,
      utxos,
      recipientAddress: recipient,
      amountSatoshis: 98900,
      feeRate: 10,
    });
    assert.strictEqual(built.txOutputs.length, 1);
    assert.strictEqual(built.txOutputs[0].value, 98900);
    assert.strictEqual(built.fee, 1100);
    assert.strictEqual(built.changeSatoshis, 0);
  });

  await test('Never creates frozen 1..999 sat change across full boundary sweep [96500..98900]', async () => {
    const wallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.NativeSegwit,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const addr = wallet.getAddress();
    const utxos = [{ txId: '2'.repeat(64), outputIndex: 0, satoshis: 100000, confirmed: true }];

    for (let amt = 96500; amt <= 98900; amt += 17) {
      const plan = btcSendEngine.selectBtcUtxosForAmount({
        utxos,
        amountSatoshis: amt,
        feeRate: 10,
        scriptType: wallet.getScriptType(),
        network: bitcoin.networks.bitcoin,
        recipientAddress: addr,
        changeAddress: addr,
      });
      if (plan.hasChange) {
        assert(
          plan.changeSatoshis >= 1000,
          `Created frozen change ${plan.changeSatoshis} sats for amount ${amt}`
        );
      } else {
        assert.strictEqual(plan.changeSatoshis, 0);
      }
      assert.strictEqual(plan.amountSatoshis + plan.changeSatoshis + plan.feeSatoshis, 100000);
    }

    // Rejects < 1000 sat send amounts and accepts exact 1000 sats
    assert.throws(() =>
      btcSendEngine.selectBtcUtxosForAmount({
        utxos,
        amountSatoshis: 999,
        feeRate: 10,
        scriptType: wallet.getScriptType(),
        network: bitcoin.networks.bitcoin,
        recipientAddress: addr,
        changeAddress: addr,
      })
    );
    const minPlan = btcSendEngine.selectBtcUtxosForAmount({
      utxos,
      amountSatoshis: 1000,
      feeRate: 10,
      scriptType: wallet.getScriptType(),
      network: bitcoin.networks.bitcoin,
      recipientAddress: addr,
      changeAddress: addr,
    });
    assert.strictEqual(minPlan.amountSatoshis, 1000);
    assert(minPlan.changeSatoshis >= 1000);
  });

  await test('Multi-UTXO [50000, 50000] sending 98,000 sats succeeds without SDK negative-output crash', async () => {
    const wallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.NativeSegwit,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const addr = wallet.getAddress();
    const utxos = [
      { txId: '3'.repeat(64), outputIndex: 0, satoshis: 50000, confirmed: true },
      { txId: '4'.repeat(64), outputIndex: 1, satoshis: 50000, confirmed: true },
    ];
    const built = await btcSendEngine.buildAndSignBtcSend({
      wallet,
      utxos,
      recipientAddress: addr,
      amountSatoshis: 98000,
      feeRate: 10,
    });
    assert.strictEqual(built.txOutputs.length, 1);
    assert.strictEqual(built.txOutputs[0].value, 98000);
    assert.strictEqual(built.fee, 2000);
  });

  await test('Signs valid transactions across all 4 BTC script types (P2PKH, P2SH-P2WPKH, P2WPKH, P2TR)', async () => {
    const configs = [
      {
        label: 'P2PKH',
        addressType: AddressType.Legacy,
        utxo: {
          txId: dummyTxHexForP2pkh.txId,
          outputIndex: 0,
          satoshis: 100000,
          confirmed: true,
        },
        fetchRawTx: async (id) => {
          assert.strictEqual(id, dummyTxHexForP2pkh.txId);
          return dummyTxHexForP2pkh.rawTx;
        },
      },
      {
        label: 'P2SH-P2WPKH',
        addressType: AddressType.NestedSegwit,
        utxo: { txId: '5'.repeat(64), outputIndex: 0, satoshis: 100000, confirmed: true },
      },
      {
        label: 'P2WPKH',
        addressType: AddressType.NativeSegwit,
        utxo: { txId: '6'.repeat(64), outputIndex: 0, satoshis: 100000, confirmed: true },
      },
      {
        label: 'P2TR',
        addressType: AddressType.Taproot,
        utxo: { txId: '7'.repeat(64), outputIndex: 0, satoshis: 100000, confirmed: true },
      },
    ];

    for (const cfg of configs) {
      const wallet = new BtcWallet({
        coinType: CoinType.BTC,
        addressType: cfg.addressType,
        addressIndex: 0,
        network: 'livenet',
        mnemonic: TEST_MNEMONIC,
      });
      const built = await btcSendEngine.buildAndSignBtcSend({
        wallet,
        utxos: [cfg.utxo],
        recipientAddress: wallet.getAddress(),
        amountSatoshis: 25000,
        feeRate: 12,
        fetchRawTx: cfg.fetchRawTx,
      });
      const parsedTx = bitcoin.Transaction.fromHex(built.rawTx);
      const actualVSize = parsedTx.virtualSize();
      assert.strictEqual(parsedTx.ins.length, 1, `${cfg.label} input count`);
      assert.strictEqual(parsedTx.outs.length, 2, `${cfg.label} output count`);
      assert(
        built.fee >= actualVSize * 12,
        `${cfg.label} fee ${built.fee} below required ${actualVSize * 12}`
      );
    }
  });

  console.log('\n=== 4. DogeCoinWallet: Unit Normalization, Base58Check & Multi-Input ECDSA Verification ===');

  await test('Normalizes small integer koinu without 1e8 inflation & validates Base58Check addresses', async () => {
    // 500,000 koinu = 0.005 DOGE (<= 1e6); previously inflated 10^8x to 500,000 DOGE!
    assert.strictEqual(DogeModule.normalizeToSatoshi(500000), 500000);
    assert.strictEqual(DogeModule.normalizeToSatoshi(100000), 100000);
    assert.strictEqual(DogeModule.normalizeToSatoshi('500000'), 500000);
    // Exact decimal string conversion without float truncation (0.29 * 1e8 = 29000000)
    assert.strictEqual(DogeModule.normalizeToSatoshi('0.29'), 29000000);

    await mockAsyncStorage.setItem('net_wallet_network_key', 'mainnet');
    const dogeWallet = new DogeModule.DogeCoinWallet(TEST_MNEMONIC);
    const addr = await dogeWallet.getAddress();
    assert(addr.startsWith('D'), `Expected mainnet D... address, got ${addr}`);
    assert.strictEqual(DogeModule.isValidDogeAddress(addr, 'livenet'), true);
    assert.strictEqual(DogeModule.isValidDogeAddress(addr, 'testnet'), false);

    // Corrupt last character (checksum mismatch)
    const badChar = addr.endsWith('a') ? 'b' : 'a';
    const corrupted = addr.slice(0, -1) + badChar;
    assert.strictEqual(DogeModule.isValidDogeAddress(corrupted, 'livenet'), false);
    assert.strictEqual(
      DogeModule.isValidDogeAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'livenet'),
      false
    );
  });

  await test('Builds & cryptographically verifies multi-input DOGE tx and 1-output Max sweep', async () => {
    await mockAsyncStorage.setItem('net_wallet_network_key', 'mainnet');
    const dogeWallet = new DogeModule.DogeCoinWallet(TEST_MNEMONIC);
    const senderAddr = await dogeWallet.getAddress();
    const senderSpk = DogeModule.decodeDogeAddress(senderAddr, 'livenet').scriptPubKey;

    const mockUtxos = [
      { address: senderAddr, flag: '1', height: 5000000, outIndex: 0, value: 100_000_000, txid: 'a1'.repeat(32) },
      { address: senderAddr, flag: '2', height: 5000001, outIndex: 1, value: 100_000_000, txid: 'b2'.repeat(32) },
      { address: senderAddr, flag: '3', height: 5000002, outIndex: 2, value: 50_000_000, txid: 'c3'.repeat(32) },
    ];

    // Send 1.89 DOGE (189,000,000 koinu) -> requires all 3 inputs (200M < 189M + 0.374M? 200M >= 189M + 37.4M = 226.4M -> needs 3rd UTXO!)
    const sendRes = await dogeWallet.buildAndSignTxDetailed(senderAddr, 189_000_000, {
      utxos: mockUtxos,
    });
    assert.strictEqual(sendRes.amountSats, 189_000_000);
    assert(sendRes.changeSats >= DogeModule.DOGE_DUST_SATS);
    assert.strictEqual(sendRes.amountSats + sendRes.changeSats + sendRes.feeSats, 250_000_000);

    const parsedDogeTx = bitcoin.Transaction.fromHex(sendRes.rawTx);
    assert.strictEqual(parsedDogeTx.ins.length, 3);
    assert.strictEqual(parsedDogeTx.outs.length, 2);
    assert.strictEqual(parsedDogeTx.outs[0].value, 189_000_000);
    assert.strictEqual(parsedDogeTx.outs[1].value, sendRes.changeSats);

    // Cryptographically verify every input's ECDSA signature against legacy SIGHASH_ALL preimage
    for (let i = 0; i < parsedDogeTx.ins.length; i++) {
      const chunks = bitcoin.script.decompile(parsedDogeTx.ins[i].script);
      assert.strictEqual(chunks.length, 2);
      const sigWithType = chunks[0];
      const pubKeyBuf = chunks[1];
      assert.strictEqual(sigWithType[sigWithType.length - 1], 0x01);
      const derSig = sigWithType.subarray(0, sigWithType.length - 1);

      const sighash = parsedDogeTx.hashForSignature(
        i,
        Buffer.from(senderSpk),
        bitcoin.Transaction.SIGHASH_ALL
      );
      const compactSig = secp256k1.Signature.fromDER(bytesToHex(derSig)).toCompactRawBytes();
      const verified = secp256k1.verify(compactSig, sighash, pubKeyBuf);
      assert.strictEqual(verified, true, `DOGE input #${i} ECDSA signature failed verification`);
    }

    // Verify 1-output Max sweep
    const sweepRes = await dogeWallet.buildAndSignTxDetailed(senderAddr, 0, {
      isMax: true,
      utxos: mockUtxos,
    });
    const sweepTx = bitcoin.Transaction.fromHex(sweepRes.rawTx);
    assert.strictEqual(sweepTx.ins.length, 3);
    assert.strictEqual(sweepTx.outs.length, 1);
    assert.strictEqual(sweepRes.changeSats, 0);
    assert.strictEqual(sweepTx.outs[0].value + sweepRes.feeSats, 250_000_000);
  });

  console.log('\n=== 5. DApp WebView Security: URL Origin, ECDH Path Guard & SmallPay Mutex ===');

  await test('Blocks dangerous URI schemes and extracts real host overriding spoofed message.host', async () => {
    assert.strictEqual(urlSecurity.isAllowedWebViewUrl('javascript:alert(1)'), false);
    assert.strictEqual(urlSecurity.isAllowedWebViewUrl('file:///etc/passwd'), false);
    assert.strictEqual(urlSecurity.isAllowedWebViewUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.strictEqual(urlSecurity.isAllowedWebViewUrl('intent://scan/#Intent;end'), false);
    assert.strictEqual(urlSecurity.normalizeDappUrl('javascript:evil()'), null);

    // Real WebView URL host wins over query/spoofed host
    const realHost = urlSecurity.extractTrustedHostFromUrl(
      'https://Phish-Site.example.com:8443/dapp?host=orders.exchange'
    );
    assert.strictEqual(realHost, 'phish-site.example.com:8443');
  });

  await test('Restricts ECDH to m/100\'/... MetaID path and blocks BTC/MVC spending paths', async () => {
    // Seed an active wallet in AsyncStorage for getActiveWallet()
    const walletRecord = [
      {
        id: 'w-ecdh',
        name: 'ECDH Test',
        mnemonic: TEST_MNEMONIC,
        mvcTypes: [10001],
        accountsOptions: [{ id: 'acc-1', name: 'Account 1', addressIndex: 0 }],
      },
    ];
    await AsyncStorageUtilModule.AsyncStorageUtil.setItem(AsyncStorageUtilModule.wallets_key, walletRecord);
    await AsyncStorageUtilModule.AsyncStorageUtil.setItem(AsyncStorageUtilModule.CurrentWalletIDKey, 'w-ecdh');
    await AsyncStorageUtilModule.AsyncStorageUtil.setItem(AsyncStorageUtilModule.CurrentAccountIDKey, 'acc-1');

    const peerEc = new EC('p256');
    const peerKey = peerEc.genKeyPair();
    const peerPubHex = peerKey.getPublic().encode('hex', false);

    // Valid MetaID path succeeds
    const okEcdh = await ecdhAction.process({
      path: "m/100'/0'/0'/0/0",
      externalPubKey: peerPubHex,
    });
    assert.strictEqual(okEcdh.sharedSecret.length, 64);
    assert(okEcdh.ecdhPubKey.startsWith('04'));

    // Spending key paths (BIP84 BTC / BIP44 MVC) MUST be rejected
    await assert.rejects(
      () => ecdhAction.process({ path: "m/84'/0'/0'/0/0", externalPubKey: peerPubHex }),
      /only m\/100'/i
    );
    await assert.rejects(
      () => ecdhAction.process({ path: "m/44'/10001'/0'/0/0", externalPubKey: peerPubHex }),
      /only m\/100'/i
    );
  });

  await test('Serializes concurrent SmallPay calls so 24h 2,000,000-sat limit cannot be bypassed', async () => {
    const storage = AsyncStorageUtilModule.createStorage();
    await storage.set(autoPaymentConsts.EnabledAutoPaymentKey, true);
    await storage.set(autoPaymentConsts.AutoPaymentListKey, [{ host: 'show.now' }]);
    await storage.set(autoPaymentConsts.AutoPaymentHistoryKey, []);
    await storage.set(autoPaymentConsts.AutoPaymentAmountKey, 1000000);
    mockSmallPayTxCost = 600000;

    // Fire 5 concurrent 600,000-sat SmallPay requests simultaneously (total requested = 3,000,000 > 2,000,000 24h limit)
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        smallPayAction.process(
          { transactions: [{ txComposer: `tx_${idx}` }] },
          'show.now'
        )
      )
    );

    const succeeded = results.filter((r) => Array.isArray(r.payedTransactions));
    const rejected = results.filter((r) => r.status === 'error');
    assert.strictEqual(
      succeeded.length,
      3,
      `Expected at most 3 x 600,000 = 1,800,000 sats approved, got ${succeeded.length}`
    );
    assert.strictEqual(rejected.length, 2);

    const history = await storage.get(autoPaymentConsts.AutoPaymentHistoryKey, { defaultValue: [] });
    const total24hSpent = history.reduce((s, item) => s + item.cost, 0);
    assert.strictEqual(total24hSpent, 1800000);
    assert(total24hSpent <= autoPaymentConsts.AutoPayment24HLimit);
  });

  await test('Decodes PSBT inputs, outputs, and exact fee for both SegWit and Legacy PSBTs on livenet', async () => {
    const segwitWallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.NativeSegwit,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const builtSegwit = await btcSendEngine.buildAndSignBtcSend({
      wallet: segwitWallet,
      utxos: [{ txId: '7'.repeat(64), outputIndex: 0, satoshis: 50000, confirmed: true }],
      recipientAddress: segwitWallet.getAddress(),
      amountSatoshis: 20000,
      feeRate: 5,
    });
    const segwitSummary = psbtDetailModule.parsePsbtSummary(builtSegwit.psbtHex);
    assert.strictEqual(segwitSummary.error, undefined);
    assert.strictEqual(segwitSummary.totalInput, 50000);
    assert.strictEqual(segwitSummary.fee, builtSegwit.fee);
    assert.strictEqual(segwitSummary.inputs[0].address, segwitWallet.getAddress());

    const legacyWallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.Legacy,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const builtLegacy = await btcSendEngine.buildAndSignBtcSend({
      wallet: legacyWallet,
      utxos: [
        {
          txId: dummyTxHexForP2pkh.txId,
          outputIndex: 0,
          satoshis: 100000,
          confirmed: true,
          rawTx: dummyTxHexForP2pkh.rawTx,
        },
      ],
      recipientAddress: segwitWallet.getAddress(),
      amountSatoshis: 40000,
      feeRate: 5,
    });
    const legacySummary = psbtDetailModule.parsePsbtSummary(builtLegacy.psbtHex);
    assert.strictEqual(legacySummary.error, undefined);
    assert.strictEqual(legacySummary.totalInput, 100000);
    assert.strictEqual(legacySummary.fee, builtLegacy.fee);
    assert.strictEqual(legacySummary.inputs[0].address, legacyWallet.getAddress());
  });

  console.log('\n=== 6. DApp Bridge Compatibility Regressions (metaid.market & show.now) ===');

  await test('Preserves string, array, primitive, and plain-object DApp params without clobbering', async () => {
    // String param: metaid.market calls window.metaidwallet.btc.signMessage(challengeString)
    const challenge = 'Welcome to MetaID Market! Nonce: 123456';
    assert.strictEqual(dappBridge.normalizeDappParams(challenge), challenge);
    assert.strictEqual(dappBridge.normalizeDappParams('BTC'), 'BTC');
    assert.strictEqual(dappBridge.normalizeDappParams('livenet'), 'livenet');
    assert.strictEqual(dappBridge.normalizeDappParams(42), 42);
    assert.strictEqual(dappBridge.normalizeDappParams(false), false);

    // Array param must stay an Array (not { "0": ..., "1": ... })
    const arr = [{ txComposer: 'abc' }, { txComposer: 'def' }];
    const normalizedArr = dappBridge.normalizeDappParams(arr);
    assert(Array.isArray(normalizedArr), 'Array params must stay an Array');
    assert.notStrictEqual(normalizedArr, arr, 'Array params should be shallow-copied');
    assert.deepStrictEqual(normalizedArr, arr);

    // Plain object param is shallow-copied; null/undefined defaults to {}
    const obj = { psbtHex: 'deadbeef', options: { autoFinalized: true } };
    const normalizedObj = dappBridge.normalizeDappParams(obj);
    assert.notStrictEqual(normalizedObj, obj);
    assert.deepStrictEqual(normalizedObj, obj);
    assert.deepStrictEqual(dappBridge.normalizeDappParams(undefined), {});
    assert.deepStrictEqual(dappBridge.normalizeDappParams(null), {});

    // Connect icon attachment handles both object and non-object params safely
    assert.deepStrictEqual(
      dappBridge.attachConnectIcon({ logo: 'https://metaid.market/logo.png' }, 'https://metaid.market/favicon.ico'),
      { logo: 'https://metaid.market/logo.png', icon: 'https://metaid.market/favicon.ico' }
    );
    assert.deepStrictEqual(
      dappBridge.attachConnectIcon('unexpected-string', 'https://metaid.market/favicon.ico'),
      { icon: 'https://metaid.market/favicon.ico' }
    );

    // Real BtcWallet.signMessage works with the normalized challenge string
    const btcWallet = new BtcWallet({
      coinType: CoinType.BTC,
      addressType: AddressType.NativeSegwit,
      addressIndex: 0,
      network: 'livenet',
      mnemonic: TEST_MNEMONIC,
    });
    const sig = btcWallet.signMessage(dappBridge.normalizeDappParams(challenge), 'base64');
    assert.strictEqual(typeof sig, 'string');
    assert(sig.length > 40, 'Expected non-empty base64 BTC message signature');

    // ComponentA displays string message in Request Details and does not crash on arrays/null
    const strDetails = componentAModule.extractReadableDetails(challenge);
    assert.strictEqual(strDetails.length, 1);
    assert.strictEqual(strDetails[0].label, 'Message');
    assert.strictEqual(strDetails[0].value, challenge);
    assert.deepStrictEqual(componentAModule.extractReadableDetails(['a', 'b']), []);
    assert.deepStrictEqual(componentAModule.extractReadableDetails(null), []);
  });

  await test('Restores v3.5.10 DApp UX (no PIN gate, no query connect block, ECDH query, cancel/error shape)', async () => {
    // ECDH always runs as silent query (matching v3.5.10 & idchat 5s timeout)
    assert.strictEqual(dappBridge.resolveEffectiveActionType('ECDH', 'authorize'), 'query');
    assert.strictEqual(dappBridge.resolveEffectiveActionType('Pay', 'authorize'), 'authorize');

    // Cancel & error responses must NOT carry `error` so inject.js resolves { status } as in v3.5.10
    const cancelRes = dappBridge.buildCancelResponse();
    assert.deepStrictEqual(cancelRes, { status: 'canceled' });
    assert.strictEqual('error' in cancelRes, false);

    const errRes = dappBridge.buildErrorResponse('Insufficient funds');
    assert.deepStrictEqual(errRes, { status: 'Insufficient funds', info: 'Insufficient funds' });
    assert.strictEqual('error' in errRes, false);

    // WebsPage source must not enforce DApp PIN modal or query connection gate
    const websPageSrc = fs.readFileSync(path.join(repoRoot, 'src/webs/WebsPage.tsx'), 'utf8');
    assert(!websPageSrc.includes('PIN_REQUIRED_AUTHORIZE_ACTIONS'), 'DApp PIN gate should be removed');
    assert(!websPageSrc.includes('CONNECTION_REQUIRED_QUERIES'), 'Query connection gate should be removed');
    assert(!websPageSrc.includes('<VerifyModal'), 'WebsPage must not render VerifyModal');
    assert(websPageSrc.includes('extractTrustedHostFromUrl'), 'WebsPage must retain trusted-host extraction');

    // Navigation URL guard allows about:blank & http(s) while still blocking dangerous schemes
    assert.strictEqual(urlSecurity.isAllowedNavigationUrl('https://metaid.market/'), true);
    assert.strictEqual(urlSecurity.isAllowedNavigationUrl('about:blank'), true);
    assert.strictEqual(urlSecurity.isAllowedNavigationUrl('javascript:alert(1)'), false);
    assert.strictEqual(urlSecurity.isAllowedNavigationUrl('file:///etc/passwd'), false);
    assert.strictEqual(urlSecurity.isAllowedNavigationUrl('intent://scan/#Intent;end'), false);
  });

  await test('Matches legacy mixed-case AutoPayment hosts case-insensitively in SmallPay & AutoPaymentStatus', async () => {
    const storage = AsyncStorageUtilModule.createStorage();
    await storage.set(autoPaymentConsts.EnabledAutoPaymentKey, true);
    await storage.set(autoPaymentConsts.AutoPaymentListKey, [{ host: 'Show.Now' }]);
    await storage.set(autoPaymentConsts.AutoPaymentHistoryKey, []);
    await storage.set(autoPaymentConsts.AutoPaymentAmountKey, 10000);
    mockSmallPayTxCost = 1000;

    const status = await autoPaymentStatusAction.process('', 'show.now');
    assert.strictEqual(status.isApproved, true);

    const spRes = await smallPayAction.process(
      { transactions: [{ txComposer: 'tx_case_test' }] },
      'show.now'
    );
    assert(Array.isArray(spRes.payedTransactions), `Expected SmallPay approval, got ${JSON.stringify(spRes)}`);
  });

  console.log(`\nALL ${passed} RELEASE AUDIT VERIFICATION SUITES PASSED!`);
}

runAll().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
