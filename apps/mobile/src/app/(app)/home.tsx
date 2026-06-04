import { useCallback, useState } from 'react'
import { View, Pressable, RefreshControl, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { Image } from 'expo-image'
import { useQueryClient } from '@tanstack/react-query'
import { Screen, Text, Loading, EmptyState } from '@/components/ui'
import { KpiCard } from '@/components/dashboard/KpiCard'
import { LotteryCard } from '@/components/lottery/LotteryCard'
import { useProfile, useMyWins } from '@/hooks/useProfile'
import { useMyTickets, liveTicketCount } from '@/hooks/useTickets'
import { useLotteries } from '@/hooks/useLotteries'
import { useAuthStore } from '@/store/auth'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtUsdt, initials } from '@/utils/format'

function greeting(): string {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

export default function Home() {
  const router = useRouter()
  const qc = useQueryClient()
  const storeUser = useAuthStore((s) => s.user)
  const { data: profile } = useProfile()
  const { data: wins } = useMyWins()
  const { data: tickets } = useMyTickets()
  const { data: live, isLoading: liveLoading } = useLotteries({ status: 'active' })

  const [refreshing, setRefreshing] = useState(false)
  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await qc.invalidateQueries()
    setRefreshing(false)
  }, [qc])

  const username = profile?.username ?? storeUser?.username ?? ''
  const liveCount = liveTicketCount(tickets)

  return (
    <Screen
      scroll
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.green} colors={[colors.green]} />
      }
    >
      {/* header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.textSoft }}>{greeting()}</Text>
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 24, color: colors.text }} numberOfLines={1}>
            {username || 'Welcome'}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Pressable onPress={() => router.push('/notifications')} hitSlop={8} style={styles.bell}>
            <Image source={icons.notification} style={{ width: 22, height: 22 }} contentFit="contain" />
          </Pressable>
          <Pressable onPress={() => router.push('/(app)/profile')}>
            {profile?.avatar_url ? (
              <Image source={{ uri: profile.avatar_url }} style={styles.avatar} contentFit="cover" />
            ) : (
              <View style={[styles.avatar, styles.avatarFallback]}>
                <Text style={{ fontFamily: fonts.displayBold, fontSize: 16, color: colors.onGreen }}>
                  {initials(username)}
                </Text>
              </View>
            )}
          </Pressable>
        </View>
      </View>

      {/* KPI row */}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <KpiCard
          label="In Play"
          value={String(liveCount)}
          sub={liveCount === 1 ? 'active entry' : 'active entries'}
          lottie="buyTicket"
          onPress={() => router.push('/(app)/lotteries')}
        />
        <KpiCard
          label="Total Won"
          value={fmtUsdt(wins?.wonSun ?? 0)}
          sub={`${wins?.wonCount ?? 0} ${(wins?.wonCount ?? 0) === 1 ? 'win' : 'wins'} · USDT`}
          lottie="winners"
          gold
          onPress={() => router.push('/(app)/profile')}
        />
        <KpiCard
          label="Points"
          value={String(profile?.points ?? 0)}
          sub="rewards"
          lottie="star"
          onPress={() => router.push('/(app)/profile')}
        />
      </View>

      {/* live lotteries */}
      <View style={styles.sectionHead}>
        <Text style={{ fontFamily: fonts.displayBold, fontSize: 20, color: colors.text }}>Live lotteries</Text>
        <Pressable onPress={() => router.push('/(app)/lotteries')} hitSlop={8}>
          <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green }}>See all</Text>
        </Pressable>
      </View>

      {liveLoading ? (
        <Loading />
      ) : live && live.length > 0 ? (
        <View style={{ gap: 16 }}>
          {live.slice(0, 6).map((l) => (
            <LotteryCard
              key={l.id}
              title={l.title}
              description={l.description}
              status={l.status}
              type={l.type}
              ticketPrice={l.ticket_price}
              ticketsSold={l.tickets_sold}
              totalCollected={l.total_collected}
              endsAt={l.ends_at}
              coverImage={l.cover_image}
              onPress={() => router.push(`/lottery/${l.id}`)}
            />
          ))}
        </View>
      ) : (
        <EmptyState lottie="lotteryTime" title="No live lotteries yet" subtitle="Check back soon, or host your own." />
      )}
    </Screen>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 20,
  },
  bell: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: { width: 42, height: 42, borderRadius: 21 },
  avatarFallback: { backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  sectionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 28,
    marginBottom: 12,
  },
})
