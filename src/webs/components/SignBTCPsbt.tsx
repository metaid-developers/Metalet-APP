import React, { useMemo, useState } from "react";
import PsbtDetail, { parsePsbtSummary } from "../commons/PsbtDetail";
import { Text, View, TouchableOpacity } from "react-native";
import { prettifyAddress, prettifyBalance } from "@/lib/formatters";
import { useData } from "@/hooks/MyProvider";
import { useTranslation } from "react-i18next";
import { themeColor } from "@/constant/Constants";

export default ({
  children,
  params,
}: {
  children?: React.ReactNode;
  params?: { psbtHex?: string; options?: Record<string, unknown> };
}) => {
  const [visible, setVisible] = useState(false);
  const { btcAddress } = useData();
  const { t } = useTranslation();
  const psbtHex = params?.psbtHex || "";
  const summary = useMemo(() => parsePsbtSummary(psbtHex), [psbtHex]);

  return (
    <View style={{ marginBottom: 8, gap: 12 }}>
      {children ? <View>{children}</View> : null}

      {summary.error ? (
        <View
          style={{
            padding: 12,
            borderRadius: 8,
            backgroundColor: "#FEF2F2",
            borderWidth: 1,
            borderColor: "#FECACA",
          }}
        >
          <Text style={{ color: "#B91C1C", fontSize: 13, fontWeight: "600" }}>
            Warning: Unable to decode PSBT preview
          </Text>
          <Text style={{ color: "#991B1B", fontSize: 12, marginTop: 4 }}>
            {summary.error}
          </Text>
        </View>
      ) : (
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
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#111827" }}>
            PSBT Summary
          </Text>

          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12, color: "#6B7280", fontWeight: "500" }}>
              Outputs ({summary.outputs.length})
            </Text>
            {summary.outputs.map((out, idx) => {
              const isSelfChange =
                Boolean(btcAddress) && out.address === btcAddress;
              return (
                <View
                  key={idx}
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    backgroundColor: "#F9FAFB",
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                  }}
                >
                  <Text style={{ fontSize: 12, color: "#374151", flex: 1 }}>
                    {out.address.length > 16
                      ? prettifyAddress(out.address, 6)
                      : out.address}
                    {isSelfChange ? " (You)" : ""}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: isSelfChange ? "#059669" : "#111827",
                    }}
                  >
                    {prettifyBalance(out.value, "BTC")}
                  </Text>
                </View>
              );
            })}
          </View>

          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: "#F3F4F6",
              paddingTop: 8,
              gap: 4,
            }}
          >
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Text style={{ fontSize: 12, color: "#6B7280" }}>
                Inputs ({summary.inputs.length})
              </Text>
              <Text style={{ fontSize: 12, color: "#111827" }}>
                {summary.allInputsHaveValue
                  ? prettifyBalance(summary.totalInput, "BTC")
                  : "--"}
              </Text>
            </View>
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Text style={{ fontSize: 12, color: "#6B7280" }}>
                Network Fee
              </Text>
              <Text
                style={{ fontSize: 12, fontWeight: "600", color: themeColor }}
              >
                {summary.fee !== null
                  ? `${prettifyBalance(summary.fee, "BTC")} (${summary.fee} sats)`
                  : "--"}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            onPress={() => setVisible(true)}
            style={{
              marginTop: 4,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: "#EEF2FF",
              alignItems: "center",
            }}
          >
            <Text
              style={{ fontSize: 12, fontWeight: "600", color: themeColor }}
            >
              {t("w_view_tx_details")}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <PsbtDetail
        psbtHex={psbtHex}
        symbol="BTC"
        visible={visible}
        close={() => setVisible(false)}
      />
    </View>
  );
};
