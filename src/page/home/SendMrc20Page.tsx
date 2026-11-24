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
  CircleAvatar,
  CircleAvatarLetter,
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
import { FeedBean, FeedBtcObject } from "../../types/btcfeed";
import {
  broadcastBtc,
  fetchBtcBalance,
  fetchBtcFeed,
} from "../../api/metaletservice";
import { Data, RootBtcBalanceObject } from "../../bean/BtcBalanceBean";
import { useData } from "../../hooks/MyProvider";
import {
  ScriptType,
  SignType,
} from "@metalet/utxo-wallet-service";
import { getBtcUtxos, getMRC20Utxos } from "../../queries/utxos";
import { navigate } from "../../base/NavigationService";
import { addMetaletSafeUtxo, getCurrentBtcWallet } from "../../wallet/wallet";
import {
  getRandomID,
  parseToSpace,
} from "../../utils/WalletUtils";
import { wallet_mode_cold } from "@/utils/AsyncStorageUtil";
import useNetworkStore from "@/stores/useNetworkStore";
import { useTranslation } from "react-i18next";
import Decimal from "decimal.js";
import { isValidBtcAddress } from "@/wallet/btcSendEngine";

export default function SendMrc20Page({ route }) {
  const { mrc20Data } = route.params;

  const [nextBtnColor, setNextBtnColor] = useState("rgba(23, 26, 255, 0.5)");
  const [inputAddress, setInputAddress] = useState("");
  const [inputAmount, setInputAmount] = useState("");
  const [isInputAddressFcous, setIsInputAddressFcous] = useState(false);
  const [isInputAmountFcous, setIsInputAmountFcous] = useState(false);

  const [isScan, setIsScan] = useState(false);
  const [isShowFeed, setIsShowFeed] = useState(false);
  const feedModeSlow = "Slow";
  const feedModeAvg = "Avg";
  const feedModeFast = "Fast";
  const feedModeCustom = "Custom";
  const [feedModeType, setFeedModeType] = useState(feedModeAvg);
  const textInputRef = useRef<any>(null);
  const [feed, setFeed] = useState("10");
  const [feedReady, setFeedReady] = useState("10");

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

  const { t } = useTranslation();

  const { btcAddress } = useData();
  const [, setBtcBalance] = useState<Data>({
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

  const [isShowNotice] = useState(false);
  const [isShowLoading, setIsShowLoading] = useState(false);
  const [noticeContent] = useState("Successful");
  const [confirmDailogState, setConfirmDailogState] = useState(false);
  const { updateNeedRefreshHome } = useData();

  const [isShowVerify, setIsShowVerify] = useState(false);

  const [fee, setfee] = useState("");
  const [rawTx, setRawTx] = useState<string>();
  const [revealTx, setRevealTx] = useState<string>();

  const { walletMode } = useData();
  const { network } = useNetworkStore();

  const tokenDecimals = Math.max(0, Number(mrc20Data?.decimals ?? 8));

  useEffect(() => {
    getFeed();
    getBtcBalance();
  }, []);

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
    } catch {
      // Keep fallback fee rate on API failure
    }
  }

  async function getBtcBalance() {
    try {
      const balance: RootBtcBalanceObject = await fetchBtcBalance(btcAddress);
      if (balance?.data) {
        setBtcBalance(balance.data);
      }
    } catch {
      // Ignore background balance refresh failure
    }
  }

  const updateNextButton = (addr: string, amt: string) => {
    if (addr.trim().length > 0 && amt.trim().length > 0) {
      setNextBtnColor("rgba(23, 26, 255, 1)");
    } else {
      setNextBtnColor("rgba(23, 26, 255, 0.5)");
    }
  };

  async function sendBtc() {
    const cleanAddress = inputAddress.trim();
    const cleanAmount = inputAmount.trim();
    const parsedFeeRate = Number(feed);

    if (!Number.isFinite(parsedFeeRate) || parsedFeeRate < 1) {
      ToastView({ text: t("c_invalid_fee_rate"), type: "error" });
      return;
    }

    try {
      const amtDec = new Decimal(cleanAmount);
      const maxDec = new Decimal(String(mrc20Data.balance ?? "0"));
      if (amtDec.lte(0)) {
        ToastView({ text: "Invalid amount", type: "error" });
        return;
      }
      if (amtDec.gt(maxDec)) {
        ToastView({ text: t("c_insufficient_funds"), type: "error" });
        return;
      }
    } catch {
      ToastView({ text: "Invalid amount", type: "error" });
      return;
    }

    try {
      setIsShowLoading(true);
      const btcWallet = await getCurrentBtcWallet();
      if (!isValidBtcAddress(cleanAddress, btcWallet.getNetwork())) {
        ToastView({ text: t("c_invalid_address"), type: "error" });
        return;
      }

      const needRawTx = btcWallet.getScriptType() === ScriptType.P2PKH;
      const [utxos, mrc20Utxos] = await Promise.all([
        getBtcUtxos(btcAddress, needRawTx),
        getMRC20Utxos(btcAddress, mrc20Data!.mrc20Id, needRawTx),
      ]);

      const feeRateInt = Math.floor(parsedFeeRate);
      const { commitTx, revealTx: signedRevealTx } = btcWallet.signTx(
        SignType.MRC20_TRANSFER,
        {
          utxos,
          flag: "metaid",
          amount: cleanAmount,
          commitFeeRate: feeRateInt,
          revealFeeRate: feeRateInt,
          mrc20Utxos,
          body: JSON.stringify([
            {
              vout: 1,
              id: mrc20Data.mrc20Id,
              amount: cleanAmount,
            },
          ]),
          revealAddr: cleanAddress,
        }
      );

      const totalFeeSats = new Decimal(commitTx.fee || 0)
        .plus(signedRevealTx.fee || 0)
        .round()
        .toFixed(0);
      setfee(parseToSpace(totalFeeSats));
      setRawTx(commitTx.rawTx);
      setRevealTx(signedRevealTx.rawTx);
      setConfirmDailogState(true);
    } catch (e: any) {
      ToastView({ text: e?.message || String(e), type: "error" });
    } finally {
      setIsShowLoading(false);
    }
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
    if (!rawTx || !revealTx) {
      ToastView({ text: t("c_broadcast_failed"), type: "error" });
      return;
    }
    try {
      setIsShowLoading(true);
      const commitRes = await broadcastBtc(rawTx);
      if (!commitRes?.data) {
        ToastView({
          text: commitRes?.message || t("c_broadcast_failed"),
          type: "error",
        });
        return;
      }

      // Record BTC change output from commitTx using commitTx's own txid
      await addMetaletSafeUtxo(rawTx, commitRes.data);

      const revealRes = await broadcastBtc(revealTx);
      if (!revealRes?.data) {
        ToastView({
          text: revealRes?.message || t("c_broadcast_failed"),
          type: "error",
        });
        return;
      }

      await addMetaletSafeUtxo(revealTx, revealRes.data);
      updateNeedRefreshHome(getRandomID());
      navigate("SendSuccessNormalPage", {
        result: {
          txid: revealRes.data,
          chain: "btc",
          symbol: mrc20Data.tick.toUpperCase(),
          amount: inputAmount.trim(),
          address: inputAddress.trim(),
        },
      });
    } catch (err: any) {
      ToastView({
        text: err?.message || t("c_broadcast_failed"),
        type: "error",
      });
    } finally {
      setIsShowLoading(false);
    }
  };

  const metaData = mrc20Data.metaData;
  let mrc20Img = "";
  if (
    metaData &&
    metaData !== "undefined" &&
    JSON.stringify(metaData).includes("icon")
  ) {
    try {
      const metaDataObject = JSON.parse(metaData);
      const startIndex = metaData.indexOf("metafile://") + "metafile://".length;
      const endIndex = metaData.indexOf('"', startIndex);
      const extractedString = metaData.substring(startIndex, endIndex);

      if (metaDataObject?.icon?.startsWith("http")) {
        mrc20Img = metaDataObject.icon;
      } else if (extractedString) {
        mrc20Img =
          network === "mainnet"
            ? "https://man.metaid.io/content/" + extractedString
            : "https://man-test.metaid.io/content/" + extractedString;
      }
    } catch {
      mrc20Img = "";
    }
  }

  if (mrc20Data.tag && mrc20Data.tag.trim() === "id-coins") {
    if (
      mrc20Data.deployUserInfo?.avatar &&
      mrc20Data.deployUserInfo.avatar.trim() !== ""
    ) {
      mrc20Img = mrc20Data.deployUserInfo.avatar;
    } else {
      mrc20Img = "";
    }
  }

  return (
    <TouchableWithoutFeedback onPress={() => Keyboard.dismiss()}>
      <SafeAreaView style={{ flex: 1 }}>
        <LoadingModal
          isShow={isShowLoading}
          isCancel={true}
          event={() => {
            setIsShowLoading(false);
          }}
        />

        <LoadingNoticeModal title={noticeContent} isShow={isShowNotice} />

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
                <CircleAvatarLetter
                  letterStr={mrc20Data.tokenName.substring(0, 1)}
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
                  {inputAmount} {mrc20Data.tick}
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
                  {inputAmount} {mrc20Data.tick}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  justifyContent: "space-between",
                  marginBottom: 10,
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>
                  {t("c_fees")}
                </Text>
                <Text style={{ color: "#333", fontSize: 14 }}>{fee} BTC</Text>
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
            if (walletMode === wallet_mode_cold) {
              sendColdBtcConfirm();
            } else {
              await OpenModal();
            }
          }}
        />

        {isScan ? (
          <QRScanner
            handleScan={(data) => {
              const clean = (data || "").trim().replace(/^bitcoin:/i, "").split("?")[0];
              setInputAddress(clean);
              updateNextButton(clean, inputAmount);
              setIsScan(false);
            }}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <TitleBar />

            <View
              style={{
                justifyContent: "center",
                margin: 20,
                alignItems: "center",
                padding: 20,
              }}
            >
              {mrc20Img ? (
                <CircleAvatar
                  imageUrl={mrc20Img}
                  event={() => {}}
                  widthC={65}
                  heightC={65}
                />
              ) : (
                <CircleAvatarLetter
                  letterStr={mrc20Data.tokenName.substring(0, 1)}
                  widthC={70}
                  heightC={70}
                />
              )}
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
                {mrc20Data.tokenName}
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
                    paddingRight: 10,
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
                  alignItems: "center",
                  borderColor: isInputAmountFcous
                    ? themeColor
                    : "rgba(191, 194, 204, 0.5)",
                  flexDirection: "row",
                  borderWidth: 1,
                  height: 50,
                  borderRadius: 10,
                  marginTop: 40,
                }}
              >
                <TextInput
                  placeholder={t("c_amount")}
                  keyboardType={
                    Platform.OS == "android" ? "numeric" : "decimal-pad"
                  }
                  value={inputAmount}
                  onChangeText={(text) => {
                    const decimalPattern =
                      tokenDecimals === 0
                        ? /^\d*$/
                        : new RegExp(`^\\d*\\.?\\d{0,${tokenDecimals}}$`);

                    if (!decimalPattern.test(text)) {
                      return;
                    }

                    if (text && text !== ".") {
                      try {
                        if (
                          new Decimal(text).gt(
                            new Decimal(String(mrc20Data.balance ?? "0"))
                          )
                        ) {
                          ToastView({
                            text: t("c_insufficient_funds"),
                            type: "error",
                          });
                          return;
                        }
                      } catch {
                        return;
                      }
                    }

                    setInputAmount(text);
                    updateNextButton(inputAddress, text);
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

                <TouchableWithoutFeedback
                  onPress={() => {
                    const maxStr = String(mrc20Data.balance ?? "0");
                    setInputAmount(maxStr);
                    updateNextButton(inputAddress, maxStr);
                  }}
                >
                  <Text
                    style={[metaStyles.smallDefaultText, { marginRight: 10 }]}
                  >
                    {t("c_max")}
                  </Text>
                </TouchableWithoutFeedback>
              </View>
            </View>

            <View style={{ marginHorizontal: 20, paddingHorizontal: 25 }}>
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
                  {mrc20Data.balance} {mrc20Data.tick}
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
                  {mrc20Data.unsafeBalance} {mrc20Data.tick}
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
                marginTop: 90,
              }}
            >
              <RoundSimButton
                title={t("c_next")}
                event={() => {
                  if (!inputAddress.trim()) {
                    ToastView({ text: t("c_invalid_address"), type: "error" });
                    return;
                  }
                  if (!inputAmount.trim()) {
                    ToastView({ text: "Please input amount", type: "error" });
                    return;
                  }
                  if (walletMode !== wallet_mode_cold) {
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
