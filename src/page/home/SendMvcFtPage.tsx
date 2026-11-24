import {
  View,
  Text,
  Image,
  TextInput,
  TouchableWithoutFeedback,
  Modal,
  Platform,
  Keyboard,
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
import { navigate } from "../../base/NavigationService";
import { useData } from "../../hooks/MyProvider";
import { API_TARGET, API_NET, FtManager, mvc } from "meta-contract";
import { broadcastSpace, fetchMvcFeed } from "../../api/metaletservice";
import {
  caculateToSatDecimal,
  formatToDecimal,
  getRandomID,
  getWalletNetwork,
  isObserverWalletMode,
  parseToSpace,
} from "../../utils/WalletUtils";
import { getIconUri } from "@mvc-org/mvc-resources";
import { useTranslation } from "react-i18next";
import { getDefaultMVCTRate } from "@/queries/transaction";
import { FeedBean, FeedBtcObject } from "@/types/btcfeed";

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

function calcMvcTxFeeSats(tx: any, txHex: string, feeb: number): number {
  try {
    if (tx && typeof tx.getFee === "function") {
      const feeVal = Number(tx.getFee());
      if (Number.isFinite(feeVal) && feeVal > 0) {
        return Math.round(feeVal);
      }
    }
  } catch {
    // Fallback to byte-length estimate when input output metadata is unavailable
  }
  return Math.ceil(((txHex || "").length / 2) * feeb);
}

export default function SendMvcFtPage({ route }) {
  const [nextBtnColor, setNextBtnColor] = useState("rgba(23, 26, 255, 0.5)");
  const [inputAddress, setInputAddress] = useState("");
  const [inputAmount, setInputAmount] = useState("");
  const [isInputAddressFcous, setIsInputAddressFcous] = useState(false);
  const [isInputAmountFcous, setIsInputAmountFcous] = useState(false);

  const [isScan, setIsScan] = useState(false);
  const [isShowNotice, setIsShowNotice] = useState(false);
  const [isShowLoading, setIsShowLoading] = useState(false);
  const [noticeContent, setNoticeContent] = useState("Successful");
  const [confirmDailogState, setConfirmDailogState] = useState(false);
  const [isShowVerify, setIsShowVerify] = useState(false);

  const { metaletWallet } = useData();
  const { updateNeedRefreshHome } = useData();
  const { t } = useTranslation();

  const [fee, setfee] = useState("");
  const [rawTx, setrawTx] = useState("");
  const [routeCheckTxHex, setRouteCheckTxHex] = useState("");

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
      // Keep default MVC fee rate on network failure
    }
  }

  const { mvcFtData } = route.params;
  const tokenDecimals = Math.max(0, Number(mvcFtData?.decimal ?? 0));
  let ImageUrl = getIconUri({
    type: "metaContract",
    codehash: mvcFtData.codeHash,
    genesis: mvcFtData.genesis,
  });
  if (!ImageUrl) {
    ImageUrl = "1";
  }

  function ShowNotice(notice: string) {
    setNoticeContent(notice);
    setIsShowNotice(true);
    setTimeout(() => {
      setIsShowNotice(false);
    }, 1800);
  }

  const updateNextButton = (addr: string, amt: string) => {
    if (addr.trim().length > 0 && amt.trim().length > 0) {
      setNextBtnColor("rgba(23, 26, 255, 1)");
    } else {
      setNextBtnColor("rgba(23, 26, 255, 0.5)");
    }
  };

  const previewFtTransfer = async () => {
    const cleanAddress = inputAddress.trim();
    const cleanAmount = inputAmount.trim();
    if (!cleanAddress || !cleanAmount) {
      return;
    }

    const isCold = await isObserverWalletMode();
    if (isCold) {
      ToastView({ text: "Observer wallet cannot sign transactions", type: "error" });
      return;
    }

    const network = await getWalletNetwork();
    const mvcNet = network === "testnet" ? API_NET.TEST : API_NET.MAIN;

    if (!isValidMvcAddress(cleanAddress, mvcNet)) {
      ToastView({ text: t("c_invalid_address"), type: "error" });
      return;
    }

    const amountUnits = caculateToSatDecimal(cleanAmount, tokenDecimals);
    let parsedUnits = 0n;
    try {
      parsedUnits = BigInt(amountUnits);
    } catch {
      parsedUnits = 0n;
    }
    if (parsedUnits <= 0n) {
      ToastView({ text: "Invalid amount", type: "error" });
      return;
    }

    const maxUnits = BigInt(String(mvcFtData.confirmed ?? 0));
    if (parsedUnits > maxUnits) {
      ToastView({ text: t("c_insufficient_funds"), type: "error" });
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
      const privateKey: string = metaletWallet.currentMvcWallet.getPrivateKey();
      const ftManager = new FtManager({
        network: mvcNet,
        purse: privateKey,
        feeb: effectiveFeeb,
        apiTarget: API_TARGET.APIMVC,
      });

      const transferRes = await ftManager.transfer({
        codehash: mvcFtData.codeHash!,
        genesis: mvcFtData.genesis!,
        senderWif: privateKey,
        receivers: [
          {
            address: cleanAddress,
            amount: amountUnits,
          },
        ],
        noBroadcast: true,
      });

      if (!transferRes?.txHex || !transferRes?.routeCheckTxHex) {
        throw new Error(t("c_broadcast_failed"));
      }

      const routeFeeSats = calcMvcTxFeeSats(
        transferRes.routeCheckTx,
        transferRes.routeCheckTxHex,
        effectiveFeeb
      );
      const mainFeeSats = calcMvcTxFeeSats(
        transferRes.tx,
        transferRes.txHex,
        effectiveFeeb
      );
      const totalFeeSats = routeFeeSats + mainFeeSats;

      setRouteCheckTxHex(transferRes.routeCheckTxHex);
      setrawTx(transferRes.txHex);
      setfee(parseToSpace(String(totalFeeSats)));
      setConfirmDailogState(true);
    } catch (err: any) {
      const msg = err?.message || String(err);
      ShowNotice(msg);
    } finally {
      setIsShowLoading(false);
    }
  };

  const broadcastFtTransfer = async () => {
    if (!routeCheckTxHex || !rawTx) {
      ToastView({ text: t("c_broadcast_failed"), type: "error" });
      return;
    }

    try {
      setIsShowLoading(true);
      const routeRes = await broadcastSpace(routeCheckTxHex);
      if (!routeRes?.txid) {
        throw new Error(routeRes?.message || t("c_broadcast_failed"));
      }

      const txRes = await broadcastSpace(rawTx);
      if (!txRes?.txid) {
        throw new Error(txRes?.message || t("c_broadcast_failed"));
      }

      updateNeedRefreshHome(getRandomID());
      navigate("SendSuccessPage", {
        result: {
          chain: "mvc",
          symbol: mvcFtData.symbol.toUpperCase(),
          txid: txRes.txid,
          amount: inputAmount.trim(),
          address: inputAddress.trim(),
        },
      });
    } catch (err: any) {
      const msg = err?.message || t("c_broadcast_failed");
      ShowNotice(msg);
    } finally {
      setIsShowLoading(false);
    }
  };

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
                {mvcFtData.imageError ? (
                  <CircleAvatarLetter
                    letterStr={mvcFtData.name.substring(0, 1)}
                  />
                ) : (
                  <CircleAvatar imageUrl={ImageUrl} event={() => {}} />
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
                  {inputAmount} {mvcFtData.symbol.toUpperCase()}
                </Text>
              </View>

              <View>
                <Text style={{ marginTop: 15, color: "#666", fontSize: 14 }}>
                  {t("c_from")}
                </Text>
                <Text style={{ marginTop: 5, color: "#333", fontSize: 14 }}>
                  {metaletWallet.currentMvcWallet.getAddress()}
                </Text>
              </View>

              <View>
                <Text style={{ marginTop: 10, color: "#666", fontSize: 14 }}>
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
                <Text style={{ color: "#666", fontSize: 14 }}>
                  {t("c_amount")}
                </Text>
                <Text style={{ marginTop: 5, color: "#333", fontSize: 14 }}>
                  {inputAmount} {mvcFtData.symbol.toUpperCase()}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: "#666", fontSize: 14 }}>
                  {t("c_fees")}
                </Text>
                <Text style={{ color: "#333", fontSize: 14 }}>{fee} SPACE</Text>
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
                      <Text style={{ color: "#333" }}>{userSlowFeed.title}</Text>
                      <Text style={{ marginTop: 3, color: "#000" }}>
                        {userSlowFeed.feeRate} sat/vB
                      </Text>
                      <Text style={{ color: "#666", fontSize: 10, marginTop: 3 }}>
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
                      <Text style={{ color: "#666", fontSize: 10, marginTop: 3 }}>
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
                      <Text style={{ color: "#333" }}>{userFastFeed.title}</Text>
                      <Text style={{ marginTop: 3, color: "#000" }}>
                        {userFastFeed.feeRate} sat/vB
                      </Text>
                      <Text style={{ color: "#666", fontSize: 10, marginTop: 3 }}>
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
                      keyboardType={Platform.OS === "ios" ? undefined : "numeric"}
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
            await broadcastFtTransfer();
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
                margin: 20,
                alignItems: "center",
                padding: 20,
              }}
            >
              {mvcFtData.imageError ? (
                <CircleAvatarLetter letterStr={mvcFtData.name.substring(0, 1)} />
              ) : (
                <CircleAvatar imageUrl={ImageUrl} event={() => {}} />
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
                {mvcFtData.name}
              </Text>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 10,
                  backgroundColor: "rgba(23, 26, 255, 0.2)",
                  padding: 5,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 5,
                }}
              >
                <Text
                  style={{
                    color: "#171AFF",
                    fontSize: 11,
                    textAlign: "center",
                  }}
                >
                  MetaContract
                </Text>
              </View>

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

              <View style={{ flexDirection: "row", marginTop: 40 }}>
                <Text
                  style={{
                    color: "#333",
                    fontSize: 16,
                  }}
                >
                  {t("c_amount")}
                </Text>

                <View style={{ flex: 1 }} />

                <TouchableWithoutFeedback
                  onPress={() => {
                    const maxStr = formatToDecimal(
                      mvcFtData.confirmed,
                      tokenDecimals
                    );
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
                  placeholder={
                    formatToDecimal(mvcFtData.confirmed, tokenDecimals) +
                    " " +
                    mvcFtData.symbol.toUpperCase()
                  }
                  value={inputAmount}
                  keyboardType={tokenDecimals > 0 ? "decimal-pad" : "number-pad"}
                  onChangeText={(text) => {
                    const decimalPattern =
                      tokenDecimals === 0
                        ? /^\d*$/
                        : new RegExp(`^\\d*\\.?\\d{0,${tokenDecimals}}$`);
                    if (decimalPattern.test(text)) {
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
                  {mvcFtData.symbol.toUpperCase()}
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
                    marginTop: 30,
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
                event={previewFtTransfer}
                roundStytle={{ marginTop: 50 }}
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
