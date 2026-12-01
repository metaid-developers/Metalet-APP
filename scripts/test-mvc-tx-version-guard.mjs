import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { Buffer } = require("buffer");
const CryptoJS = require("crypto-js");
const metaContract = require("meta-contract");
const { TxComposer, mvc } = metaContract;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const TEST_ROOT_PATH = "m/44'/10001'/0'";
const TEST_FULL_PATH = `${TEST_ROOT_PATH}/0/0`;

const testHdKey = mvc.Mnemonic.fromString(TEST_MNEMONIC).toHDPrivateKey(
  "",
  "mainnet"
);
const testPrivateKey = testHdKey.deriveChild(TEST_FULL_PATH).privateKey;
const testAddress = testPrivateKey.toAddress("mainnet");
const testScriptHex = mvc.Script.buildPublicKeyHashOut(testAddress).toHex();

let sighashCalls = 0;
let sighashSignCalls = 0;
let ecdsaSignCalls = 0;

function resetSignCounters() {
  sighashCalls = 0;
  sighashSignCalls = 0;
  ecdsaSignCalls = 0;
}

const origSighash = mvc.Transaction.Sighash.sighash;
const origSighashSign = mvc.Transaction.Sighash.sign;
const origEcdsaSign = mvc.crypto.ECDSA.sign;

mvc.Transaction.Sighash.sighash = function (...args) {
  sighashCalls += 1;
  return origSighash.apply(this, args);
};
mvc.Transaction.Sighash.sign = function (...args) {
  sighashSignCalls += 1;
  return origSighashSign.apply(this, args);
};
mvc.crypto.ECDSA.sign = function (...args) {
  ecdsaSignCalls += 1;
  return origEcdsaSign.apply(this, args);
};

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(repoRoot, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {\n${outputText}\n})`,
    { filename: fullPath }
  );
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const mvcTxVersionModule = loadTsModule("src/lib/mvcTxVersion.ts", {
  "meta-contract": metaContract,
});
const { MIN_MVC_TX_VERSION, assertSupportedMvcTxVersion } = mvcTxVersionModule;

const sharedCryptoMocks = {
  buffer: { Buffer },
  "crypto-js": CryptoJS,
  "meta-contract": metaContract,
  "./mvcTxVersion": mvcTxVersionModule,
  "./metadata": {
    parseLocalTransaction: async () => ({ messages: [], outputIndex: null }),
  },
  "@/lib/network": {
    getNetwork: async () => "mainnet",
  },
  "@metalet/utxo-wallet-service": {
    Chain: { MVC: "mvc" },
  },
  "@/queries/utxos": {
    fetchUtxos: async () => [],
  },
  "@/queries/transaction": {
    getDefaultMVCTRate: async () => 1,
  },
  "./wallet": {
    getActiveWalletOnlyAccount: async () => ({ mnemonic: TEST_MNEMONIC }),
    getCurrentWallet: () => ({
      getPath: () => TEST_FULL_PATH,
      getAddress: () => testAddress.toString(),
      getPrivateKey: () => testPrivateKey.toWIF(),
    }),
  },
  "@/lib/config": {
    DERIVE_MAX_DEPTH: 10,
    FEEB: 1,
    P2PKH_UNLOCK_SIZE: 148,
  },
  "@/webs/actions/lib/authorize/unlockP2PKHInput": {},
  "@/wallet/wallet": {
    getMvcRootPath: async () => TEST_ROOT_PATH,
  },
};

const cryptoModule = loadTsModule("src/lib/crypto.ts", sharedCryptoMocks);
const cryptoTsimModule = loadTsModule(
  "src/lib/crypto-tsim.ts",
  sharedCryptoMocks
);

function buildUnsignedMvcTxHex(versionHexLE, prevTxIdHex = "11".repeat(32)) {
  const tx = new mvc.Transaction()
    .from({
      txId: prevTxIdHex,
      outputIndex: 0,
      script: testScriptHex,
      satoshis: 10000,
    })
    .to(testAddress, 9000);
  const rawHex = tx.toString();
  return versionHexLE + rawHex.slice(8);
}

function buildToSignItem(versionHexLE, prevTxIdHex = "11".repeat(32)) {
  return {
    txHex: buildUnsignedMvcTxHex(versionHexLE, prevTxIdHex),
    scriptHex: testScriptHex,
    inputIndex: 0,
    satoshis: 10000,
  };
}

let passed = 0;
async function runCase(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  await runCase("MIN_MVC_TX_VERSION equals 10", async () => {
    assert.equal(MIN_MVC_TX_VERSION, 10);
  });

  await runCase("assertSupportedMvcTxVersion allows version 10 and 11", async () => {
    for (const [expectedVersion, prefix] of [
      [10, "0a000000"],
      [11, "0b000000"],
    ]) {
      const tx = new mvc.Transaction(buildUnsignedMvcTxHex(prefix));
      assert.equal(tx.version, expectedVersion);
      assert.doesNotThrow(() => assertSupportedMvcTxVersion(tx));
    }
  });

  await runCase(
    "assertSupportedMvcTxVersion rejects versions 2, 1, 0, -1 (ffffffff), -2 (feffffff)",
    async () => {
      const rejectedCases = [
        [2, "02000000"],
        [1, "01000000"],
        [0, "00000000"],
        [-1, "ffffffff"],
        [-2, "feffffff"],
      ];

      for (const [expectedVersion, prefix] of rejectedCases) {
        const tx = new mvc.Transaction(buildUnsignedMvcTxHex(prefix));
        assert.equal(tx.version, expectedVersion);
        assert.throws(
          () => assertSupportedMvcTxVersion(tx),
          (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /Unsupported MVC transaction version/);
            assert.match(err.message, /minimum required version is 10/);
            assert.ok(err.message.includes(String(expectedVersion)));
            return true;
          }
        );
      }
    }
  );

  for (const [moduleName, mod] of [
    ["src/lib/crypto.ts", cryptoModule],
    ["src/lib/crypto-tsim.ts", cryptoTsimModule],
  ]) {
    await runCase(
      `${moduleName}: signTransaction allows version 10 and 11 (sign and preview paths)`,
      async () => {
        for (const prefix of ["0a000000", "0b000000"]) {
          const item = buildToSignItem(prefix);

          resetSignCounters();
          const sigRes = await mod.signTransaction(item, false);
          assert.ok(sigRes.sig);
          assert.ok(sigRes.txid);
          assert.equal(sighashCalls, 1);
          assert.equal(ecdsaSignCalls, 1);

          resetSignCounters();
          const previewRes = await mod.signTransaction(item, true);
          assert.ok(previewRes.txHex);
          assert.ok(previewRes.txid);
          assert.equal(sighashCalls, 1);
          assert.equal(ecdsaSignCalls, 1);
        }
      }
    );

    await runCase(
      `${moduleName}: signTransaction rejects version 2, 1, 0, -1, -2 before any signing`,
      async () => {
        const rejectedCases = [
          [2, "02000000"],
          [1, "01000000"],
          [0, "00000000"],
          [-1, "ffffffff"],
          [-2, "feffffff"],
        ];

        for (const [expectedVersion, prefix] of rejectedCases) {
          for (const returnsTransaction of [false, true]) {
            resetSignCounters();
            await assert.rejects(
              () =>
                mod.signTransaction(
                  buildToSignItem(prefix),
                  returnsTransaction
                ),
              (err) => {
                assert.ok(err instanceof Error);
                assert.match(err.message, /Unsupported MVC transaction version/);
                assert.match(err.message, /minimum required version is 10/);
                assert.ok(err.message.includes(String(expectedVersion)));
                return true;
              }
            );
            assert.equal(
              sighashCalls,
              0,
              `sighash should not run for version ${expectedVersion}`
            );
            assert.equal(
              ecdsaSignCalls,
              0,
              `ECDSA.sign should not run for version ${expectedVersion}`
            );
          }
        }
      }
    );

    await runCase(
      `${moduleName}: signTransactions allows [v10, v11] including chained dependency`,
      async () => {
        const parentItem = buildToSignItem("0a000000", "22".repeat(32));
        const parentUnsignedTxid = new mvc.Transaction(parentItem.txHex).id;
        const childItem = buildToSignItem("0b000000", parentUnsignedTxid);

        resetSignCounters();
        const signed = await mod.signTransactions([parentItem, childItem]);
        assert.equal(signed.length, 2);
        assert.equal(sighashSignCalls, 2);
        const signedChildTx = new mvc.Transaction(signed[1].txHex);
        assert.equal(
          signedChildTx.inputs[0].prevTxId.toString("hex"),
          signed[0].txid
        );
      }
    );

    await runCase(
      `${moduleName}: signTransactions fail-fast on [v10, v2] before any signing occurs`,
      async () => {
        const batch = [
          buildToSignItem("0a000000", "33".repeat(32)),
          buildToSignItem("02000000", "44".repeat(32)),
        ];

        resetSignCounters();
        await assert.rejects(
          () => mod.signTransactions(batch),
          (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /Unsupported MVC transaction version 2/);
            assert.match(err.message, /minimum required version is 10/);
            return true;
          }
        );
        assert.equal(
          sighashSignCalls,
          0,
          "no Sighash.sign call may occur before batch validation completes"
        );
        assert.equal(
          sighashCalls,
          0,
          "no Sighash.sighash call may occur before batch validation completes"
        );
        assert.equal(
          ecdsaSignCalls,
          0,
          "no ECDSA.sign call may occur before batch validation completes"
        );
      }
    );

    await runCase(
      `${moduleName}: signTransactions fail-fast on [v10, v-1 (ffffffff)] before any signing occurs`,
      async () => {
        const batch = [
          buildToSignItem("0a000000", "55".repeat(32)),
          buildToSignItem("ffffffff", "66".repeat(32)),
        ];

        resetSignCounters();
        await assert.rejects(
          () => mod.signTransactions(batch),
          (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /Unsupported MVC transaction version -1/);
            assert.match(err.message, /minimum required version is 10/);
            return true;
          }
        );
        assert.equal(sighashSignCalls, 0);
        assert.equal(sighashCalls, 0);
        assert.equal(ecdsaSignCalls, 0);
      }
    );
  }

  await runCase(
    "TxComposer.deserialize restores version 10 even if JSON was tampered to version 2",
    async () => {
      const composer = new TxComposer();
      composer.appendP2PKHInput({
        address: testAddress,
        txId: "77".repeat(32),
        outputIndex: 0,
        satoshis: 10000,
      });
      composer.appendP2PKHOutput({
        address: testAddress,
        satoshis: 9000,
      });

      const parsed = JSON.parse(composer.serialize());
      assert.equal(parsed.tx.version, 10);
      parsed.tx.version = 2;

      const deserialized = TxComposer.deserialize(JSON.stringify(parsed));
      assert.equal(deserialized.tx.version, 10);
      assert.doesNotThrow(() => assertSupportedMvcTxVersion(deserialized.tx));
    }
  );

  console.log(`\nAll ${passed} MVC tx version guard tests passed.`);
} finally {
  mvc.Transaction.Sighash.sighash = origSighash;
  mvc.Transaction.Sighash.sign = origSighashSign;
  mvc.crypto.ECDSA.sign = origEcdsaSign;
}
