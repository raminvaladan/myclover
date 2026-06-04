import { View } from 'react-native'
import { Image } from 'expo-image'
import { Text, Lottie } from '@/components/ui'
import type { Transaction } from '@/types'
import type { LottieKey } from '@/theme'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtUsdt, timeAgo } from '@/utils/format'

const META: Record<string, { lottie: LottieKey; label: string; positive: boolean }> = {
  deposit: { lottie: 'deposit', label: 'Deposit', positive: true },
  withdrawal: { lottie: 'withdraw', label: 'Withdrawal', positive: false },
  ticket_purchase: { lottie: 'ticket', label: 'Ticket purchase', positive: false },
  prize_payout: { lottie: 'winners', label: 'Prize payout', positive: true },
  refund: { lottie: 'coins', label: 'Refund', positive: true },
}

function statusLabel(status: string): string {
  if (status === 'completed' || status === 'confirmed') return 'Done'
  if (status === 'pending') return 'Pending'
  if (status === 'failed') return 'Failed'
  return status
}

export function TransactionRow({ tx }: { tx: Transaction }) {
  const m = META[tx.type] ?? { lottie: 'coins' as LottieKey, label: tx.type, positive: true }
  const sign = m.positive ? '+' : '−'
  const amountColor = tx.status === 'failed' ? colors.textFaint : m.positive ? colors.success : colors.text

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }}>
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
        <Lottie name={m.lottie} size={38} loop={false} />
      </View>

      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.text }} numberOfLines={1}>
          {m.label}
        </Text>
        <Text variant="caption" color={colors.textSoft} numberOfLines={1}>
          {tx.note ?? timeAgo(tx.created_at)}
        </Text>
      </View>

      <View style={{ alignItems: 'flex-end' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
          <Text style={{ fontFamily: fonts.bodyBold, fontSize: 14, color: amountColor }}>
            {sign}
            {fmtUsdt(tx.amount)}
          </Text>
          <Image source={icons.usdt} style={{ width: 13, height: 13 }} contentFit="contain" />
        </View>
        <Text variant="caption" color={colors.textFaint}>
          {statusLabel(tx.status)}
        </Text>
      </View>
    </View>
  )
}
