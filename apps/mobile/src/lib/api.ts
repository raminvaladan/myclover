import axios from 'axios'
import { env } from './env'
import { supabase } from './supabase'
import type {
  User,
  Wallet,
  Lottery,
  Transaction,
  Category,
  Ticket,
  WinnerConfig,
} from '../types'

/** Axios instance pointed at the NestJS backend, auto-authed with the Supabase JWT. */
export const api = axios.create({
  baseURL: env.apiUrl,
  headers: { 'Content-Type': 'application/json' },
  timeout: 20000,
})

api.interceptors.request.use(async (config) => {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// ── Endpoint groups (mirror webapp/lib/api) ──────────────────────────────────

export const authApi = {
  registerProfile: (data: {
    userId: string
    email: string
    username: string
    referral_code?: string
  }) => api.post<{ message: string; user: User }>('/api/v1/auth/register-profile', data),
  me: () => api.get<User>('/api/v1/auth/me'),
  logout: () => api.post('/api/v1/auth/logout'),
}

export interface Balance {
  usdt_balance: number
  trx_balance: number
  address: string | null
}

export const walletApi = {
  getMyWallet: () => api.get<Wallet | null>('/api/v1/wallets/me'),
  getBalance: () => api.get<Balance>('/api/v1/wallets/me/balance'),
  getTransactions: () => api.get<Transaction[]>('/api/v1/wallets/me/transactions'),
}

export interface LotteryListParams {
  status?: string
  category?: string
  page?: number
  limit?: number
}

export interface LotteryListResponse {
  data: Lottery[]
  total: number
  page: number
  limit: number
}

// NestJS lottery routes live under the singular `/lottery` prefix.
export const lotteryApi = {
  list: (params?: LotteryListParams) =>
    api.get<LotteryListResponse>('/api/v1/lottery', { params }),
  getById: (id: string) => api.get<Lottery>(`/api/v1/lottery/${id}`),
  categories: () => api.get<Category[]>('/api/v1/lottery/categories'),

  buyTicket: (lotteryId: string, referralCode?: string) =>
    api.post(`/api/v1/lottery/${lotteryId}/tickets`, { referral_code: referralCode }),
  myTickets: () => api.get<Ticket[]>('/api/v1/lottery/me/tickets'),

  // Creator flow
  myLotteries: () => api.get<Lottery[]>('/api/v1/lottery/creator/my-lotteries'),
  upgradeToCreator: (data: {
    social_platform?: string
    social_handle?: string
    social_followers?: number
  }) => api.post('/api/v1/lottery/upgrade-to-creator', data),
  createStep1: (data: {
    title: string
    description?: string
    cover_image?: string
    category_id?: string
    tags?: string[]
  }) => api.post<Lottery>('/api/v1/lottery/creator/step1', data),
  createStep2: (
    id: string,
    data: {
      ticket_price: number
      max_tickets?: number
      winner_count: number
      winners_config: WinnerConfig[]
      ends_at: string
    }
  ) => api.patch<Lottery>(`/api/v1/lottery/creator/${id}/step2`, data),
  publish: (id: string) => api.post<Lottery>(`/api/v1/lottery/creator/${id}/publish`),
  cancel: (id: string) => api.post(`/api/v1/lottery/creator/${id}/cancel`),
}

export const followApi = {
  getProfile: (username: string) => api.get(`/api/v1/follow/profile/${username}`),
  follow: (userId: string) => api.post(`/api/v1/follow/${userId}`),
  unfollow: (userId: string) => api.delete(`/api/v1/follow/${userId}`),
  searchUsers: (q: string) => api.get(`/api/v1/follow/search`, { params: { q } }),
}

export const subscriptionApi = {
  getStatus: () => api.get('/api/v1/subscription/status'),
  purchasePro: () => api.post('/api/v1/subscription/purchase-pro'),
  // Phase 3d: the Pro payment runs on the queue — poll this until the purchase settles.
  getPurchaseStatus: (id: string) =>
    api.get<{ status: 'processing' | 'active' | 'gone'; expires_at?: string }>(
      `/api/v1/subscription/purchase-status/${id}`,
    ),
  getHistory: () => api.get('/api/v1/subscription/history'),
}

export const messageApi = {
  getConversations: () => api.get('/api/v1/messages/conversations'),
  startConversation: (userId: string) => api.post(`/api/v1/messages/conversations/${userId}`),
  getMessages: (convId: string, cursor?: string) =>
    api.get(`/api/v1/messages/${convId}`, { params: cursor ? { cursor } : {} }),
  send: (convId: string, body: string) => api.post(`/api/v1/messages/${convId}`, { body }),
  getUnreadCount: () => api.get<{ count: number }>('/api/v1/messages/unread/count'),
}

export const commentApi = {
  getComments: (lotteryId: string) => api.get(`/api/v1/lotteries/${lotteryId}/comments`),
  createComment: (lotteryId: string, body: string, parentId?: string) =>
    api.post(`/api/v1/lotteries/${lotteryId}/comments`, { body, parent_id: parentId }),
  deleteComment: (lotteryId: string, commentId: string) =>
    api.delete(`/api/v1/lotteries/${lotteryId}/comments/${commentId}`),
}
