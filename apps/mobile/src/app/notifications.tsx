import { View, FlatList, RefreshControl, Pressable } from 'react-native'
import { TopBar, Text, Lottie, Loading, EmptyState } from '@/components/ui'
import { useNotifications, useMarkAllRead, unreadFrom } from '@/hooks/useNotifications'
import type { AppNotification } from '@/types'
import type { LottieKey } from '@/theme'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { timeAgo } from '@/utils/format'

const NOTIF_LOTTIE: Record<string, LottieKey> = {
  deposit: 'deposit',
  withdrawal: 'withdraw',
  ticket_purchased: 'ticket',
  lottery_won: 'winners',
  lottery_closed: 'closed',
  lottery_refunded: 'coins',
  lottery_ticket_sold: 'coins',
  creator_earnings: 'rewards',
  new_follower: 'like',
  subscription_activated: 'premium',
  subscription_expired: 'warning',
  comment_reply: 'comments',
  comment_posted: 'message',
}

function Row({ n }: { n: AppNotification }) {
  const lottie = NOTIF_LOTTIE[n.type] ?? 'announcement'
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: 12,
        paddingVertical: 12,
        paddingHorizontal: 12,
        borderRadius: 16,
        backgroundColor: n.is_read ? 'transparent' : colors.greenGlow,
      }}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: colors.input,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <Lottie name={lottie} size={38} loop={false} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 14, color: colors.text }}>{n.title}</Text>
        {n.body ? (
          <Text variant="caption" color={colors.textSoft} style={{ marginTop: 2, lineHeight: 18 }}>
            {n.body}
          </Text>
        ) : null}
        <Text variant="caption" color={colors.textFaint} style={{ marginTop: 4 }}>
          {timeAgo(n.created_at)}
        </Text>
      </View>
      {!n.is_read ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.green, marginTop: 6 }} /> : null}
    </View>
  )
}

export default function Notifications() {
  const { data, isLoading, refetch, isRefetching } = useNotifications()
  const markAll = useMarkAllRead()
  const unread = unreadFrom(data)

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TopBar
        title="Notifications"
        right={
          unread > 0 ? (
            <Pressable onPress={() => markAll.mutate()} hitSlop={8}>
              <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green }}>Mark all</Text>
            </Pressable>
          ) : undefined
        }
      />
      <FlatList
        data={data}
        keyExtractor={(n) => n.id}
        renderItem={({ item }) => <Row n={item} />}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, flexGrow: 1 }}
        ItemSeparatorComponent={() => <View style={{ height: 4 }} />}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={isRefetching && !isLoading} onRefresh={refetch} tintColor={colors.green} colors={[colors.green]} />
        }
        ListEmptyComponent={
          isLoading ? (
            <Loading />
          ) : (
            <View style={{ flex: 1, justifyContent: 'center' }}>
              <EmptyState lottie="announcement" title="No notifications yet" subtitle="Deposits, tickets, wins and follows will appear here." />
            </View>
          )
        }
      />
    </View>
  )
}
