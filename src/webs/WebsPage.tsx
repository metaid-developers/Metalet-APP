import WebView from "react-native-webview";
import { ActionType } from "./actions/types";
import { injectedJavaScript } from "./inject";
import { createElement, ComponentType, useCallback } from "react";
import actionDispatcher from "./actions/action-dispatcher";
import React, { useEffect, useRef, useState } from "react";
import { navigate, goBack } from "@/base/NavigationService";
import { SafeAreaView } from "react-native-safe-area-context";
import CheckBadgeIcon from "@/components/icons/CheckBadgeIcon";
import {
  View,
  Text,
  Modal,
  Image,
  Button,
  Platform,
  Pressable,
  ScrollView,
  TouchableOpacity,
  TouchableWithoutFeedback,
  TextInput,
  Keyboard,
  BackHandler,
} from "react-native";
import {
  CircleAvatarLetter,
  LoadingModal,
  ToastView,
  VerifyModal,
} from "@/constant/Widget";
import { LinearGradient } from "expo-linear-gradient";
import MaskedView from "@react-native-masked-view/masked-view";
import {
  litterWhittleBgColor,
  metaStyles,
  themeColor,
} from "@/constant/Constants";
import { useTranslation } from "react-i18next";
import { Line } from "react-native-svg";
import {
  AsyncStorageUtil,
  no_notice_key,
} from "@/utils/AsyncStorageUtil";
import { useFocusEffect } from "@react-navigation/native";
import connector from "@/lib/connector";
import { getCurrentAccountId } from "@/lib/account";
import {
  extractTrustedHostFromUrl,
  isAllowedWebViewUrl,
  normalizeDappUrl,
  sanitizeDappIconUrl,
} from "./utils/urlSecurity";

interface Message {
  host: string;
  icon: string;
  nonce: string;
  channel: "to-metaidwallet";
  params: Record<string, unknown>;
  action: `${string}-${ActionType}`;
}

// Queries that access wallet balances, UTXOs, extended pubkeys, or payment/key operations require prior connection.
const CONNECTION_REQUIRED_QUERIES = new Set([
  "GetXPublicKey",
  "GetPKHByPath",
  "GetUtxos",
  "GetBTCUtxos",
  "GetBalance",
  "GetBTCBalance",
  "GetTokenBalance",
  "AddSafeUtxo",
  "SmallPay",
  "PushPsbt",
  "SaveBase64Image",
]);

// High-risk authorize actions that spend funds, sign transactions/PSBTs, or grant auto-payment require PIN check.
const PIN_REQUIRED_AUTHORIZE_ACTIONS = new Set([
  "SignBTCPsbt",
  "BTCTransfer",
  "Transfer",
  "TokenTransfer",
  "Pay",
  "SignTransaction",
  "SignTransactions",
  "UnlockP2PKHInput",
  "SignPartialTx",
  "Inscribe",
  "MRC20Deploy",
  "MRC20Mint",
  "MRC20Transfer",
  "MRC20TransferWithInscribe",
  "TransferNFT",
  "AutoPayment",
  "Merge",
  "EciesDecrypt",
]);

export default function WebsPage(props) {
  const [canGoBack, setCanGoBack] = useState(false);
  const webViewRef = useRef<WebView | null>(null);
  const rawRouteUrl = props.route?.params?.url;
  const initialSafeUrl = normalizeDappUrl(rawRouteUrl) || "";
  const [uri, setURI] = useState(initialSafeUrl);
  const [uriReady, setReadyURI] = useState(initialSafeUrl);
  const currentTrustedUrlRef = useRef<string>(initialSafeUrl);
  const [icon, setIcon] = useState(
    sanitizeDappIconUrl(props.route?.params?.icon)
  );
  const [host, setHost] = useState("");
  const [actionName, setActionName] = useState("");
  const [descriptions, setDescriptions] = useState<string[]>([]);
  const [actionMsg, setActionMsg] = useState<Message>();
  const [modalVisible, setModalVisible] = useState(false);
  const [isShowDappVerify, setIsShowDappVerify] = useState(false);
  const [needEstimated, setNeedEstimated] = useState(false);
  const [isFocusEdit, setIsFocusEdit] = useState(false);
  const [componentInfo, setComponentInfo] = useState<{
    params: Record<string, unknown>;
    component: ComponentType<{
      params: object;
      ref?: React.MutableRefObject<any>;
    }>;
  } | null>(null);

  const metaidComponentRef = useRef<{
    getEstimatedData: () => any;
  } | null>(null);

  const [isShowLoading, setIsShowLoading] = useState(false);
  const [isShowWebNotice, setIsShowWebNotice] = useState(false);
  const { t } = useTranslation();
  const [isAgree, setIsAgree] = useState(false);

  useEffect(() => {
    const safeNextUrl = normalizeDappUrl(props.route?.params?.url);
    if (!safeNextUrl) {
      navigate("DappsPage");
      return;
    }
    if (safeNextUrl !== uri) {
      currentTrustedUrlRef.current = safeNextUrl;
      setURI(safeNextUrl);
      setReadyURI(safeNextUrl);
      setIcon(sanitizeDappIconUrl(props.route?.params?.icon));
    }
    initData();
  }, [rawRouteUrl]);

  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        if (canGoBack && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        } else {
          goBack();
          return true;
        }
      };

      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        onBackPress
      );
      return () => subscription.remove();
    }, [canGoBack])
  );

  async function initData() {
    const storedNoNotice = await AsyncStorageUtil.getItem(no_notice_key);
    setIsAgree(Boolean(storedNoNotice));
  }

  const onError = ({ nativeEvent }) => {
    console.warn("WebView load error:", nativeEvent?.description);
  };

  const postMessage = (message: string) => {
    webViewRef.current?.postMessage(message);
  };

  const replyToDapp = (nonce: string | undefined, data: unknown) => {
    if (!nonce) return;
    postMessage(
      JSON.stringify({
        nonce,
        data,
      })
    );
  };

  const handlerMessage = async (
    rawMessage: Message & { type?: string; data?: unknown },
    nativeEventUrl?: string
  ) => {
    if (!rawMessage || typeof rawMessage !== "object") return;
    if (rawMessage.type === "Console") {
      return;
    }
    if (
      rawMessage.channel !== "to-metaidwallet" ||
      typeof rawMessage.action !== "string"
    ) {
      return;
    }

    // Derive the REAL origin host from the native WebView URL, never trusting webpage-supplied `message.host`.
    const trustedHost =
      extractTrustedHostFromUrl(nativeEventUrl) ||
      extractTrustedHostFromUrl(currentTrustedUrlRef.current);

    if (!trustedHost) {
      replyToDapp(rawMessage.nonce, {
        error: "Untrusted or unsupported page origin",
      });
      return;
    }

    const safeIcon = sanitizeDappIconUrl(rawMessage.icon);
    const message: Message = {
      ...rawMessage,
      host: trustedHost,
      icon: safeIcon,
      params:
        rawMessage.params && typeof rawMessage.params === "object"
          ? { ...rawMessage.params }
          : {},
    };

    let [rawActionName, actionType] = message.action.split("-") as [
      string,
      ActionType | string
    ];

    const accountId = await getCurrentAccountId();
    const isSiteConnected = accountId
      ? await connector.isConnected(accountId, trustedHost)
      : false;

    // ECDH: only allow silent MetaID m/100' ECDH if this exact host is already connected by the user;
    // otherwise require explicit user authorization modal first.
    if (rawActionName === "ECDH") {
      actionType = isSiteConnected ? ActionType.Query : ActionType.Authorize;
    }

    if (rawActionName === "Connect") {
      message.params.icon = safeIcon;
    }

    if (actionType === ActionType.Authorize) {
      try {
        const { title, descriptions, component, needEstimated } =
          actionDispatcher(rawActionName, ActionType.Authorize);
        setActionMsg(message);
        if (safeIcon) {
          setIcon(safeIcon);
        }
        setHost(trustedHost);
        setActionName(title);
        setComponentInfo({ component, params: message.params });
        setDescriptions(descriptions || []);
        setNeedEstimated(Boolean(needEstimated));
        setModalVisible(true);
      } catch (e: any) {
        replyToDapp(message.nonce, {
          error: e?.message || `Unsupported action: ${rawActionName}`,
        });
      }
    } else if (actionType === ActionType.Query) {
      if (CONNECTION_REQUIRED_QUERIES.has(rawActionName) && !isSiteConnected) {
        replyToDapp(message.nonce, {
          error: "Wallet is not connected to this site",
        });
        return;
      }

      try {
        const { process } = actionDispatcher(rawActionName, ActionType.Query);
        const data = await process(message.params, trustedHost);
        replyToDapp(
          message.nonce,
          data !== undefined ? data : { error: `Empty response for ${rawActionName}` }
        );
      } catch (e: any) {
        replyToDapp(message.nonce, {
          error: e?.message || String(e),
        });
      }
    }
  };

  const cancelAction = () => {
    if (actionMsg?.nonce) {
      replyToDapp(actionMsg.nonce, {
        status: "canceled",
        error: "User rejected the request",
      });
    }
    setIsShowDappVerify(false);
    setModalVisible(false);
  };

  const errorAction = (errorMessage: string) => {
    if (actionMsg?.nonce) {
      replyToDapp(actionMsg.nonce, {
        status: errorMessage,
        info: errorMessage,
        error: errorMessage,
      });
    }
    setIsShowDappVerify(false);
    setModalVisible(false);
  };

  const executeConfirmedAuthorize = async () => {
    if (!actionMsg || !componentInfo) return;
    setIsShowLoading(true);
    try {
      const [rawActionName] = actionMsg.action.split("-");
      const { process } = actionDispatcher(rawActionName, ActionType.Authorize);
      const data = await process(componentInfo.params, actionMsg.host);
      setIsShowLoading(false);
      replyToDapp(actionMsg.nonce, data);
      setModalVisible(false);
    } catch (e: any) {
      setIsShowLoading(false);
      const msg = e?.message || String(e);
      ToastView({ text: msg, type: "error", time: 3000 });
      errorAction(msg);
    }
  };

  const confirmAction = async () => {
    if (!actionMsg) return;
    const [rawActionName, actionType] = actionMsg.action.split("-");

    if (actionType === ActionType.Authorize && needEstimated) {
      setIsShowLoading(true);
      try {
        const data = metaidComponentRef.current?.getEstimatedData();
        const { nextComponent, estimate } = actionDispatcher(
          rawActionName,
          ActionType.Authorize
        );
        const params = await estimate(data);
        setNeedEstimated(false);
        setComponentInfo({ component: nextComponent, params });
        setIsShowLoading(false);
      } catch (e: any) {
        setIsShowLoading(false);
        const msg = e?.message || String(e);
        ToastView({ text: msg, type: "error", time: 3000 });
        errorAction(msg);
      }
      return;
    }

    if (PIN_REQUIRED_AUTHORIZE_ACTIONS.has(rawActionName)) {
      setIsShowDappVerify(true);
      return;
    }

    await executeConfirmedAuthorize();
  };

  const handleNavigationStateChange = (navState) => {
    setCanGoBack(Boolean(navState.canGoBack));
    if (isAllowedWebViewUrl(navState.url)) {
      currentTrustedUrlRef.current = navState.url;
      setReadyURI(navState.url);
      setURI(navState.url);
    }
  };

  const applyNewUrlInput = (targetRaw: string) => {
    const normalized = normalizeDappUrl(targetRaw);
    if (!normalized) {
      ToastView({
        text: "Only valid http(s) URLs are supported",
        type: "error",
      });
      return;
    }
    currentTrustedUrlRef.current = normalized;
    setReadyURI(normalized);
    setURI(normalized);
  };

  if (!initialSafeUrl) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <Text>Redirecting...</Text>
      </View>
    );
  }

  return (
    <TouchableWithoutFeedback
      onPress={() => {
        Keyboard.dismiss();
        setIsFocusEdit(false);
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

        {/* Wallet PIN check before executing sensitive DApp spending/signing actions */}
        <VerifyModal
          isShow={isShowDappVerify}
          eventCancel={() => {
            setIsShowDappVerify(false);
          }}
          event={() => {
            setIsShowDappVerify(false);
            executeConfirmedAuthorize();
          }}
        />

        <Modal
          animationType="slide"
          visible={modalVisible && !isShowDappVerify}
          onRequestClose={cancelAction}
        >
          <SafeAreaView
            style={{ flex: 1, margin: Platform.OS === "ios" ? 30 : 0 }}
          >
            <View
              style={{
                flex: 1,
                margin: 20,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <View
                style={{
                  alignItems: "center",
                  justifyContent: "center",
                  marginTop: 20,
                }}
              >
                <MaskedView
                  style={{
                    flexDirection: "row",
                    height: 60,
                  }}
                  maskElement={
                    <Text
                      style={{
                        fontSize: 20,
                        textAlign: "center",
                        justifyContent: "center",
                        alignItems: "center",
                        fontWeight: "bold",
                      }}
                    >
                      AUTHORIZE
                    </Text>
                  }
                >
                  <LinearGradient
                    colors={["#6CE5F7", "#1F2CFF"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={{ flex: 1 }}
                  />
                </MaskedView>
              </View>

              {icon ? (
                <Image
                  source={{ uri: icon }}
                  style={{ width: 80, height: 80, borderRadius: 10 }}
                />
              ) : (
                <CircleAvatarLetter
                  widthC={70}
                  heightC={70}
                  letterStr={host[0] || ""}
                />
              )}

              <Text
                style={{
                  fontSize: 14,
                  color: "#6B7280",
                  paddingVertical: 16,
                }}
              >
                {`${host} would like to:`}
              </Text>

              <ScrollView
                style={{
                  overflow: "scroll",
                  borderRadius: 8,
                  backgroundColor: "#F9FAFB",
                  width: "100%",
                }}
              >
                <View
                  style={{
                    padding: 16,
                    gap: 8,
                  }}
                >
                  {componentInfo
                    ? createElement(
                        componentInfo.component,
                        {
                          params: componentInfo.params,
                          ref: needEstimated ? metaidComponentRef : undefined,
                        },
                        <View style={{ gap: 8 }}>
                          <Text style={{ fontSize: 16, fontWeight: "600" }}>
                            {actionName}
                          </Text>
                          {(descriptions || []).map((description, index) => (
                            <View
                              key={index}
                              style={{
                                flexDirection: "row",
                                gap: 4,
                                width: "100%",
                              }}
                            >
                              <CheckBadgeIcon
                                style={{ width: 24, height: 24, marginTop: -2 }}
                              />
                              <Text style={{ flex: 1 }}>{description}</Text>
                            </View>
                          ))}
                        </View>
                      )
                    : null}
                </View>
              </ScrollView>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  paddingTop: 24,
                  paddingBottom: 48,
                  width: "100%",
                  gap: 8,
                }}
              >
                <Pressable
                  onPress={cancelAction}
                  style={{
                    width: 120,
                    borderRadius: 24,
                    backgroundColor: "#ADD8E6",
                    paddingVertical: 16,
                  }}
                >
                  <Text
                    style={{
                      textAlign: "center",
                      fontSize: 12,
                      color: "#1E40AF",
                    }}
                  >
                    {t("c_cancel")}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    confirmAction();
                  }}
                  style={{
                    width: 120,
                    borderRadius: 30,
                    backgroundColor: "#1E40AF",
                    paddingVertical: 16,
                  }}
                >
                  <Text
                    style={{
                      textAlign: "center",
                      fontSize: 12,
                      color: "white",
                    }}
                  >
                    {needEstimated ? t("c_next") : t("c_confirm")}
                  </Text>
                </Pressable>
              </View>
            </View>
          </SafeAreaView>
        </Modal>

        <Modal visible={isShowWebNotice} transparent={true}>
          <View
            style={{
              flex: 1,
              backgroundColor: "rgba(0,0,0,0.5)",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <View
              style={{
                backgroundColor: "#fff",
                borderRadius: 10,
                paddingHorizontal: 30,
                paddingTop: 25,
                marginHorizontal: 20,
                paddingBottom: 15,
                height: "45%",
                width: "80%",
              }}
            >
              <Text
                style={[
                  metaStyles.largeDefaultLittleText,
                  { textAlign: "center" },
                ]}
              >
                {t("n_web_response_title")}
              </Text>
              <Line />
              <ScrollView>
                <Text
                  style={[
                    {
                      color: "#333333",
                      fontSize: 16,
                      lineHeight: 22,
                      marginTop: 15,
                    },
                  ]}
                >
                  {t("n_web_response_notice")}
                </Text>
              </ScrollView>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginTop: 15,
                  marginBottom: 20,
                }}
              >
                {isAgree ? (
                  <TouchableWithoutFeedback
                    onPress={() => {
                      setIsAgree(false);
                      AsyncStorageUtil.setItem(no_notice_key, false);
                    }}
                  >
                    <Image
                      source={require("../../image/metalet_wallet_check_select.png")}
                      style={{ width: 20, height: 20, marginRight: 10 }}
                    />
                  </TouchableWithoutFeedback>
                ) : (
                  <TouchableWithoutFeedback
                    onPress={() => {
                      setIsAgree(true);
                      AsyncStorageUtil.setItem(no_notice_key, true);
                    }}
                  >
                    <Image
                      source={require("../../image/metalet_wallet_check_normal_icom.png")}
                      style={{ width: 20, height: 20, marginRight: 10 }}
                    />
                  </TouchableWithoutFeedback>
                )}

                <Text style={[metaStyles.defaultText, { marginTop: 0 }]}>
                  {t("n_web_response_confirm")}
                </Text>
              </View>
              <View
                style={{ flexDirection: "row", justifyContent: "space-around" }}
              >
                <TouchableWithoutFeedback
                  onPress={() => {
                    setIsShowWebNotice(false);
                  }}
                >
                  <Text
                    style={[
                      metaStyles.largeDefaultLittleText,
                      { textAlign: "center", color: themeColor },
                    ]}
                  >
                    {t("c_cancel")}
                  </Text>
                </TouchableWithoutFeedback>
                <TouchableWithoutFeedback
                  onPress={() => {
                    setIsShowWebNotice(false);
                    setIsFocusEdit(false);
                    Keyboard.dismiss();
                    applyNewUrlInput(uriReady);
                  }}
                >
                  <Text
                    style={[
                      metaStyles.largeDefaultLittleText,
                      { textAlign: "center", color: themeColor },
                    ]}
                  >
                    {t("c_confirm")}
                  </Text>
                </TouchableWithoutFeedback>
              </View>
            </View>
          </View>
        </Modal>

        <View
          style={{
            flexDirection: "row",
            padding: 10,
            alignItems: "center",
            backgroundColor: "#fff",
          }}
        >
          <TouchableWithoutFeedback
            onPress={() => {
              if (webViewRef.current) webViewRef.current.goBack();
            }}
          >
            <Image
              source={require("../../image/meta_back_icon.png")}
              style={{ width: 22, height: 22 }}
            />
          </TouchableWithoutFeedback>

          <TextInput
            style={{
              backgroundColor: litterWhittleBgColor,
              flex: 1,
              padding: 10,
              borderRadius: 10,
              overflow: "hidden",
            }}
            numberOfLines={1}
            autoCapitalize="none"
            autoCorrect={false}
            value={uriReady}
            onFocus={() => {
              setIsFocusEdit(true);
            }}
            onChangeText={(text) => setReadyURI(text)}
          />

          <TouchableOpacity
            onPress={() => {
              if (isFocusEdit == false) {
                if (webViewRef.current) webViewRef.current.reload();
              } else {
                setIsFocusEdit(false);
                Keyboard.dismiss();

                if (!normalizeDappUrl(uriReady)) {
                  ToastView({
                    text: "Only valid http(s) URLs are supported",
                    type: "error",
                  });
                  return;
                }

                if (isAgree) {
                  applyNewUrlInput(uriReady);
                } else {
                  setIsShowWebNotice(true);
                }
              }
            }}
            style={{
              borderWidth: 1,
              borderColor: "#E7E7E7",
              borderRadius: 50,
              width: 32,
              height: 32,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              marginLeft: 5,
            }}
          >
            {isFocusEdit === true ? (
              <Image
                source={require("../../image/meta_search_icon.png")}
                style={{ width: 16, height: 16 }}
              />
            ) : (
              <Image
                source={require("../../image/icon_refresh.png")}
                style={{ width: 16, height: 16 }}
              />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              goBack();
            }}
            style={{
              marginLeft: 5,
              borderWidth: 1,
              borderColor: "#E7E7E7",
              borderRadius: 50,
              width: 32,
              height: 32,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Image
              source={require("../../image/metalet_close_big_icon.png")}
              style={{ width: 13, height: 13 }}
            />
          </TouchableOpacity>
        </View>

        {Platform.OS === "web" ? (
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
              width: "100%",
              height: "100%",
            }}
          >
            <Text style={{ marginBottom: 16 }}>
              GetWebView does not support on web
            </Text>
            <Button onPress={() => setModalVisible(true)} title="Show Modal" />
          </View>
        ) : (
          <WebView
            style={{ flex: 1 }}
            ref={webViewRef}
            source={{ uri }}
            onError={onError}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            javaScriptEnabled={true}
            injectedJavaScript={injectedJavaScript}
            domStorageEnabled={true}
            scrollEnabled={true}
            nestedScrollEnabled={true}
            cacheEnabled={true}
            javaScriptCanOpenWindowsAutomatically={false}
            onShouldStartLoadWithRequest={(request) => {
              return isAllowedWebViewUrl(request.url);
            }}
            onMessage={(e) => {
              try {
                const parsed = JSON.parse(e.nativeEvent.data);
                handlerMessage(parsed, e.nativeEvent.url);
              } catch {
                // Ignore malformed non-JSON messages from page scripts
              }
            }}
            userAgent={
              Platform.OS === "ios" ? "Metalet-iOS" : "Metalet-Android"
            }
            androidLayerType="hardware"
            onNavigationStateChange={handleNavigationStateChange}
            originWhitelist={["https://*", "http://*"]}
          />
        )}
      </SafeAreaView>
    </TouchableWithoutFeedback>
  );
}
