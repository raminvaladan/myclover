import { useMemo, useState } from 'react'
import { View, ScrollView, Pressable, Modal, Alert, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import * as ImagePicker from 'expo-image-picker'
import { Text, TextField, Button, Lottie } from '@/components/ui'
import { useCategories } from '@/hooks/useLotteries'
import { useCreateLottery, evenSplit } from '@/hooks/useCreateLottery'
import { apiErrorMessage } from '@/hooks/useBuyTicket'
import { uploadLotteryCover } from '@/lib/storage'
import { useUserId } from '@/providers/auth'
import { colors, gradients } from '@/theme/colors'
import { radius } from '@/theme/spacing'
import { fonts } from '@/theme/typography'
import type { Lottery } from '@/types'

const DURATIONS = [
  { label: '6 hours', ms: 6 * 3_600_000 },
  { label: '24 hours', ms: 24 * 3_600_000 },
  { label: '3 days', ms: 3 * 86_400_000 },
  { label: '7 days', ms: 7 * 86_400_000 },
  { label: '14 days', ms: 14 * 86_400_000 },
  { label: '30 days', ms: 30 * 86_400_000 },
]

export default function Create() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const userId = useUserId()
  const { data: categories } = useCategories()
  const create = useCreateLottery()

  const [coverUri, setCoverUri] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState<string | undefined>()
  const [price, setPrice] = useState('')
  const [winners, setWinners] = useState(1)
  const [durationIdx, setDurationIdx] = useState(3) // 7 days
  const [submitting, setSubmitting] = useState(false)
  const [created, setCreated] = useState<Lottery | null>(null)
  const [errors, setErrors] = useState<{ title?: string; price?: string }>({})

  const split = useMemo(() => evenSplit(winners), [winners])

  const pickCover = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!perm.granted) {
      Alert.alert('Permission needed', 'Allow photo access to add a cover image.')
      return
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [16, 9],
      quality: 0.8,
    })
    if (!result.canceled && result.assets[0]) setCoverUri(result.assets[0].uri)
  }

  const submit = async () => {
    const e: typeof errors = {}
    if (title.trim().length < 3) e.title = 'At least 3 characters'
    const priceNum = parseFloat(price)
    if (!priceNum || priceNum <= 0) e.price = 'Enter a price above 0'
    setErrors(e)
    if (Object.keys(e).length) return

    setSubmitting(true)
    try {
      let coverUrl: string | undefined
      if (coverUri && userId) {
        coverUrl = (await uploadLotteryCover(coverUri, userId)) ?? undefined
      }
      const lottery = await create.mutateAsync({
        title: title.trim(),
        description: description.trim(),
        category_id: categoryId,
        cover_image: coverUrl,
        ticketPriceUsdt: priceNum,
        winnerCount: winners,
        winnersConfig: split,
        endsAt: new Date(Date.now() + DURATIONS[durationIdx].ms).toISOString(),
      })
      setCreated(lottery)
    } catch (err) {
      Alert.alert('Could not publish', apiErrorMessage(err, 'Please try again.'))
    } finally {
      setSubmitting(false)
    }
  }

  const reset = () => {
    setCreated(null)
    setCoverUri(null)
    setTitle('')
    setDescription('')
    setCategoryId(undefined)
    setPrice('')
    setWinners(1)
    setDurationIdx(3)
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 8, paddingBottom: 48 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 28, color: colors.text, marginBottom: 4 }}>
            Host a lottery
          </Text>
          <Text variant="body" color={colors.textSoft} style={{ marginBottom: 20 }}>
            Set it up, publish, and start selling tickets.
          </Text>

          {/* cover */}
          <Pressable onPress={pickCover} style={styles.cover}>
            {coverUri ? (
              <Image source={{ uri: coverUri }} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : (
              <LinearGradient colors={gradients.green} style={StyleSheet.absoluteFill} />
            )}
            <View style={styles.coverOverlay}>
              <Lottie name="uploadImage" size={54} />
              <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 13, color: '#fff' }}>
                {coverUri ? 'Change cover' : 'Add a cover image (optional)'}
              </Text>
            </View>
          </Pressable>

          <View style={{ gap: 16, marginTop: 20 }}>
            <TextField label="Title" value={title} onChangeText={setTitle} error={errors.title} placeholder="e.g. Weekend Mega Draw" />
            <TextField
              label="Description"
              value={description}
              onChangeText={setDescription}
              placeholder="Tell people what they're entering…"
              multiline
              numberOfLines={3}
              style={{ height: 84, textAlignVertical: 'top', paddingTop: 12 }}
            />

            {/* categories */}
            {categories && categories.length > 0 ? (
              <View>
                <Text variant="label" color={colors.textSoft} style={{ marginBottom: 8 }}>
                  Category
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {categories.map((c) => {
                    const on = categoryId === c.id
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => setCategoryId(on ? undefined : c.id)}
                        style={[styles.chip, on && styles.chipOn]}
                      >
                        <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 13, color: on ? colors.onGreen : colors.textSoft }}>
                          {c.name}
                        </Text>
                      </Pressable>
                    )
                  })}
                </View>
              </View>
            ) : null}

            <TextField
              label="Ticket price (USDT)"
              value={price}
              onChangeText={setPrice}
              error={errors.price}
              keyboardType="decimal-pad"
              placeholder="5.00"
            />

            {/* winners */}
            <View>
              <Text variant="label" color={colors.textSoft} style={{ marginBottom: 8 }}>
                Number of winners
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                <Stepper value={winners} min={1} max={10} onChange={setWinners} />
                <Text variant="caption" color={colors.textSoft} style={{ flex: 1 }}>
                  Prize split: {split.map((w) => `${w.percent}%`).join(' · ')}
                </Text>
              </View>
            </View>

            {/* duration */}
            <View>
              <Text variant="label" color={colors.textSoft} style={{ marginBottom: 8 }}>
                Ends in
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {DURATIONS.map((d, i) => {
                  const on = durationIdx === i
                  return (
                    <Pressable key={d.label} onPress={() => setDurationIdx(i)} style={[styles.chip, on && styles.chipOn]}>
                      <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 13, color: on ? colors.onGreen : colors.textSoft }}>
                        {d.label}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            </View>

            <Button title="Publish lottery" onPress={submit} loading={submitting} size="lg" style={{ marginTop: 8 }} />
            <Text variant="caption" color={colors.textFaint} center>
              Free plan: up to 5 lotteries per month.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* success */}
      <Modal visible={!!created} transparent animationType="fade" onRequestClose={reset}>
        <View style={styles.scrim}>
          <View style={styles.modalCard}>
            <Lottie name="successPopup" size={140} loop={false} />
            <Text style={{ fontFamily: fonts.displayBold, fontSize: 24, color: colors.text }}>Published! 🍀</Text>
            <Text variant="body" color={colors.textSoft} center>
              “{created?.title}” is live and ready for tickets.
            </Text>
            <Button
              title="View lottery"
              onPress={() => {
                const id = created?.id
                reset()
                if (id) router.push(`/lottery/${id}`)
              }}
            />
            <Pressable onPress={reset} hitSlop={8}>
              <Text style={{ fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.textSoft }}>Create another</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  )
}

function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <View style={styles.stepper}>
      <Pressable onPress={() => onChange(Math.max(min, value - 1))} style={styles.stepBtn} hitSlop={6}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 20, color: colors.green }}>−</Text>
      </Pressable>
      <Text style={{ fontFamily: fonts.bodyBold, fontSize: 17, color: colors.text, minWidth: 28, textAlign: 'center' }}>
        {value}
      </Text>
      <Pressable onPress={() => onChange(Math.min(max, value + 1))} style={styles.stepBtn} hitSlop={6}>
        <Text style={{ fontFamily: fonts.bodyBold, fontSize: 20, color: colors.green }}>+</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  cover: {
    height: 150,
    borderRadius: radius['2xl'],
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  coverOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(26,24,20,0.18)',
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.green, borderColor: colors.green },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.card,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  stepBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.input },
  scrim: { flex: 1, backgroundColor: 'rgba(26,24,20,0.55)', alignItems: 'center', justifyContent: 'center', padding: 32 },
  modalCard: { backgroundColor: colors.card, borderRadius: 24, padding: 24, alignItems: 'center', gap: 12, width: '100%', maxWidth: 360 },
})
