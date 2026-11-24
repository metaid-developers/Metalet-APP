import {
  View,
  Text,
  Image,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import { metaStyles, themeColor } from "@/constant/Constants";
import { METALET_WALLET_PREFIX } from "@/queries/hosts";
import { navigatePush } from "@/base/NavigationService";
import { Data, Recommend } from "@/api/type/DappListBean";
import { fetchDappList } from "@/api/metaletservice";
import {
  AsyncStorageUtil,
  dapp_list_cache_prefix,
} from "@/utils/AsyncStorageUtil";
import useNetworkStore from "@/stores/useNetworkStore";

function normalizeArray(value: unknown): Recommend[] {
  return Array.isArray(value) ? (value as Recommend[]) : [];
}

function resolveAssetUri(path?: string): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  return `${METALET_WALLET_PREFIX}${path}`;
}

export default function DappsPage() {
  const { network } = useNetworkStore();
  const cacheKey = `${dapp_list_cache_prefix}${network || "livenet"}`;

  const [topList, setTopList] = useState<Recommend[]>([]);
  const [topsFallbackList, setTopsFallbackList] = useState<Recommend[]>([]);
  const [bridgeList, setBridgeList] = useState<Recommend[]>([]);
  const [marketList, setMarketList] = useState<Recommend[]>([]);
  const [metaSoList, setMetaSoList] = useState<Recommend[]>([]);
  const [toolsList, setToolsList] = useState<Recommend[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [hasError, setHasError] = useState<boolean>(false);

  const hasDataRef = useRef<boolean>(false);
  const lastFetchedAtRef = useRef<number>(0);

  const applyDappData = useCallback((data?: Partial<Data> | null) => {
    const nextRecommend = normalizeArray(data?.recommend);
    const nextTops = normalizeArray(data?.tops);
    const nextBridge = normalizeArray(data?.classify?.Bridge);
    const nextMarket = normalizeArray(data?.classify?.MarketPlace);
    const nextMetaSo = normalizeArray(data?.classify?.MetaSo);
    const nextTools = normalizeArray(data?.classify?.Tools);

    setTopList(nextRecommend);
    setTopsFallbackList(nextTops);
    setBridgeList(nextBridge);
    setMarketList(nextMarket);
    setMetaSoList(nextMetaSo);
    setToolsList(nextTools);

    const anyData =
      nextRecommend.length > 0 ||
      nextTops.length > 0 ||
      nextBridge.length > 0 ||
      nextMarket.length > 0 ||
      nextMetaSo.length > 0 ||
      nextTools.length > 0;
    hasDataRef.current = anyData;
    return anyData;
  }, []);

  const refresh = useCallback(
    async (options?: { manual?: boolean }) => {
      const manual = Boolean(options?.manual);
      if (manual) {
        setIsRefreshing(true);
      } else if (!hasDataRef.current) {
        setIsLoading(true);
      }
      setHasError(false);

      try {
        const cached = await AsyncStorageUtil.getItem(cacheKey);
        if (cached && !hasDataRef.current) {
          applyDappData(cached);
          setIsLoading(false);
        }

        const dappList = await fetchDappList();
        if (dappList && dappList.code === 0 && dappList.data) {
          applyDappData(dappList.data);
          lastFetchedAtRef.current = Date.now();
          await AsyncStorageUtil.setItem(cacheKey, dappList.data);
          setHasError(false);
        } else if (!hasDataRef.current) {
          setHasError(true);
        }
      } catch (error) {
        console.log("DappsPage refresh error:", error);
        if (!hasDataRef.current) {
          setHasError(true);
        }
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [applyDappData, cacheKey]
  );

  useEffect(() => {
    hasDataRef.current = false;
    lastFetchedAtRef.current = 0;
    refresh();
  }, [refresh]);

  useFocusEffect(
    useCallback(() => {
      const stale = Date.now() - lastFetchedAtRef.current > 60000;
      if (!hasDataRef.current || stale) {
        refresh();
      }
    }, [refresh])
  );

  const openDapp = useCallback((item?: Recommend) => {
    if (!item?.url) return;
    navigatePush("WebsPage", {
      url: item.url,
      icon: resolveAssetUri(item.icon) || "",
    });
  }, []);

  const recommendRows = useMemo(() => {
    const rows: Recommend[][] = [];
    for (let i = 0; i < topList.length; i += 2) {
      rows.push(topList.slice(i, i + 2));
    }
    return rows;
  }, [topList]);

  const sections = useMemo(() => {
    const list = [
      { title: "Marketplace", data: marketList },
      { title: "Bridge", data: bridgeList },
      { title: "MetaSo", data: metaSoList },
      { title: "Tools", data: toolsList },
    ].filter((s) => s.data.length > 0);

    if (list.length === 0 && topsFallbackList.length > 0) {
      list.push({ title: "Top", data: topsFallbackList });
    }
    return list;
  }, [marketList, bridgeList, metaSoList, toolsList, topsFallbackList]);

  const renderListItem = (item: Recommend, index: number, sectionTitle: string) => {
    const iconUri = resolveAssetUri(item.icon);
    return (
      <TouchableOpacity
        key={`${sectionTitle}-${item.url || item.name}-${index}`}
        activeOpacity={0.7}
        onPress={() => openDapp(item)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          width: "100%",
          paddingVertical: 8,
          marginTop: 4,
        }}
      >
        <Image
          style={{
            width: 48,
            height: 48,
            borderRadius: 16,
            backgroundColor: "#F5F7F9",
          }}
          source={iconUri ? { uri: iconUri } : undefined}
        />
        <View
          style={{
            flex: 1,
            flexDirection: "column",
            marginLeft: 12,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              fontSize: 14,
              fontWeight: "500",
              color: "#333333",
            }}
          >
            {item.name}
          </Text>
          <Text
            numberOfLines={2}
            style={{
              color: "#666666",
              fontSize: 12,
              marginTop: 4,
            }}
          >
            {item.desc}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: "#fff" }}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: "#fff",
        }}
      >
        <Text
          style={[
            { textAlign: "left", marginTop: 20, marginHorizontal: 20 },
            metaStyles.titleText,
          ]}
        >
          DApp
        </Text>

        {isLoading && !hasDataRef.current ? (
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator size="large" color={themeColor} />
          </View>
        ) : hasError && !hasDataRef.current ? (
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 32,
            }}
          >
            <Text
              style={{
                color: "#666666",
                fontSize: 14,
                textAlign: "center",
                marginBottom: 16,
              }}
            >
              Failed to load DApps. Please check your network and try again.
            </Text>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => refresh({ manual: true })}
              style={{
                backgroundColor: themeColor,
                paddingHorizontal: 24,
                paddingVertical: 10,
                borderRadius: 20,
              }}
            >
              <Text style={{ color: "#FFFFFF", fontWeight: "600", fontSize: 14 }}>
                Retry
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingHorizontal: 20,
              paddingTop: 16,
              paddingBottom: 24,
            }}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={isRefreshing}
                onRefresh={() => refresh({ manual: true })}
                tintColor={themeColor}
                colors={[themeColor]}
              />
            }
          >
            {recommendRows.length > 0 && (
              <View style={{ marginBottom: 12 }}>
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: 14,
                    color: "#333333",
                  }}
                >
                  Recommended
                </Text>

                {recommendRows.map((row, rowIndex) => (
                  <View
                    key={`recommend-row-${rowIndex}`}
                    style={{
                      flexDirection: "row",
                      marginTop: 10,
                    }}
                  >
                    {row.map((item, colIndex) => {
                      const recoverUri = resolveAssetUri(
                        item.recover || item.icon
                      );
                      const fallbackColor =
                        (rowIndex * 2 + colIndex) % 2 === 0
                          ? "#0F0503"
                          : "#382EA8";
                      return (
                        <TouchableOpacity
                          key={`recommend-${item.url || item.name}-${colIndex}`}
                          activeOpacity={0.85}
                          onPress={() => openDapp(item)}
                          style={{
                            flex: 1,
                            aspectRatio: 1,
                            borderRadius: 16,
                            overflow: "hidden",
                            backgroundColor: "#F5F7F9",
                            marginRight: colIndex === 0 ? 5 : 0,
                            marginLeft: colIndex === 1 ? 5 : 0,
                          }}
                        >
                          {recoverUri ? (
                            <Image
                              style={{
                                width: "100%",
                                height: "100%",
                              }}
                              resizeMode="cover"
                              source={{ uri: recoverUri }}
                            />
                          ) : null}
                          <View
                            style={{
                              backgroundColor: item.themeColor || fallbackColor,
                              minHeight: 50,
                              width: "100%",
                              position: "absolute",
                              bottom: 0,
                              flexDirection: "row",
                              alignItems: "center",
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: "#FFFFFF",
                                  fontWeight: "bold",
                                  fontSize: 13,
                                }}
                              >
                                {item.name}
                              </Text>
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: "rgba(255,255,255,0.85)",
                                  fontSize: 12,
                                  marginTop: 1,
                                }}
                              >
                                {item.desc}
                              </Text>
                            </View>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                    {row.length === 1 && (
                      <View style={{ flex: 1, marginLeft: 5 }} />
                    )}
                  </View>
                ))}
              </View>
            )}

            {sections.map((section) => (
              <View key={section.title} style={{ marginTop: 12 }}>
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: 14,
                    color: "#333333",
                    marginBottom: 4,
                  }}
                >
                  {section.title}
                </Text>
                {section.data.map((item, idx) =>
                  renderListItem(item, idx, section.title)
                )}
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </SafeAreaView>
  );
}
