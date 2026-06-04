/**
 * Static Lottie registry. Metro requires literal paths, so every animation we
 * use is mapped here once and referenced by key everywhere else.
 * Sourced from the same pack the web app ships.
 */
export const lottie = {
  lotteryTime: require('../../assets/lottie/lottery_time.json'),
  closed: require('../../assets/lottie/closed.json'),
  ticket: require('../../assets/lottie/ticket.json'),
  ticket2: require('../../assets/lottie/ticket2.json'),
  buyTicket: require('../../assets/lottie/buy_ticket.json'),
  buyNow: require('../../assets/lottie/buy_now.json'),

  wallet: require('../../assets/lottie/wallet_glass.json'),
  deposit: require('../../assets/lottie/deposit.json'),
  withdraw: require('../../assets/lottie/withdraw.json'),
  coins: require('../../assets/lottie/coinsbox.json'),
  creditCard: require('../../assets/lottie/credit_card.json'),

  winners: require('../../assets/lottie/winners.json'),
  king: require('../../assets/lottie/king.json'),
  rewards: require('../../assets/lottie/rewards.json'),
  star: require('../../assets/lottie/Star.json'),
  like: require('../../assets/lottie/like.json'),

  premium: require('../../assets/lottie/Premium.json'),
  getPremium: require('../../assets/lottie/get_premium.json'),
  goPremium: require('../../assets/lottie/go_premium.json'),
  giftPremium: require('../../assets/lottie/gift_premium.json'),

  comments: require('../../assets/lottie/comments.json'),
  message: require('../../assets/lottie/message.json'),
  announcement: require('../../assets/lottie/announcement.json'),
  shareBox: require('../../assets/lottie/share_box.json'),
  networkShare: require('../../assets/lottie/network_share.json'),

  register: require('../../assets/lottie/register.json'),
  email: require('../../assets/lottie/email.json'),
  fingerprint: require('../../assets/lottie/fingerprint.json'),
  security: require('../../assets/lottie/security_feature.json'),
  dataSecurity: require('../../assets/lottie/data_security.json'),

  loading: require('../../assets/lottie/loading.json'),
  success: require('../../assets/lottie/Success.json'),
  successPopup: require('../../assets/lottie/success_popup.json'),
  error: require('../../assets/lottie/error.json'),
  warning: require('../../assets/lottie/warning.json'),
  empty: require('../../assets/lottie/non_data.json'),
  calendar: require('../../assets/lottie/calendar.json'),
  uploadImage: require('../../assets/lottie/upload_image.json'),
  refSteps: require('../../assets/lottie/ref_steps.json'),
} as const

export type LottieKey = keyof typeof lottie
