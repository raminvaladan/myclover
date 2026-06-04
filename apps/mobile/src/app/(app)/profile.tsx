import { useState, useCallback } from 'react'
import { View, ScrollView, Pressable, RefreshControl, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Image } from 'expo-image'
import { Ionicons } from '@expo/vector-icons'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useQueryClient } from '@tanstack/react-query'
import { Text, Button } from '@/components/ui'
import { useProfile } from '@/hooks/useProfile'
import { useSubscription } from '@/hooks/useSubscription'
import { useAuth } from '@/providers/auth'
import { useAuthStore } from '@/store/auth'
import { colors } from '@/theme/colors'
import { radius, shadow } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import { initials } from '@/utils/format'

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text style={{ fontFamily: fonts.displayBold, fontSize: 22, color: colors.text }}>{value}</Text>
      <Text variant="caption" color={colors.textSoft}>
        {label}
      </Text>
    </View>
  )
}

function Row({
  icon,
  label,
  onPress,
  tint = colors.text,
  right,
}: {
  icon: keyof typeof Ionicons.glyphMap
  label: string
  onPress?: () => void
  tint?: string
  right?: React.ReactNode
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
      <Ionicons name={icon} size={20} color={tint} />
      <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 15, color: tint, flex: 1 }}>{label}</Text>
      {right ?? <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />}
    </Pressable>
  )
}

export default function Profile() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const qc = useQueryClient()
  const storeUser = useAuthStore((s) => s.user)
  const { data: profile } = useProfile()
  const { data: sub } = useSubscription()
  const { signOut } = useAuth()

  const [copied, setCopied] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const username = profile?.username ?? storeUser?.username ?? 'Guest'
  const referral = profile?.referral_code
  const isPro = sub?.is_pro
  const verified = !!profile?.creator_verified_at

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await qc.invalidateQueries()
    setRefreshing(false)
  }, [qc])

  const copyReferral = useCallback(async () => {
    if (!referral) return
    await Clipboard.setStringAsync(referral)
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }, [referral])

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
        {/* identity */}
        <View style={{ alignItems: 'center', marginTop: 8, marginBottom: 20 }}>
          {profile?.avatar_url ? (
            <Image source={{ uri: profile.avatar_url }} style={styles.avatar} contentFit="cover" />
          ) : (
            <View style={[styles.avatar, styles.avatarFallback]}>
              <Text style={{ fontFamily: fonts.displayBold, fontSize: 34, color: colors.onGreen }}>
                {initials(username)}
              </Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 }}>
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 24, color: colors.text }}>{username}</Text>
            {verified ? <Ionicons name="checkmark-circle" size={20} color={colors.green} /> : null}
          </View>
          {isPro ? (
            <View style={styles.proPill}>
              <Ionicons name="star" size={12} color={colors.gold} />
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 11, color: colors.gold, letterSpacing: 0.5 }}>PRO</Text>
            </View>
          ) : null}
        </View>

        {/* stats */}
        <View style={styles.statsCard}>
          <Stat label="Followers" value={profile?.followers_count ?? 0} />
          <View style={styles.divider} />
          <Stat label="Following" value={profile?.following_count ?? 0} />
          <View style={styles.divider} />
          <Stat label="Points" value={profile?.points ?? 0} />
        </View>

        {/* referral */}
        {referral ? (
          <Pressable onPress={copyReferral} style={styles.referral}>
            <View style={{ flex: 1 }}>
              <Text variant="caption" color={colors.textSoft}>
                Your referral code
              </Text>
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 18, color: colors.text, letterSpacing: 1 }}>
                {referral}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={16} color={colors.green} />
              <Text style={{ fontFamily: fonts.bodyBold, fontSize: 13, color: copied ? colors.success : colors.green }}>
                {copied ? 'Copied!' : 'Copy'}
              </Text>
            </View>
          </Pressable>
        ) : null}

        {/* menu */}
        <View style={styles.menu}>
          <Row
            icon="star"
            label={isPro ? 'Manage Pro' : 'Upgrade to Pro'}
            tint={colors.gold}
            onPress={() => router.push('/pro')}
          />
          <View style={styles.menuDivider} />
          <Row icon="notifications-outline" label="Notifications" onPress={() => router.push('/notifications')} />
        </View>

        <View style={{ marginTop: 24 }}>
          <Button title="Sign out" variant="outline" onPress={signOut} />
        </View>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  avatar: { width: 96, height: 96, borderRadius: 48 },
  avatarFallback: { backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  proPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.goldGlow,
    borderWidth: 1,
    borderColor: 'rgba(199,146,38,0.3)',
  },
  statsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius['2xl'],
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 18,
    ...shadow('sm'),
  },
  divider: { width: 1, height: 32, backgroundColor: colors.border },
  referral: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginTop: 16,
  },
  menu: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    marginTop: 16,
    overflow: 'hidden',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 16 },
  menuDivider: { height: 1, backgroundColor: colors.border, marginLeft: 50 },
})
