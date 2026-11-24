import {
  View,
  Text,
  Image,
  TextInput,
  TouchableWithoutFeedback,
  Modal,
  Keyboard,
} from 'react-native';
import React, { useEffect, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  LoadingModal,
  LoadingNoticeModal,
  QRScanner,
  RoundSimButton,
  RoundSimButtonFlee,
  TitleBar,
  ToastView,
  VerifyModal,
} from '../../constant/Widget';
import {
  grayNormalColor,
  metaStyles,
  themeColor,
} from '../../constant/Constants';
import { navigate } from '../../base/NavigationService';
import { useData } from '../../hooks/MyProvider';
import { getRandomID, parseToSat } from '../../utils/WalletUtils';
import { wallet_mode_cold } from '@/utils/AsyncStorageUtil';
import { useTranslation } from 'react-i18next';
import { isNotEmpty } from '@/utils/StringUtils';
import {
  DOGE_DUST_SATS,
  DogeUTXO,
  isValidDogeAddress,
} from '@/wallet/DogeCoinWallet';

function normalizeScannedDogeAddress(raw: string): { address: string; amount?: string } {
  const trimmed = (raw || '').trim();
  if (/^dogecoin:/i.test(trimmed)) {
    const withoutScheme = trimmed.replace(/^dogecoin:/i, '');
    const [addrPart, queryPart] = withoutScheme.split('?');
    let amount: string | undefined;
    if (queryPart) {
      const params = new URLSearchParams(queryPart);
      const amt = params.get('amount');
      if (amt && /^\d*\.?\d{0,8}$/.test(amt)) {
        amount = amt;
      }
    }
    return { address: (addrPart || '').trim(), amount };
  }
  return { address: trimmed };
}

export default function SendDogePage() {
  const [nextBtnColor, setNextBtnColor] = useState('rgba(23, 26, 255, 0.5)');
  const [inputAddress, setInputAddress] = useState('');
  const [inputAmount, setInputAmount] = useState('');
  const [isInputAddressFcous, setIsInputAddressFcous] = useState(false);
  const [isInputAmountFcous, setIsInputAmountFcous] = useState(false);
  const [isMaxMode, setIsMaxMode] = useState(false);

  const [isScan, setIsScan] = useState(false);
  const [isShowNotice, setIsShowNotice] = useState(false);
  const [isShowLoading, setIsShowLoading] = useState(false);
  const [noticeContent, setNoticeContent] = useState('Successful');
  const [confirmDailogState, setConfirmDailogState] = useState(false);
  const [isShowVerify, setIsShowVerify] = useState(false);

  const { metaletWallet } = useData();
  const { updateNeedRefreshHome } = useData();
  const { walletMode } = useData();
  const { t } = useTranslation();

  const [fromAddress, setFromAddress] = useState('');
  const [cachedUtxos, setCachedUtxos] = useState<DogeUTXO[] | null>(null);
  const [maxSendableDoge, setMaxSendableDoge] = useState<string>('0');

  const [fee, setfee] = useState('');
  const [total, settotal] = useState('');
  const [rawTx, setrawTx] = useState('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const dogeWallet = metaletWallet?.currentDogeWallet;
        if (!dogeWallet || walletMode === wallet_mode_cold) return;
        const addr = await dogeWallet.getAddress();
        if (mounted) {
          setFromAddress(addr);
        }
        const utxos = await dogeWallet.getUTXOs();
        if (!mounted) return;
        setCachedUtxos(utxos);
        const maxInfo = await dogeWallet.calculateMaxSendable(utxos);
        if (mounted) {
          setMaxSendableDoge(maxInfo.maxDoge);
        }
      } catch {
        // Ignore preload error; build step will re-fetch and display error if needed
      }
    })();
    return () => {
      mounted = false;
    };
  }, [metaletWallet?.currentDogeWallet, walletMode]);

  const updateButtonState = (addr: string, amt: string) => {
    if (addr.trim().length > 0 && amt.trim().length > 0) {
      setNextBtnColor('rgba(23, 26, 255, 1)');
    } else {
      setNextBtnColor('rgba(23, 26, 255, 0.5)');
    }
  };

  const handlePressMax = async () => {
    const dogeWallet = metaletWallet?.currentDogeWallet;
    if (!dogeWallet) return;
    try {
      setIsShowLoading(true);
      const utxos = cachedUtxos ?? (await dogeWallet.getUTXOs());
      setCachedUtxos(utxos);
      const maxInfo = await dogeWallet.calculateMaxSendable(utxos);
      setMaxSendableDoge(maxInfo.maxDoge);
      if (maxInfo.maxSats < DOGE_DUST_SATS) {
        ToastView({ text: t('c_insufficient_funds'), type: 'error' });
        return;
      }
      setIsMaxMode(true);
      setInputAmount(maxInfo.maxDoge);
      updateButtonState(inputAddress, maxInfo.maxDoge);
    } catch (err: any) {
      ToastView({ text: err?.message || t('c_insufficient_funds'), type: 'error' });
    } finally {
      setIsShowLoading(false);
    }
  };

  const previewDogeSend = async () => {
    const cleanAddress = inputAddress.trim();
    const cleanAmount = inputAmount.trim();
    if (!cleanAddress || !cleanAmount) {
      return;
    }

    const dogeWallet = metaletWallet?.currentDogeWallet;
    if (!dogeWallet) {
      ToastView({ text: 'DOGE wallet unavailable', type: 'error' });
      return;
    }

    try {
      setIsShowLoading(true);
      const net = await dogeWallet.getNetwork();
      if (!isValidDogeAddress(cleanAddress, net)) {
        ToastView({ text: t('c_invalid_address'), type: 'error' });
        return;
      }

      const amountSats = parseToSat(cleanAmount);
      if (amountSats < DOGE_DUST_SATS) {
        ToastView({ text: 'Minimum send amount is 0.01 DOGE', type: 'error' });
        return;
      }

      const utxos = await dogeWallet.getUTXOs();
      setCachedUtxos(utxos);
      const maxInfo = await dogeWallet.calculateMaxSendable(utxos);
      setMaxSendableDoge(maxInfo.maxDoge);

      const useSweep = isMaxMode || amountSats === maxInfo.maxSats;
      if (!useSweep && amountSats > maxInfo.maxSats) {
        ToastView({
          text:
            maxInfo.maxSats >= DOGE_DUST_SATS
              ? `${t('c_insufficient_funds')} (${t('c_max_sendable')}: ${maxInfo.maxDoge} DOGE)`
              : t('c_insufficient_funds'),
          type: 'error',
        });
        return;
      }

      const built = await dogeWallet.buildAndSignTxDetailed(cleanAddress, amountSats, {
        isMax: useSweep,
        utxos,
      });

      if (isNotEmpty(built.rawTx)) {
        if (useSweep) {
          setInputAmount(maxInfo.maxDoge);
        }
        setfee(built.feeDoge);
        settotal(built.totalDoge);
        setrawTx(built.rawTx);
        setConfirmDailogState(true);
      }
    } catch (err: any) {
      ToastView({ text: err?.message || t('c_insufficient_funds'), type: 'error' });
    } finally {
      setIsShowLoading(false);
    }
  };

  const broadcastDogeSend = async () => {
    const dogeWallet = metaletWallet?.currentDogeWallet;
    if (!dogeWallet || !rawTx) return;
    try {
      setIsShowLoading(true);
      const txid = await dogeWallet.broadcastTx(rawTx);
      if (txid) {
        updateNeedRefreshHome(getRandomID());
        navigate('SendDogeSuccessPage', {
          result: {
            txid,
            chain: 'doge',
            amount: inputAmount.trim(),
            address: inputAddress.trim(),
          },
        });
      }
    } catch (err: any) {
      ToastView({ text: err?.message || t('c_broadcast_failed'), type: 'error' });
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

        <Modal visible={confirmDailogState} transparent={true}>
          <View
            style={{
              flex: 1,
              justifyContent: 'center',
              backgroundColor: 'rgba(0, 0, 0, 0.5)',
            }}
          >
            <View
              style={{
                backgroundColor: '#fff',
                borderRadius: 10,
                paddingHorizontal: 30,
                paddingTop: 30,
                paddingBottom: 25,
                marginHorizontal: 20,
              }}
            >
              <View
                style={{
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              >
                <Image
                  source={require('../../../image/doge_logo.png')}
                  style={{ width: 50, height: 50 }}
                />

                <Text
                  style={{
                    color: '#333',
                    textAlign: 'center',
                    lineHeight: 20,
                    marginTop: 20,
                    fontSize: 18,
                    fontWeight: 'bold',
                  }}
                >
                  {inputAmount} DOGE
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
                  {t('c_from')}
                </Text>
                <Text style={{ marginTop: 5, color: '#333', fontSize: 14 }}>
                  {walletMode === wallet_mode_cold ? '' : fromAddress}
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
                  {t('c_to')}
                </Text>
                <Text style={{ marginTop: 5, color: '#333', fontSize: 14 }}>
                  {inputAddress.trim()}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  marginTop: 10,
                  justifyContent: 'space-between',
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>{t('c_amount')}</Text>
                <Text style={{ marginTop: 5, color: '#333', fontSize: 14 }}>
                  {inputAmount} DOGE
                </Text>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  marginTop: 10,
                  justifyContent: 'space-between',
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>{t('c_fees')}</Text>
                <Text style={{ color: '#333', fontSize: 14 }}>{fee} DOGE</Text>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  marginTop: 10,
                  justifyContent: 'space-between',
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 14 }}>{t('c_total')}</Text>
                <Text style={{ color: '#333', fontSize: 14 }}>{total} DOGE</Text>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  marginTop: 20,
                  justifyContent: 'space-between',
                }}
              >
                <RoundSimButtonFlee
                  title={t('c_cancel')}
                  style={{
                    borderRadius: 10,
                    height: 40,
                    width: '45%',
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
                  title={t('c_confirm')}
                  style={{ borderRadius: 10, height: 40, width: '45%' }}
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

        <VerifyModal
          isShow={isShowVerify}
          eventCancel={() => {
            setIsShowVerify(false);
          }}
          event={async () => {
            setIsShowVerify(false);
            await broadcastDogeSend();
          }}
        />

        {isScan ? (
          <QRScanner
            handleScan={(data) => {
              const parsed = normalizeScannedDogeAddress(data);
              setInputAddress(parsed.address);
              if (parsed.amount) {
                setIsMaxMode(false);
                setInputAmount(parsed.amount);
                updateButtonState(parsed.address, parsed.amount);
              } else {
                updateButtonState(parsed.address, inputAmount);
              }
              setIsScan(false);
            }}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <TitleBar title={t('h_send')} />

            <View
              style={{
                justifyContent: 'center',
                alignItems: 'center',
                padding: 25,
              }}
            >
              <Image
                source={require('../../../image/doge_logo.png')}
                style={{ width: 70, height: 70 }}
              />

              <Text
                style={{
                  color: '#333',
                  textAlign: 'center',
                  lineHeight: 20,
                  marginTop: 20,
                  fontSize: 18,
                  fontWeight: 'bold',
                }}
              >
                DOGE
              </Text>

              <View
                style={{
                  borderColor: isInputAddressFcous ? themeColor : 'rgba(191, 194, 204, 0.5)',
                  flexDirection: 'row',
                  borderWidth: 1,
                  height: 50,
                  borderRadius: 10,
                  marginTop: 50,
                  alignItems: 'center',
                }}
              >
                <TextInput
                  placeholder={t('c_receive_address')}
                  value={inputAddress}
                  onChangeText={(text) => {
                    const clean = text.trim();
                    setInputAddress(clean);
                    updateButtonState(clean, inputAmount);
                  }}
                  onFocus={() => setIsInputAddressFcous(true)}
                  onBlur={() => setIsInputAddressFcous(false)}
                  style={{
                    width: '100%',
                    backgroundColor: 'transparent',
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
                    source={require('../../../image/send_scan_icon.png')}
                    style={{ width: 20, height: 20, marginRight: 10 }}
                  />
                </TouchableWithoutFeedback>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  marginTop: 40,
                  width: '100%',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <Text style={{ color: '#333', fontSize: 16 }}>{t('c_amount')}</Text>
                <TouchableWithoutFeedback onPress={handlePressMax}>
                  <Text style={[metaStyles.smallDefaultText, { fontWeight: '600' }]}>
                    {t('c_max')}
                  </Text>
                </TouchableWithoutFeedback>
              </View>

              <View
                style={{
                  alignItems: 'center',
                  borderColor: isInputAmountFcous ? themeColor : 'rgba(191, 194, 204, 0.5)',
                  flexDirection: 'row',
                  borderWidth: 1,
                  height: 50,
                  borderRadius: 10,
                  marginTop: 10,
                }}
              >
                <TextInput
                  placeholder={(metaletWallet.currentDogeBalance || '0') + ' DOGE'}
                  value={inputAmount}
                  keyboardType="decimal-pad"
                  onChangeText={(text) => {
                    const decimalPattern = /^\d*\.?\d{0,8}$/;
                    if (decimalPattern.test(text)) {
                      setIsMaxMode(false);
                      setInputAmount(text);
                      updateButtonState(inputAddress, text);
                    }
                  }}
                  onFocus={() => setIsInputAmountFcous(true)}
                  onBlur={() => setIsInputAmountFcous(false)}
                  style={{
                    flex: 1,
                    backgroundColor: 'transparent',
                    marginLeft: 10,
                    paddingRight: 10,
                  }}
                />

                <Text style={{ marginRight: 10, fontSize: 14, color: '#333' }}>DOGE</Text>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  width: '100%',
                  marginTop: 8,
                }}
              >
                <Text style={{ color: grayNormalColor, fontSize: 12 }}>
                  {t('c_available')}: {metaletWallet.currentDogeBalance || '0'} DOGE
                </Text>
                <Text style={{ color: grayNormalColor, fontSize: 12 }}>
                  {t('c_max_sendable')}: {maxSendableDoge} DOGE
                </Text>
              </View>

              <RoundSimButton
                title={t('c_next')}
                event={previewDogeSend}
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
