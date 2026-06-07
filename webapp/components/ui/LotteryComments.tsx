'use client'

import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { commentApi } from '@/lib/api'
import { createClient } from '@/lib/supabase/client'
import LottieIcon from '@/components/LottieIcon'
import Avatar from './Avatar'
import ProBadge from './ProBadge'
import { proIdSet } from '@/lib/pro'

const LOTTIE_MESSAGE = '/lottie/message.json'

interface CommentUser {
  username: string
  display_name?: string | null
  avatar_url?: string | null
}

interface Comment {
  id: string
  lottery_id: string
  user_id: string
  parent_id: string | null
  body: string
  created_at: string
  users: CommentUser
  replies: Comment[]
  lottery_creator_id?: string
}

interface Props {
  lotteryId: string
  lotteryStatus: string
  lotteryCreatorId: string
  currentUserId: string
}

// author name → display_name when set, otherwise @username; clickable to profile
function AuthorName({ user }: { user?: CommentUser }) {
  const router = useRouter()
  if (!user?.username) return <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>@—</span>
  return (
    <button onClick={() => router.push(`/u/${user.username}`)}
      className="text-sm font-semibold hover:underline" style={{ color: 'var(--text-primary)', cursor: 'pointer' }}>
      {user.display_name || `@${user.username}`}
    </button>
  )
}

function CommentItem({
  comment, currentUserId, lotteryCreatorId, lotteryId, onDelete, onReply, replyingTo, setReplyingTo, proSet,
}: {
  comment: Comment
  currentUserId: string | null
  lotteryCreatorId: string
  lotteryId: string
  onDelete: (id: string) => void
  onReply: (parentId: string, body: string) => Promise<void>
  replyingTo: string | null
  setReplyingTo: (id: string | null) => void
  proSet: Set<string>
}) {
  const t = useTranslations('comments')
  const tc = useTranslations('common')
  const timeAgo = (date: string) => {
    const diff = Date.now() - new Date(date).getTime()
    const m = Math.floor(diff / 60000)
    if (m < 1) return t('justNow')
    if (m < 60) return t('minutesAgo', { count: m })
    const h = Math.floor(m / 60)
    if (h < 24) return t('hoursAgo', { count: h })
    const d = Math.floor(h / 24)
    return t('daysAgo', { count: d })
  }
  const [replyBody, setReplyBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [replyError, setReplyError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const isReplying = replyingTo === comment.id

  const handleReply = async () => {
    if (!replyBody.trim()) return
    setSubmitting(true)
    setReplyError(null)
    try {
      await onReply(comment.id, replyBody.trim())
      setReplyBody('')
      setReplyingTo(null)
    } catch (e: any) {
      setReplyError(e?.response?.data?.message || t('replyError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div style={{ borderBottom: '1px solid var(--border)', paddingBottom: '16px', marginBottom: '16px' }}>
      {/* کامنت اصلی */}
      <div className="flex gap-3">
        <Avatar src={comment.users?.avatar_url} name={comment.users?.username} size={32} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <AuthorName user={comment.users} />
            {proSet.has(comment.user_id) && <ProBadge size={13} />}
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {timeAgo(comment.created_at)}
            </span>
          </div>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--text-primary)', wordBreak: 'break-word' }}>
            {comment.body}
          </p>
          <div className="flex items-center gap-3 mt-2">
            {currentUserId && (
              <button onClick={() => setReplyingTo(isReplying ? null : comment.id)}
                className="text-xs transition-colors"
                style={{ color: isReplying ? 'var(--accent)' : 'var(--text-secondary)' }}>
                {isReplying ? tc('cancel') : t('reply')}
              </button>
            )}
            {(currentUserId === comment.user_id || currentUserId === lotteryCreatorId) && (
              <button onClick={() => onDelete(comment.id)}
                className="text-xs transition-colors"
                style={{ color: 'var(--error, #ef4444)' }}>
                {tc('delete')}
              </button>
            )}
          </div>

          {/* Reply input */}
          {isReplying && (
            <div className="mt-3 flex gap-2">
              <textarea
                ref={textareaRef}
                value={replyBody}
                onChange={e => setReplyBody(e.target.value)}
                placeholder={t('replyPlaceholder')}
                rows={2}
                maxLength={1000}
                className="flex-1 text-sm rounded-xl px-3 py-2 resize-none outline-none"
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleReply() } }}
                autoFocus
              />
              <button onClick={handleReply} disabled={submitting || !replyBody.trim()}
                className="px-3 py-2 rounded-xl text-sm font-medium self-end transition-opacity"
                style={{
                  background: 'linear-gradient(135deg, #1C3F2A, #2E6B50)',
                  color: '#fff',
                  opacity: submitting || !replyBody.trim() ? 0.5 : 1,
                }}>
                {submitting ? '...' : t('send')}
              </button>
            </div>
          )}
          {isReplying && replyError && (
            <p className="text-xs mt-1" style={{ color: 'var(--error, #ef4444)' }}>{replyError}</p>
          )}
        </div>
      </div>

      {/* Replies */}
      {comment.replies?.length > 0 && (
        <div className="mt-3 ml-11 space-y-3">
          {comment.replies.map(reply => (
            <div key={reply.id} className="flex gap-3">
              <Avatar src={reply.users?.avatar_url} name={reply.users?.username} size={32} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <AuthorName user={reply.users} />
                  {proSet.has(reply.user_id) && <ProBadge size={12} />}
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {timeAgo(reply.created_at)}
                  </span>
                </div>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                  {reply.body}
                </p>
                {(currentUserId === reply.user_id || currentUserId === lotteryCreatorId) && (
                  <button onClick={() => onDelete(reply.id)}
                    className="text-xs mt-1 transition-colors"
                    style={{ color: 'var(--error, #ef4444)' }}>
                    {tc('delete')}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function LotteryComments({ lotteryId, lotteryStatus, lotteryCreatorId, currentUserId: initialUserId }: Props) {
  const t = useTranslations('comments')
  const [comments, setComments] = useState<Comment[]>([])
  const [loading, setLoading] = useState(true)
  const [newComment, setNewComment] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replyingTo, setReplyingTo] = useState<string | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string | null>(initialUserId || null)
  const [me, setMe] = useState<{ username: string; display_name: string | null; avatar_url: string | null } | null>(null)
  const [proSet, setProSet] = useState<Set<string>>(new Set())

  const canComment = !['draft'].includes(lotteryStatus)

  // فقط اگه initialUserId نداشتیم از supabase بگیر
  useEffect(() => {
    if (initialUserId) return
    createClient().auth.getUser().then(({ data }) => {
      setCurrentUserId(data.user?.id ?? null)
    })
  }, [initialUserId])

  // پروفایلِ خودم (برای آواتارِ کادرِ ورودی)
  useEffect(() => {
    if (!currentUserId) return
    createClient().from('users').select('username, display_name, avatar_url').eq('id', currentUserId).single()
      .then(({ data }) => { if (data) setMe(data) })
  }, [currentUserId])

  // لود کامنت‌ها
  const loadComments = async () => {
    try {
      const res = await commentApi.getComments(lotteryId)
      setComments(res.data)
    } catch { /* silent */ }
    finally { setLoading(false) }
  }

  useEffect(() => { loadComments() }, [lotteryId])

  // gold tick next to Pro members — resolve the authors' Pro status by user id
  useEffect(() => {
    const ids = comments.flatMap(c => [c.user_id, ...(c.replies ?? []).map(r => r.user_id)])
    if (ids.length === 0) return
    let alive = true
    proIdSet(ids).then(set => { if (alive && set.size) setProSet(prev => new Set([...prev, ...set])) })
    return () => { alive = false }
  }, [comments])

  // ارسال کامنت جدید
  const handleSubmit = async () => {
    if (!newComment.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await commentApi.createComment(lotteryId, newComment.trim())
      setComments(prev => [...prev, { ...res.data, replies: [] }])
      setNewComment('')
    } catch (e: any) {
      setError(e?.response?.data?.message || t('postError'))
    }
    finally { setSubmitting(false) }
  }

  // ارسال reply
  const handleReply = async (parentId: string, body: string) => {
    const res = await commentApi.createComment(lotteryId, body, parentId)
    setComments(prev => prev.map(c =>
      c.id === parentId
        ? { ...c, replies: [...(c.replies ?? []), res.data] }
        : c
    ))
  }

  // حذف کامنت یا reply
  const handleDelete = async (commentId: string) => {
    try {
      await commentApi.deleteComment(lotteryId, commentId)
      // اگه top-level بود حذف کن، اگه reply بود از replies پدرش حذف کن
      setComments(prev => {
        const filtered = prev.filter(c => c.id !== commentId)
        return filtered.map(c => ({
          ...c,
          replies: c.replies?.filter(r => r.id !== commentId) ?? [],
        }))
      })
    } catch { /* silent */ }
  }

  const totalCount = comments.reduce((s, c) => s + 1 + (c.replies?.length ?? 0), 0)

  return (
    <div className="rounded-2xl p-5 mt-6"
      style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(28,63,42,0.04), 0 8px 24px rgba(28,63,42,0.06)' }}>

      {/* Header */}
      <div className="flex items-center gap-2 mb-5">
        <LottieIcon src={LOTTIE_MESSAGE} style={{ width: 36, height: 36, flexShrink: 0 }} />
        <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{t('title')}</h3>
        {totalCount > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-full font-semibold"
            style={{ background: 'rgba(46,107,80,0.12)', color: 'var(--success)', border: '1px solid rgba(46,107,80,0.2)' }}>
            {totalCount}
          </span>
        )}
        <div className="flex-1 h-px" style={{ background: 'linear-gradient(90deg, var(--border), transparent)' }} />
      </div>

      {/* Input box */}
      {currentUserId && canComment ? (
        <div className="flex gap-3 mb-6">
          <Avatar src={me?.avatar_url} name={me?.username} size={32} />
          <div className="flex-1">
            <textarea
              value={newComment}
              onChange={e => setNewComment(e.target.value)}
              placeholder={t('placeholder')}
              rows={3}
              maxLength={1000}
              className="w-full text-sm rounded-xl px-4 py-3 resize-none outline-none transition-all"
              style={{
                background: 'var(--bg-input)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
              }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSubmit() } }}
            />
            {error && (
              <p className="text-xs mt-2" style={{ color: 'var(--error, #ef4444)' }}>{error}</p>
            )}
            <div className="flex items-center justify-between mt-2">
              <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {newComment.length}/1000
              </span>
              <button
                onClick={handleSubmit}
                disabled={submitting || !newComment.trim()}
                className="px-5 py-2 rounded-xl text-sm font-semibold transition-all"
                style={{
                  background: 'linear-gradient(135deg, #1C3F2A, #2E6B50)',
                  color: '#fff',
                  opacity: submitting || !newComment.trim() ? 0.45 : 1,
                  boxShadow: submitting || !newComment.trim() ? 'none' : '0 4px 14px rgba(28,63,42,0.25)',
                  cursor: submitting || !newComment.trim() ? 'not-allowed' : 'pointer',
                }}>
                {submitting ? t('posting') : t('post')}
              </button>
            </div>
          </div>
        </div>
      ) : !currentUserId ? (
        <p className="text-sm mb-5 text-center py-3 rounded-xl"
          style={{ color: 'var(--text-secondary)', background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
          {t('loginPrompt')}
        </p>
      ) : null}

      {/* List */}
      {loading ? (
        <div className="text-center py-8" style={{ color: 'var(--text-secondary)' }}>
          <div className="text-2xl mb-2">💬</div>
          <p className="text-sm">{t('loading')}</p>
        </div>
      ) : comments.length === 0 ? (
        <div className="text-center py-10">
          <LottieIcon src={LOTTIE_MESSAGE} style={{ width: 84, height: 84, margin: '0 auto 10px' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('empty')}</p>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('emptySub')}</p>
        </div>
      ) : (
        <div>
          {comments.map(comment => (
            <CommentItem
              key={comment.id}
              comment={comment}
              currentUserId={currentUserId}
              lotteryCreatorId={lotteryCreatorId}
              lotteryId={lotteryId}
              onDelete={handleDelete}
              onReply={handleReply}
              replyingTo={replyingTo}
              setReplyingTo={setReplyingTo}
              proSet={proSet}
            />
          ))}
        </div>
      )}
    </div>
  )
}
