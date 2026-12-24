<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useMsgBoardStore } from '@/stores/msgboard'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'

const { currentAccountId } = storeToRefs(useAccountStore())
const { currentAccountConnected: isConnected } = storeToRefs(useStatusStore())
const store = useMsgBoardStore()
const { data, loading, loadingMore, error, pending } = storeToRefs(store)
const toast = useToastStore()

const replyTarget = ref<{ messageId: string, replyToId: string, replyToName: string } | null>(null)
const replyContent = ref('')
const postContent = ref('')
const confirmDelete = ref<{ entryId: string, isReply: boolean, label: string } | null>(null)
const avatarFailed = ref<Record<string, boolean>>({})

const profile = computed(() => data.value?.profile || null)
const welcomeText = computed(() => profile.value?.welcomeMessage || profile.value?.welcomeRecord?.content || '')
const messages = computed<any[]>(() => data.value?.messages || [])
const closed = computed(() => profile.value?.closed === true)
const isSelf = computed(() => data.value?.isSelf === true)
const selfGid = computed(() => String(data.value?.selfGid || ''))

function accountId() {
  return String(currentAccountId.value || '')
}

function formatTime(seconds: number) {
  const sec = Number(seconds) || 0
  if (!sec)
    return ''
  const date = new Date(sec * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function avatarKey(kind: string, id: string) {
  return `${kind}:${id}`
}

function canShowAvatar(url: string, key: string) {
  return !!url && !avatarFailed.value[key]
}

function markAvatarFailed(key: string) {
  avatarFailed.value = { ...avatarFailed.value, [key]: true }
}

function canDeleteMessage(message: any) {
  return isSelf.value || String(message?.authorGid || '') === selfGid.value
}

function canDeleteReply(reply: any) {
  return isSelf.value || String(reply?.authorGid || '') === selfGid.value
}

async function refresh() {
  const id = accountId()
  if (!id || !isConnected.value || pending.value || loading.value)
    return
  await store.fetch(id)
}

async function loadMore() {
  const id = accountId()
  if (!id || loadingMore.value || pending.value || !data.value?.hasMore)
    return
  await store.fetch(id, { page: Number(data.value.page || 1) + 1, append: true })
  if (store.error)
    toast.error(store.error)
}

async function submitPost() {
  const id = accountId()
  if (!id || closed.value || pending.value)
    return
  const content = postContent.value.trim()
  if (!content) {
    toast.error('请输入留言内容')
    return
  }
  if ([...content].length > 500) {
    toast.error('留言内容不能超过 500 字')
    return
  }
  const result = await store.operate(id, 'post', { content })
  if (result.ok) {
    postContent.value = ''
    toast.success('留言已发布')
  }
  else if (!result.stale) {
    toast.error(result.error || '发布留言失败')
  }
}

function startReply(message: any, reply?: any) {
  if (closed.value || pending.value)
    return
  replyTarget.value = {
    messageId: String(message.id),
    replyToId: reply ? String(reply.id) : '',
    replyToName: String(reply?.authorName || message.authorName || ''),
  }
  replyContent.value = ''
}

function cancelReply() {
  replyTarget.value = null
  replyContent.value = ''
}

async function submitReply() {
  const id = accountId()
  const target = replyTarget.value
  if (!id || !target || pending.value)
    return
  const content = replyContent.value.trim()
  if (!content) {
    toast.error('请输入回复内容')
    return
  }
  if ([...content].length > 500) {
    toast.error('回复内容不能超过 500 字')
    return
  }
  const input: Record<string, unknown> = { parentId: target.messageId, content }
  if (target.replyToId)
    input.replyToId = target.replyToId
  const result = await store.operate(id, 'reply', input)
  if (result.ok) {
    cancelReply()
    toast.success('回复已发送')
  }
  else if (!result.stale) {
    toast.error(result.error || '发送回复失败')
  }
}

async function toggleLike(entryId: string, isLiked: boolean, entryType: 1 | 3) {
  const id = accountId()
  if (!id || pending.value)
    return
  const result = await store.operate(id, 'like', { entryId, isLike: !isLiked, entryType })
  if (!result.ok && !result.stale)
    toast.error(result.error || '点赞失败')
}

async function togglePin(message: any) {
  const id = accountId()
  if (!id || pending.value || !isSelf.value)
    return
  const pinned = !(Number(message.pinnedTime) > 0)
  const result = await store.operate(id, 'pin', { entryId: String(message.id), pinned })
  if (result.ok)
    toast.success(pinned ? '已置顶' : '已取消置顶')
  else if (!result.stale)
    toast.error(result.error || '置顶操作失败')
}

function askDelete(entryId: string, isReply: boolean, label: string) {
  if (pending.value)
    return
  confirmDelete.value = { entryId, isReply, label }
}

async function confirmDeleteAction() {
  const id = accountId()
  const target = confirmDelete.value
  if (!id || !target || pending.value)
    return
  const result = await store.operate(id, 'delete', { entryId: target.entryId })
  if (result.ok) {
    confirmDelete.value = null
    toast.success(target.isReply ? '回复已删除' : '留言已删除')
  }
  else if (!result.stale) {
    toast.error(result.error || '删除失败')
  }
}

watch([currentAccountId, isConnected], ([id, connected]) => {
  store.reset()
  replyTarget.value = null
  replyContent.value = ''
  postContent.value = ''
  confirmDelete.value = null
  avatarFailed.value = {}
  if (id && connected)
    void store.fetch(String(id))
}, { immediate: true })

onBeforeUnmount(() => store.reset())
</script>

<template>
  <div class="msgboard-page space-y-4">
    <EmptyState v-if="!currentAccountId" title="请先选择账号" description="在左侧选择账号后查看留言板" icon="i-carbon-user-avatar" />
    <EmptyState v-else-if="!isConnected" title="账号未运行" description="启动账号后会读取留言板" icon="i-carbon-connection-signal-off" />
    <EmptyState v-else-if="error && !data" title="留言板读取失败" :description="error" tone="error" icon="i-carbon-warning-alt">
      <BaseButton secondary :loading="loading" @click="refresh">
        重新读取
      </BaseButton>
    </EmptyState>
    <div v-else-if="loading && !data" class="msgboard-loading" role="status" aria-label="正在读取留言板">
      <span class="i-svg-spinners-90-ring-with-bg" />
    </div>
    <template v-else-if="data">
      <div class="farm-card rounded-2xl bg-white p-4 shadow-md dark:bg-gray-800">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-lg text-gray-900 font-bold dark:text-gray-100">
                {{ data.isSelf ? '我的留言板' : '留言板' }}
              </h3>
              <span v-if="closed" class="msgboard-chip msgboard-chip--closed">已关闭</span>
              <span v-if="data.profile?.messageUnreadCount" class="msgboard-chip">未读 {{ data.profile.messageUnreadCount }}</span>
            </div>
            <p v-if="welcomeText" class="mt-2 text-sm text-gray-600 dark:text-gray-300">
              {{ welcomeText }}
            </p>
            <p class="mt-1 text-xs text-gray-400">
              {{ data.isSelf ? '这里是好友和访客给你的留言' : `GID ${data.ownerGid}` }}
            </p>
          </div>
          <BaseButton secondary size="sm" :loading="loading" :disabled="!!pending" aria-label="刷新留言板" title="刷新留言板" @click="refresh">
            刷新
          </BaseButton>
        </div>
      </div>

      <div v-if="error" class="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-300">
        {{ error }}
      </div>

      <div v-if="!closed" class="farm-card rounded-2xl bg-white p-4 shadow-md dark:bg-gray-800">
        <div class="mb-2 flex items-center justify-between gap-2">
          <strong class="text-sm text-gray-800 dark:text-gray-200">写留言</strong>
          <span class="text-xs text-gray-400">{{ [...postContent].length }}/500</span>
        </div>
        <textarea
          v-model="postContent"
          class="msgboard-textarea"
          rows="3"
          maxlength="500"
          placeholder="说点什么吧…"
          :disabled="!!pending"
        />
        <div class="mt-2 flex justify-end">
          <BaseButton
            type="button"
            size="sm"
            :loading="pending === 'post'"
            :disabled="!!pending || !postContent.trim()"
            @click="submitPost"
          >
            发布留言
          </BaseButton>
        </div>
      </div>
      <div v-else class="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
        留言板已关闭，暂时不能发布新留言和回复。
      </div>

      <EmptyState v-if="!messages.length" bare title="暂无留言" description="还没有人来留言，等着第一条吧。" icon="i-carbon-chat" />

      <div v-else class="space-y-3">
        <article v-for="message in messages" :key="message.id" class="msgboard-card farm-card rounded-2xl bg-white p-4 shadow-md dark:bg-gray-800">
          <div class="flex items-start gap-3">
            <span class="msgboard-avatar">
              <img
                v-if="canShowAvatar(message.authorAvatar, avatarKey('m', message.id))"
                :src="message.authorAvatar"
                :alt="message.authorName"
                loading="lazy"
                @error="markAvatarFailed(avatarKey('m', message.id))"
              >
              <span v-else class="i-carbon-user" aria-hidden="true" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="truncate text-sm text-gray-800 font-semibold dark:text-gray-100">{{ message.authorName || `GID:${message.authorGid}` }}</span>
                <span v-if="message.authorLevel" class="msgboard-chip">Lv.{{ message.authorLevel }}</span>
                <span v-if="Number(message.pinnedTime) > 0" class="msgboard-chip msgboard-chip--pin">置顶</span>
                <span v-if="message.intimacyRelation?.level" class="msgboard-chip">亲密 Lv.{{ message.intimacyRelation.level }}</span>
                <span class="ml-auto text-xs text-gray-400">{{ formatTime(message.createTime) }}</span>
              </div>
              <p class="msgboard-content mt-2">
                {{ message.content }}
              </p>
              <div class="msgboard-actions mt-2">
                <button
                  type="button"
                  class="msgboard-action"
                  :class="{ 'is-liked': message.isLiked }"
                  :disabled="!!pending"
                  :aria-label="message.isLiked ? '取消点赞' : '点赞'"
                  @click="toggleLike(String(message.id), !!message.isLiked, 1)"
                >
                  {{ message.isLiked ? '♥' : '♡' }} {{ message.likeCount || 0 }}
                </button>
                <button
                  v-if="!closed"
                  type="button"
                  class="msgboard-action"
                  :disabled="!!pending"
                  @click="startReply(message)"
                >
                  回复
                </button>
                <button
                  v-if="isSelf"
                  type="button"
                  class="msgboard-action"
                  :disabled="!!pending"
                  @click="togglePin(message)"
                >
                  {{ Number(message.pinnedTime) > 0 ? '取消置顶' : '置顶' }}
                </button>
                <button
                  v-if="canDeleteMessage(message)"
                  type="button"
                  class="msgboard-action msgboard-action--danger"
                  :disabled="!!pending"
                  @click="askDelete(String(message.id), false, `${message.authorName || '该用户'} 的留言`)"
                >
                  删除
                </button>
              </div>

              <div v-if="message.replies?.length" class="msgboard-replies">
                <div v-for="reply in message.replies" :key="reply.id" class="msgboard-reply">
                  <span class="msgboard-avatar msgboard-avatar--sm">
                    <img
                      v-if="canShowAvatar(reply.authorAvatar, avatarKey('r', reply.id))"
                      :src="reply.authorAvatar"
                      :alt="reply.authorName"
                      loading="lazy"
                      @error="markAvatarFailed(avatarKey('r', reply.id))"
                    >
                    <span v-else class="i-carbon-user" aria-hidden="true" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="truncate text-xs text-gray-700 font-semibold dark:text-gray-200">{{ reply.authorName || `GID:${reply.authorGid}` }}</span>
                      <span v-if="reply.replyToName" class="text-xs text-gray-400">回复 @{{ reply.replyToName }}</span>
                      <span class="ml-auto text-xs text-gray-400">{{ formatTime(reply.createTime) }}</span>
                    </div>
                    <p class="msgboard-content mt-1 text-sm">
                      {{ reply.content }}
                    </p>
                    <div class="msgboard-actions mt-1">
                      <button
                        type="button"
                        class="msgboard-action"
                        :class="{ 'is-liked': reply.isLiked }"
                        :disabled="!!pending"
                        @click="toggleLike(String(reply.id), !!reply.isLiked, 3)"
                      >
                        {{ reply.isLiked ? '♥' : '♡' }} {{ reply.likeCount || 0 }}
                      </button>
                      <button
                        v-if="!closed"
                        type="button"
                        class="msgboard-action"
                        :disabled="!!pending"
                        @click="startReply(message, reply)"
                      >
                        回复
                      </button>
                      <button
                        v-if="canDeleteReply(reply)"
                        type="button"
                        class="msgboard-action msgboard-action--danger"
                        :disabled="!!pending"
                        @click="askDelete(String(reply.id), true, `${reply.authorName || '该用户'} 的回复`)"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="replyTarget?.messageId === String(message.id)" class="msgboard-reply-box">
                <div class="mb-1 flex items-center justify-between">
                  <span class="text-xs text-gray-500 dark:text-gray-400">
                    {{ replyTarget.replyToId ? `回复 @${replyTarget.replyToName}` : '回复这条留言' }}
                  </span>
                  <button type="button" class="msgboard-action" :disabled="!!pending" @click="cancelReply">
                    取消
                  </button>
                </div>
                <textarea
                  v-model="replyContent"
                  class="msgboard-textarea"
                  rows="2"
                  maxlength="500"
                  :placeholder="replyTarget.replyToId ? `回复 @${replyTarget.replyToName}…` : '写下你的回复…'"
                  :disabled="!!pending"
                />
                <div class="mt-2 flex justify-end">
                  <BaseButton
                    size="sm"
                    :loading="pending === 'reply'"
                    :disabled="!!pending || !replyContent.trim()"
                    @click="submitReply"
                  >
                    发送回复
                  </BaseButton>
                </div>
              </div>
            </div>
          </div>
        </article>

        <div v-if="data.hasMore" class="text-center">
          <BaseButton secondary :loading="loadingMore" :disabled="!!pending" @click="loadMore">
            加载更多
          </BaseButton>
        </div>
      </div>
    </template>

    <ConfirmModal
      :show="!!confirmDelete"
      :loading="pending === 'delete'"
      title="删除留言"
      :message="confirmDelete ? `确定删除 ${confirmDelete.label} 吗？此操作不可恢复。` : ''"
      confirm-text="删除"
      type="danger"
      @confirm="confirmDeleteAction"
      @cancel="!pending && (confirmDelete = null)"
    />
  </div>
</template>

<style scoped>
.msgboard-page {
  min-width: 0;
}

.msgboard-loading {
  display: grid;
  min-height: 180px;
  place-items: center;
  color: var(--ui-primary);
  font-size: 28px;
}

.msgboard-textarea {
  width: 100%;
  resize: vertical;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  background: var(--ui-surface);
  padding: 8px 10px;
  color: var(--n-text-color, inherit);
  font-size: 14px;
  line-height: 1.6;
  outline: none;
}

.msgboard-textarea:focus {
  border-color: var(--ui-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ui-primary) 16%, transparent);
}

.msgboard-textarea:disabled {
  opacity: 0.65;
}

.msgboard-avatar {
  display: inline-flex;
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-surface-2, #eef2f7);
  color: var(--ui-text-muted, #94a3b8);
  font-size: 18px;
}

.msgboard-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.msgboard-avatar--sm {
  width: 28px;
  height: 28px;
  font-size: 14px;
}

.msgboard-content {
  color: var(--n-text-color, #334155);
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.msgboard-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  background: var(--ui-surface-2, #f1f5f9);
  padding: 1px 8px;
  color: var(--ui-text-muted, #64748b);
  font-size: 11px;
  line-height: 1.6;
}

.msgboard-chip--pin {
  background: color-mix(in srgb, var(--ui-primary) 14%, transparent);
  color: var(--ui-primary);
}

.msgboard-chip--closed {
  background: #fef3c7;
  color: #b45309;
}

.msgboard-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
}

.msgboard-action {
  border: 0;
  background: transparent;
  padding: 2px 0;
  color: var(--ui-text-muted, #64748b);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.15s ease;
}

.msgboard-action:hover:not(:disabled) {
  color: var(--ui-primary);
}

.msgboard-action:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.msgboard-action.is-liked {
  color: #e11d48;
}

.msgboard-action--danger:hover:not(:disabled) {
  color: #dc2626;
}

.msgboard-replies {
  margin-top: 10px;
  border-left: 2px solid var(--ui-border);
  padding-left: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.msgboard-reply {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.msgboard-reply-box {
  margin-top: 10px;
  border-radius: 10px;
  background: var(--ui-surface-2, #f8fafc);
  padding: 10px;
}
</style>
