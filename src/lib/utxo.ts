import { UTXO } from "@/queries/utxos";
import { createStorage } from "@/utils/AsyncStorageUtil";

const storage = createStorage();

const SAFE_UTXO_LIST = "SAFE_UTXO_LIST";

const getSafeUnspentOutputsObj = async () => {
  return await storage.get<{ [address: string]: string[] }>(SAFE_UTXO_LIST, {
    defaultValue: {},
  });
};

const setSafeUnspentOutputsObj = async (safeUnspentOutputsObj: {
  [address: string]: string[];
}) => {
  await storage.set(SAFE_UTXO_LIST, safeUnspentOutputsObj);
};

export const getSafeUnspentOutputsSet = async (
  address: string
): Promise<Set<string>> => {
  const safeUnspentOutputsObj = await getSafeUnspentOutputsObj();
  return new Set(safeUnspentOutputsObj[address] || []);
};

export const getSafeUtxos = async (address: string, utxos: UTXO[]) => {
  const safeSet = await getSafeUnspentOutputsSet(address);
  return utxos.filter(
    (utxo) =>
      utxo.confirmed || safeSet.has(`${utxo.txId}:${utxo.outputIndex}`)
  );
};

export const addSafeUtxo = async (address: string, unspentOutput: string) => {
  const safeUnspentOutputsObj = await getSafeUnspentOutputsObj();
  const safeUnspentOutputs = safeUnspentOutputsObj[address] || [];
  if (!safeUnspentOutputs.includes(unspentOutput)) {
    safeUnspentOutputs.push(unspentOutput);
    // Bound history per address to avoid unbounded AsyncStorage growth
    if (safeUnspentOutputs.length > 500) {
      safeUnspentOutputs.splice(0, safeUnspentOutputs.length - 500);
    }
    safeUnspentOutputsObj[address] = safeUnspentOutputs;
    await setSafeUnspentOutputsObj(safeUnspentOutputsObj);
  }
};
