import {
  View,
  Text,
  Image,
  TextInput,
  TouchableWithoutFeedback,
  TouchableOpacity,
  Modal,
  Keyboard,
  Platform,
} from "react-native";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import * as bitcoin from "bitcoinjs-lib";
import {
  LoadingModal,
  LoadingNoticeModal,
  QRScanner,
  RoundSimButton,
  RoundSimButtonFlee,
  TitleBar,
  ToastView,
  VerifyModal,
} from "../../constant/Widget";
import {
  grayNormalColor,
  inputNormalBgColor,
  themeColor,
} from "../../constant/Constants";
import { FeedBean, FeedBtcObject } from "../../types/btcfeed";
import {
  broadcastBtc,
  fetchBtcBalance,
  fetchBtcFeed,
} from "../../api/metaletservice";
import { Data, RootBtcBalanceObject } from "../../bean/BtcBalanceBean";
import { useData } from "../../hooks/MyProvider";
import { ScriptType } from "@metalet/utxo-wallet-service";
import { getBtcUtxos, UTXO } from "../../queries/utxos";
import { fetchBtcTxHex } from "../../queries/transaction";
import { navigate } from "../../base/NavigationService";
import { addMetaletSafeUtxo, getCurrentBtcWallet } from "../../wallet/wallet";
import { getRandomID, parseToSat, parseToSpace } from "../../utils/WalletUtils";
import { removeTrailingZeros } from "../../utils/StringUtils";
import { wallet_mode_cold } from "@/utils/AsyncStorageUtil";
import { useTranslation } from "react-i18next";
import {
  BTC_MIN_SPENDABLE_SATS,
  BtcInsufficientFundsError,
  buildAndSignBtcSend,
  calculateMaxBtcSend,
  isValidBtcAddress,
} from "@/wallet/btcSendEngine";

function formatSatsToBtcDisplay(sats: number): string {
  if (!Number.isFinite(sats) || sats <= 0) return "0";
  return removeTrailingZeros(parseToSpace(Math.floor(sats).toString()));
}

function normalizeScannedBtcInput(raw: string): {
  address: string;
  amount?: string;
} {
  const trimmed = (raw || "").trim();
  if (!trimmed.toLowerCase().startsWith("bitcoin:")) {
    return { address: trimmed };
  }
  const withoutScheme = trimmed.slice(8);
  const [addrPart, queryPart] = withoutScheme.split("?");
  let amount: string | undefined;
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    const amt = params.get("amount");
    if (amt && /^\d+(\.\d{1,8})?$/.test(amt)) {
      amount = amt;
    }
  }
  return { address: (addrPart || "").trim(), amount };
}

export default function SendBtcPage() {
  const [nextBtnColor, setNextBtnColor] = useState("rgba(23, 26, 255, 0.5)");
  const [inputAddress, setInputAddress] = useState("");
  const [inputAmount, setInputAmount] = useState("");
  const [isMaxMode, setIsMaxMode] = useState(false);
  const [isInputAddressFcous, setIsInputAddressFcous] = useState(false);
  const [isInputAmountFcous, setIsInputAmountFcous] = useState(false);

  // 扫描
  const [isScan, setIsScan] = useState(false);
  // feed
  const [isShowFeed, setIsShowFeed] = useState(false);
  const feedModeSlow = "Slow";
  const feedModeAvg = "Avg";
  const feedModeFast = "Fast";
  const feedModeCustom = "Custom";
  const [feedModeType, setFeedModeType] = useState(feedModeAvg);
  const textInputRef = useRef<TextInput | null>(null);
  const [feed, setFeed] = useState("10");
  const [feedReady, setFeedReady] = useState("10");
  const { t } = useTranslation();
  const [userSlowFeed, setSlowFeed] = useState<FeedBean>({
    title: "",
    feeRate: 10,
    desc: "",
  });
  const [userAvgFeed, setAvgFeed] = useState<FeedBean>({
    title: "",
    feeRate: 10,
    desc: "",
  });
  const [userFastFeed, setFastFeed] = useState<FeedBean>({
    title: "",
    feeRate: 10,
    desc: "",
  });

  // wallet & spendable UTXOs
  const { btcAddress } = useData();
  const [btcBalance, setBtcBalance] = useState<Data>({
    balance: 0,
    block: {
      incomeFee: 0,
      spendFee: 0,
    },
    mempool: {
      incomeFee: 0,
      spendFee: 0,
    },
    pendingBalance: 0,
    safeBalance: 0,
    inscriptionsBalance: 0,
    runesBalance: 0,
    pinsBalance: 0,
  });
  const [spendableUtxos, setSpendableUtxos] = useState<UTXO[]>([]);
  const [utxosLoaded, setUtxosLoaded] = useState(false);
  const [walletScriptType, setWalletScriptType] = useState<ScriptType>(
    ScriptType.P2WPKH
  );
  const [walletNetwork, setWalletNetwork] = useState<bitcoin.Network>(
    bitcoin.networks.bitcoin
  );

  // 提示 & 弹窗
  const [isShowNotice, setIsShowNotice] = useState(false);
  const [isShowLoading, setIsShowLoading] = useState(false);
  const [noticeContent, setNoticeContent] = useState("Successful");
  const [confirmDailogState, setConfirmDailogState] = useState(false);
  const { updateNeedRefreshHome } = useData();

  // 手动输入超出扣除矿工费后最大金额时的智能引导弹窗
  const [maxGuideModal, setMaxGuideModal] = useState<{
    visible: boolean;
    maxSatoshis: number;
    estimatedFee: number;
    spendableSatoshis: number;
  }>({
    visible: false,
    maxSatoshis: 0,
    estimatedFee: 0,
    spendableSatoshis: 0,
  });

  // verify
  const [isShowVerify, setIsShowVerify] = useState(false);

  // confirm details
  const [fee1, setfee] = useState("");
  const [total, settotal] = useState("");
  const [rawTx, setRawTx] = useState<string>();

  const { walletMode } = useData();

  useEffect(() => {
    getFeed();
  }, []);

  useEffect(() => {
    if (btcAddress) {
      getBtcBalance();
      loadSpendableUtxos();
    }
  }, [btcAddress]);

  useEffect(() => {
    if (inputAddress.trim().length > 0 && inputAmount.trim().length > 0) {
      setNextBtnColor("rgba(23, 26, 255, 1)");
    } else {
      setNextBtnColor("rgba(23, 26, 255, 0.5)");
    }
  }, [inputAddress, inputAmount]);

  const numericFeeRate = useMemo(() => {
    const parsed = Number(feed);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  }, [feed]);

  const maxSendPlan = useMemo(() => {
    return calculateMaxBtcSend({
      utxos: spendableUtxos,
      feeRate: numericFeeRate,
      scriptType: walletScriptType,
      network: walletNetwork,
      recipientAddress: inputAddress.trim() || undefined,
    });
  }, [
    spendableUtxos,
    numericFeeRate,
    walletScriptType,
    walletNetwork,
    inputAddress,
  ]);

  // Keep Max amount synchronized when user switches fee rate or enters recipient address while in Max mode.
  useEffect(() => {
    if (!isMaxMode || !utxosLoaded) return;
    if (maxSendPlan.maxSatoshis >= BTC_MIN_SPENDABLE_SATS) {
      const nextMaxStr = formatSatsToBtcDisplay(maxSendPlan.maxSatoshis);
      if (nextMaxStr !== inputAmount) {
        setInputAmount(nextMaxStr);
      }
    } else {
      setIsMaxMode(false);
    }
  }, [isMaxMode, utxosLoaded, maxSendPlan.maxSatoshis]);

  async function getFeed() {
    try {
      const feedObj: FeedBtcObject = await fetchBtcFeed();
      if (feedObj?.data?.list?.length >= 3) {
        const feedList = feedObj.data.list;
        setSlowFeed(feedList[2]);
        setAvgFeed(feedList[1]);
        setFastFeed(feedList[0]);
        setFeed(feedList[1].feeRate.toString());
        setFeedReady(feedList[1].feeRate.toString());
      }
    } catch (e) {
      console.error("Failed to fetch BTC fee rates:", e);
    }
  }

  async function getBtcBalance() {
    try {
      const balance: RootBtcBalanceObject = await fetchBtcBalance(btcAddress);
      if (balance?.data) {
        setBtcBalance(balance.data);
      }
    } catch (e) {
      console.error("Failed to fetch BTC balance:", e);
    }
  }

  async function loadSpendableUtxos(): Promise<{
    utxos: UTXO[];
    scriptType: ScriptType;
    network: bitcoin.Network;
  }> {
    try {
      const [btcWallet, utxos] = await Promise.all([
        getCurrentBtcWallet(),
        getBtcUtxos(btcAddress, false),
      ]);
      const scriptType = btcWallet.getScriptType();
      const network = btcWallet.getNetwork();
      setWalletScriptType(scriptType);
      setWalletNetwork(network);
      setSpendableUtxos(utxos);
      setUtxosLoaded(true);
      return { utxos, scriptType, network };
    } catch (e) {
      console.error("Failed to load spendable BTC UTXOs:", e);
      return {
        utxos: spendableUtxos,
        scriptType: walletScriptType,
        network: walletNetwork,
      };
    }
  }

  async function handlePressMax() {
    Keyboard.dismiss();
    let currentUtxos = spendableUtxos;
    let currentScriptType = walletScriptType;
    let currentNetwork = walletNetwork;

    if (!utxosLoaded) {
      setIsShowLoading(true);
      try {
        const loaded = await loadSpendableUtxos();
        currentUtxos = loaded.utxos;
        currentScriptType = loaded.scriptType;
        currentNetwork = loaded.network;
      } finally {
        setIsShowLoading(false);
      }
    }

    const plan = calculateMaxBtcSend({
      utxos: currentUtxos,
      feeRate: numericFeeRate,
      scriptType: currentScriptType,
      network: currentNetwork,
      recipientAddress: inputAddress.trim() || undefined,
    });

    if (plan.maxSatoshis < BTC_MIN_SPENDABLE_SATS) {
      ToastView({
        text:
          plan.spendableSatoshis > 0
            ? t("c_insufficient_fee_title")
            : t("c_insufficient_funds"),
        type: "error",
      });
      return;
    }

    setIsMaxMode(true);
    setInputAmount(formatSatsToBtcDisplay(plan.maxSatoshis));
  }

  async function sendBtc(overrideAmountBtc?: string) {
    const targetAmountStr = (overrideAmountBtc ?? inputAmount).trim();
    const targetAddr = inputAddress.trim();
    const feeRateNum = Number(feed);

    if (!Number.isFinite(feeRateNum) || feeRateNum < 1) {
      ToastView({ text: t("c_invalid_fee_rate"), type: "error" });
      return;
    }

    const amountSatoshis = parseToSat(targetAmountStr);
    if (amountSatoshis < BTC_MIN_SPENDABLE_SATS) {
      ToastView({ text: t("c_min_btc_amount"), type: "error" });
      return;
    }

    setIsShowLoading(true);
    try {
      const btcWallet = await getCurrentBtcWallet();
      const network = btcWallet.getNetwork();
      if (!isValidBtcAddress(targetAddr, network)) {
        ToastView({ text: t("c_invalid_address"), type: "error" });
        return;
      }

      const utxos = await getBtcUtxos(btcAddress, false);
      setSpendableUtxos(utxos);
      setUtxosLoaded(true);

      const built = await buildAndSignBtcSend({
        wallet: btcWallet,
        utxos,
        recipientAddress: targetAddr,
        amountSatoshis,
        feeRate: feeRateNum,
        fetchRawTx: fetchBtcTxHex,
      });

      const feeBtcStr = removeTrailingZeros(
        parseToSpace(built.fee.toString())
      );
      const totalBtcStr = removeTrailingZeros(
        parseToSpace(built.totalSpent.toString())
      );

      if (overrideAmountBtc !== undefined) {
        setInputAmount(overrideAmountBtc);
      }
      setfee(feeBtcStr);
      settotal(totalBtcStr);
      setRawTx(built.rawTx);
      setConfirmDailogState(true);
    } catch (e: any) {
      if (e instanceof BtcInsufficientFundsError) {
        if (
          e.maxSatoshis >= BTC_MIN_SPENDABLE_SATS &&
          e.requestedSatoshis > e.maxSatoshis
        ) {
          setMaxGuideModal({
            visible: true,
            maxSatoshis: e.maxSatoshis,
            estimatedFee: e.estimatedFee,
            spendableSatoshis: e.spendableSatoshis,
          });
          return;
        }
        ToastView({ text: t("c_insufficient_funds"), type: "error" });
        return;
      }
      ToastView({
        text: e?.message || String(e),
        type: "error",
      });
    } finally {
      setIsShowLoading(false);
    }
  }

  async function sendColdBtc() {
    ToastView({
      text: "Observer wallet mode cannot sign transactions directly",
      type: "info",
    });
  }

  async function sendColdBtcConfirm() {
    navigate("SendColdBtcPrePage", {
      result: {
        chain: "btc",
        rawTx: rawTx,
      },
    });
  }

  const OpenModal = async () => {
    if (!rawTx) {
      ToastView({ text: t("c_broadcast_failed"), type: "error" });
      return;
    }
    setIsShowLoading(true);
    try {
      const res = await broadcastBtc(rawTx);
      const txid = res?.data;
      if (txid) {
        await addMetaletSafeUtxo(rawTx, txid);
        updateNeedRefreshHome(getRandomID());
        navigate("SendBtcSuccessPage", {
          result: {
            txid,
            chain: "btc",
            amount: inputAmount,
            address: inputAddress.trim(),
          },
        });
      } else {
        ToastView({
          text: res?.message || t("c_broadcast_failed"),
          type: "error",
        });
      }
    } catch (e: any) {
      ToastView({
        text: e?.message || t("c_broadcast_failed"),
        type: "error",
      });
    } finally {
      setIsShowLoading(false);
    }
  };

  const formattedConfirmAmount = useMemo(() => {
    const sats = parseToSat(inputAmount);
    if (!sats) return "0";
    return removeTrailingZeros(parseToSpace(sats.toString()));
  }, [inputAmount]);

  return (
    <TouchableWithoutFeedback
      onPress={() => {
        Keyboard.dismiss();
      }}
    >
      <SafeAreaView style={{ flex: 1 }}>
        <LoadingModal
          isShow={isShowLoading}
          isCancel={true}
          event={() => {
            setIsShowLoading(false);
          }}
        />

        <LoadingNoticeModal title={noticeContent} isShow={isShowNotice} />

        {/* 智能超额引导弹窗：一键改为最大净额继续 */}
        <Modal visible={maxGuideModal.visible} transparent={true}>
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              backgroundColor: "rgba(0, 0, 0, 0.5)",
            }}
          >
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 12,
                paddingHorizontal: 24,
                paddingTop: 24,
                paddingBottom: 20,
                marginHorizontal: 24,
              }}
            >
              <Text
                style={{
                  fontSize: 17,
                  fontWeight: "bold",
                  color: "#333",
                  textAlign: "center",
                }}
              >
                {t("c_insufficient_fee_title")}
              </Text>

              <Text
                style={{
                  marginTop: 12,
                  color: "#666",
                  fontSize: 14,
                  lineHeight: 20,
                }}
              >
                {t("c_insufficient_fee_notice")}
              </Text>

              <View
                style={{
                  marginTop: 16,
                  backgroundColor: "#F7F8FA",
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <Text style={{ color: grayNormalColor, fontSize: 13 }}>
                    {t("c_available")}
                  </Text>
                  <Text style={{ color: "#333", fontSize: 13 }}>
                    {formatSatsToBtcDisplay(maxGuideModal.spendableSatoshis)}{" "}
                    BTC
                  </Text>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginTop: 8,
                  }}
                >
                  <Text style={{ color: grayNormalColor, fontSize: 13 }}>
                    {t("c_fees")} ({feed} sat/vB)
                  </Text>
                  <Text style={{ color: "#333", fontSize: 13 }}>
                    {formatSatsToBtcDisplay(maxGuideModal.estimatedFee)} BTC
                  </Text>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginTop: 8,
                  }}
                >
                  <Text
                    style={{
                      color: "#333",
                      fontSize: 14,
                      fontWeight: "600",
                    }}
                  >
                    {t("c_max_sendable")}
                  </Text>
                  <Text
                    style={{
                      color: themeColor,
                      fontSize: 14,
                      fontWeight: "bold",
                    }}
                  >
                    {formatSatsToBtcDisplay(maxGuideModal.maxSatoshis)} BTC
                  </Text>
                </View>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 20,
                  justifyContent: "space-between",
                }}
              >
                <RoundSimButtonFlee
                  title={t("c_cancel")}
                  style={{
                    borderRadius: 10,
                    height: 40,
                    width: "46%",
                    borderWidth: 1,
                    borderColor: themeColor,
                  }}
                  color="#fff"
                  textColor="#171AFF"
                  event={() => {
                    setMaxGuideModal((prev) => ({ ...prev, visible: false }));
                  }}
                />

                <RoundSimButtonFlee
                  title={t("c_use_max_and_continue")}
                  style={{ borderRadius: 10, height: 40, width: "48%" }}
                  textColor="#fff"
                  event={() => {
                    const maxStr = formatSatsToBtcDisplay(
                      maxGuideModal.maxSatoshis
                    );
                    setMaxGuideModal((prev) => ({ ...prev, visible: false }));
                    setIsMaxMode(true);
                    setInputAmount(maxStr);
                    sendBtc(maxStr);
                  }}
                />
              </View>
            </View>
          </View>
        </Modal>

        {/* pay confirm */}
        <Modal visible={confirmDailogState} transparent={true}>
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              backgroundColor: "rgba(0, 0, 0, 0.5)",
            }}
          >
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 10,
                paddingHorizontal: 30,
                paddingTop: 30,
                marginHorizontal: 20,
              }}
            >
              {/* 头部 */}
              <View
                style={{
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Image
                  source={require("../../../image/receive_btc_icon.png")}
                  style={{ width: 50, height: 50 }}
                />

                <Text
                  style={{
                    color: "#333",
                    textAlign: "center",
                    lineHeight: 20,
                    marginTop: 20,
                    fontSize: 18,
                    fontWeight: "bold",
                  }}
                >
                  {formattedConfirmAmount} BTC
                </Text>
              </View>

              <View>
                <Text
                  style={{
                    marginTop: 15,
                    color: grayNormalColor,
                    fontSize: 14,
                  }}
                >
                  {t("c_from")}
                </Text>
                <Text style={{ marginTop: 5, color: "#333", fontSize: 14 }}>
                  {btcAddress}
                </Text>
              </View>

              <View>
                <Text
                  style={{
                    marginTop: 10,
                    color: grayNormalColor,
                    fontSize: 14,
                  }}
                >
                  {t("c_to")}
                </Text>
                <Text style={{ marginTop: 5, color: "#333", fontSize: 14 }}>
                  {inputAddress.trim()}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_amount")}
                </Text>
                <Text style={{ marginTop: 5, color: "#333", fontSize: 14 }}>
                  {formattedConfirmAmount} BTC
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_fees")}
                </Text>
                <Text style={{ color: "#333", fontSize: 14 }}>{fee1} BTC</Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_total")}
                </Text>
                <Text style={{ color: "#333", fontSize: 14 }}>{total} BTC</Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 20,
                  justifyContent: "space-between",
                }}
              >
                <RoundSimButtonFlee
                  title={t("c_cancel")}
                  style={{
                    borderRadius: 10,
                    height: 40,
                    width: "45%",
                    borderWidth: 1,
                    borderColor: themeColor,
                  }}
                  color="#fff"
                  textColor="#171AFF"
                  event={() => {
                    setConfirmDailogState(false);
                  }}
                />

                <RoundSimButtonFlee
                  title={t("c_confirm")}
                  style={{ borderRadius: 10, height: 40, width: "45%" }}
                  textColor="#fff"
                  event={() => {
                    setConfirmDailogState(false);
                    setIsShowVerify(true);
                  }}
                />
              </View>
            </View>
          </View>
        </Modal>

        {/* feed */}
        <Modal transparent={true} visible={isShowFeed}>
          <View
            style={{
              flex: 1,
              justifyContent: Platform.OS === "ios" ? "center" : "flex-end",
              backgroundColor: "rgba(0, 0, 0, 0.5)",
            }}
          >
            <View
              style={{
                backgroundColor: "#fff",
                padding: 20,
                borderTopRightRadius: 10,
                borderTopLeftRadius: 10,
                paddingBottom: 40,
                borderBottomLeftRadius: Platform.OS === "ios" ? 10 : 0,
                borderBottomRightRadius: Platform.OS === "ios" ? 10 : 0,
                marginHorizontal: Platform.OS === "ios" ? 10 : 0,
              }}
            >
              <View style={{ flexDirection: "row" }}>
                <Text style={{ fontSize: 16, fontWeight: "bold" }}>
                  Select Fee Rate
                </Text>

                <View style={{ flex: 1 }} />

                <TouchableWithoutFeedback
                  onPress={() => {
                    setIsShowFeed(false);
                  }}
                >
                  <Image
                    source={require("../../../image/metalet_close_big_icon.png")}
                    style={{ width: 15, height: 15 }}
                  />
                </TouchableWithoutFeedback>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginTop: 20,
                }}
              >
                <TouchableWithoutFeedback
                  onPress={() => {
                    setFeedModeType(feedModeSlow);
                    if (textInputRef.current) {
                      textInputRef.current.blur();
                    }
                    setFeedReady(userSlowFeed.feeRate.toString());
                  }}
                >
                  <View
                    style={{
                      flex: 1,
                      borderColor:
                        feedModeType == feedModeSlow
                          ? themeColor
                          : inputNormalBgColor,
                      borderWidth: 0.8,
                      borderRadius: 5,
                      height: 100,
                    }}
                  >
                    {feedModeType == feedModeSlow && (
                      <Image
                        source={require("../../../image/fee_icon_tag.png")}
                        style={{
                          width: 13,
                          height: 13,
                          position: "absolute",
                          right: 0,
                        }}
                      />
                    )}

                    <View
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#333" }}>
                        {userSlowFeed.title}
                      </Text>
                      <Text style={{ marginTop: 3, color: "#000" }}>
                        {userSlowFeed.feeRate} sat/vB
                      </Text>
                      <Text
                        style={{ color: "#666", fontSize: 10, marginTop: 3 }}
                      >
                        {userSlowFeed.desc}
                      </Text>
                    </View>
                  </View>
                </TouchableWithoutFeedback>

                <TouchableWithoutFeedback
                  onPress={() => {
                    setFeedModeType(feedModeAvg);
                    if (textInputRef.current) {
                      textInputRef.current.blur();
                    }
                    setFeedReady(userAvgFeed.feeRate.toString());
                  }}
                >
                  <View
                    style={{
                      flex: 1,
                      borderColor:
                        feedModeType == feedModeAvg
                          ? themeColor
                          : inputNormalBgColor,
                      borderWidth: 0.8,
                      borderRadius: 5,
                      height: 100,
                      marginLeft: 10,
                    }}
                  >
                    {feedModeType == feedModeAvg && (
                      <Image
                        source={require("../../../image/fee_icon_tag.png")}
                        style={{
                          width: 13,
                          height: 13,
                          position: "absolute",
                          right: 0,
                        }}
                      />
                    )}

                    <View
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#333" }}>{userAvgFeed.title}</Text>
                      <Text style={{ marginTop: 3, color: "#000" }}>
                        {userAvgFeed.feeRate} sat/vB
                      </Text>
                      <Text
                        style={{ color: "#666", fontSize: 10, marginTop: 3 }}
                      >
                        {userAvgFeed.desc}
                      </Text>
                    </View>
                  </View>
                </TouchableWithoutFeedback>

                <TouchableWithoutFeedback
                  onPress={() => {
                    setFeedModeType(feedModeFast);
                    if (textInputRef.current) {
                      textInputRef.current.blur();
                    }
                    setFeedReady(userFastFeed.feeRate.toString());
                  }}
                >
                  <View
                    style={{
                      flex: 1,
                      borderColor:
                        feedModeType == feedModeFast
                          ? themeColor
                          : inputNormalBgColor,
                      borderWidth: 0.8,
                      borderRadius: 5,
                      height: 100,
                      marginLeft: 10,
                    }}
                  >
                    {feedModeType == feedModeFast && (
                      <Image
                        source={require("../../../image/fee_icon_tag.png")}
                        style={{
                          width: 13,
                          height: 13,
                          position: "absolute",
                          right: 0,
                        }}
                      />
                    )}

                    <View
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        alignItems: "center",
                      }}
                    >
                      <Text style={{ color: "#333" }}>
                        {userFastFeed.title}
                      </Text>
                      <Text style={{ marginTop: 3, color: "#000" }}>
                        {userFastFeed.feeRate} sat/vB
                      </Text>
                      <Text
                        style={{ color: "#666", fontSize: 10, marginTop: 3 }}
                      >
                        {userFastFeed.desc}
                      </Text>
                    </View>
                  </View>
                </TouchableWithoutFeedback>
              </View>

              <TouchableWithoutFeedback
                onPress={() => {
                  setFeedModeType(feedModeCustom);
                }}
              >
                <View
                  style={{
                    borderColor:
                      feedModeType == feedModeCustom
                        ? themeColor
                        : inputNormalBgColor,
                    borderWidth: 1,
                    borderRadius: 5,
                    marginTop: 20,
                    height: "auto",
                  }}
                >
                  {feedModeType == feedModeCustom && (
                    <Image
                      source={require("../../../image/fee_icon_tag.png")}
                      style={{
                        width: 13,
                        height: 13,
                        position: "absolute",
                        right: 0,
                      }}
                    />
                  )}
                  <View
                    style={{
                      justifyContent: "center",
                      padding: 10,
                    }}
                  >
                    <Text>Custom Fee Rate</Text>

                    <TextInput
                      placeholder="sat/vB"
                      ref={textInputRef}
                      keyboardType={
                        Platform.OS === "ios" ? undefined : "numeric"
                      }
                      onChangeText={(text) => {
                        setFeedModeType(feedModeCustom);
                        const numericInput = text.replace(/[^0-9]/g, "");
                        setFeedReady(numericInput);
                      }}
                      value={feedReady}
                      style={{
                        width: "100%",
                        backgroundColor: "transparent",
                      }}
                      onFocus={() => {
                        setFeedModeType(feedModeCustom);
                      }}
                    />
                  </View>
                </View>
              </TouchableWithoutFeedback>

              <TouchableWithoutFeedback
                onPress={async () => {
                  const parsedFee = Number(feedReady);
                  if (!feedReady || !Number.isFinite(parsedFee) || parsedFee < 1) {
                    ToastView({ text: t("c_invalid_fee_rate"), type: "error" });
                    return;
                  }
                  setFeed(String(Math.floor(parsedFee)));
                  setIsShowFeed(false);
                }}
              >
                <View
                  style={{
                    marginTop: 20,
                    marginBottom: 20,
                    height: 20,
                    width: "100%",
                    alignItems: "center",
                  }}
                >
                  <View
                    style={[
                      {
                        flexDirection: "row",
                        height: 48,
                        width: "70%",
                        backgroundColor: themeColor,
                        borderRadius: 30,
                        alignItems: "center",
                        justifyContent: "center",
                        marginBottom: 20,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        { textAlign: "center" },
                        { color: "#fff" },
                        { fontSize: 16 },
                      ]}
                    >
                      {t("c_confirm")}
                    </Text>
                  </View>
                </View>
              </TouchableWithoutFeedback>
            </View>
          </View>
        </Modal>

        {/* pay verify modal */}
        <VerifyModal
          isShow={isShowVerify}
          eventCancel={() => {
            setIsShowVerify(false);
          }}
          event={() => {
            setIsShowVerify(false);
            if (walletMode === wallet_mode_cold) {
              sendColdBtcConfirm();
            } else {
              OpenModal();
            }
          }}
        />

        {isScan ? (
          <QRScanner
            handleScan={(data) => {
              const parsed = normalizeScannedBtcInput(data);
              setInputAddress(parsed.address);
              if (parsed.amount) {
                setIsMaxMode(false);
                setInputAmount(parsed.amount);
              }
              setIsScan(false);
            }}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <TitleBar title={t("h_send")} />

            <View
              style={{
                justifyContent: "center",
                alignItems: "center",
                padding: 25,
              }}
            >
              <Image
                source={require("../../../image/receive_btc_icon.png")}
                style={{ width: 70, height: 70 }}
              />

              <Text
                style={{
                  color: "#333",
                  textAlign: "center",
                  lineHeight: 20,
                  marginTop: 20,
                  fontSize: 18,
                  fontWeight: "bold",
                }}
              >
                BTC
              </Text>

              <View
                style={{
                  borderColor: isInputAddressFcous
                    ? themeColor
                    : "rgba(191, 194, 204, 0.5)",
                  flexDirection: "row",
                  borderWidth: 1,
                  height: 50,
                  borderRadius: 10,
                  marginTop: 40,
                  alignItems: "center",
                }}
              >
                <TextInput
                  placeholder={t("c_receive_address")}
                  value={inputAddress}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChangeText={(text) => {
                    setInputAddress(text);
                  }}
                  onFocus={() => {
                    setIsInputAddressFcous(true);
                    setIsInputAmountFcous(false);
                  }}
                  onBlur={() => {
                    setIsInputAddressFcous(false);
                  }}
                  style={{
                    width: "100%",
                    backgroundColor: "transparent",
                    marginLeft: 10,
                    flex: 1,
                    paddingRight: 10,
                  }}
                />

                <TouchableWithoutFeedback
                  onPress={() => {
                    if (isScan == false) {
                      setIsScan(true);
                    }
                  }}
                >
                  <Image
                    source={require("../../../image/send_scan_icon.png")}
                    style={{ width: 20, height: 20, marginRight: 10 }}
                  />
                </TouchableWithoutFeedback>
              </View>

              <View
                style={{
                  alignItems: "center",
                  borderColor: isInputAmountFcous
                    ? themeColor
                    : "rgba(191, 194, 204, 0.5)",
                  flexDirection: "row",
                  borderWidth: 1,
                  height: 50,
                  borderRadius: 10,
                  marginTop: 30,
                }}
              >
                <TextInput
                  placeholder={t("c_amount")}
                  keyboardType={
                    Platform.OS == "android" ? "numeric" : "decimal-pad"
                  }
                  value={inputAmount}
                  onChangeText={(text) => {
                    const decimalPattern = /^\d*\.?\d{0,8}$/;
                    if (Platform.OS === "android") {
                      const decimalRegex = /^(\d+(\.\d*)?)?$/;
                      if (
                        decimalRegex.test(text) &&
                        decimalPattern.test(text)
                      ) {
                        setIsMaxMode(false);
                        setInputAmount(text);
                      }
                    } else {
                      if (decimalPattern.test(text)) {
                        setIsMaxMode(false);
                        setInputAmount(text);
                      }
                    }
                  }}
                  onFocus={() => {
                    setIsInputAddressFcous(false);
                    setIsInputAmountFcous(true);
                  }}
                  onBlur={() => {
                    setIsInputAmountFcous(false);
                  }}
                  style={{
                    flex: 1,
                    backgroundColor: "transparent",
                    marginLeft: 10,
                    paddingRight: 8,
                  }}
                />

                <TouchableOpacity
                  onPress={handlePressMax}
                  activeOpacity={0.7}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: isMaxMode
                      ? themeColor
                      : "rgba(23, 26, 255, 0.08)",
                    marginRight: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: isMaxMode ? "#fff" : themeColor,
                    }}
                  >
                    {t("c_max")}
                  </Text>
                </TouchableOpacity>

                <Text style={{ marginRight: 10, fontSize: 14, color: "#333" }}>
                  BTC
                </Text>
              </View>
            </View>

            <View style={{ marginHorizontal: 20, paddingHorizontal: 15 }}>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_balance")}
                </Text>
                <Text style={{ color: "#999", fontSize: 14 }}>
                  {btcBalance.balance} BTC
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginTop: 10,
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_pending")}
                </Text>
                <Text style={{ color: "#999", fontSize: 14 }}>
                  {btcBalance.pendingBalance} BTC
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginTop: 10,
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_available")}
                </Text>
                <Text style={{ color: "#999", fontSize: 14 }}>
                  {utxosLoaded
                    ? `${formatSatsToBtcDisplay(maxSendPlan.spendableSatoshis)} BTC`
                    : `${btcBalance.safeBalance} BTC`}
                </Text>
              </View>

              {utxosLoaded && (
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginTop: 10,
                  }}
                >
                  <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                    {t("c_max_sendable")}
                  </Text>
                  <Text style={{ color: "#666", fontSize: 14 }}>
                    {formatSatsToBtcDisplay(maxSendPlan.maxSatoshis)} BTC
                  </Text>
                </View>
              )}

              <TouchableWithoutFeedback
                onPress={() => {
                  setIsShowFeed(true);
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    marginTop: 15,
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                    {t("c_fee_rate")}
                  </Text>
                  <View style={{ flex: 1 }} />
                  <Text style={{ color: "#999", fontSize: 14 }}>
                    {feed} sat/vB
                  </Text>
                  <Image
                    source={require("../../../image/list_icon_ins.png")}
                    style={{ width: 18, height: 18 }}
                  />
                </View>
              </TouchableWithoutFeedback>
            </View>

            <View
              style={{
                marginHorizontal: 20,
                paddingHorizontal: 25,
                marginTop: 65,
              }}
            >
              <RoundSimButton
                title={t("c_next")}
                event={() => {
                  if (!inputAddress.trim()) {
                    ToastView({ text: "Please input address", type: "error" });
                    return;
                  }

                  if (!inputAmount.trim()) {
                    ToastView({ text: "Please input amount", type: "error" });
                    return;
                  }

                  if (parseToSat(inputAmount) < BTC_MIN_SPENDABLE_SATS) {
                    ToastView({
                      text: t("c_min_btc_amount"),
                      type: "error",
                    });
                    return;
                  }

                  if (walletMode === wallet_mode_cold) {
                    sendColdBtc();
                  } else {
                    sendBtc();
                  }
                }}
                roundStytle={{}}
                textColor="#fff"
                color={nextBtnColor}
              />
            </View>
          </View>
        )}
      </SafeAreaView>
    </TouchableWithoutFeedback>
  );
}
