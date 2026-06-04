import { Tabs } from 'expo-router'
import { Image } from 'expo-image'
import type { ImageSourcePropType } from 'react-native'
import { icons } from '@/theme/icons'
import { colors } from '@/theme/colors'
import { fonts } from '@/theme/typography'

function TabIcon({ source, focused }: { source: ImageSourcePropType; focused: boolean }) {
  return (
    <Image
      source={source}
      style={{ width: 24, height: 24, opacity: focused ? 1 : 0.4 }}
      contentFit="contain"
    />
  )
}

export default function AppTabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.green,
        tabBarInactiveTintColor: colors.textFaint,
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          paddingTop: 6,
        },
        tabBarLabelStyle: { fontFamily: fonts.bodyMedium, fontSize: 11 },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{ title: 'Home', tabBarIcon: ({ focused }) => <TabIcon source={icons.home} focused={focused} /> }}
      />
      <Tabs.Screen
        name="lotteries"
        options={{ title: 'Lotteries', tabBarIcon: ({ focused }) => <TabIcon source={icons.voting} focused={focused} /> }}
      />
      <Tabs.Screen
        name="create"
        options={{ title: 'Create', tabBarIcon: ({ focused }) => <TabIcon source={icons.plus} focused={focused} /> }}
      />
      <Tabs.Screen
        name="wallet"
        options={{ title: 'Wallet', tabBarIcon: ({ focused }) => <TabIcon source={icons.wallet} focused={focused} /> }}
      />
      <Tabs.Screen
        name="profile"
        options={{ title: 'Profile', tabBarIcon: ({ focused }) => <TabIcon source={icons.userCircle} focused={focused} /> }}
      />
    </Tabs>
  )
}
