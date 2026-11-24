import React, { useMemo } from "react";
import { Text, View } from "react-native";
import { prettifyAddress, prettifyBalance } from "@/lib/formatters";

interface DetailRow {
  label: string;
  value: string;
}

function extractReadableDetails(rawParams: Record<string, any> | undefined): DetailRow[] {
  if (!rawParams || typeof rawParams !== "object") return [];
  const rows: DetailRow[] = [];

  if (typeof rawParams.toAddress === "string" && rawParams.toAddress) {
    rows.push({ label: "Recipient", value: rawParams.toAddress });
  }
  if (typeof rawParams.recipient === "string" && rawParams.recipient) {
    rows.push({ label: "Recipient", value: rawParams.recipient });
  }
  if (typeof rawParams.address === "string" && rawParams.address) {
    rows.push({ label: "Address", value: rawParams.address });
  }

  if (rawParams.satoshis !== undefined && rawParams.satoshis !== null) {
    const sats = Number(rawParams.satoshis);
    rows.push({
      label: "Amount",
      value: Number.isFinite(sats)
        ? `${prettifyBalance(sats, "BTC")} (${sats} sats)`
        : String(rawParams.satoshis),
    });
  } else if (rawParams.amount !== undefined && rawParams.amount !== null) {
    rows.push({ label: "Amount", value: String(rawParams.amount) });
  }

  if (Array.isArray(rawParams.receivers) && rawParams.receivers.length > 0) {
    rawParams.receivers.slice(0, 5).forEach((r: any, idx: number) => {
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
    if (rawParams.receivers.length > 5) {
      rows.push({
        label: "More Receivers",
        value: `+${rawParams.receivers.length - 5} more`,
      });
    }
  }

  if (typeof rawParams.tick === "string" && rawParams.tick) {
    rows.push({ label: "Token Tick", value: rawParams.tick });
  }
  if (typeof rawParams.tokenName === "string" && rawParams.tokenName) {
    rows.push({ label: "Token", value: rawParams.tokenName });
  }
  if (typeof rawParams.mrc20Id === "string" && rawParams.mrc20Id) {
    rows.push({
      label: "MRC20 ID",
      value:
        rawParams.mrc20Id.length > 20
          ? prettifyAddress(rawParams.mrc20Id, 8)
          : rawParams.mrc20Id,
    });
  }
  if (typeof rawParams.genesis === "string" && rawParams.genesis) {
    rows.push({
      label: "Genesis",
      value:
        rawParams.genesis.length > 20
          ? prettifyAddress(rawParams.genesis, 8)
          : rawParams.genesis,
    });
  }

  if (Array.isArray(rawParams.transactions)) {
    rows.push({
      label: "Transactions",
      value: `${rawParams.transactions.length} transaction(s)`,
    });
    const firstMsg = rawParams.transactions.find(
      (t: any) => typeof t?.message === "string" && t.message
    )?.message;
    if (firstMsg) {
      rows.push({
        label: "Purpose",
        value: firstMsg.length > 120 ? `${firstMsg.slice(0, 120)}...` : firstMsg,
      });
    }
  }

  if (typeof rawParams.message === "string" && rawParams.message) {
    const msg = rawParams.message;
    rows.push({
      label: "Message",
      value: msg.length > 300 ? `${msg.slice(0, 300)}...` : msg,
    });
  }
  if (typeof rawParams.text === "string" && rawParams.text) {
    const txt = rawParams.text;
    rows.push({
      label: "Message",
      value: txt.length > 300 ? `${txt.slice(0, 300)}...` : txt,
    });
  }

  const feeRate =
    rawParams.feeRate ?? rawParams.options?.feeRate ?? rawParams.feeb;
  if (feeRate !== undefined && feeRate !== null && feeRate !== "") {
    rows.push({ label: "Fee Rate", value: `${feeRate}` });
  }

  if (typeof rawParams.network === "string" && rawParams.network) {
    rows.push({ label: "Target Network", value: rawParams.network });
  }

  if (typeof rawParams.externalPubKey === "string" && rawParams.externalPubKey) {
    rows.push({
      label: "Derivation Path",
      value: String(rawParams.path || "m/100'/0'/0'/0/0"),
    });
    rows.push({
      label: "Peer Public Key",
      value: prettifyAddress(rawParams.externalPubKey, 8),
    });
  }

  return rows;
}

export default ({
  children,
  params,
}: {
  children?: React.ReactNode;
  params?: Record<string, any>;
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
