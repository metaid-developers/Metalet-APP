import { mvc } from "meta-contract";

export const MIN_MVC_TX_VERSION = 10;

export function assertSupportedMvcTxVersion(
  tx: mvc.Transaction,
  minVersion: number = MIN_MVC_TX_VERSION
): void {
  const version = Number(tx.version);
  if (!Number.isInteger(version) || version < minVersion) {
    throw new Error(
      `Unsupported MVC transaction version ${tx.version}; minimum required version is ${minVersion}.`
    );
  }
}
