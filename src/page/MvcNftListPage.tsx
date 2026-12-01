import {
  View,
  Text,
  FlatList,
  Image,
  Dimensions,
  StyleSheet,
  TouchableWithoutFeedback,
  ActivityIndicator,
} from "react-native";
import type { ListRenderItemInfo } from "react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { TitleBar } from "../constant/Widget";
import { getShowImageUrl } from "../utils/MetaFunUiils";
import { navigate } from "../base/NavigationService";
import { useData } from "@/hooks/MyProvider";
import { MvcNftDetail } from "@/api/type/MvcNftData";
import { fetchMvcNftSerList } from "@/api/metaletservice";

const NFT_PAGE_SIZE = 10;

export default function MvcNftListPage({ props, route }) {
  const { myObject } = route.params;
  const [genesisNftList, setGenesisNftList] = useState<MvcNftDetail[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const { mvcAddress } = useData();
  const nextFlagRef = useRef("");
  const hasMoreRef = useRef(true);
  const loadingRef = useRef(false);

  const loadNftPage = useCallback(
    async (reset: boolean = false) => {
      if (loadingRef.current || (!reset && !hasMoreRef.current)) {
        return;
      }

      loadingRef.current = true;
      if (reset) {
        setRefreshing(true);
      } else {
        setLoadingMore(true);
      }
      const currentFlag = reset ? "" : nextFlagRef.current;

      try {
        const page = await fetchMvcNftSerList(
          mvcAddress,
          myObject.codehash,
          myObject.genesis,
          NFT_PAGE_SIZE,
          currentFlag,
        );
        const nextFlag = page.nextFlag || "";

        if (reset) {
          setGenesisNftList(page.list);
        } else {
          setGenesisNftList((currentList) => {
            const existing = new Set(
              currentList.map((item) => `${item.txId}:${item.txIndex}`),
            );
            const newItems = page.list.filter(
              (item) => !existing.has(`${item.txId}:${item.txIndex}`),
            );
            return [...currentList, ...newItems];
          });
        }

        nextFlagRef.current = nextFlag;
        hasMoreRef.current =
          page.list.length === NFT_PAGE_SIZE &&
          nextFlag !== "" &&
          nextFlag !== "0" &&
          nextFlag !== currentFlag;
      } catch (e) {
        console.log("读取数据信息错误", e);
      } finally {
        loadingRef.current = false;
        setRefreshing(false);
        setLoadingMore(false);
      }
    },
    [mvcAddress, myObject.codehash, myObject.genesis],
  );

  useEffect(() => {
    void loadNftPage(true);
  }, [loadNftPage]);

  const renderNftItem = ({ item }: ListRenderItemInfo<MvcNftDetail>) => {
    const imageUrl = getShowImageUrl(item.icon!);
    return (
      <TouchableWithoutFeedback
        onPress={() => {
          navigate("MvcNftDetailPage", { myObject: item });
        }}
      >
        <View style={styles.itemStyle}>
          <Image source={{ uri: imageUrl }} style={styles.detailItemStyle} />
          <Text
            style={{
              marginTop: 10,
              color: "#000",
              textAlign: "center",
              fontSize: 12,
            }}
          >
            #{item.tokenIndex}
          </Text>
          <Text
            style={{
              marginTop: 5,
              marginBottom: 5,
              color: "#666",
              fontSize: 13,
            }}
          >
            {item.name!}
          </Text>
        </View>
      </TouchableWithoutFeedback>
    );
  };

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <TitleBar />
      <View style={{ flex: 1, justifyContent: "center" }}>
        <View style={{ flex: 1, flexDirection: "row" }}>
          <FlatList
            keyExtractor={(item) => `${item.txId}:${item.txIndex}`}
            data={genesisNftList}
            renderItem={renderNftItem}
            numColumns={3}
            style={{ flex: 1, marginLeft: 20 }}
            refreshing={refreshing}
            onRefresh={() => void loadNftPage(true)}
            onEndReached={() => void loadNftPage()}
            onEndReachedThreshold={0.4}
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator style={{ marginVertical: 16 }} />
              ) : null
            }
          />
        </View>
      </View>
    </SafeAreaView>
  );
}

const { width } = Dimensions.get("window");

const styles = StyleSheet.create({
  itemStyle: {
    // backgroundColor:'#171AFF',
    borderRadius: 8,
    height: "auto",
    width: width / 3.5,
    marginTop: 10,

    alignItems: "center",
    marginRight: 10,
  },
  detailItemStyle: {
    width: width / 4,
    height: width / 4,
    borderRadius: 10,
  },
});
