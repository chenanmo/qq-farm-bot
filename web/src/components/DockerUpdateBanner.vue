<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useDockerUpdateStore } from '@/stores/docker-update'


const dockerUpdateStore = useDockerUpdateStore()
const { status, actionBusy, error, showHostPrompt, hostBusy, appBusy } = storeToRefs(dockerUpdateStore)
const confirmOpen = ref(false)

const hostUpgrading = computed(() => Boolean(status.value?.host.upgrading))
const hostApprovalRequested = computed(() => Boolean(status.value?.host.approvalRequested))
const hostUpdating = computed(() => hostUpgrading.value || hostApprovalRequested.value)

const visible = computed(() => Boolean(showHostPrompt.value || hostUpdating.value || appBusy.value))

const headline = computed(() => {
  if (hostUpgrading.value)
    return '游戏通信服务正在升级'
  if (hostApprovalRequested.value)
    return '等待更新器执行游戏通信服务升级'
  if (showHostPrompt.value)
    return '游戏通信服务有更新'
  if (appBusy.value)
    return '后端/前端正在自动更新'
  return ''
})

const description = computed(() => {
  if (hostUpgrading.value)
    return '正在重建 host 容器，当前游戏连接会短暂断开。'
  if (hostApprovalRequested.value)
    return '已提交升级请求，更新器将在下一轮检查中重建 host 容器。'
  if (showHostPrompt.value)
    return '升级会重建 host 容器并断开当前游戏连接，部分账号可能需要重新扫码或更新 Code。'
  if (appBusy.value)
    return 'app 容器更新期间游戏连接由 host 容器保持，登录状态不会受影响。'
  return ''
})

const pendingTarget = computed(() => {
  const pending = status.value?.host.pending
  if (!pending)
    return ''
  return pending.toRevision ? pending.toRevision.slice(0, 12) : pending.toFingerprint.slice(0, 12)
})

const confirmMessage = computed(() => {
  const target = pendingTarget.value ? `\n目标版本：${pendingTarget.value}` : ''
  return `确认升级游戏通信服务吗？\n\n升级会重建 host 容器，当前所有游戏连接将断开，部分账号可能需要重新扫码或更新 Code。${target}`
})

async function onApprove() {
  const ok = await dockerUpdateStore.approveHost()
  if (ok)
    confirmOpen.value = false
}

async function onDismiss() {
  await dockerUpdateStore.dismissHost()
}

watch(() => status.value?.host.pending?.toFingerprint, (next, prev) => {
  if (next !== prev && !next)
    confirmOpen.value = false
})

function handleVisibilityChange() {
  if (document.visibilityState === 'visible')
    void dockerUpdateStore.loadStatus({ silent: true })
}

onMounted(() => {
  dockerUpdateStore.startPolling()
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  dockerUpdateStore.stopPolling()
})
</script>

<template>
  <div v-if="visible" class="docker-update-banner" role="status" aria-live="polite">
    <div class="docker-update-banner__inner">
      <span
        class="docker-update-banner__icon"
        :class="hostUpdating || appBusy ? 'i-svg-spinners-90-ring-with-bg' : 'i-carbon-warning-filled'"
        aria-hidden="true"
      />
      <div class="docker-update-banner__text min-w-0">
        <div class="docker-update-banner__title">
          {{ headline }}
        </div>
        <div class="docker-update-banner__desc">
          {{ description }}
        </div>
        <div v-if="error" class="docker-update-banner__error">
          {{ error }}
        </div>
      </div>
      <div v-if="showHostPrompt" class="docker-update-banner__actions">
        <BaseButton
          size="sm"
          variant="primary"
          :loading="actionBusy"
          @click="confirmOpen = true"
        >
          确认升级
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :disabled="actionBusy"
          @click="onDismiss"
        >
          暂不升级
        </BaseButton>
      </div>
    </div>
  </div>

  <ConfirmModal
    :show="confirmOpen"
    title="升级游戏通信服务"
    :message="confirmMessage"
    confirm-text="确认升级"
    :loading="actionBusy"
    @confirm="onApprove"
    @cancel="!actionBusy && (confirmOpen = false)"
  />
</template>

<style scoped>
.docker-update-banner {
  flex-shrink: 0;
  padding: 8px var(--page-pad, 16px) 0;
}

.docker-update-banner__inner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid color-mix(in srgb, var(--ui-warning) 42%, var(--ui-border));
  border-radius: 12px;
  background: color-mix(in srgb, var(--ui-warning) 10%, var(--ui-surface-strong));
  color: var(--ui-ink);
}

.docker-update-banner__icon {
  flex-shrink: 0;
  color: var(--ui-warning);
  font-size: 18px;
}

.docker-update-banner__text {
  flex: 1;
}

.docker-update-banner__title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.docker-update-banner__desc {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.45;
  opacity: 0.78;
}

.docker-update-banner__error {
  margin-top: 3px;
  color: var(--ui-danger, #ef4444);
  font-size: 12px;
}

.docker-update-banner__actions {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
}

@media (max-width: 640px) {
  .docker-update-banner__inner {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .docker-update-banner__actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
