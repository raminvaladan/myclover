import { useState, useCallback } from 'react'
import { View, ScrollView, RefreshControl, Pressable, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import QRCode from 'react-native-qrcode-svg'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useQueryClient } from '@tanstack/react-query'
import { Text, Lottie, Loading, EmptyState } from '@/components/ui'
import { TransactionRow } from '@/components/wallet/TransactionRow'
import { useWallet, useBalance, useTransactions } from '@/hooks/useWallet'
import { colors, gradients } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtNum } from '@/utils/format'

export default function WalletScreen() {
  const insets = useSafeAreaInsets()
  const qc = useQueryClient()
  const { data: wallet } = useWallet()
  const { data: balance } = useBalance()
  const { data: txs, isLoading: txLoading } = useTransactions()
  const [refreshing, setRefreshing] = useState(false)
  const [copied, setCopied] = useState(false)

  const address = wallet?.deposit_address ?? balance?.address ?? null

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['wallet'] }),
      qc.invalidateQueries({ queryKey: ['balance'] }),
      qc.invalidateQueries({ queryKey: ['transactions'] }),
    ])
    setRefreshing(false)
  }, [qc])

  const copy = useCallback(async () => {
    if (!address) return
    await Clipboard.setStringAsync(address)
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }, [address])

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 8, paddingBottom: 40 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.green} colors={[colors.green]} />
        }
      >
        <Text style={{ fontFamily: fonts.displayBold, fontSize: 28, color: colors.text, marginBottom: 16 }}>
          Wallet
        </Text>

        {/* balance hero */}
        <LinearGradient colors={gradients.green} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 13, color: 'rgba(255,255,255,0.82)' }}>
              Available balance
            </Text>
            <Lottie name="wallet" size={40} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 6 }}>
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 40, color: '#fff', lineHeight: 44 }}>
              {fmtNum(balance?.usdt_balance ?? 0)}
            </Text>
            <Text style={{ fontFamily: fonts.bodyBold, fontSize: 16, color: 'rgba(255,255,255,0.85)', marginBottom: 7 }}>
              USDT
            </Text>
          </View>
          <Text style={{ fontFamily: fonts.body, fontSize: 12, color: 'rgba(255,255,255,0.72)', marginTop: 4 }}>
            {fmtNum(balance?.trx_balance ?? 0)} TRX · for network fees
          </Text>
        </LinearGradient>

        {/* deposit */}
        <View style={styles.card}>
          <Text style={{ fontFamily: fonts.bodyBold, fontSize: 16, color: colors.text }}>Deposit USDT</Text>
          <Text variant="caption" color={colors.textSoft} style={{ marginTop: 4, marginBottom: 16 }}>
            Send only USDT on TRON (TRC-20) to this address.
          </Text>

          {address ? (
            <>
              <View style={styles.qrWrap}>
                <QRCode value={address} size={170} color={colors.green} backgroundColor="#ffffff" />
              </View>
              <Pressable onPress={copy} style={styles.addrRow}>
                <Image source={icons.tron} style={{ width: 18, height: 18 }} contentFit="contain" />
                <Text
                  style={{ flex: 1, fontFamily: fonts.bodyMedium, fontSize: 12.5, color: colors.text }}
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {address}
                </Text>
                <Text style={{ fontFamily: fonts.bodyBold, fontSize: 13, color: copied ? colors.success : colors.green }}>
                  {copied ? 'Copied!' : 'Copy'}
                </Text>
              </Pressable>
            </>
          ) : (
            <EmptyState
              lottie="wallet"
              title="No wallet yet"
              subtitle="Your TRON deposit address appears here once your wallet is ready."
            />
          )}
        </View>

        {/* transactions */}
        <Text style={{ fontFamily: fonts.displayBold, fontSize: 20, color: colors.text, marginTop: 28, marginBottom: 12 }}>
          Transactions
        </Text>
        {txLoading ? (
          <Loading />
        ) : txs && txs.length > 0 ? (
          <View style={styles.card}>
            {txs.map((tx, i) => (
              <View key={tx.id}>
                {i > 0 ? <View style={{ height: 1, backgroundColor: colors.border }} /> : null}
                <TransactionRow tx={tx} />
              </View>
            ))}
          </View>
        ) : (
          <EmptyState
            lottie="coins"
            title="No transactions yet"
            subtitle="Deposits, tickets and winnings will show up here."
          />
        )}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  hero: {
    borderRadius: radius['2xl'],
    padding: 20,
    ...shadow('md'),
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius['2xl'],
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginTop: 16,
    ...shadow('sm'),
  },
  qrWrap: {
    alignSelf: 'center',
    padding: 14,
    backgroundColor: '#fff',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addrRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.input,
  },
})
