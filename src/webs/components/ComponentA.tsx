import React, { useMemo } from "react";
import { Text, View } from "react-native";
import { prettifyAddress, prettifyBalance } from "@/lib/formatters";

interface DetailRow {
  label: string;
  value: string;
}

export function extractReadableDetails(rawParams: unknown): DetailRow[] {
  if (typeof rawParams === "string") {
    const trimmed = rawParams.trim();
    if (!trimmed) return [];
    return [
      {
        label: "Message",
        value: trimmed.length > 300 ? `${trimmed.slice(0, 300)}...` : trimmed,
      },
    ];
  }
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
    return [];
  }
  const paramsObj = rawParams as Record<string, any>;
  const rows: DetailRow[] = [];

  if (typeof paramsObj.toAddress === "string" && paramsObj.toAddress) {
    rows.push({ label: "Recipient", value: paramsObj.toAddress });
  }
  if (typeof paramsObj.recipient === "string" && paramsObj.recipient) {
    rows.push({ label: "Recipient", value: paramsObj.recipient });
  }
  if (typeof paramsObj.address === "string" && paramsObj.address) {
    rows.push({ label: "Address", value: paramsObj.address });
  }

  if (paramsObj.satoshis !== undefined && paramsObj.satoshis !== null) {
    const sats = Number(paramsObj.satoshis);
    rows.push({
      label: "Amount",
      value: Number.isFinite(sats)
        ? `${prettifyBalance(sats, "BTC")} (${sats} sats)`
        : String(paramsObj.satoshis),
    });
  } else if (paramsObj.amount !== undefined && paramsObj.amount !== null) {
    rows.push({ label: "Amount", value: String(paramsObj.amount) });
  }

  if (Array.isArray(paramsObj.receivers) && paramsObj.receivers.length > 0) {
    paramsObj.receivers.slice(0, 5).forEach((r: any, idx: number) => {
      if (r && typeof r === "object") {
        const addr = r.address
          ? r.address.length > 18
            ? prettifyAddress(r.address, 6)
            : r.address
          : "--";
        rows.push({
          label: `Receiver #${idx + 1}`,
          value: `${addr} (${r.amount ?? "--"})`,
        });
      }
    });
    if (paramsObj.receivers.length > 5) {
      rows.push({
        label: "More Receivers",
        value: `+${paramsObj.receivers.length - 5} more`,
      });
    }
  }

  if (typeof paramsObj.tick === "string" && paramsObj.tick) {
    rows.push({ label: "Token Tick", value: paramsObj.tick });
  }
  if (typeof paramsObj.tokenName === "string" && paramsObj.tokenName) {
    rows.push({ label: "Token", value: paramsObj.tokenName });
  }
  if (typeof paramsObj.mrc20Id === "string" && paramsObj.mrc20Id) {
    rows.push({
      label: "MRC20 ID",
      value:
        paramsObj.mrc20Id.length > 20
          ? prettifyAddress(paramsObj.mrc20Id, 8)
          : paramsObj.mrc20Id,
    });
  }
  if (typeof paramsObj.genesis === "string" && paramsObj.genesis) {
    rows.push({
      label: "Genesis",
      value:
        paramsObj.genesis.length > 20
          ? prettifyAddress(paramsObj.genesis, 8)
          : paramsObj.genesis,
    });
  }

  if (Array.isArray(paramsObj.transactions)) {
    rows.push({
      label: "Transactions",
      value: `${paramsObj.transactions.length} transaction(s)`,
    });
    const firstMsg = paramsObj.transactions.find(
      (t: any) => typeof t?.message === "string" && t.message
    )?.message;
    if (firstMsg) {
      rows.push({
        label: "Purpose",
        value: firstMsg.length > 120 ? `${firstMsg.slice(0, 120)}...` : firstMsg,
      });
    }
  }

  if (typeof paramsObj.message === "string" && paramsObj.message) {
    const msg = paramsObj.message;
    rows.push({
      label: "Message",
      value: msg.length > 300 ? `${msg.slice(0, 300)}...` : msg,
    });
  }
  if (typeof paramsObj.text === "string" && paramsObj.text) {
    const txt = paramsObj.text;
    rows.push({
      label: "Message",
      value: txt.length > 300 ? `${txt.slice(0, 300)}...` : txt,
    });
  }

  const feeRate =
    paramsObj.feeRate ?? paramsObj.options?.feeRate ?? paramsObj.feeb;
  if (feeRate !== undefined && feeRate !== null && feeRate !== "") {
    rows.push({ label: "Fee Rate", value: `${feeRate}` });
  }

  if (typeof paramsObj.network === "string" && paramsObj.network) {
    rows.push({ label: "Target Network", value: paramsObj.network });
  }

  if (typeof paramsObj.externalPubKey === "string" && paramsObj.externalPubKey) {
    rows.push({
      label: "Derivation Path",
      value: String(paramsObj.path || "m/100'/0'/0'/0/0"),
    });
    rows.push({
      label: "Peer Public Key",
      value: prettifyAddress(paramsObj.externalPubKey, 8),
    });
  }

  return rows;
}

export default ({
  children,
  params,
}: {
  children?: React.ReactNode;
  params?: unknown;
}) => {
  const detailRows = useMemo(() => extractReadableDetails(params), [params]);

  return (
    <View style={{ marginBottom: 8, gap: 12 }}>
      {children ? <View>{children}</View> : null}

      {detailRows.length > 0 && (
        <View
          style={{
            backgroundColor: "#FFFFFF",
            borderRadius: 8,
            padding: 12,
            borderWidth: 1,
            borderColor: "#E5E7EB",
            gap: 8,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: "#111827" }}>
            Request Details
          </Text>
          {detailRows.map((row, idx) => (
            <View
              key={idx}
              style={{
                gap: 2,
                paddingBottom: idx < detailRows.length - 1 ? 6 : 0,
                borderBottomWidth: idx < detailRows.length - 1 ? 1 : 0,
                borderBottomColor: "#F3F4F6",
              }}
            >
              <Text style={{ fontSize: 11, color: "#6B7280" }}>
                {row.label}
              </Text>
              <Text
                selectable
                style={{ fontSize: 12, color: "#111827", fontWeight: "500" }}
              >
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
};
