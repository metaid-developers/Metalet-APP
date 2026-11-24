import { Psbt, Transaction, address as btcAddress, Network } from "bitcoinjs-lib";
import React, { useMemo } from "react";
import { getBtcNetwork } from "@/lib/network";
import { SafeAreaView } from "react-native-safe-area-context";
import ChevronLeftIcon from "@/components/icons/ChevronLeftIcon";
import { prettifyAddress, prettifyBalance } from "@/lib/formatters";
import ChevronDoubleRightIcon from "@/components/icons/ChevronDoubleRightIcon";
import { Text, View, TouchableOpacity, Modal, ScrollView } from "react-native";
import { ensureBtcEccInitialized } from "@/wallet/btcSendEngine";

function getAddressFromScript(script: Buffer, network: Network): string {
  return btcAddress.fromOutputScript(Buffer.from(script), network);
}

export interface ParsedPsbtParty {
  address: string;
  value: number;
}

export interface ParsedPsbtSummary {
  inputs: ParsedPsbtParty[];
  outputs: ParsedPsbtParty[];
  totalInput: number;
  totalOutput: number;
  fee: number | null;
  allInputsHaveValue: boolean;
  error?: string;
}

export function parsePsbtSummary(psbtHex: string | undefined): ParsedPsbtSummary {
  if (!psbtHex || typeof psbtHex !== "string") {
    return {
      inputs: [],
      outputs: [],
      totalInput: 0,
      totalOutput: 0,
      fee: null,
      allInputsHaveValue: false,
      error: "Missing PSBT hex data",
    };
  }

  try {
    ensureBtcEccInitialized();
    const network = getBtcNetwork();
    const psbt = Psbt.fromHex(psbtHex.trim(), { network });

    let allInputsHaveValue = true;
    const inputs: ParsedPsbtParty[] = psbt.data.inputs.map((inputData, index) => {
      let value = 0;
      let hasKnownValue = false;
      let address = "";

      if (inputData?.witnessUtxo) {
        value = Number(inputData.witnessUtxo.value || 0);
        hasKnownValue = true;
        if (inputData.witnessUtxo.script) {
          try {
            address = getAddressFromScript(inputData.witnessUtxo.script, network);
          } catch {
            address = "Script Input";
          }
        }
      } else if (inputData?.nonWitnessUtxo) {
        try {
          const tx = Transaction.fromBuffer(inputData.nonWitnessUtxo);
          const output = tx.outs[psbt.txInputs[index].index];
          if (output) {
            value = Number(output.value || 0);
            hasKnownValue = true;
            address = getAddressFromScript(output.script, network);
          }
        } catch {
          address = "RawTx Input";
        }
      }

      if (!hasKnownValue) {
        allInputsHaveValue = false;
      }

      return {
        address: address || `Input #${index}`,
        value,
      };
    });

    const outputs: ParsedPsbtParty[] = psbt.txOutputs.map((out, index) => {
      let addr = out.address || "";
      if (!addr && out.script) {
        try {
          addr = getAddressFromScript(out.script, network);
        } catch {
          addr = `OP_RETURN / Script #${index}`;
        }
      }
      return {
        address: addr || `Output #${index}`,
        value: Number(out.value || 0),
      };
    });

    const totalInput = inputs.reduce((acc, item) => acc + item.value, 0);
    const totalOutput = outputs.reduce((acc, item) => acc + item.value, 0);
    const fee =
      allInputsHaveValue && inputs.length > 0 && totalInput >= totalOutput
        ? totalInput - totalOutput
        : null;

    return {
      inputs,
      outputs,
      totalInput,
      totalOutput,
      fee,
      allInputsHaveValue,
    };
  } catch (e: any) {
    return {
      inputs: [],
      outputs: [],
      totalInput: 0,
      totalOutput: 0,
      fee: null,
      allInputsHaveValue: false,
      error: e?.message || "Failed to decode PSBT",
    };
  }
}

export default ({
  psbtHex,
  symbol = "BTC",
  visible,
  close,
}: {
  psbtHex: string;
  symbol?: string;
  visible: boolean;
  close: () => void;
}) => {
  const summary = useMemo(() => parsePsbtSummary(psbtHex), [psbtHex]);

  return (
    <Modal animationType="slide" visible={visible} onRequestClose={close}>
      <SafeAreaView style={{ flex: 1, padding: 16, backgroundColor: "#fff" }}>
        <View
          style={{
            position: "relative",
            height: 36,
            width: "100%",
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <TouchableOpacity
            onPress={close}
            style={{
              position: "absolute",
              left: 0,
              padding: 8,
              borderRadius: 50,
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              backgroundColor: "#F3F4F6",
            }}
          >
            <ChevronLeftIcon style={{ width: 16, height: 16 }} />
          </TouchableOpacity>
          <Text
            style={{
              textAlign: "center",
              fontSize: 16,
              fontWeight: "600",
              color: "#111827",
            }}
          >
            Transaction Details
          </Text>
        </View>

        {summary.error ? (
          <View
            style={{
              padding: 12,
              backgroundColor: "#FEF2F2",
              borderRadius: 8,
              borderWidth: 1,
              borderColor: "#FECACA",
            }}
          >
            <Text style={{ color: "#B91C1C", fontSize: 13 }}>
              {summary.error}
            </Text>
          </View>
        ) : (
          <ScrollView style={{ flex: 1 }}>
            <View
              style={{
                backgroundColor: "#F9FAFB",
                borderRadius: 8,
                padding: 12,
                marginBottom: 12,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: 13, color: "#6B7280" }}>
                  Total Input ({summary.inputs.length})
                </Text>
                <Text style={{ fontSize: 13, color: "#111827", fontWeight: "500" }}>
                  {summary.allInputsHaveValue
                    ? prettifyBalance(summary.totalInput, symbol)
                    : "--"}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: 13, color: "#6B7280" }}>
                  Total Output ({summary.outputs.length})
                </Text>
                <Text style={{ fontSize: 13, color: "#111827", fontWeight: "500" }}>
                  {prettifyBalance(summary.totalOutput, symbol)}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: 13, color: "#6B7280" }}>
                  Network Fee
                </Text>
                <Text style={{ fontSize: 13, color: "#1E40AF", fontWeight: "600" }}>
                  {summary.fee !== null
                    ? prettifyBalance(summary.fee, symbol)
                    : "--"}
                </Text>
              </View>
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-start",
                width: "100%",
                gap: 8,
              }}
            >
              <View
                style={{
                  flex: 1,
                  backgroundColor: "#F0F9FF",
                  borderWidth: 1,
                  borderColor: "#7DD3FC",
                  borderStyle: "dashed",
                  padding: 8,
                  borderRadius: 8,
                }}
              >
                <Text
                  style={{
                    textAlign: "center",
                    fontSize: 13,
                    fontWeight: "600",
                    color: "#0C4A6E",
                  }}
                >
                  Inputs ({summary.inputs.length})
                </Text>
                <View style={{ marginTop: 8 }}>
                  {summary.inputs.map((input, index) => (
                    <View
                      style={{
                        backgroundColor: "#E0F2FE",
                        borderRadius: 6,
                        padding: 6,
                        marginBottom: 8,
                      }}
                      key={index}
                    >
                      <Text style={{ fontSize: 11, color: "#0369A1" }}>
                        Address
                      </Text>
                      <Text style={{ fontSize: 12, color: "#111827" }}>
                        {input.address.length > 14
                          ? prettifyAddress(input.address, 5)
                          : input.address}
                      </Text>
                      <Text
                        style={{ marginTop: 4, fontSize: 11, color: "#0369A1" }}
                      >
                        Amount
                      </Text>
                      <Text style={{ fontSize: 12, color: "#111827" }}>
                        {prettifyBalance(input.value, symbol)}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <View style={{ paddingTop: 24 }}>
                <ChevronDoubleRightIcon
                  style={{
                    width: 14,
                    height: 14,
                  }}
                />
              </View>

              <View
                style={{
                  flex: 1,
                  backgroundColor: "#F0FDFA",
                  borderWidth: 1,
                  borderColor: "#5EEAD4",
                  borderStyle: "dashed",
                  padding: 8,
                  borderRadius: 8,
                }}
              >
                <Text
                  style={{
                    textAlign: "center",
                    fontSize: 13,
                    fontWeight: "600",
                    color: "#134E4A",
                  }}
                >
                  Outputs ({summary.outputs.length})
                </Text>
                <View style={{ marginTop: 8 }}>
                  {summary.outputs.map((output, index) => (
                    <View
                      style={{
                        backgroundColor: "#CCFBF1",
                        borderRadius: 6,
                        padding: 6,
                        marginBottom: 8,
                      }}
                      key={index}
                    >
                      <Text style={{ fontSize: 11, color: "#0F766E" }}>
                        Address
                      </Text>
                      <Text style={{ fontSize: 12, color: "#111827" }}>
                        {output.address.length > 14
                          ? prettifyAddress(output.address, 5)
                          : output.address}
                      </Text>
                      <Text
                        style={{ marginTop: 4, fontSize: 11, color: "#0F766E" }}
                      >
                        Amount
                      </Text>
                      <Text style={{ fontSize: 12, color: "#111827" }}>
                        {prettifyBalance(output.value, symbol)}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
};
