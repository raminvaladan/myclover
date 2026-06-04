/**
 * Static PNG icon registry (same set the web app uses).
 * Use with <Image source={icons.usdt} /> from expo-image.
 */
export const icons = {
  usdt: require('../../assets/icons/usdt.png'),
  tron: require('../../assets/icons/tron.png'),
  wallet: require('../../assets/icons/wallet.png'),
  ticket: require('../../assets/icons/ticket.png'),
  home: require('../../assets/icons/home.png'),
  plus: require('../../assets/icons/plus.png'),
  search: require('../../assets/icons/search.png'),
  filter: require('../../assets/icons/filter.png'),
  gem: require('../../assets/icons/gem.png'),
  sms: require('../../assets/icons/sms.png'),
  notification: require('../../assets/icons/notification.png'),
  userCircle: require('../../assets/icons/user-circle.png'),
  users: require('../../assets/icons/users.png'),
  trophy: require('../../assets/icons/trophy.png'),
  cup: require('../../assets/icons/cup.png'),
  verified: require('../../assets/icons/verified-bold.png'),
  voting: require('../../assets/icons/voting.png'),
  logout: require('../../assets/icons/logout.png'),
  setting: require('../../assets/icons/setting.png'),
  link: require('../../assets/icons/link.png'),
  bubble: require('../../assets/icons/bubble.png'),
  check: require('../../assets/icons/check.png'),
  checkMark: require('../../assets/icons/check-mark.png'),
  cancel: require('../../assets/icons/cancel.png'),
  delete: require('../../assets/icons/delete.png'),
  orderHistory: require('../../assets/icons/order_history.png'),
  leaderboard: require('../../assets/icons/Leaderboard.png'),
  casino: require('../../assets/icons/Casino.png'),
  stocks: require('../../assets/icons/stocks.png'),
  first: require('../../assets/icons/1st.png'),
  second: require('../../assets/icons/2nd.png'),
  third: require('../../assets/icons/3rd.png'),
} as const

export type IconKey = keyof typeof icons

/** Brand wordmark/logo PNGs. */
export const brand = {
  green: require('../../assets/brand/logo-green.png'),
  black: require('../../assets/brand/logo-black.png'),
} as const
