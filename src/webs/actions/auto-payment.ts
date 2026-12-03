export const EnabledAutoPaymentKey = "enabledAutoPayment";
export const AutoPaymentListKey = "autoPaymentList";
export const AutoPaymentAmountKey = "autoPaymentAmount";
export const AutoPaymentAdd = "AutoPaymentAdd";
export const AutoPaymentHistoryKey = "autoPaymentHistory";
export const AutoPayment24HLimit = 2000000;

import { createStorage } from "@/utils/AsyncStorageUtil";
import { sanitizeDappIconUrl } from "../utils/urlSecurity";

export async function process({ logo }: { logo?: string }, host: string) {
  if (!host) {
    throw new Error("Invalid host for auto-payment");
  }
  const storage = createStorage();

  const isEnabled = await storage.get(EnabledAutoPaymentKey, {
    defaultValue: true,
  });
  if (!isEnabled) {
    throw new Error("Auto payment is not enabled");
  }
  const list: { logo?: string; host: string }[] = await storage.get(
    AutoPaymentListKey,
    { defaultValue: [] }
  );
  const normalizedHost = String(host || "").trim().toLowerCase();
  const autoPaymentList = Array.isArray(list) ? [...list] : [];
  const cleanLogo = sanitizeDappIconUrl(logo);
  const existingIdx = autoPaymentList.findIndex(
    (item) => String(item?.host || "").trim().toLowerCase() === normalizedHost
  );
  if (existingIdx >= 0) {
    autoPaymentList[existingIdx] = {
      host: normalizedHost,
      logo: cleanLogo || autoPaymentList[existingIdx].logo,
    };
  } else {
    autoPaymentList.push({ logo: cleanLogo, host: normalizedHost });
  }
  await storage.set(AutoPaymentListKey, autoPaymentList);
  return {
    message: "Auto payment approved",
  };
}
