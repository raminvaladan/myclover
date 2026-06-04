import { useState, type ReactNode } from 'react'
import { View, Modal, Alert, StyleSheet } from 'react-native'
import { Image } from 'expo-image'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text, Button, Lottie } from '@/components/ui'
import { useBuyTicket, apiErrorMessage } from '@/hooks/useBuyTicket'
import { useMyTickets } from '@/hooks/useTickets'
import { useUserId } from '@/providers/auth'
import type { Lottery } from '@/types'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'
import { icons } from '@/theme/icons'
import { fmtUsdt } from '@/utils/format'

function Info({ text, tint = colors.textSoft }: { text: string; tint?: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', paddingVertical: 6 }}>
      <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 14, color: tint }}>{text}</Text>
    </View>
  )
}

export function BuyBar({ lottery }: { lottery: Lottery }) {
  const insets = useSafeAreaInsets()
  const userId = useUserId()
  const { data: tickets } = useMyTickets()
  const buy = useBuyTicket(lottery.id)
  const [success, setSuccess] = useState(false)

  const alreadyBought = !!tickets?.some((t) => t.lottery?.id === lottery.id)
  const isCreator = !!userId && lottery.creator_id === userId
  const ended = lottery.ends_at ? new Date(lottery.ends_at).getTime() < Date.now() : false
  const active = lottery.status === 'active' && !ended

  const confirmBuy = () => {
    Alert.alert(
      'Buy a ticket',
      `Confirm purchase for ${fmtUsdt(lottery.ticket_price)} USDT from your wallet?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Buy',
          onPress: () =>
            buy.mutate(undefined, {
              onSuccess: () => setSuccess(true),
              onError: (e) => Alert.alert('Could not buy ticket', apiErrorMessage(e, 'Purchase failed.')),
            }),
        },
      ]
    )
  }

  let content: ReactNode
  if (isCreator) content = <Info text="This is your lottery" />
  else if (alreadyBought) content = <Info text="You're in this lottery 🎟️" tint={colors.success} />
  else if (!active) content = <Info text="This lottery is closed" />
  else
    content = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View>
          <Text variant="caption" color={colors.textSoft}>
            Ticket price
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Image source={icons.usdt} style={{ width: 16, height: 16 }} contentFit="contain" />
            <Text style={{ fontFamily: fonts.bodyBold, fontSize: 17, color: colors.text }}>
              {fmtUsdt(lottery.ticket_price)}
            </Text>
          </View>
        </View>
        <View style={{ flex: 1 }}>
          <Button title="Buy ticket" onPress={confirmBuy} loading={buy.isPending} />
        </View>
      </View>
    )

  return (
    <>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>{content}</View>

      <Modal visible={success} transparent animationType="fade" onRequestClose={() => setSuccess(false)}>
        <View style={styles.scrim}>
          <View style={styles.card}>
            <Lottie name="successPopup" size={140} loop={false} />
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 24, color: colors.text }}>You&apos;re in!</Text>
            <Text variant="body" color={colors.textSoft} center>
              Your ticket for “{lottery.title}” is secured. Good luck! 🍀
            </Text>
            <Button title="Done" onPress={() => setSuccess(false)} />
          </View>
        </View>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(26,24,20,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    gap: 12,
    width: '100%',
    maxWidth: 360,
  },
})
