<script setup lang="ts">
import { NCard } from 'naive-ui/es/card'
import { NModal } from 'naive-ui/es/modal'
import { NRadio, NRadioGroup } from 'naive-ui/es/radio'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseTextarea from '@/components/ui/BaseTextarea.vue'
import { runWxLoginStatusPoll } from '@/utils/wx-login-poll'

const props = defineProps<{
  show: boolean
  editData?: any
}>()

const emit = defineEmits(['close', 'saved'])

const loading = ref(false)
const errorMessage = ref('')
const activeLoginTab = ref<'code' | 'wx_qr' | 'qq_qr'>('code')
const loginSettingsLoaded = ref(false)
const loginSettings = ref({
  wechatQrLogin: true,
  qqQrLogin: false,
  napCatEndpoint: '',
  napCatSignature: '',
  enhancedEnabled: false,
  enhancedBaseUrl: '',
  enhancedRef: '',
})
let loginSettingsRequestVersion = 0
const wxTaskId = ref('')
const wxStatus = ref('')
const wxError = ref('')
const wxLoading = ref(false)
const wxQrUrl = ref('')

interface WxScanChannel {
  id: string
  label: string
  description: string
  can_refresh: boolean
  available: boolean
}

// 渠道列表与顺序全部由后端注册表下发；这里保留一份兜底，避免旧服务端接口缺失时无法扫码。
const wxChannels = ref<WxScanChannel[]>([])
const wxChannel = ref('gameassist')
const wxActiveChannelCanRefresh = ref(true)
const wxChannelOptions = computed(() => wxChannels.value.map(item => ({
  label: item.available ? item.label : `${item.label}(已失效)`,
  value: item.id,
  disabled: !item.available,
})))
const wxChannelDescription = computed(() => {
  const active = wxChannels.value.find(item => item.id === wxChannel.value)
  if (!active)
    return ''
  return active.available ? active.description : `${active.description} · 该渠道已停用`
})

async function loadWxChannels() {
  try {
    const { data } = await api.get('/api/wx-login/channels', { timeout: 15000, skipErrorToast: true } as any)
    const list = data?.data?.channels
    if (!data?.ok || !Array.isArray(list))
      return
    wxChannels.value = list as WxScanChannel[]
    const usable = (id: string) => list.some((item: any) => item.id === id && item.available)
    if (!usable(wxChannel.value))
      wxChannel.value = String(data.data.default_channel || list.find((item: any) => item.available)?.id || 'appstore')
  }
  catch {
    if (!wxChannels.value.length) {
      wxChannels.value = [
        { id: 'appstore', label: '应用宝', description: '微信扫码 · 需小游戏权限', can_refresh: true, available: true },
        { id: 'gameassist', label: '腾讯手游助手', description: '微信扫码登录', can_refresh: true, available: true },
        { id: 'ldplayer', label: '雷电模拟器', description: '微信扫码 · 一次性票据，掉线需重扫', can_refresh: false, available: true },
      ]
    }
  }
}

// 渠道一换，旧二维码就属于上一个渠道，必须重新取码。
function onWxChannelChange() {
  if (props.show && activeLoginTab.value === 'wx_qr')
    void startWxLogin()
}

// ===== yyb 登录（Enhanced 托管扫码） =====
// 配置了 Enhanced 才可选；登录成功后把 Enhanced 账号 id 绑定到本项目账号，后续可直接取码。
const enhancedConfigured = computed(() => loginSettingsLoaded.value
  && loginSettings.value.enhancedEnabled
  && !!loginSettings.value.enhancedBaseUrl.trim())
const wxSource = ref<'scan' | 'yyb'>('yyb')
const yybLoading = ref(false)
const yybSessionId = ref('')
// 空串表示尚未加载：loadYybProducts 会用服务端保存的 default_product 回填。
const yybProduct = ref('')
const YYB_PRODUCT_FALLBACK = [
  { id: 'pcmgr', label: '腾讯电脑管家', description: '默认渠道，独立换票，不经过应用宝回调' },
  { id: 'appstore', label: '应用宝', description: '官方应用宝客户端渠道' },
  { id: 'gameassist', label: '腾讯手游助手', description: '腾讯手游助手渠道' },
  { id: 'ldplayer', label: '雷电模拟器', description: '雷电渠道，一次性票据，掉线需重扫' },
  { id: 'qbbrowser', label: 'QQ 浏览器', description: 'QQ 浏览器独立扫码渠道' },
]
const yybProducts = ref([...YYB_PRODUCT_FALLBACK])
const yybProductOptions = computed(() => yybProducts.value.map(item => ({
  label: item.label,
  value: item.id,
})))
const yybProductDescription = computed(() => {
  const active = yybProducts.value.find(item => item.id === yybProduct.value)
  return active?.description || ''
})
let yybPollTimer: ReturnType<typeof setTimeout> | undefined
let yybFlowVersion = 0
let yybStatusRequestVersion = 0
const yybAccountStatuses = ref<Record<string, string>>({})
const yybStatusLoading = ref(false)
const yybStatusLoaded = ref(false)
const YYB_RESCAN_STATUSES = new Set(['expired', 'session_only'])
const yybBoundRef = computed(() => String(props.editData?.enhancedRef || '').trim())
const yybBoundStatus = computed(() => yybBoundRef.value ? (yybAccountStatuses.value[yybBoundRef.value] || '') : '')
const yybBoundNeedsRescan = computed(() => !!yybBoundRef.value && YYB_RESCAN_STATUSES.has(yybBoundStatus.value.toLowerCase()))
const yybBoundStatusText = computed(() => {
  if (yybStatusLoading.value)
    return '正在检查 YYB 账号状态...'
  const status = yybBoundStatus.value
  if (!status)
    return 'YYB 状态未知'
  if (status === 'alive')
    return 'YYB 状态：存活'
  if (status === 'expired')
    return 'YYB 状态：已失效'
  if (status === 'session_only')
    return 'YYB 状态：需补授权'
  return `YYB 状态：${status}`
})

async function loadYybAccountStatuses() {
  const version = ++yybStatusRequestVersion
  yybStatusLoading.value = true
  try {
    const { data } = await api.get('/api/wx-login/enhanced/accounts', { timeout: 20000, skipErrorToast: true } as any)
    if (version !== yybStatusRequestVersion)
      return
    const items = data?.ok && Array.isArray(data.data?.items) ? data.data.items : []
    const next: Record<string, string> = {}
    for (const item of items) {
      if (item?.id !== undefined && item?.id !== null)
        next[String(item.id)] = String(item.status || '')
    }
    yybAccountStatuses.value = next
  }
  catch {
    if (version === yybStatusRequestVersion)
      yybAccountStatuses.value = {}
  }
  finally {
    if (version === yybStatusRequestVersion) {
      yybStatusLoaded.value = true
      yybStatusLoading.value = false
    }
  }
}

async function loadYybProducts() {
  try {
    const { data } = await api.get('/api/wx-login/enhanced/products', { timeout: 15000, skipErrorToast: true } as any)
    const list = data?.data?.products
    if (data?.ok && Array.isArray(list) && list.length) {
      yybProducts.value = list.map((item: any) => ({
        id: String(item.id || ''),
        label: String(item.label || item.id || ''),
        description: String(item.description || ''),
      })).filter((item: any) => item.id)
      const fallback = String(data?.data?.default_product || 'pcmgr').trim().toLowerCase()
      if (!yybProducts.value.some(item => item.id === yybProduct.value))
        yybProduct.value = yybProducts.value.some(item => item.id === fallback) ? fallback : yybProducts.value[0]!.id
      return
    }
  }
  catch {
    // 旧服务端没有渠道列表接口时使用前端内置列表。
  }
  if (!yybProducts.value.some(item => item.id === yybProduct.value))
    yybProduct.value = 'pcmgr'
}

/** 切换的渠道持久化到服务端登录设置；失败只提示，不阻断重新取码。 */
async function persistYybProduct(product: string) {
  try {
    const { data } = await api.post('/api/wx-login/enhanced/product', { product }, { skipErrorToast: true } as any)
    if (!data?.ok)
      throw new Error(getApiErrorMessage(data, 'yyb 扫码渠道保存失败'))
  }
  catch (e: any) {
    wxError.value = `yyb 扫码渠道保存失败：${getApiErrorMessage(e, '请求失败')}`
  }
}

function onYybProductChange() {
  if (props.show && activeLoginTab.value === 'wx_qr' && wxSource.value === 'yyb' && enhancedConfigured.value
    && (yybSessionId.value || wxQrUrl.value || yybLoading.value))
    void startYybLogin()
  void persistYybProduct(yybProduct.value)
}

function stopYybFlow() {
  yybFlowVersion += 1
  if (yybPollTimer) {
    clearTimeout(yybPollTimer)
    yybPollTimer = undefined
  }
  const sessionId = yybSessionId.value
  yybSessionId.value = ''
  if (sessionId)
    void api.post(`/api/wx-login/enhanced/qr/${sessionId}/cancel`, {}, { skipErrorToast: true } as any).catch(() => undefined)
}

function onWxSourceChange(value: 'scan' | 'yyb') {
  if (value === 'yyb') {
    stopWxPolling()
    void maybeAutoStartYybLogin()
  }
  else {
    stopYybFlow()
    void startWxLogin()
  }
}

/**
 * 已绑定 YYB 且 Enhanced 未明确报告失效（过期/需补授权）时，不自动创建二维码，
 * 只展示已绑定状态；用户手动点击「刷新二维码」才重新扫码。
 */
async function maybeAutoStartYybLogin() {
  if (!enhancedConfigured.value || !props.show || activeLoginTab.value !== 'wx_qr' || wxSource.value !== 'yyb')
    return
  if (yybLoading.value || yybSessionId.value || wxQrUrl.value)
    return
  if (yybBoundRef.value && !yybBoundNeedsRescan.value) {
    if (!yybStatusLoaded.value) {
      wxStatus.value = '正在检查已绑定 YYB 账号状态...'
      await loadYybAccountStatuses()
    }
    if (!props.show || activeLoginTab.value !== 'wx_qr' || wxSource.value !== 'yyb' || !enhancedConfigured.value)
      return
    if (yybLoading.value || yybSessionId.value || wxQrUrl.value)
      return
    if (yybBoundRef.value && !yybBoundNeedsRescan.value) {
      wxError.value = ''
      wxQrUrl.value = ''
      const statusLabel = yybBoundStatusText.value.replace('YYB 状态：', '')
      wxStatus.value = `已绑定 YYB 账号（${statusLabel}），可直接用已绑定账号取码；需要重新扫码请点「刷新二维码」`
      return
    }
  }
  await startYybLogin()
}

function scheduleYybPoll(sessionId: string, version: number) {
  yybPollTimer = setTimeout(() => void pollYyb(sessionId, version), 1200)
}

async function startYybLogin() {
  if (!enhancedConfigured.value) {
    wxError.value = 'yyb 登录未配置，请先在设置中启用并填写 Enhanced 地址'
    return
  }
  stopYybFlow()
  const version = yybFlowVersion
  wxError.value = ''
  wxStatus.value = '正在从 Enhanced 获取二维码...'
  wxQrUrl.value = ''
  yybLoading.value = true
  try {
    const { data } = await api.post('/api/wx-login/enhanced/qr', { product: yybProduct.value }, { timeout: 55000, skipErrorToast: true } as any)
    if (version !== yybFlowVersion)
      return
    if (!data)
      throw new Error('接口无响应（可能被反向代理超时中断），请检查网关超时设置')
    const session = data?.data
    // 后端返回驼峰（sessionId/imageBase64），兼容旧接口的蛇形字段。
    const sessionId = String(session?.sessionId || session?.session_id || '')
    const image = String(session?.imageBase64 || session?.image_base64 || '')
    if (!data?.ok || !sessionId || !image)
      throw new Error(getApiErrorMessage(data, 'Enhanced 未返回二维码'))
    yybSessionId.value = sessionId
    wxQrUrl.value = image
    wxStatus.value = '等待微信扫码'
    scheduleYybPoll(yybSessionId.value, version)
  }
  catch (e: any) {
    if (version === yybFlowVersion) {
      wxStatus.value = ''
      wxError.value = getApiErrorMessage(e, '获取 YYB 二维码失败')
    }
  }
  finally {
    if (version === yybFlowVersion)
      yybLoading.value = false
  }
}

async function pollYyb(sessionId: string, version: number) {
  if (version !== yybFlowVersion || !props.show)
    return
  try {
    const { data } = await api.get(`/api/wx-login/enhanced/qr/${sessionId}/status`, { timeout: 50000, skipErrorToast: true } as any)
    if (version !== yybFlowVersion)
      return
    const status = String(data?.data?.status || '')
    if (status === 'pending') {
      wxStatus.value = '等待微信扫码'
    }
    else if (status === 'scanned') {
      wxStatus.value = '已扫码，请在手机上确认'
    }
    else if (status === 'authorized' || status === 'confirmed') {
      await confirmYybLogin(sessionId, version)
      return
    }
    else if (status === 'cancelled' || status === 'expired' || status === 'unknown') {
      wxError.value = '二维码已失效，请重新获取'
      return
    }
    else if (data?.ok === false) {
      wxError.value = getApiErrorMessage(data, '扫码状态检查失败')
      return
    }
    scheduleYybPoll(sessionId, version)
  }
  catch (e: any) {
    if (version === yybFlowVersion) {
      wxStatus.value = ''
      wxError.value = getApiErrorMessage(e, '扫码状态检查失败')
    }
  }
}

async function confirmYybLogin(sessionId: string, version: number) {
  wxStatus.value = '正在确认 YYB 登录...'
  try {
    const { data } = await api.post(`/api/wx-login/enhanced/qr/${sessionId}/confirm`, {}, { timeout: 70000, skipErrorToast: true } as any)
    if (version !== yybFlowVersion)
      return
    if (!data?.ok)
      throw new Error(getApiErrorMessage(data, 'Enhanced 确认登录失败'))
    const account = data.data?.account || {}
    const ref = String(account.id || '')
    if (!ref)
      throw new Error('Enhanced 未返回账号信息')
    const codeRes = await api.post('/api/wx-login/enhanced/code', { ref }, { timeout: 25000, skipErrorToast: true } as any)
    if (version !== yybFlowVersion)
      return
    const code = String(codeRes.data?.data?.code || '')
    if (!codeRes.data?.ok || !code)
      throw new Error(getApiErrorMessage(codeRes.data, 'Enhanced 未返回 code'))
    const name = form.name.trim() || props.editData?.name || String(account.nickname || '') || ref
    form.name = name
    wxStatus.value = '已获取 code，正在添加账号...'
    await addAccount({
      name,
      code,
      platform: 'wx',
      loginType: 'manual',
      enhancedRef: ref,
      enhancedOpenid: String(account.openid || ''),
    }, !!props.editData)
  }
  catch (e: any) {
    wxStatus.value = ''
    wxError.value = getApiErrorMessage(e, 'YYB 登录失败')
  }
}

/** 编辑已绑定账号时，直接用绑定的 Enhanced 账号取码，不再扫码。 */
async function useBoundYybAccount() {
  const ref = String(props.editData?.enhancedRef || '')
  if (!ref) {
    wxError.value = '当前账号没有绑定 YYB 账号'
    return
  }
  wxError.value = ''
  wxStatus.value = '正在使用已绑定 YYB 账号取码...'
  yybLoading.value = true
  try {
    const { data } = await api.post('/api/wx-login/enhanced/code', { ref }, { timeout: 25000, skipErrorToast: true } as any)
    const code = String(data?.data?.code || '')
    if (!data?.ok || !code)
      throw new Error(getApiErrorMessage(data, 'Enhanced 未返回 code'))
    const name = form.name.trim() || props.editData?.name || ''
    if (!name)
      throw new Error('请填写账号备注')
    wxStatus.value = '已获取 code，正在重新登录...'
    await addAccount({
      name,
      code,
      platform: 'wx',
      loginType: 'manual',
      enhancedRef: ref,
      enhancedOpenid: String(props.editData?.enhancedOpenid || ''),
    }, true)
  }
  catch (e: any) {
    wxStatus.value = ''
    wxError.value = getApiErrorMessage(e, 'YYB 取码失败')
  }
  finally {
    yybLoading.value = false
  }
}

let wxPollTimer: ReturnType<typeof setTimeout> | undefined
let wxQrObjectUrl = ''
let wxFlowVersion = 0
let wxPollController: AbortController | undefined
let wxPollInFlight: Promise<void> | undefined
let wxPollKey = ''
let wxPendingCode = ''
const qqTaskId = ref('')
const qqStatus = ref('')
const qqError = ref('')
const qqLoading = ref(false)
const qqQrUrl = ref('')
let qqPollTimer: ReturnType<typeof setTimeout> | undefined
let qqFlowVersion = 0
let qqPollController: AbortController | undefined
let qqPollInFlight: Promise<void> | undefined
let qqPollKey = ''
let qqPendingCode = ''
let qrNameSubmitTimer: ReturnType<typeof setTimeout> | undefined

const wechatQrLoginEnabled = computed(() => loginSettingsLoaded.value && loginSettings.value.wechatQrLogin)
const qqQrLoginEnabled = computed(() => loginSettingsLoaded.value && loginSettings.value.qqQrLogin)

// 表单数据
const form = reactive({
  name: '',
  code: '',
  platform: 'qq' as 'qq' | 'wx',
})

// 添加账号
async function addAccount(data: any, isRelogin = false) {
  const name = String(data?.name || '').trim()
  if (!isRelogin && !name) {
    errorMessage.value = '请输入账号备注'
    return false
  }

  loading.value = true
  errorMessage.value = ''
  try {
    const res = await api.post('/api/accounts', { ...data, name })
    if (res.data.ok) {
      emit('saved')
      close()
      return true
    }
    else {
      errorMessage.value = `保存失败: ${getApiErrorMessage(res.data, '请求失败')}`
    }
  }
  catch (e: any) {
    errorMessage.value = `保存失败: ${getApiErrorMessage(e, '请求失败')}`
  }
  finally {
    loading.value = false
  }

  return false
}

function clearQrNameSubmitTimer() {
  if (qrNameSubmitTimer) {
    clearTimeout(qrNameSubmitTimer)
    qrNameSubmitTimer = undefined
  }
}

async function addQrAccount(platform: 'wx' | 'qq', code: string, nickname: string) {
  const name = form.name.trim() || nickname
  if (platform === 'wx')
    wxPendingCode = code
  else
    qqPendingCode = code

  if (!name) {
    if (platform === 'wx') {
      wxStatus.value = '登录授权已完成，等待填写账号备注'
      wxError.value = '未获取到微信昵称，请填写账号备注'
    }
    else {
      qqStatus.value = '登录授权已完成，等待填写账号备注'
      qqError.value = '未获取到 QQ 昵称，请填写账号备注'
    }
    return
  }

  form.name = name
  await submitPendingQrAccount(platform)
}

async function submitPendingQrAccount(platform: 'wx' | 'qq') {
  const name = form.name.trim() || props.editData?.name || ''
  const code = platform === 'wx' ? wxPendingCode : qqPendingCode
  if (!name || !code || !props.show || activeLoginTab.value !== `${platform}_qr`)
    return

  if (platform === 'wx') {
    wxPendingCode = ''
    wxError.value = ''
    wxStatus.value = props.editData ? '正在重新登录...' : '正在添加账号...'
  }
  else {
    qqPendingCode = ''
    qqError.value = ''
    qqStatus.value = props.editData ? '正在重新登录...' : '正在添加账号...'
  }

  // 非 yyb 扫码登录成功后，清掉该账号可能残留的 YYB 绑定，避免下次仍用旧 Enhanced 账号取码。
  const payload: any = { name, code, platform, loginType: 'manual', enhancedRef: '', enhancedOpenid: '' }
  const saved = await addAccount(payload, !!props.editData)
  if (!saved && props.show && activeLoginTab.value === `${platform}_qr`) {
    if (platform === 'wx')
      wxPendingCode = code
    else
      qqPendingCode = code
  }
}

async function loadLoginSettings() {
  const requestVersion = ++loginSettingsRequestVersion
  loginSettingsLoaded.value = false
  try {
    const response = await api.get('/api/settings/login-config', { skipErrorToast: true } as any)
    if (requestVersion !== loginSettingsRequestVersion)
      return
    const data = response.data?.data
    loginSettings.value = {
      wechatQrLogin: typeof data?.wechatQrLogin === 'boolean' ? data.wechatQrLogin : true,
      qqQrLogin: typeof data?.qqQrLogin === 'boolean' ? data.qqQrLogin : false,
      napCatEndpoint: typeof data?.napCatEndpoint === 'string' ? data.napCatEndpoint : '',
      napCatSignature: typeof data?.napCatSignature === 'string' ? data.napCatSignature : '',
      enhancedEnabled: typeof data?.enhancedEnabled === 'boolean' ? data.enhancedEnabled : false,
      enhancedBaseUrl: typeof data?.enhancedBaseUrl === 'string' ? data.enhancedBaseUrl : '',
      enhancedRef: typeof data?.enhancedRef === 'string' ? data.enhancedRef : '',
    }
  }
  catch {
    if (requestVersion !== loginSettingsRequestVersion)
      return
    // Keep the existing login entries available when an older server has no endpoint yet.
    loginSettings.value = {
      wechatQrLogin: true,
      qqQrLogin: false,
      napCatEndpoint: '',
      napCatSignature: '',
      enhancedEnabled: false,
      enhancedBaseUrl: '',
      enhancedRef: '',
    }
  }
  finally {
    if (requestVersion === loginSettingsRequestVersion) {
      loginSettingsLoaded.value = true
      if (!enhancedConfigured.value && wxSource.value === 'yyb')
        wxSource.value = 'scan'
      if (activeLoginTab.value === 'wx_qr' && !loginSettings.value.wechatQrLogin)
        activeLoginTab.value = 'code'
      if (activeLoginTab.value === 'qq_qr' && !loginSettings.value.qqQrLogin)
        activeLoginTab.value = 'code'
      if (activeLoginTab.value === 'qq_qr' && loginSettings.value.qqQrLogin && !qqTaskId.value)
        void startQqLogin()
      if (props.show && activeLoginTab.value === 'wx_qr' && loginSettings.value.wechatQrLogin) {
        if (enhancedConfigured.value && wxSource.value === 'yyb') {
          if (!yybSessionId.value && !yybLoading.value) {
            if (wxTaskId.value || wxLoading.value)
              resetWxLogin()
            void maybeAutoStartYybLogin()
          }
        }
        else if (wxSource.value === 'scan' && !wxTaskId.value && !wxLoading.value && !yybSessionId.value) {
          void startWxLogin()
        }
      }
    }
  }
}

// 手动提交
async function submitManual() {
  errorMessage.value = ''
  if (!props.editData && !form.name.trim()) {
    errorMessage.value = '请输入账号备注'
    return
  }
  if (!form.code) {
    errorMessage.value = '请输入Code'
    return
  }
  form.name = form.name.trim()

  let code = form.code.trim()
  const match = code.match(/[?&]code=([^&]+)/i)
  if (match && match[1]) {
    code = decodeURIComponent(match[1])
    form.code = code
  }

  const payload: any = {
    name: form.name,
    code,
    platform: props.editData ? (props.editData.platform || 'qq') : form.platform,
    loginType: 'manual',
    enhancedRef: '',
    enhancedOpenid: '',
  }

  await addAccount(payload, !!props.editData)
}

function stopWxPolling() {
  if (wxPollTimer) {
    clearTimeout(wxPollTimer)
    wxPollTimer = undefined
  }
  wxPollController?.abort()
  wxPollController = undefined
}

function resetWxLogin() {
  const oldTaskId = wxTaskId.value
  wxFlowVersion += 1
  stopWxPolling()
  stopYybFlow()
  if (oldTaskId) {
    void api.delete(`/api/wx-login/tasks/${oldTaskId}`, { skipErrorToast: true } as any).catch(() => undefined)
  }
  if (wxQrObjectUrl) {
    URL.revokeObjectURL(wxQrObjectUrl)
    wxQrObjectUrl = ''
  }
  wxTaskId.value = ''
  wxStatus.value = ''
  wxError.value = ''
  wxQrUrl.value = ''
  wxLoading.value = false
  wxPendingCode = ''
  clearQrNameSubmitTimer()
}

function isWxFlowActive(taskId: string, flowVersion: number) {
  return flowVersion === wxFlowVersion && taskId === wxTaskId.value
}

async function getWxCodeAndAdd(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return
  const codeResult = await api.post(`/api/wx-login/tasks/${taskId}/code`)
  if (!isWxFlowActive(taskId, flowVersion))
    return
  const code = String(codeResult.data?.data?.code || '').trim()
  const nickname = String(codeResult.data?.data?.nickname || '').trim()
  if (!code)
    throw new Error('未获取到登录 Code')

  await addQrAccount('wx', code, nickname)
}

async function confirmWxLogin(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return
  wxStatus.value = '正在建立登录会话...'
  await api.post(`/api/wx-login/tasks/${taskId}/confirm`)
  if (!isWxFlowActive(taskId, flowVersion))
    return
  await getWxCodeAndAdd(taskId, flowVersion)
}

async function pollWxLoginRequest(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return

  const controller = new AbortController()
  wxPollController = controller
  try {
    const response = await runWxLoginStatusPoll(() => api.get(`/api/wx-login/tasks/${taskId}/status`, {
      timeout: 40000,
      signal: controller.signal,
      skipErrorToast: true,
    } as any))
    if (!isWxFlowActive(taskId, flowVersion))
      return
    const status = response.data?.data?.status
    if (status === 'waiting') {
      wxStatus.value = '等待微信扫码'
    }
    else if (status === 'scanned') {
      wxStatus.value = '已扫码，请在手机上确认'
    }
    else if (status === 'authorized') {
      stopWxPolling()
      await confirmWxLogin(taskId, flowVersion)
      return
    }
    else if (['cancelled', 'expired', 'failed'].includes(status)) {
      wxError.value = '二维码已失效，请重新获取'
      return
    }
    wxPollTimer = setTimeout(() => void pollWxLogin(taskId, flowVersion), 1200)
  }
  catch (error: any) {
    if (!isWxFlowActive(taskId, flowVersion) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED')
      return
    wxError.value = getApiErrorMessage(error, '登录状态检查失败')
  }
  finally {
    if (wxPollController === controller)
      wxPollController = undefined
  }
}

async function pollWxLogin(taskId: string, flowVersion: number) {
  if (!isWxFlowActive(taskId, flowVersion))
    return

  const previous = wxPollInFlight
  const previousKey = wxPollKey
  if (previous) {
    await previous.catch(() => undefined)
    if (!isWxFlowActive(taskId, flowVersion))
      return
    if (previousKey === `${taskId}:${flowVersion}`)
      return
  }

  const current = pollWxLoginRequest(taskId, flowVersion)
  wxPollInFlight = current
  wxPollKey = `${taskId}:${flowVersion}`
  try {
    await current
  }
  finally {
    if (wxPollInFlight === current) {
      wxPollInFlight = undefined
      wxPollKey = ''
    }
  }
}

async function startWxLogin() {
  if (!wechatQrLoginEnabled.value) {
    activeLoginTab.value = 'code'
    return
  }
  resetWxLogin()
  const flowVersion = wxFlowVersion
  wxLoading.value = true
  try {
    const response = await api.post('/api/wx-login/tasks', { app_id: 'wx5306c5978fdb76e4', channel: wxChannel.value })
    const task = response.data?.data
    const taskId = String(task?.task_id || '')
    if (!taskId)
      throw new Error('未创建登录任务')
    wxActiveChannelCanRefresh.value = task?.can_refresh !== false
    if (flowVersion !== wxFlowVersion) {
      void api.delete(`/api/wx-login/tasks/${taskId}`, { skipErrorToast: true } as any).catch(() => undefined)
      return
    }
    wxTaskId.value = taskId
    const qrResponse = await api.get(task.qr_url, { responseType: 'blob' })
    if (!isWxFlowActive(taskId, flowVersion))
      return
    wxQrObjectUrl = URL.createObjectURL(qrResponse.data)
    wxQrUrl.value = wxQrObjectUrl
    wxStatus.value = '等待微信扫码'
    void pollWxLogin(taskId, flowVersion)
  }
  catch (error: any) {
    if (flowVersion !== wxFlowVersion)
      return
    wxError.value = getApiErrorMessage(error, '二维码获取失败')
  }
  finally {
    if (flowVersion === wxFlowVersion)
      wxLoading.value = false
  }
}

function stopQqPolling() {
  if (qqPollTimer) {
    clearTimeout(qqPollTimer)
    qqPollTimer = undefined
  }
  qqPollController?.abort()
  qqPollController = undefined
}

function resetQqLogin() {
  const taskId = qqTaskId.value
  qqFlowVersion += 1
  stopQqPolling()
  if (taskId)
    void cancelQqLoginTask(taskId)
  qqTaskId.value = ''
  qqStatus.value = ''
  qqError.value = ''
  qqQrUrl.value = ''
  qqLoading.value = false
  qqPendingCode = ''
  clearQrNameSubmitTimer()
}

function isQqFlowActive(taskId: string, flowVersion: number) {
  return flowVersion === qqFlowVersion && taskId === qqTaskId.value
}

function ensureQqApiOk(response: any, fallback: string) {
  const payload = response?.data
  if (payload?.ok === false)
    throw new Error(getApiErrorMessage(payload, fallback))
  return payload
}

async function getQqCodeAndAdd(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return
  qqLoading.value = true
  qqStatus.value = '正在获取小程序授权 Code...'
  try {
    const response = await api.post(`/api/qq-login/tasks/${taskId}/code`, undefined, { timeout: 120000 } as any)
    if (!isQqFlowActive(taskId, flowVersion))
      return
    const payload = ensureQqApiOk(response, '获取小程序授权 Code 失败')
    const code = String(payload?.data?.code || '').trim()
    const nickname = String(payload?.data?.nickname || '').trim()
    if (!code)
      throw new Error('未获取到登录 Code')
    await addQrAccount('qq', code, nickname)
  }
  catch (error: any) {
    if (isQqFlowActive(taskId, flowVersion))
      qqError.value = getApiErrorMessage(error, '获取小程序授权 Code 失败')
  }
  finally {
    if (isQqFlowActive(taskId, flowVersion))
      qqLoading.value = false
  }
}

async function cancelQqLoginTask(taskId: string) {
  if (!taskId)
    return
  try {
    const response = await api.post(`/api/qq-login/tasks/${taskId}/cancel`, undefined, {
      timeout: 120000,
      skipErrorToast: true,
    } as any)
    ensureQqApiOk(response, 'QQ 登录任务取消失败')
  }
  catch {}
}

async function pollQqLoginRequest(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return

  const controller = new AbortController()
  qqPollController = controller
  try {
    const response = await api.post(`/api/qq-login/tasks/${taskId}/status`, undefined, {
      timeout: 120000,
      signal: controller.signal,
      skipErrorToast: true,
    } as any)
    if (!isQqFlowActive(taskId, flowVersion))
      return

    const payload = ensureQqApiOk(response, 'QQ 登录状态检查失败')
    const task = payload?.data
    if (!task)
      throw new Error('QQ 登录状态返回无效')
    const status = String(task?.status || '').trim()
    const qrImage = String(task?.qr_image || '').trim()
    if (qrImage)
      qqQrUrl.value = qrImage

    if (status === 'waiting_scan') {
      qqStatus.value = '等待 QQ 扫码'
    }
    else if (status === 'scanned') {
      qqStatus.value = '已扫码，请在手机上确认'
    }
    else if (status === 'confirmed') {
      stopQqPolling()
      await getQqCodeAndAdd(taskId, flowVersion)
      return
    }
    else if (['cancelled', 'expired', 'failed'].includes(status)) {
      qqError.value = '二维码已失效，请重新获取'
      return
    }
    if (!status) {
      qqError.value = 'QQ 登录状态异常，请重新获取二维码'
      return
    }
    qqPollTimer = setTimeout(() => void pollQqLogin(taskId, flowVersion), 1200)
  }
  catch (error: any) {
    if (!isQqFlowActive(taskId, flowVersion) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED')
      return
    qqError.value = getApiErrorMessage(error, 'QQ 登录状态检查失败')
  }
  finally {
    if (qqPollController === controller)
      qqPollController = undefined
  }
}

async function pollQqLogin(taskId: string, flowVersion: number) {
  if (!isQqFlowActive(taskId, flowVersion))
    return

  const previous = qqPollInFlight
  const previousKey = qqPollKey
  if (previous) {
    await previous.catch(() => undefined)
    if (!isQqFlowActive(taskId, flowVersion))
      return
    if (previousKey === `${taskId}:${flowVersion}`)
      return
  }

  const current = pollQqLoginRequest(taskId, flowVersion)
  qqPollInFlight = current
  qqPollKey = `${taskId}:${flowVersion}`
  try {
    await current
  }
  finally {
    if (qqPollInFlight === current) {
      qqPollInFlight = undefined
      qqPollKey = ''
    }
  }
}

async function startQqLogin() {
  if (!qqQrLoginEnabled.value) {
    activeLoginTab.value = 'code'
    return
  }
  resetQqLogin()
  const flowVersion = qqFlowVersion
  qqLoading.value = true
  try {
    const response = await api.post('/api/qq-login/tasks')
    const payload = ensureQqApiOk(response, 'QQ 登录二维码获取失败')
    const task = payload?.data
    const taskId = String(task?.task_id || '')
    const qrImage = String(task?.qr_image || '')
    if (!taskId || !qrImage)
      throw new Error('未创建 QQ 登录任务')
    if (flowVersion !== qqFlowVersion)
      return
    qqTaskId.value = taskId
    qqQrUrl.value = qrImage
    qqStatus.value = '等待 QQ 扫码'
    void pollQqLogin(taskId, flowVersion)
  }
  catch (error: any) {
    if (flowVersion === qqFlowVersion)
      qqError.value = getApiErrorMessage(error, 'QQ 登录二维码获取失败')
  }
  finally {
    if (flowVersion === qqFlowVersion)
      qqLoading.value = false
  }
}

function close() {
  resetWxLogin()
  resetQqLogin()
  emit('close')
}

watch(() => props.show, (newVal) => {
  if (newVal) {
    errorMessage.value = ''
    activeLoginTab.value = 'code'
    resetWxLogin()
    yybStatusRequestVersion += 1
    yybAccountStatuses.value = {}
    yybStatusLoading.value = false
    yybStatusLoaded.value = false
    wxSource.value = 'yyb'
    yybProduct.value = ''
    void loadWxChannels()
    void loadYybProducts()
    void loadLoginSettings()
    if (props.editData) {
      form.name = props.editData.name || ''
      form.code = props.editData.code || ''
      form.platform = props.editData.platform || 'qq'
    }
    else {
      form.name = ''
      form.code = ''
      form.platform = 'qq'
    }
  }
})

watch(activeLoginTab, (tab) => {
  if (tab === 'wx_qr' && wechatQrLoginEnabled.value && !wxTaskId.value) {
    if (wxSource.value === 'yyb' && enhancedConfigured.value)
      void maybeAutoStartYybLogin()
    else
      void startWxLogin()
  }
  else if (tab === 'wx_qr' && !wechatQrLoginEnabled.value)
    activeLoginTab.value = 'code'
  else if (tab === 'qq_qr' && qqQrLoginEnabled.value && !qqTaskId.value)
    void startQqLogin()
  else if (tab === 'qq_qr' && !qqQrLoginEnabled.value)
    activeLoginTab.value = 'code'
  if (tab !== 'wx_qr')
    resetWxLogin()
  if (tab !== 'qq_qr')
    resetQqLogin()
})

watch(() => form.name, (name) => {
  clearQrNameSubmitTimer()
  if (!name.trim())
    return
  const platform = activeLoginTab.value === 'wx_qr'
    ? 'wx'
    : activeLoginTab.value === 'qq_qr' ? 'qq' : undefined
  if (!platform || !(platform === 'wx' ? wxPendingCode : qqPendingCode))
    return
  qrNameSubmitTimer = setTimeout(() => void submitPendingQrAccount(platform), 800)
})

onBeforeUnmount(() => {
  resetWxLogin()
  resetQqLogin()
})
</script>

<template>
  <NModal
    :show="show"
    :mask-closable="!loading && !wxLoading && !yybLoading && !qqLoading"
    :close-on-esc="!loading && !wxLoading && !qqLoading"
    @update:show="value => !value && close()"
  >
    <NCard
      class="account-modal-card"
      :title="editData ? '编辑账号' : '添加账号'"
      :bordered="false"
      :closable="!loading && !wxLoading && !yybLoading && !qqLoading"
      @close="close"
    >
      <div class="account-modal-content dialog-scroll overflow-y-auto">
        <!-- 错误信息 -->
        <div v-if="errorMessage" class="mb-4 rounded-xl p-3 text-sm" style="background: rgba(239, 68, 68, 0.1); color: #ef4444">
          {{ errorMessage }}
        </div>

        <NTabs v-if="loginSettingsLoaded" v-model:value="activeLoginTab" class="mb-4" type="line">
          <NTab name="code">
            输入 Code 登录
          </NTab>
          <NTab v-if="wechatQrLoginEnabled" name="wx_qr">
            微信扫码登录
          </NTab>
          <NTab v-if="qqQrLoginEnabled" name="qq_qr">
            QQ扫码登录
          </NTab>
        </NTabs>

        <div v-if="activeLoginTab === 'code'" class="space-y-4">
          <BaseInput
            v-if="!editData"
            v-model="form.name"
            label="账号备注（必填）"
            placeholder="请输入账号备注"
            class="farm-input"
          />

          <BaseTextarea
            v-model="form.code"
            label="Code"
            placeholder="请输入登录 Code"
            :rows="3"
            class="farm-input"
          />

          <NRadioGroup v-if="!editData" v-model:value="form.platform" name="account-platform">
            <div class="flex gap-5">
              <NRadio value="qq">
                QQ 小程序
              </NRadio>
              <NRadio value="wx">
                微信小程序
              </NRadio>
            </div>
          </NRadioGroup>

          <div class="flex justify-end gap-2 pt-4">
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
            <BaseButton variant="primary" :loading="loading" @click="submitManual">
              {{ editData ? '保存' : '添加' }}
            </BaseButton>
          </div>
        </div>
        <div v-else-if="activeLoginTab === 'wx_qr'" class="space-y-4" role="tabpanel" aria-label="微信扫码登录">
          <BaseInput
            v-model="form.name"
            label="账号备注（可留空）"
            placeholder="留空时使用微信昵称"
            class="farm-input"
          />
          <div>
            <NRadioGroup v-model:value="wxSource" name="wx-login-source" :disabled="wxLoading || yybLoading" @update:value="onWxSourceChange">
              <div class="flex gap-5">
                <NRadio value="yyb" :disabled="!enhancedConfigured">
                  yyb登录
                </NRadio>
                <NRadio value="scan">
                  微信扫码
                </NRadio>
              </div>
            </NRadioGroup>
            <p v-if="!enhancedConfigured" class="mt-1.5 text-xs" :style="{ color: 'var(--theme-text)', opacity: 0.65 }">
              yyb登录需先在 设置-系统设置-登录设置 中启用并填写 Enhanced 地址
            </p>
            <p v-else-if="wxSource === 'yyb'" class="mt-1.5 text-xs" :style="{ color: 'var(--theme-text)', opacity: 0.65 }">
              由 Enhanced 托管扫码，登录成功后自动绑定该账号，之后可直接获取 Code。
            </p>
          </div>
          <div v-if="wxSource === 'yyb'" class="space-y-1.5">
            <BaseSelect
              v-model="yybProduct"
              label="yyb 扫码渠道"
              placeholder="请选择 yyb 扫码渠道"
              :options="yybProductOptions"
              :disabled="yybLoading"
              @change="onYybProductChange"
            />
            <p v-if="yybProductDescription" class="text-xs" :style="{ color: 'var(--theme-text)', opacity: 0.65 }">
              {{ yybProductDescription }}
            </p>
          </div>
          <div v-if="wxSource === 'scan'" class="space-y-1.5">
            <BaseSelect
              v-model="wxChannel"
              label="扫码渠道"
              placeholder="请选择扫码渠道"
              :options="wxChannelOptions"
              :disabled="wxLoading"
              @change="onWxChannelChange"
            />
            <p v-if="wxChannelDescription" class="text-xs" :style="{ color: 'var(--theme-text)', opacity: 0.65 }">
              {{ wxChannelDescription }}
            </p>
            <p v-if="!wxActiveChannelCanRefresh" class="text-xs text-amber-600">
              当前渠道为一次性票据，掉线后需重新扫码
            </p>
          </div>
          <div class="min-h-64 flex flex-col items-center justify-center gap-3">
            <div v-if="wxQrUrl" class="bg-white p-2">
              <img :src="wxQrUrl" alt="微信登录二维码" class="h-52 w-52">
            </div>
            <div
              v-else-if="wxSource === 'yyb' && yybBoundRef && !yybBoundNeedsRescan && !yybLoading"
              class="min-h-52 w-64 flex flex-col items-center justify-center gap-2 px-3 text-center text-sm"
            >
              <span class="i-carbon-checkmark-outline text-2xl opacity-70" />
              <span class="font-medium">已绑定 YYB 账号</span>
              <span class="text-xs opacity-70">{{ yybBoundStatusText }}</span>
              <span class="text-xs opacity-60">无需重新扫码，可直接用已绑定账号取码；需要重新扫码请点「刷新二维码」</span>
            </div>
            <div v-else class="h-52 w-52 flex items-center justify-center text-sm opacity-60">
              {{ wxLoading || yybLoading ? '正在获取二维码...' : '二维码不可用' }}
            </div>
            <p class="text-sm" :style="{ color: 'var(--theme-text)' }">
              {{ wxStatus }}
            </p>
            <p v-if="wxError" class="text-sm text-red-500">
              {{ wxError }}
            </p>
          </div>
          <div class="flex justify-end gap-2">
            <BaseButton
              v-if="wxSource === 'yyb' && editData?.enhancedRef"
              variant="outline"
              :loading="yybLoading"
              @click="useBoundYybAccount"
            >
              用已绑定账号取码
            </BaseButton>
            <BaseButton v-if="wxSource === 'scan'" variant="outline" @click="startWxLogin">
              刷新二维码
            </BaseButton>
            <BaseButton v-else variant="outline" :disabled="yybLoading" @click="startYybLogin">
              刷新二维码
            </BaseButton>
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
          </div>
        </div>
        <div v-else-if="activeLoginTab === 'qq_qr'" class="space-y-4" role="tabpanel" aria-label="QQ扫码登录">
          <BaseInput
            v-model="form.name"
            label="账号备注（可留空）"
            placeholder="留空时使用 QQ 昵称"
            class="farm-input"
          />
          <div class="min-h-64 flex flex-col items-center justify-center gap-3">
            <div v-if="qqQrUrl" class="bg-white p-2">
              <img :src="qqQrUrl" alt="QQ登录二维码" class="h-52 w-52">
            </div>
            <div v-else class="h-52 w-52 flex items-center justify-center text-sm opacity-60">
              {{ qqLoading ? '正在获取二维码...' : '二维码不可用' }}
            </div>
            <p class="text-sm" :style="{ color: 'var(--theme-text)' }">
              {{ qqStatus }}
            </p>
            <p v-if="qqError" class="text-sm text-red-500">
              {{ qqError }}
            </p>
          </div>
          <div class="flex justify-end gap-2">
            <BaseButton variant="outline" :loading="qqLoading" @click="startQqLogin">
              刷新二维码
            </BaseButton>
            <BaseButton variant="outline" @click="close">
              取消
            </BaseButton>
          </div>
        </div>
      </div>
    </NCard>
  </NModal>
</template>

<style scoped>
.account-modal-card {
  width: min(448px, calc(100vw - 32px));
}

.account-modal-content {
  max-height: calc(90vh - 100px);
}
</style>
