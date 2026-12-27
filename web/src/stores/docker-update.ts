import { useStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'

export interface DockerHostPendingUpdate {
  fromFingerprint: string
  toFingerprint: string
  toImageId: string
  toRevision: string
  detectedAt: number
}

export interface DockerUpdaterStatus {
  available: boolean
  runningInDocker: boolean
  stateDir: string
  updatedAt: number
  lastCheckAt: number
  lastError: string
  app: {
    service: string
    container: string
    image: string
    currentImageId: string
    currentRevision: string
    latestImageId: string
    latestRevision: string
    updateAvailable: boolean
    updating: boolean
    autoUpdate: boolean
    blockedReason: string
    lastResult: string
    lastError: string
    updatedAt: number
  }
  host: {
    service: string
    container: string
    image: string
    currentImageId: string
    currentFingerprint: string
    latestImageId: string
    latestFingerprint: string
    latestRevision: string
    updateAvailable: boolean
    upgrading: boolean
    pending: DockerHostPendingUpdate | null
    dismissedFingerprint: string
    approvalRequested: boolean
    showPrompt: boolean
    canApprove: boolean
    lastResult: string
    lastError: string
    updatedAt: number
  }
}

export const useDockerUpdateStore = defineStore('docker-update', () => {
  const tokenRef = useStorage('admin_token', '')
  const status = ref<DockerUpdaterStatus | null>(null)
  const loading = ref(false)
  const actionBusy = ref(false)
  const error = ref('')

  let pollTimer: ReturnType<typeof setInterval> | null = null
  let loadSequence = 0
  let inFlight: Promise<void> | null = null

  const available = computed(() => Boolean(status.value?.available || status.value?.runningInDocker))
  const showHostPrompt = computed(() => Boolean(status.value?.host.showPrompt))
  const hostBusy = computed(() => Boolean(status.value?.host.upgrading || status.value?.host.approvalRequested))
  const appBusy = computed(() => Boolean(status.value?.app.updating))

  async function loadStatus(options: { silent?: boolean } = {}) {
    if (!tokenRef.value) {
      status.value = null
      return
    }
    if (inFlight) {
      if (options.silent)
        return
      await inFlight
    }
    const sequence = ++loadSequence
    if (!options.silent)
      loading.value = true
    const current = (async () => {
      try {
        const { data } = await api.get('/api/system/update/docker/status', {
          timeout: 15000,
          skipErrorToast: true,
        } as any)
        if (sequence !== loadSequence)
          return
        if (data?.ok && data.data) {
          status.value = data.data as DockerUpdaterStatus
          error.value = ''
        }
        else if (!options.silent) {
          error.value = getApiErrorMessage(data, '获取 Docker 更新状态失败')
        }
      }
      catch (e: any) {
        if (sequence === loadSequence && !options.silent)
          error.value = getApiErrorMessage(e, '获取 Docker 更新状态失败')
      }
      finally {
        if (sequence === loadSequence && !options.silent)
          loading.value = false
      }
    })()
    inFlight = current
    try {
      await current
    }
    finally {
      if (inFlight === current)
        inFlight = null
    }
  }

  async function approveHost(): Promise<boolean> {
    actionBusy.value = true
    error.value = ''
    try {
      const { data } = await api.post('/api/system/update/docker/host/approve', {}, {
        timeout: 20000,
        skipErrorToast: true,
      } as any)
      if (!data?.ok) {
        error.value = getApiErrorMessage(data, '提交游戏通信服务升级请求失败')
        return false
      }
      if (data.data)
        status.value = data.data as DockerUpdaterStatus
      return true
    }
    catch (e: any) {
      error.value = getApiErrorMessage(e, '提交游戏通信服务升级请求失败')
      return false
    }
    finally {
      actionBusy.value = false
    }
  }

  async function dismissHost(): Promise<void> {
    actionBusy.value = true
    error.value = ''
    try {
      const { data } = await api.post('/api/system/update/docker/host/dismiss', {}, {
        timeout: 15000,
        skipErrorToast: true,
      } as any)
      if (data?.ok && data.data)
        status.value = data.data as DockerUpdaterStatus
    }
    catch (e: any) {
      error.value = getApiErrorMessage(e, '忽略更新提示失败')
    }
    finally {
      actionBusy.value = false
    }
  }

  async function updateApp(): Promise<boolean> {
    actionBusy.value = true
    error.value = ''
    try {
      const { data } = await api.post('/api/system/update/docker/app/update', {}, {
        timeout: 20000,
        skipErrorToast: true,
      } as any)
      if (!data?.ok) {
        error.value = getApiErrorMessage(data, '提交 app 更新请求失败')
        return false
      }
      if (data.data)
        status.value = data.data as DockerUpdaterStatus
      return true
    }
    catch (e: any) {
      error.value = getApiErrorMessage(e, '提交 app 更新请求失败')
      return false
    }
    finally {
      actionBusy.value = false
    }
  }

  function startPolling() {
    if (pollTimer)
      return
    void loadStatus({ silent: true })
    pollTimer = setInterval(() => {
      void loadStatus({ silent: true })
    }, 15000)
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  function reset() {
    stopPolling()
    loadSequence += 1
    status.value = null
    error.value = ''
  }

  return {
    status,
    loading,
    actionBusy,
    error,
    available,
    showHostPrompt,
    hostBusy,
    appBusy,
    loadStatus,
    approveHost,
    dismissHost,
    updateApp,
    startPolling,
    stopPolling,
    reset,
  }
})
