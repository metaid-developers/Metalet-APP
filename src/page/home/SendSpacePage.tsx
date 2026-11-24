import {
  View,
  Text,
  Image,
  TextInput,
  TouchableWithoutFeedback,
  Modal,
  Keyboard,
  Platform,
} from "react-native";
import React, { useEffect, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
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
  metaStyles,
  themeColor,
} from "../../constant/Constants";
import { navigate } from "../../base/NavigationService";
import { useData } from "../../hooks/MyProvider";
import { API_NET, TxComposer, mvc } from "meta-contract";
import { broadcastSpace, fetchMvcFeed } from "../../api/metaletservice";
import {
  getRandomID,
  getWalletNetwork,
  parseToSat,
  parseToSpace,
} from "../../utils/WalletUtils";
import { fetchMVCUtxos, MvcUtxo } from "@/queries/utxos";
import { wallet_mode_cold } from "@/utils/AsyncStorageUtil";
import { useTranslation } from "react-i18next";
import { getDefaultMVCTRate } from "@/queries/transaction";
import { FeedBean, FeedBtcObject } from "@/types/btcfeed";

const MIN_SPACE_SEND_SATS = 1000;

function isValidMvcAddress(address: string, net: API_NET): boolean {
  const trimmed = (address || "").trim();
  if (!trimmed) return false;
  try {
    new mvc.Address(trimmed, net);
    return true;
  } catch {
    return false;
  }
}

function sortMvcUtxos(utxos: MvcUtxo[]): MvcUtxo[] {
  return [...utxos]
    .filter((u) => (u.value || 0) > 0)
    .sort((a, b) => {
      const aConf = (a.height || 0) > 0 ? 0 : 1;
      const bConf = (b.height || 0) > 0 ? 0 : 1;
      if (aConf !== bConf) return aConf - bConf;
      return (b.value || 0) - (a.value || 0);
    });
}

function calculateMaxSpaceSend(
  utxos: MvcUtxo[],
  feeb: number,
  net: API_NET,
  targetAddressStr: string
): {
  maxSats: number;
  feeSats: number;
  maxSpace: string;
  spendableUtxos: MvcUtxo[];
} {
  const sorted = sortMvcUtxos(utxos);
  const inputFeeFloor = Math.ceil(148 * feeb);
  const effective = sorted.filter((u) => u.value > inputFeeFloor);
  if (!effective.length) {
    return { maxSats: 0, feeSats: 0, maxSpace: "0", spendableUtxos: [] };
  }

  const txComposer = new TxComposer();
  let totalInputs = 0;
  for (const u of effective) {
    totalInputs += u.value;
    txComposer.appendP2PKHInput({
      address: new mvc.Address(u.address, net),
      txId: u.txid,
      outputIndex: u.outIndex,
      satoshis: u.value,
    });
  }

  const outIdx = txComposer.appendChangeOutput(
    new mvc.Address(targetAddressStr, net),
    feeb
  );
  if (outIdx < 0) {
    return { maxSats: 0, feeSats: totalInputs, maxSpace: "0", spendableUtxos: effective };
  }

  const maxSats = Number(txComposer.getOutput(outIdx).satoshis || 0);
  if (maxSats < MIN_SPACE_SEND_SATS) {
    return {
      maxSats: 0,
      feeSats: totalInputs - maxSats,
      maxSpace: "0",
      spendableUtxos: effective,
    };
  }

  const rawMax = parseToSpace(String(maxSats));
  const cleanMax = rawMax.includes(".") ? rawMax.replace(/\.?0+$/, "") : rawMax;
  return {
    maxSats,
    feeSats: totalInputs - maxSats,
    maxSpace: cleanMax || "0",
    spendableUtxos: effective,
  };
}

export default function SendSpacePage() {
  const [nextBtnColor, setNextBtnColor] = useState("rgba(23, 26, 255, 0.5)");
  const [inputAddress, setInputAddress] = useState("");
  const [inputAmount, setInputAmount] = useState("");
  const [isInputAddressFcous, setIsInputAddressFcous] = useState(false);
  const [isInputAmountFcous, setIsInputAmountFcous] = useState(false);
  const [isMaxMode, setIsMaxMode] = useState(false);

  const [isScan, setIsScan] = useState(false);

  const [isShowNotice] = useState(false);
  const [isShowLoading, setIsShowLoading] = useState(false);
  const [noticeContent] = useState("Successful");
  const [confirmDailogState, setConfirmDailogState] = useState(false);
  const [isShowVerify, setIsShowVerify] = useState(false);

  const [maxGuideModal, setMaxGuideModal] = useState<{
    visible: boolean;
    maxSats: number;
    feeSats: number;
  }>({ visible: false, maxSats: 0, feeSats: 0 });

  const { metaletWallet } = useData();
  const { updateNeedRefreshHome } = useData();
  const { walletMode } = useData();
  const { t } = useTranslation();

  const [fee, setfee] = useState("");
  const [total, settotal] = useState("");
  const [rawTx, setrawTx] = useState("");

  const [cachedUtxos, setCachedUtxos] = useState<MvcUtxo[] | null>(null);
  const [maxSendableSpace, setMaxSendableSpace] = useState("0");

  const [isShowFeed, setIsShowFeed] = useState(false);
  const feedModeSlow = "Slow";
  const feedModeAvg = "Avg";
  const feedModeFast = "Fast";
  const feedModeCustom = "Custom";
  const [feedModeType, setFeedModeType] = useState(feedModeAvg);
  const textInputRef = useRef<any>(null);

  const [userSlowFeed, setSlowFeed] = useState<FeedBean>({
    title: "",
    feeRate: 1,
    desc: "",
  });
  const [userAvgFeed, setAvgFeed] = useState<FeedBean>({
    title: "",
    feeRate: 1,
    desc: "",
  });
  const [userFastFeed, setFastFeed] = useState<FeedBean>({
    title: "",
    feeRate: 5,
    desc: "",
  });

  const [feed, setFeed] = useState("1");
  const [feedReady, setFeedReady] = useState("1");

  useEffect(() => {
    getFeed();
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (walletMode === wallet_mode_cold) return;
        const selfAddr = metaletWallet?.currentMvcWallet?.getAddress?.();
        if (!selfAddr) return;
        const network = await getWalletNetwork();
        const mvcNet = network === "testnet" ? API_NET.TEST : API_NET.MAIN;
        const utxos = cachedUtxos ?? ((await fetchMVCUtxos(selfAddr)) || []);
        if (!mounted) return;
        if (!cachedUtxos) {
          setCachedUtxos(utxos);
        }
        const feeb = Math.max(1, Number(feed) || 1);
        const target = isValidMvcAddress(inputAddress, mvcNet)
          ? inputAddress.trim()
          : selfAddr;
        const maxInfo = calculateMaxSpaceSend(utxos, feeb, mvcNet, target);
        setMaxSendableSpace(maxInfo.maxSpace);
        if (isMaxMode && maxInfo.maxSats >= MIN_SPACE_SEND_SATS) {
          setInputAmount(maxInfo.maxSpace);
          updateNextButton(inputAddress, maxInfo.maxSpace);
        }
      } catch {
        // Ignore background UTXO preload errors
      }
    })();
    return () => {
      mounted = false;
    };
  }, [feed, inputAddress, metaletWallet?.currentMvcWallet, walletMode]);

  async function getFeed() {
    try {
      const feedObj: FeedBtcObject = await fetchMvcFeed();
      if (feedObj?.data?.list?.length >= 3) {
        const feedList = feedObj.data.list;
        setSlowFeed(feedList[2]);
        setAvgFeed(feedList[1]);
        setFastFeed(feedList[0]);
        setFeed(feedList[1].feeRate.toString());
        setFeedReady(feedList[1].feeRate.toString());
      }
    } catch {
      // Keep default MVC fee rate on error
    }
  }

  const updateNextButton = (addr: string, amt: string) => {
    if (addr.trim().length > 0 && amt.trim().length > 0) {
      setNextBtnColor("rgba(23, 26, 255, 1)");
    } else {
      setNextBtnColor("rgba(23, 26, 255, 0.5)");
    }
  };

  const handlePressMax = async () => {
    if (walletMode === wallet_mode_cold) return;
    const selfAddr = metaletWallet?.currentMvcWallet?.getAddress?.();
    if (!selfAddr) return;
    try {
      setIsShowLoading(true);
      const network = await getWalletNetwork();
      const mvcNet = network === "testnet" ? API_NET.TEST : API_NET.MAIN;
      const utxos = (await fetchMVCUtxos(selfAddr)) || [];
      setCachedUtxos(utxos);
      const feeb = Math.max(1, Number(feed) || 1);
      const target = isValidMvcAddress(inputAddress, mvcNet)
        ? inputAddress.trim()
        : selfAddr;
      const maxInfo = calculateMaxSpaceSend(utxos, feeb, mvcNet, target);
      setMaxSendableSpace(maxInfo.maxSpace);
      if (maxInfo.maxSats < MIN_SPACE_SEND_SATS) {
        ToastView({ text: t("c_insufficient_funds"), type: "error" });
        return;
      }
      setIsMaxMode(true);
      setInputAmount(maxInfo.maxSpace);
      updateNextButton(inputAddress, maxInfo.maxSpace);
    } catch (err: any) {
      ToastView({ text: err?.message || t("c_insufficient_funds"), type: "error" });
    } finally {
      setIsShowLoading(false);
    }
  };

  const sendSpace = async (overrideSweep = false) => {
    const cleanAddress = inputAddress.trim();
    const cleanAmount = inputAmount.trim();
    if (!cleanAddress || !cleanAmount) {
      return;
    }

    const network = await getWalletNetwork();
    const mvcNet = network === "testnet" ? API_NET.TEST : API_NET.MAIN;

    if (!isValidMvcAddress(cleanAddress, mvcNet)) {
      ToastView({ text: t("c_invalid_address"), type: "error" });
      return;
    }

    let effectiveFeeb = Number(feed);
    if (!Number.isFinite(effectiveFeeb) || effectiveFeeb < 1) {
      effectiveFeeb = await getDefaultMVCTRate();
      setFeed(String(effectiveFeeb));
      setFeedReady(String(effectiveFeeb));
    }

    try {
      setIsShowLoading(true);
      const selfAddr = metaletWallet.currentMvcWallet.getAddress();
      const privateKeyWif: string = metaletWallet.currentMvcWallet.getPrivateKey();
      const privKey = mvc.PrivateKey.fromWIF(privateKeyWif);

      const utxos = (await fetchMVCUtxos(selfAddr)) || [];
      setCachedUtxos(utxos);
      const maxInfo = calculateMaxSpaceSend(utxos, effectiveFeeb, mvcNet, cleanAddress);
      setMaxSendableSpace(maxInfo.maxSpace);

      const useSweep = overrideSweep || isMaxMode;
      const amountSats = useSweep ? maxInfo.maxSats : parseToSat(cleanAmount);

      if (amountSats < MIN_SPACE_SEND_SATS) {
        ToastView({
          text: "Minimum send amount is 0.00001 SPACE (1000 sats)",
          type: "error",
        });
        return;
      }

      if (!useSweep && amountSats > maxInfo.maxSats) {
        const rawTotal = utxos.reduce((s, u) => s + (u.value || 0), 0);
        if (maxInfo.maxSats >= MIN_SPACE_SEND_SATS && amountSats <= rawTotal) {
          setMaxGuideModal({
            visible: true,
            maxSats: maxInfo.maxSats,
            feeSats: maxInfo.feeSats,
          });
          return;
        }
        ToastView({ text: t("c_insufficient_funds"), type: "error" });
        return;
      }

      const txComposer = new TxComposer();

      if (useSweep || amountSats === maxInfo.maxSats) {
        let inputSum = 0;
        for (const u of maxInfo.spendableUtxos) {
          inputSum += u.value;
          txComposer.appendP2PKHInput({
            address: new mvc.Address(u.address, mvcNet),
            txId: u.txid,
            outputIndex: u.outIndex,
            satoshis: u.value,
          });
        }
        const outIdx = txComposer.appendChangeOutput(
          new mvc.Address(cleanAddress, mvcNet),
          effectiveFeeb
        );
        if (outIdx < 0) {
          throw new Error(t("c_insufficient_funds"));
        }
        maxInfo.spendableUtxos.forEach((_, idx) => {
          txComposer.unlockP2PKHInput(privKey, idx);
        });

        const sweepAmountSats = Number(txComposer.getOutput(outIdx).satoshis);
        const sweepFeeSats = inputSum - sweepAmountSats;
        const sweepSpaceStr = parseToSpace(String(sweepAmountSats));

        setIsMaxMode(true);
        setInputAmount(sweepSpaceStr);
        setrawTx(txComposer.getRawHex());
        setfee(parseToSpace(String(sweepFeeSats)));
        settotal(parseToSpace(String(inputSum)));
        setConfirmDailogState(true);
        return;
      }

      const sorted = sortMvcUtxos(utxos);
      const picked: MvcUtxo[] = [];
      let inputSum = 0;
      for (const u of sorted) {
        picked.push(u);
        inputSum += u.value;
        const estFee = Math.ceil((10 + picked.length * 148 + 2 * 34) * effectiveFeeb) + 2;
        if (inputSum >= amountSats + estFee) {
          break;
        }
      }

      for (const u of picked) {
        txComposer.appendP2PKHInput({
          address: new mvc.Address(u.address, mvcNet),
          txId: u.txid,
          outputIndex: u.outIndex,
          satoshis: u.value,
        });
      }

      txComposer.appendP2PKHOutput({
        address: new mvc.Address(cleanAddress, mvcNet),
        satoshis: amountSats,
      });
      txComposer.appendChangeOutput(new mvc.Address(selfAddr, mvcNet), effectiveFeeb);

      picked.forEach((_, idx) => {
        txComposer.unlockP2PKHInput(privKey, idx);
      });

      const txOutputs = txComposer.getTx().outputs || [];
      const outputSum = txOutputs.reduce(
        (sum: number, o: any) => sum + Number(o.satoshis || 0),
        0
      );
      const feeSats = inputSum - outputSum;
      if (feeSats < 0) {
        throw new Error(t("c_insufficient_funds"));
      }

      setrawTx(txComposer.getRawHex());
      setfee(parseToSpace(String(feeSats)));
      settotal(parseToSpace(String(amountSats + feeSats)));
      setConfirmDailogState(true);
    } catch (err: any) {
      ToastView({ text: err?.message || String(err), type: "error" });
    } finally {
      setIsShowLoading(false);
    }
  };

  const handleBroadcastSpace = async () => {
    if (!rawTx) return;
    try {
      setIsShowLoading(true);
      const { txid, message } = await broadcastSpace(rawTx);
      if (txid) {
        updateNeedRefreshHome(getRandomID());
        navigate("SendSpaceSuccessPage", {
          result: {
            txid,
            chain: "mvc",
            amount: inputAmount.trim(),
            address: inputAddress.trim(),
          },
        });
      } else {
        ToastView({
          text: message || t("c_broadcast_failed"),
          type: "error",
        });
      }
    } catch (err: any) {
      ToastView({
        text: err?.message || t("c_broadcast_failed"),
        type: "error",
      });
    } finally {
      setIsShowLoading(false);
    }
  };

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

        {/* Smart Max Guidance Modal */}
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
                paddingVertical: 24,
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
                  marginTop: 14,
                  fontSize: 14,
                  color: "#666",
                  lineHeight: 20,
                }}
              >
                {t("c_max_sendable")}: {parseToSpace(String(maxGuideModal.maxSats))} SPACE
                {"\n"}
                {t("c_fees")}: {parseToSpace(String(maxGuideModal.feeSats))} SPACE
              </Text>
              <View
                style={{
                  flexDirection: "row",
                  marginTop: 22,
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
                  event={() =>
                    setMaxGuideModal({ visible: false, maxSats: 0, feeSats: 0 })
                  }
                />
                <RoundSimButtonFlee
                  title={t("c_use_max_and_continue")}
                  style={{ borderRadius: 10, height: 40, width: "50%" }}
                  textColor="#fff"
                  event={() => {
                    setMaxGuideModal({ visible: false, maxSats: 0, feeSats: 0 });
                    sendSpace(true);
                  }}
                />
              </View>
            </View>
          </View>
        </Modal>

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
                paddingBottom: 25,
                marginHorizontal: 20,
              }}
            >
              <View
                style={{
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Image
                  source={require("../../../image/receive_mvc_icon.png")}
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
                  {inputAmount} SPACE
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
                  {walletMode === wallet_mode_cold
                    ? ""
                    : metaletWallet.currentMvcWallet.getAddress()}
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
                  {inputAmount} SPACE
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
                <Text style={{ color: "#333", fontSize: 14 }}>{fee} SPACE</Text>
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
                <Text style={{ color: "#333", fontSize: 14 }}>
                  {total} SPACE
                </Text>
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
                        if (feedModeType == feedModeCustom) {
                          const numericInput = text.replace(/[^0-9]/g, "");
                          setFeedReady(numericInput);
                        }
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
                onPress={() => {
                  const parsed = Number(feedReady);
                  if (!Number.isFinite(parsed) || parsed < 1) {
                    ToastView({ text: t("c_invalid_fee_rate"), type: "error" });
                    return;
                  }
                  setFeed(String(Math.floor(parsed)));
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
                      Confirm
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
          event={async () => {
            setIsShowVerify(false);
            await handleBroadcastSpace();
          }}
        />

        {isScan ? (
          <QRScanner
            handleScan={(data) => {
              const clean = (data || "").trim();
              setInputAddress(clean);
              updateNextButton(clean, inputAmount);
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
                source={require("../../../image/receive_mvc_icon.png")}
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
                SPACE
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
                  marginTop: 50,
                  alignItems: "center",
                }}
              >
                <TextInput
                  placeholder={t("c_receive_address")}
                  value={inputAddress}
                  onChangeText={(text) => {
                    const clean = text.trim();
                    setInputAddress(clean);
                    updateNextButton(clean, inputAmount);
                  }}
                  onFocus={() => setIsInputAddressFcous(true)}
                  onBlur={() => setIsInputAddressFcous(false)}
                  style={{
                    width: "100%",
                    backgroundColor: "transparent",
                    marginLeft: 10,
                    flex: 1,
                    padding: 10,
                  }}
                />

                <TouchableWithoutFeedback
                  onPress={() => {
                    if (!isScan) {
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
                  flexDirection: "row",
                  marginTop: 40,
                  width: "100%",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: "#333", fontSize: 16 }}>
                  {t("c_amount")}
                </Text>
                <TouchableWithoutFeedback onPress={handlePressMax}>
                  <Text
                    style={[metaStyles.smallDefaultText, { fontWeight: "600" }]}
                  >
                    {t("c_max")}
                  </Text>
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
                  marginTop: 10,
                }}
              >
                <TextInput
                  placeholder={metaletWallet.currentMvcBalance + " SPACE"}
                  value={inputAmount}
                  keyboardType="decimal-pad"
                  onChangeText={(text) => {
                    const decimalPattern = /^\d*\.?\d{0,8}$/;
                    if (decimalPattern.test(text)) {
                      setIsMaxMode(false);
                      setInputAmount(text);
                      updateNextButton(inputAddress, text);
                    }
                  }}
                  onFocus={() => setIsInputAmountFcous(true)}
                  onBlur={() => setIsInputAmountFcous(false)}
                  style={{
                    flex: 1,
                    backgroundColor: "transparent",
                    marginLeft: 10,
                    paddingRight: 10,
                  }}
                />

                <Text style={{ marginRight: 10, fontSize: 14, color: "#333" }}>
                  SPACE
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  width: "100%",
                  marginTop: 8,
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 12 }}>
                  {t("c_available")}: {metaletWallet.currentMvcBalance || "0"} SPACE
                </Text>
                <Text style={{ color: grayNormalColor, fontSize: 12 }}>
                  {t("c_max_sendable")}: {maxSendableSpace} SPACE
                </Text>
              </View>

              <TouchableWithoutFeedback
                onPress={() => {
                  setIsShowFeed(true);
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    marginTop: 24,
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

              <RoundSimButton
                title={t("c_next")}
                event={() => {
                  sendSpace(false);
                }}
                roundStytle={{ marginTop: 40 }}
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
