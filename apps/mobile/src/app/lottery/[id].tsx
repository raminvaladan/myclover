import { useEffect, useState } from 'react'
import { View, ScrollView, StyleSheet } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Text, Lottie, Loading, ErrorState, TopBar } from '@/components/ui'
import { BuyBar } from '@/components/lottery/BuyBar'
import { useLottery } from '@/hooks/useLotteries'
import { colors, gradients } from '@/theme/colors'
import { radius } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtUsdt, countdown, pad } from '@/utils/format'

function CountUnit({ value, label }: { value: number; label: string }) {
  return (
    <View style={{ alignItems: 'center', minWidth: 54 }}>
      <LinearGradient colors={gradients.green} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.unit}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 20, color: colors.onGreen }}>{pad(value)}</Text>
      </LinearGradient>
      <Text
        style={{
          fontFamily: fonts.bodySemiBold,
          fontSize: 9,
          letterSpacing: 0.6,
          color: colors.textSoft,
          textTransform: 'uppercase',
          marginTop: 4,
        }}
      >
        {label}
      </Text>
    </View>
  )
}

function StatTile({ label, children, gold }: { label: string; children: React.ReactNode; gold?: boolean }) {
  return (
    <View
      style={[
        styles.stat,
        gold && { backgroundColor: colors.goldGlow, borderColor: 'rgba(199,146,38,0.25)' },
      ]}
    >
      <Text variant="caption" color={colors.textSoft}>
        {label}
      </Text>
      {children}
    </View>
  )
}

function Usdt({ sun, size = 15 }: { sun: number; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Image source={icons.usdt} style={{ width: size + 3, height: size + 3 }} contentFit="contain" />
      <Text style={{ fontFamily: fonts.bodyBold, fontSize: size, color: colors.text }}>{fmtUsdt(sun)}</Text>
    </View>
  )
}

export default function LotteryDetail() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { data: l, isLoading, isError, refetch } = useLottery(id)
  const insets = useSafeAreaInsets()

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  if (isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <TopBar />
        <Loading />
      </View>
    )
  }
  if (isError || !l) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <TopBar />
        <ErrorState message="We couldn't load this lottery." onRetry={() => refetch()} />
      </View>
    )
  }

  const parts = countdown(l.ends_at ? new Date(l.ends_at).getTime() : 0, now)
  const isClosed = l.status === 'completed' || l.status === 'cancelled' || l.status === 'refunded' || parts.ended
  const creator = l.creator?.username

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 110 }} showsVerticalScrollIndicator={false}>
        {/* cover */}
        <View style={{ height: 270 }}>
          {l.cover_image ? (
            <Image source={{ uri: l.cover_image }} style={StyleSheet.absoluteFill} contentFit="cover" />
          ) : (
            <LinearGradient colors={gradients.green} style={StyleSheet.absoluteFill} />
          )}
          <LinearGradient
            colors={['rgba(26,24,20,0.45)', 'transparent']}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 120 }}
          />
          <LinearGradient
            colors={['transparent', 'rgba(26,24,20,0.35)']}
            style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 90 }}
          />
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
            <TopBar transparent />
          </View>
        </View>

        {/* content sheet */}
        <View style={styles.sheet}>
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 28, color: colors.text, lineHeight: 32 }}>
            {l.title}
          </Text>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
            {creator ? (
              <Text variant="subtitle" color={colors.textSoft}>
                by <Text style={{ fontFamily: fonts.bodyBold, color: colors.green }}>@{creator}</Text>
              </Text>
            ) : null}
            <View style={styles.typeChip}>
              <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 11, color: colors.green }}>
                {l.type === 'time_based' ? '⏱ Time Based' : '🎯 Target Based'}
              </Text>
            </View>
          </View>

          {/* countdown */}
          <View style={styles.countdownCard}>
            <Lottie name={isClosed ? 'closed' : 'lotteryTime'} size={isClosed ? 44 : 52} loop={!isClosed} />
            {isClosed ? (
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 18, color: colors.text }}>Lottery closed</Text>
            ) : (
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontFamily: fonts.bodyMedium,
                    fontSize: 10,
                    letterSpacing: 1,
                    textTransform: 'uppercase',
                    color: colors.textSoft,
                    marginBottom: 8,
                  }}
                >
                  Time Remaining
                </Text>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <CountUnit value={parts.d} label="Days" />
                  <CountUnit value={parts.h} label="Hrs" />
                  <CountUnit value={parts.m} label="Min" />
                  <CountUnit value={parts.s} label="Sec" />
                </View>
              </View>
            )}
          </View>

          {l.description ? (
            <View style={{ marginTop: 20 }}>
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text, marginBottom: 6 }}>
                About
              </Text>
              <Text variant="body" color={colors.textSoft} style={{ lineHeight: 22 }}>
                {l.description}
              </Text>
            </View>
          ) : null}

          {/* stats */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 20 }}>
            <StatTile label="Ticket price">
              <Usdt sun={l.ticket_price} />
            </StatTile>
            <StatTile label="Tickets sold">
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text }}>{l.tickets_sold}</Text>
            </StatTile>
            <StatTile label="Winners">
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text }}>{l.winner_count}</Text>
            </StatTile>
            <StatTile label="Prize pool" gold>
              <Usdt sun={l.total_collected} />
            </StatTile>
          </View>
        </View>
      </ScrollView>

      <BuyBar lottery={l} />
    </View>
  )
}

const styles = StyleSheet.create({
  sheet: {
    marginTop: -28,
    backgroundColor: colors.bg,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 24,
  },
  typeChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.greenGlow,
  },
  countdownCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 18,
    padding: 16,
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  unit: { paddingVertical: 8, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center', minWidth: 52 },
  stat: {
    flexGrow: 1,
    flexBasis: '46%',
    alignItems: 'flex-start',
    gap: 6,
    padding: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
})
