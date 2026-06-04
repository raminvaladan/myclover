import { View, ScrollView, Alert, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LinearGradient } from 'expo-linear-gradient'
import { Ionicons } from '@expo/vector-icons'
import { TopBar, Text, Button, Lottie } from '@/components/ui'
import { useSubscription, usePurchasePro } from '@/hooks/useSubscription'
import { apiErrorMessage } from '@/hooks/useBuyTicket'
import { colors, gradients } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'

const BENEFITS = [
  { title: 'Unlimited lotteries', sub: 'Host as many as you want — no monthly cap.' },
  { title: 'Pro badge', sub: 'Stand out with a verified Pro mark on your profile.' },
  { title: 'Priority everywhere', sub: 'Your lotteries get a visibility boost.' },
  { title: 'Support transparency', sub: 'Help keep MY CLOVER fair and on-chain.' },
]

function fmtDate(iso?: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  } catch {
    return ''
  }
}

export default function Pro() {
  const insets = useSafeAreaInsets()
  const { data: status } = useSubscription()
  const purchase = usePurchasePro()
  const isPro = status?.is_pro

  const onUpgrade = () => {
    Alert.alert(
      isPro ? 'Extend Pro' : 'Go Pro',
      'This charges 20 USDT from your wallet for 30 days of Pro.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isPro ? 'Extend' : 'Upgrade',
          onPress: () =>
            purchase.mutate(undefined, {
              onSuccess: (res) =>
                Alert.alert('⭐ Pro active', `You're Pro until ${fmtDate(res.expires_at)}. Enjoy unlimited hosting!`),
              onError: (e) => Alert.alert('Could not upgrade', apiErrorMessage(e, 'Please try again.')),
            }),
        },
      ]
    )
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TopBar title="MY CLOVER Pro" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* hero */}
        <LinearGradient colors={gradients.green} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
          <Lottie name="premium" size={96} />
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 30, color: '#fff', marginTop: 6 }}>Go Pro</Text>
          <Text style={{ fontFamily: fonts.body, fontSize: 14, color: 'rgba(255,255,255,0.82)', textAlign: 'center', marginTop: 4 }}>
            Unlimited hosting and a standout profile.
          </Text>
          <View style={styles.priceTag}>
            <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.green }}>20 USDT / 30 days</Text>
          </View>
        </LinearGradient>

        {/* status */}
        {isPro ? (
          <View style={[styles.statusCard, { borderColor: 'rgba(199,146,38,0.4)', backgroundColor: colors.goldGlow }]}>
            <Ionicons name="star" size={20} color={colors.gold} />
            <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.text, flex: 1 }}>
              Pro active until {fmtDate(status?.subscription?.expires_at)}
            </Text>
          </View>
        ) : (
          <View style={styles.statusCard}>
            <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.textSoft, flex: 1 }}>
              Free plan · {status?.lotteries_remaining ?? 5} of {status?.lottery_limit ?? 5} lotteries left this month
            </Text>
          </View>
        )}

        {/* benefits */}
        <View style={{ marginTop: 8, gap: 12 }}>
          {BENEFITS.map((b) => (
            <View key={b.title} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <View style={styles.check}>
                <Ionicons name="checkmark" size={16} color={colors.onGreen} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text }}>{b.title}</Text>
                <Text variant="caption" color={colors.textSoft} style={{ marginTop: 1 }}>
                  {b.sub}
                </Text>
              </View>
            </View>
          ))}
        </View>

        <Button
          title={isPro ? 'Extend Pro' : 'Upgrade to Pro'}
          variant="gold"
          onPress={onUpgrade}
          loading={purchase.isPending}
          size="lg"
          style={{ marginTop: 28 }}
        />
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  hero: {
    alignItems: 'center',
    borderRadius: radius['2xl'],
    paddingVertical: 28,
    paddingHorizontal: 20,
    marginTop: 8,
    marginBottom: 20,
    ...shadow('md'),
  },
  priceTag: {
    marginTop: 16,
    backgroundColor: '#fff',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.pill,
  },
  statusCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    marginBottom: 20,
  },
  check: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
})
