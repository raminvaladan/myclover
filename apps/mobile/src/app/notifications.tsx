import { View } from 'react-native'
import { TopBar, EmptyState } from '@/components/ui'
import { colors } from '@/theme/colors'

export default function Notifications() {
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TopBar title="Notifications" />
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <EmptyState lottie="announcement" title="Notifications" subtitle="Your live feed lands here — Phase 7." />
      </View>
    </View>
  )
}
