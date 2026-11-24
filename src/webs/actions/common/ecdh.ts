import { ec as EC } from "elliptic";
import { Buffer } from "buffer";
import { getNetwork } from "@/lib/network";
import { getActiveWallet } from "@/lib/wallet";
import {
  AddressType,
  BaseWallet,
  ScriptType,
} from "@metalet/utxo-wallet-service";

// Strictly restrict ECDH key derivation to the dedicated MetaID 100' purpose tree
// so spending keys (BIP44/49/84/86/10001) can never be used on NIST P-256.
const SAFE_ECDH_PATH_REGEX = /^m\/100'(\/\d+'?){0,8}$/;
const UNCOMPRESSED_PUBKEY_HEX_REGEX = /^04[0-9a-fA-F]{128}$/;

export async function process({
  path = "m/100'/0'/0'/0/0",
  externalPubKey,
}: {
  path?: string;
  externalPubKey: string;
}) {
  const normalizedPath = (path || "m/100'/0'/0'/0/0").trim();
  if (!SAFE_ECDH_PATH_REGEX.test(normalizedPath)) {
    throw new Error(
      "Invalid ECDH derivation path: only m/100'/... MetaID paths are permitted."
    );
  }

  if (
    !externalPubKey ||
    typeof externalPubKey !== "string" ||
    !UNCOMPRESSED_PUBKEY_HEX_REGEX.test(externalPubKey.trim())
  ) {
    throw new Error(
      "Invalid externalPubKey format. Expected 65-byte uncompressed hex public key."
    );
  }

  const cleanExternalPubKey = externalPubKey.trim();
  const network = getNetwork();
  const activeWallet = await getActiveWallet();
  const mnemonic = activeWallet.mnemonic;
  if (!mnemonic || mnemonic === "1") {
    throw new Error("Current wallet does not have signing keys available.");
  }

  const wallet = new BaseWallet({
    // @ts-ignore
    path: normalizedPath,
    network,
    mnemonic,
    addressIndex: 0,
    scriptType: ScriptType.P2PKH,
    addressType: AddressType.Legacy,
  });

  const privateKey = wallet.getPrivateKeyBuffer();
  if (!privateKey || privateKey.length !== 32) {
    throw new Error("Invalid private key format.");
  }

  const ec = new EC("p256");
  const keyPair = ec.keyFromPrivate(privateKey);
  const pubKeyObj = ec.keyFromPublic(cleanExternalPubKey, "hex");
  const isValidPoint = ec.curve.validate(pubKeyObj.getPublic());
  if (!isValidPoint) {
    throw new Error("Invalid external public key point.");
  }

  const sharedKey = keyPair.derive(pubKeyObj.getPublic());
  const sharedSecret = ec.hash().update(sharedKey.toArray()).digest("hex");

  return {
    externalPubKey: cleanExternalPubKey,
    sharedSecret,
    ecdhPubKey: keyPair.getPublic().encode("hex", false),
    creatorPubkey: wallet.getPublicKey().toString("hex"),
  };
}
