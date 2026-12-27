<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useDockerUpdateStore } from '@/stores/docker-update'

const dockerUpdateStore = useDockerUpdateStore()
const { status, loading, actionBusy, error } = storeToRefs(dockerUpdateStore)
const confirmOpen = ref(false)

const visible = computed(() => Boolean(status.value?.available || status.value?.runningInDocker))

const host = computed(() => status.value?.host)
const app = computed(() => status.value?.app)

const hostUpdating = computed(() => Boolean(host.value?.upgrading || host.value?.approvalRequested))

const headline = computed(() => {
  if (hostUpdating.value)
    return '游戏通信服务升级中'
  const pending = host.value?.pending
  if (pending && host.value?.showPrompt)
    return '游戏通信服务有更新'
  if (pending && host.value?.dismissedFingerprint === pending.toFingerprint)
    return '游戏通信服务有更新（已忽略）'
  return 'Docker 部署'
})

const confirmMessage = computed(() => {
  const pending = host.value?.pending
  const target = pending?.toRevision || pending?.toFingerprint || ''
  return `确认升级游戏通信服务吗？\n\n升级会重建 host 容器，当前所有游戏连接将断开，部分账号可能需要重新扫码或更新 Code。${target ? `\n目标版本：${target.slice(0, 12)}` : ''}`
})

function shortId(value: unknown): string {
  const text = String(value || '').trim()
  if (!text)
    return '-'
  return text.replace(/^sha256:/, '').slice(0, 12)
}

function formatTime(ms: number | undefined | null): string {
  if (!ms)
    return '未检查'
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function resultLabel(result?: string): string {
  switch (result) {
    case 'success': return '更新成功'
    case 'failed': return '更新失败'
    case 'rolled_back': return '已自动回滚'
    case 'rollback_failed': return '回滚失败'
    default: return ''
  }
}

async function onApprove() {
  const ok = await dockerUpdateStore.approveHost()
  if (ok)
    confirmOpen.value = false
}

async function onDismiss() {
  await dockerUpdateStore.dismissHost()
}

onMounted(() => {
  void dockerUpdateStore.loadStatus({ silent: true })
})
</script>

<template>
  <section v-if="visible" class="docker-updater-panel mt-4 rounded-lg border p-4">
    <div class="mb-3 flex items-center justify-between gap-3">
      <div>
        <h5 class="text-sm font-bold">
          {{ headline }}
        </h5>
        <p class="mt-0.5 text-xs opacity-65">
          app 容器自动更新，host 容器需要手动确认；数据目录挂载在宿主机本地文件夹。
        </p>
      </div>
      <BaseButton
        size="sm"
        variant="secondary"
        :loading="loading"
        @click="dockerUpdateStore.loadStatus()"
      >
        刷新状态
      </BaseButton>
    </div>

    <div v-if="!status?.available" class="text-xs opacity-70">
      更新器状态尚未生成，请确认 updater 容器已启动并挂载 ./updater 目录。
    </div>
    <template v-else>
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="rounded-md border p-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="text-xs font-semibold">后端 + 前端（app）</span>
            <span class="rounded px-1.5 py-0.5 text-[10px] font-medium" :class="app?.updating ? 'bg-blue-100 text-blue-700' : app?.updateAvailable ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'">
              {{ app?.updating ? '更新中' : app?.updateAvailable ? '有新版本' : '已是最新' }}
            </span>
          </div>
          <div class="space-y-1 text-xs opacity-80">
            <div>当前版本：<code>{{ shortId(app?.currentRevision || app?.currentImageId) }}</code></div>
            <div>最新版本：<code>{{ shortId(app?.latestRevision || app?.latestImageId) }}</code></div>
            <div v-if="app?.blockedReason" class="text-amber-600">
              {{ app.blockedReason }}
            </div>
            <div v-if="app?.lastError" class="text-red-500">
              {{ app.lastError }}
            </div>
            <div v-else-if="app?.lastResult" class="opacity-70">
              最近结果：{{ resultLabel(app.lastResult) }}
            </div>
          </div>
          <div v-if="!app?.updating" class="mt-3 flex justify-end">
            <BaseButton
              size="sm"
              variant="primary"
              :loading="actionBusy"
              @click="dockerUpdateStore.updateApp()"
            >
              立即更新
            </BaseButton>
          </div>
        </div>

        <div class="rounded-md border p-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="text-xs font-semibold">游戏连接服务（host）</span>
            <span class="rounded px-1.5 py-0.5 text-[10px] font-medium" :class="hostUpdating ? 'bg-blue-100 text-blue-700' : host?.updateAvailable ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'">
              {{ hostUpdating ? '升级中' : host?.updateAvailable ? '有新版本' : '已是最新' }}
            </span>
          </div>
          <div class="space-y-1 text-xs opacity-80">
            <div>当前指纹：<code>{{ shortId(host?.currentFingerprint || host?.currentImageId) }}</code></div>
            <div>最新指纹：<code>{{ shortId(host?.latestFingerprint || host?.latestImageId) }}</code></div>
            <div v-if="host?.pending" class="text-amber-600">
              检测到协议/tsdk 相关更新，升级会断开当前游戏连接。
            </div>
            <div v-if="host?.lastError" class="text-red-500">
              {{ host.lastError }}
            </div>
            <div v-else-if="host?.lastResult" class="opacity-70">
              最近结果：{{ resultLabel(host.lastResult) }}
            </div>
          </div>
          <div v-if="host?.pending" class="mt-3 flex justify-end gap-2">
            <BaseButton
              v-if="host?.canApprove"
              size="sm"
              variant="primary"
              :loading="actionBusy"
              @click="confirmOpen = true"
            >
              确认升级
            </BaseButton>
            <BaseButton
              v-if="host?.showPrompt"
              size="sm"
              variant="secondary"
              :disabled="actionBusy"
              @click="onDismiss"
            >
              暂不升级
            </BaseButton>
            <span v-if="host?.approvalRequested" class="text-xs text-blue-600">
              已提交升级请求，等待更新器执行
            </span>
          </div>
        </div>
      </div>

      <div class="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] opacity-60">
        <span>最近检查：{{ formatTime(status?.lastCheckAt) }}</span>
        <span>状态更新：{{ formatTime(status?.updatedAt) }}</span>
        <span v-if="error || status?.lastError" class="text-red-500">{{ error || status?.lastError }}</span>
      </div>
    </template>

    <ConfirmModal
      :show="confirmOpen"
      title="升级游戏通信服务"
      :message="confirmMessage"
      confirm-text="确认升级"
      :loading="actionBusy"
      @confirm="onApprove"
      @cancel="!actionBusy && (confirmOpen = false)"
    />
  </section>
</template>

<style scoped>
.docker-updater-panel {
  border-color: var(--ui-border, rgba(128, 128, 128, 0.25));
  background: var(--ui-surface, transparent);
}
</style>
