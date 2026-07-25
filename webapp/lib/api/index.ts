import axios from 'axios'
import { createClient } from '@/lib/supabase/client'
import type { User, Lottery, Wallet, Transaction } from '@/types'
import type { GamesRegistry, GameSummary } from '@/lib/games/registry'

const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5080',
  headers: { 'Content-Type': 'application/json' },
})

api.interceptors.request.use(async (config) => {
  const supabase = createClient()
  const { data: { session } } = await supabase.auth.getSession()
  if (session?.access_token) {
    config.headers.Authorization = `Bearer ${session.access_token}`
  }
  return config
})

export const authApi = {
  registerProfile: (data: { userId: string; email: string; username: string; referral_code?: string }) =>
    api.post<{ message: string; user: User }>('/api/v1/auth/register-profile', data),
  me: () => api.get<User>('/api/v1/auth/me'),
  logout: () => api.post('/api/v1/auth/logout'),
}

export const walletApi = {
  getMyWallet: () => api.get<Wallet>('/api/v1/wallets/me'),
  getTransactions: () => api.get<Transaction[]>('/api/v1/transactions'),
}

export const lotteryApi = {
  getAll: (params?: { status?: string; page?: number }) =>
    api.get<{ data: Lottery[]; total: number }>('/api/v1/lotteries', { params }),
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
  getFollowers: (userId: string, page = 1) => api.get(`/api/v1/follow/${userId}/followers`, { params: { page } }),
  getFollowing: (userId: string, page = 1) => api.get(`/api/v1/follow/${userId}/following`, { params: { page } }),
  searchUsers: (q: string) => api.get(`/api/v1/follow/search`, { params: { q } }),
}

// Under the Creator Access policy only the read-only quota status remains — the old Pro
// purchase/history endpoints were removed (see SubscriptionController).
export const subscriptionApi = {
  getStatus: () => api.get('/api/v1/subscription/status'),
}

// Games section (Phase 0). Both routes are AllowAnonymous on the API — guests see the registry and
// are asked to register in order to play — so these work with or without a session; the interceptor
// above simply attaches the token when there is one, and the server resolves the viewer group.
export const gamesApi = {
  getRegistry: () => api.get<GamesRegistry>('/api/v1/games'),
  getGame: (slug: string) => api.get<GameSummary>(`/api/v1/games/${slug}`),
}

export const messageApi = {
  getConversations: () => api.get('/api/v1/messages/conversations'),
  startConversation: (userId: string) => api.post(`/api/v1/messages/conversations/${userId}`),
  getMessages: (convId: string, cursor?: string) =>
    api.get(`/api/v1/messages/${convId}`, { params: cursor ? { cursor } : {} }),
  send: (convId: string, body: string) =>
    api.post(`/api/v1/messages/${convId}`, { body }),
  edit: (msgId: string, body: string) =>
    api.patch(`/api/v1/messages/msg/${msgId}`, { body }),
  delete: (msgId: string) => api.delete(`/api/v1/messages/msg/${msgId}`),
  // bulk: "delete for me" (hide) vs "unsend for everyone" (own messages)
  bulkHide: (ids: string[]) => api.post('/api/v1/messages/bulk/hide', { ids }),
  bulkUnsend: (ids: string[]) => api.post('/api/v1/messages/bulk/unsend', { ids }),
  // inbox: "delete chat" for me (hide selected conversations)
  clearConversations: (ids: string[]) => api.post('/api/v1/messages/bulk/clear-conversations', { ids }),
  getUnreadCount: () => api.get('/api/v1/messages/unread/count'),
}

export const blockApi = {
  list: () => api.get('/api/v1/blocks'),
  status: (userId: string) => api.get(`/api/v1/blocks/status/${userId}`),
  block: (userId: string) => api.post(`/api/v1/blocks/${userId}`),
  unblock: (userId: string) => api.delete(`/api/v1/blocks/${userId}`),
}

export const commentApi = {
  getComments: (lotteryId: string) =>
    api.get(`/api/v1/lotteries/${lotteryId}/comments`),
  createComment: (lotteryId: string, body: string, parentId?: string) =>
    api.post(`/api/v1/lotteries/${lotteryId}/comments`, { body, parent_id: parentId }),
  deleteComment: (lotteryId: string, commentId: string) =>
    api.delete(`/api/v1/lotteries/${lotteryId}/comments/${commentId}`),
}

export default api
