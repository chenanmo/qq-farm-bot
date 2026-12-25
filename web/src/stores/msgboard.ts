import { defineStore } from 'pinia'
import { ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'

export interface MsgBoardSnapshot {
  ownerGid: string
  selfGid: string
  isSelf: boolean
  page: number
  pageSize: number
  hasMore: boolean
  profile: {
    welcomeMessage: string
    welcomeUpdatedTime: number
    welcomeRecord: { content: string, updatedTime: number, entryId: string, likeCount: number, isLiked: boolean } | null
    closed: boolean
    messageUnreadCount: number
    notificationUnreadCount: number
    subscribeTemplateId: string
    lastAuthSetTime: number
    qqSubscribeJumpUrl: string
    welcomeJustUpdated: boolean
  } | null
  messages: any[]
}

export const useMsgBoardStore = defineStore('msgboard', () => {
  const data = ref<MsgBoardSnapshot | null>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref('')
  const pending = ref('')
  let revision = 0

  function reset() {
    revision++
    data.value = null
    loading.value = false
    loadingMore.value = false
    error.value = ''
    pending.value = ''
  }

  async function fetch(accountId: string, options: { page?: number, pageSize?: number, ownerGid?: string, append?: boolean } = {}) {
    if (!accountId)
      return
    const request = ++revision
    const append = options.append === true
    if (append)
      loadingMore.value = true
    else
      loading.value = true
    if (!append)
      error.value = ''
    try {
      const response = await api.get('/api/msgboard', {
        params: {
          ownerGid: options.ownerGid || undefined,
          page: options.page ?? 1,
          pageSize: options.pageSize ?? 50,
        },
        headers: { 'x-account-id': accountId },
        skipErrorToast: true,
      } as any)
      if (request !== revision)
        return
      if (!response.data?.ok)
        throw new Error(response.data?.error || '读取留言板失败')
      const next = response.data.data as MsgBoardSnapshot
      if (append && data.value && data.value.ownerGid === next.ownerGid && (options.page ?? 1) > 1) {
        const seen = new Set(data.value.messages.map((item: any) => String(item.id)))
        data.value = {
          ...next,
          messages: [...data.value.messages, ...(next.messages || []).filter((item: any) => !seen.has(String(item.id)))],
        }
      }
      else {
        data.value = next
      }
    }
    catch (cause) {
      if (request === revision)
        error.value = getApiErrorMessage(cause, '读取留言板失败')
    }
    finally {
      if (request === revision) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  async function operate(accountId: string, action: string, input: Record<string, unknown> = {}) {
    if (pending.value)
      return { ok: false, error: '留言板操作正在处理中' }
    const request = ++revision
    pending.value = action
    try {
      const response = await api.post(`/api/msgboard/${action}`, input, {
        headers: { 'x-account-id': accountId },
        skipErrorToast: true,
      } as any)
      if (request !== revision)
        return { ok: false, stale: true }
      if (!response.data?.ok)
        throw new Error(response.data?.error || '留言板操作失败')
      const snapshot = response.data.data?.snapshot as MsgBoardSnapshot | null
      if (snapshot)
        data.value = snapshot
      else
        await fetch(accountId)
      return { ok: true, data: response.data.data }
    }
    catch (cause) {
      if (request !== revision)
        return { ok: false, stale: true }
      return { ok: false, error: getApiErrorMessage(cause, '留言板操作失败') }
    }
    finally {
      // 写成功但快照为 null 时会调用 fetch()，fetch 会推进 revision；
      // 这里按 action 清理 pending，避免按钮永久停在处理中。
      if (pending.value === action)
        pending.value = ''
    }
  }

  return { data, loading, loadingMore, error, pending, fetch, operate, reset }
})
