import { useMemo, useState, useCallback } from 'react'
import { View, FlatList, RefreshControl, Pressable, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Image } from 'expo-image'
import { Text, TextField, Loading, EmptyState, ErrorState } from '@/components/ui'
import { LotteryCard } from '@/components/lottery/LotteryCard'
import { useLotteries } from '@/hooks/useLotteries'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import type { Lottery } from '@/types'

const STATUSES = [
  { key: 'active', label: 'Active' },
  { key: 'completed', label: 'Completed' },
] as const
type StatusKey = (typeof STATUSES)[number]['key']

export default function Lotteries() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const [status, setStatus] = useState<StatusKey>('active')
  const [q, setQ] = useState('')
  const { data, isLoading, isError, refetch, isRefetching } = useLotteries({ status })

  const filtered = useMemo(() => {
    const list = data ?? []
    const needle = q.trim().toLowerCase()
    if (!needle) return list
    return list.filter(
      (l) =>
        l.title.toLowerCase().includes(needle) ||
        (l.creator?.username ?? '').toLowerCase().includes(needle) ||
        (l.share_code ?? '').toLowerCase() === needle
    )
  }, [data, q])

  const renderItem = useCallback(
    ({ item }: { item: Lottery }) => (
      <LotteryCard
        title={item.title}
        description={item.description}
        status={item.status}
        type={item.type}
        ticketPrice={item.ticket_price}
        ticketsSold={item.tickets_sold}
        totalCollected={item.total_collected}
        endsAt={item.ends_at}
        coverImage={item.cover_image}
        onPress={() => router.push(`/lottery/${item.id}`)}
      />
    ),
    [router]
  )

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="dark" />
      <FlatList
        data={filtered}
        keyExtractor={(l) => l.id}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 8, paddingBottom: 32 }}
        ItemSeparatorComponent={() => <View style={{ height: 16 }} />}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching && !isLoading}
            onRefresh={refetch}
            tintColor={colors.green}
            colors={[colors.green]}
          />
        }
        ListHeaderComponent={
          <View style={{ marginBottom: 16 }}>
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 28, color: colors.text, marginBottom: 16 }}>
              Lotteries
            </Text>
            <TextField
              value={q}
              onChangeText={setQ}
              placeholder="Search by name, creator, or code"
              autoCapitalize="none"
              leftSlot={
                <Image source={icons.search} style={{ width: 18, height: 18, opacity: 0.5 }} contentFit="contain" />
              }
            />
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              {STATUSES.map((s) => {
                const on = status === s.key
                return (
                  <Pressable key={s.key} onPress={() => setStatus(s.key)} style={[styles.chip, on && styles.chipOn]}>
                    <Text
                      style={{
                        fontFamily: fonts.bodySemiBold,
                        fontSize: 13,
                        color: on ? colors.onGreen : colors.textSoft,
                      }}
                    >
                      {s.label}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          </View>
        }
        ListEmptyComponent={
          isLoading ? (
            <Loading />
          ) : isError ? (
            <ErrorState onRetry={() => refetch()} />
          ) : (
            <EmptyState
              lottie="lotteryTime"
              title={q ? 'No matches' : 'No lotteries here'}
              subtitle={q ? 'Try a different search.' : 'Check back soon, or host your own.'}
            />
          )
        }
      />
    </View>
  )
}

const styles = StyleSheet.create({
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.green, borderColor: colors.green },
})
