import { useEffect, useState, type ReactNode } from 'react'
import { View, Pressable, StyleSheet } from 'react-native'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { Text, Lottie } from '@/components/ui'
import { colors, gradients } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtUsdt, countdown, pad } from '@/utils/format'

interface Props {
  title: string
  description?: string | null
  status: string
  type: string
  /** raw on-chain integer (sun) */
  ticketPrice: number
  ticketsSold: number
  /** raw on-chain integer (sun) */
  totalCollected: number
  endsAt?: string | null
  coverImage?: string | null
  winnerCount?: number | null
  onPress?: () => void
  footer?: ReactNode
}

function UsdtText({ sun, size = 13 }: { sun: number; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      <Image source={icons.usdt} style={{ width: size + 3, height: size + 3 }} contentFit="contain" />
      <Text style={{ fontFamily: fonts.bodyBold, fontSize: size, color: colors.text }}>{fmtUsdt(sun)}</Text>
    </View>
  )
}

function Unit({ value, label }: { value: number; label: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', maxWidth: 52 }}>
      <LinearGradient colors={gradients.green} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.unitBox}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.onGreen, letterSpacing: 0.5 }}>
          {pad(value)}
        </Text>
      </LinearGradient>
      <Text
        style={{
          fontFamily: fonts.bodySemiBold,
          fontSize: 8,
          letterSpacing: 0.6,
          color: colors.textSoft,
          textTransform: 'uppercase',
          marginTop: 2,
        }}
      >
        {label}
      </Text>
    </View>
  )
}

function Sep() {
  return <Text style={{ fontFamily: fonts.bodyBold, fontSize: 13, color: colors.gold, marginBottom: 12 }}>:</Text>
}

const STATUS: Record<string, { fg: string; label: string }> = {
  active: { fg: colors.success, label: 'Active' },
  draft: { fg: colors.gold, label: 'Draft' },
  drawing: { fg: colors.gold, label: 'Drawing' },
  completed: { fg: colors.textSoft, label: 'Completed' },
  cancelled: { fg: colors.error, label: 'Cancelled' },
  refunded: { fg: colors.textSoft, label: 'Refunded' },
}

/** Premium lottery card — first touch-point, so it leans on the full brand kit. */
export function LotteryCard({
  title,
  description,
  status,
  type,
  ticketPrice,
  ticketsSold,
  totalCollected,
  endsAt,
  coverImage,
  winnerCount,
  onPress,
  footer,
}: Props) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const target = endsAt ? new Date(endsAt).getTime() : 0
  const parts = countdown(target, now)
  const isClosed =
    status === 'completed' || status === 'cancelled' || status === 'refunded' || parts.ended
  const isTimeBased = type === 'time_based'
  const st = STATUS[status] ?? STATUS.active

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, shadow('md'), { transform: [{ scale: pressed && onPress ? 0.99 : 1 }] }]}
    >
      {/* cover */}
      <View style={{ height: 168 }}>
        {coverImage ? (
          <Image source={{ uri: coverImage }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
        ) : (
          <LinearGradient colors={gradients.green} style={StyleSheet.absoluteFill} />
        )}
        {isClosed ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(26,24,20,0.38)' }]} /> : null}
        <LinearGradient
          colors={['rgba(26,24,20,0.32)', 'transparent']}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 64 }}
        />

        <View style={[styles.badge, { top: 12, left: 12, backgroundColor: 'rgba(26,24,20,0.55)' }]}>
          <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 11, color: '#fff' }}>
            {isTimeBased ? '⏱ Time Based' : '🎯 Target Based'}
          </Text>
        </View>

        <View
          style={[
            styles.badge,
            { top: 12, right: 12, backgroundColor: 'rgba(255,255,255,0.93)', flexDirection: 'row', alignItems: 'center', gap: 5 },
          ]}
        >
          {status === 'active' ? (
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.success }} />
          ) : null}
          <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 11, color: st.fg }}>{st.label}</Text>
        </View>
      </View>

      {/* floating countdown strip */}
      <View style={{ paddingHorizontal: 16 }}>
        <View style={styles.strip}>
          <Lottie name={isClosed ? 'closed' : 'lotteryTime'} size={isClosed ? 40 : 46} loop={!isClosed} />
          {isClosed ? (
            <View style={{ flex: 1 }}>
              <Text variant="caption" color={colors.textSoft}>
                This lottery is
              </Text>
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text }}>Closed</Text>
            </View>
          ) : (
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontFamily: fonts.bodyMedium,
                  fontSize: 9,
                  letterSpacing: 1,
                  textTransform: 'uppercase',
                  color: colors.textSoft,
                  marginBottom: 4,
                }}
              >
                {isTimeBased ? 'Time Remaining' : 'Draw Closes In'}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 6 }}>
                <Unit value={parts.d} label="Days" />
                <Sep />
                <Unit value={parts.h} label="Hrs" />
                <Sep />
                <Unit value={parts.m} label="Min" />
                <Sep />
                <Unit value={parts.s} label="Sec" />
              </View>
            </View>
          )}
        </View>
      </View>

      {/* body */}
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 }}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 17, color: colors.text }} numberOfLines={1}>
          {title}
        </Text>
        {description ? (
          <Text variant="caption" color={colors.textSoft} numberOfLines={2} style={{ marginTop: 4, lineHeight: 18 }}>
            {description}
          </Text>
        ) : (
          <View style={{ height: 8 }} />
        )}

        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <View style={styles.tile}>
            <Text variant="caption" color={colors.textSoft}>
              Ticket
            </Text>
            <UsdtText sun={ticketPrice} />
          </View>
          <View style={styles.tile}>
            <Text variant="caption" color={colors.textSoft}>
              {winnerCount != null ? 'Winners' : 'Sold'}
            </Text>
            <Text style={{ fontFamily: fonts.bodyBold, fontSize: 13, color: colors.text }}>
              {winnerCount != null ? winnerCount : ticketsSold}
            </Text>
          </View>
          <View style={[styles.tile, { backgroundColor: colors.goldGlow, borderColor: 'rgba(199,146,38,0.25)' }]}>
            <Text variant="caption" color={colors.textSoft}>
              Prize Pool
            </Text>
            <UsdtText sun={totalCollected} />
          </View>
        </View>

        {footer ? <View style={{ marginTop: 12 }}>{footer}</View> : null}
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radius['2xl'],
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  badge: { position: 'absolute', paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill },
  strip: {
    marginTop: -26,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.97)',
    borderWidth: 1,
    borderColor: colors.border,
  },
  unitBox: { width: '100%', paddingVertical: 3, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  tile: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 10,
    borderRadius: radius.lg,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
  },
})
