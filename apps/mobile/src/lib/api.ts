import axios from 'axios'
import { env } from './env'
import { supabase } from './supabase'
import type {
  User,
  Wallet,
  Lottery,
  Transaction,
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

export const walletApi = {
  getMyWallet: () => api.get<Wallet>('/api/v1/wallets/me'),
  getTransactions: () => api.get<Transaction[]>('/api/v1/transactions'),
}

export const lotteryApi = {
  getById: (id: string) => api.get<Lottery>(`/api/v1/lotteries/${id}`),
  getByShareCode: (code: string) => api.get<Lottery>(`/api/v1/lotteries/share/${code}`),
  create: (data: Partial<Lottery>) => api.post<Lottery>('/api/v1/lotteries', data),
  buyTicket: (lotteryId: string, referralCode?: string) =>
    api.post(`/api/v1/lotteries/${lotteryId}/tickets`, { referral_code: referralCode }),
  getMyLotteries: () => api.get<Lottery[]>('/api/v1/lotteries/mine'),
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
