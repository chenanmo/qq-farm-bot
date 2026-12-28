<script setup lang="ts">
import type { SettingsState } from '@/stores/setting'
import { NCheckbox, NCheckboxGroup } from 'naive-ui/es/checkbox'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { useAccountStore } from '@/stores/account'
import { useFriendStore } from '@/stores/friend'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import HourInput from '@/components/ui/HourInput.vue'
import RanchCubPriority from './RanchCubPriority.vue'

export type AutomationSettingsFormModel = Pick<
  SettingsState,
  | 'automation'
  | 'fertilizerBuyOrganicCount'
  | 'fertilizerBuyOrganicThresholdHours'
  | 'fertilizerBuyNormalCount'
  | 'fertilizerBuyNormalThresholdHours'
  | 'fertilizerBuyCheckIntervalMinutes'
  | 'autoAcceptFriendMinLevel'
  | 'autoAcceptRequireOwnLevel'
  | 'autoAcceptHarvestStealEnabled'
  | 'autoAcceptHarvestStealHarvest'
  | 'autoAcceptHarvestStealSteal'
> & { emailClaimHour: number | string }

const props = withDefaults(defineProps<{
  inRanch?: boolean
  panel?: 'automation' | 'strategy'
  /** 页面级统一保存时隐藏表单自带的底部按钮。 */
  hideSave?: boolean
  ranchAnimalOptions?: Array<{ value: number, label: string, kind: string }>
  ranchAnimalOptionsLoading?: boolean
  ranchAnimalOptionsError?: string
  accountId?: string
  connected?: boolean
  saving: boolean
  fertilizerLandTypeOptions: Array<{ label: string, value: string }>
  fertilizerOptions: Array<{ label: string, value: string }>
}>(), { inRanch: false, panel: 'automation', ranchAnimalOptions: () => [], accountId: '', connected: false })

const emit = defineEmits<{
  save: []
  reloadAnimals: []
}>()

const settings = defineModel<AutomationSettingsFormModel>({ required: true })

// 同游白名单：好友列来自好友 store；空列表 = 谁都不邀请/接受。
const friendStore = useFriendStore()
const accountStore = useAccountStore()
const { currentAccountId } = storeToRefs(accountStore)
const effectiveAccountId = computed(() => String(currentAccountId.value || props.accountId || ''))
const friendsLoading = ref(false)
const friendsError = ref('')
const friendFilter = ref('')
const friendChoices = computed(() => (friendStore.friends || []).map((friend: any) => {
  const gid = String(friend.gid)
  const name = String(friend.name || '').trim() || `GID:${gid}`
  return { label: `${name}（${gid}）`, value: gid, name, avatarUrl: String(friend.avatarUrl || '') }
}))
const filteredFriendChoices = computed(() => {
  const keyword = friendFilter.value.trim().toLowerCase()
  if (!keyword)
    return friendChoices.value
  return friendChoices.value.filter(option => option.label.toLowerCase().includes(keyword))
})
const avatarErrors = ref<Set<string>>(new Set())
function markAvatarError(uid: string): void {
  avatarErrors.value = new Set([...avatarErrors.value, uid])
}
const selectedInviteUids = computed<string[]>({
  get: () => Array.isArray(settings.value.automation.travel_auto_invite_uids)
    ? settings.value.automation.travel_auto_invite_uids
    : [],
  set: (value) => { settings.value.automation.travel_auto_invite_uids = [...value] },
})
const selectedAcceptUids = computed<string[]>({
  get: () => Array.isArray(settings.value.automation.travel_auto_accept_uids)
    ? settings.value.automation.travel_auto_accept_uids
    : [],
  set: (value) => { settings.value.automation.travel_auto_accept_uids = [...value] },
})
function whitelistRef(kind: 'invite' | 'accept') {
  return kind === 'invite' ? selectedInviteUids : selectedAcceptUids
}
function toggleWhitelistUid(kind: 'invite' | 'accept', uid: string, checked: boolean): void {
  const target = whitelistRef(kind)
  const next = target.value.filter(item => item !== uid)
  if (checked)
    next.push(uid)
  target.value = next
}
/** 批量只作用于当前筛选结果，不会把筛掉的人也顺手勾上。 */
function selectWhitelist(kind: 'invite' | 'accept', checked: boolean): void {
  const visible = filteredFriendChoices.value.map(option => option.value)
  const target = whitelistRef(kind)
  if (!checked) {
    target.value = target.value.filter(uid => !visible.includes(uid))
    return
  }
  target.value = [...new Set([...target.value, ...visible])]
}
async function reloadFriends(forceSync = false): Promise<void> {
  const accountId = effectiveAccountId.value
  if (!accountId) {
    friendsError.value = '请先选择账号'
    return
  }
  friendsLoading.value = true
  friendsError.value = ''
  try {
    await friendStore.fetchFriends(accountId, forceSync)
  }
  catch (e: any) {
    friendsError.value = e?.message || '读取好友列表失败'
  }
  finally {
    friendsLoading.value = false
  }
}
onMounted(() => { void reloadFriends() })
watch(effectiveAccountId, () => { void reloadFriends() })

const ripeningOnly = computed(() => ['normal_ripen', 'organic_ripen'].includes(settings.value.automation.fertilizer ?? 'none'))
const ripeningEnabled = computed(() => ripeningOnly.value || settings.value.automation.fertilizer === 'smart')
const ripeningFertilizerLabel = computed(() => settings.value.automation.fertilizer === 'normal_ripen' ? '普通化肥' : '有机化肥')

const ranchSwitches = [
  ['ranch_harvest', '自动收获'],
  ['ranch_produce', '自动生产'],
  ['ranch_buy', '自动补栏（金券）'],
  ['ranch_activate_shed', '自动解锁一级棚（免费）'],
  ['ranch_upgrade', '自动升级建筑（金券）'],
  ['ranch_sell', '自动出售产物'],
  ['ranch_market_organic_poop', '集市粑粑兑换有机化肥'],
  ['ranch_market_organic_pinecone', '集市松果兑换有机化肥'],
  ['ranch_clean', '自动清理'],
  ['ranch_grass', '自动补充牧草'],
  ['ranch_grass_buy', '牧草不足时购买（金券）'],
  ['ranch_fill_cans', '自动填充库存罐头'],
  ['ranch_feed_normal', '普通罐头', 'ranch_feed_normal_stage'],
  ['ranch_feed_organic', '有机罐头', 'ranch_feed_organic_stage'],
  ['ranch_task', '自动领取任务奖励'],
  ['ranch_illustrated', '自动领取图鉴奖励'],
  ['ranch_share', '每日分享礼包'],
  ['ranch_daily_benefit', '每日商城福利'],
  ['ranch_decor_gift', '自动领取牧场装扮奖励'],
] as const
const ranchFriendSwitches = [
  ['ranch_friend_steal', '自动偷取产物'],
  ['ranch_friend_produce', '自动帮忙生产'],
  ['ranch_friend_clean', '自动清理'],
  ['ranch_stroke', '自动抚摸动物'],
  ['ranch_friend_mosquito', '自动放蚊子'],
] as const
const ranchStrategies = [
  { label: '按已解锁等级', value: 'level' },
  { label: '指定动物', value: 'preferred' },
  { label: '优先背包幼崽', value: 'bag_priority' },
  { label: '图鉴优先（刷巨无霸）', value: 'book_priority' },
]
const ranchFeedStages = [
  { label: '可喂养时就用', value: 'any' },
  { label: '仅最长阶段', value: 'longest' },
  { label: '成长期 · 加速到生产期', value: 'to_production' },
  { label: '成熟期 · 距收获 10 分钟内', value: 'near_harvest' },
]
</script>

<template>
  <div class="space-y-4">
    <div class="automation-card-layout" :class="{ 'automation-card-layout--single': inRanch }">
      <div v-if="inRanch" class="automation-card-column">
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400">
              <span class="i-fa-solid-paw text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                {{ panel === 'strategy' ? '养殖策略' : '日常牧场' }}
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                {{ panel === 'strategy' ? '按窝和棚的空位补栏' : '管理生产、收获、补栏与每日奖励' }}
              </p>
            </div>
          </div>
          <div v-if="panel === 'automation'" class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              v-for="[key, label, stageKey] in ranchSwitches"
              :key="key"
              class="automation-setting-item"
              :class="{ 'ranch-feed-setting': stageKey }"
            >
              <BaseSwitch v-model="settings.automation[key]" :label="stageKey ? `${label}喂养` : label" :disabled="key === 'ranch_grass_buy' && !settings.automation.ranch_grass" />
              <BaseSelect
                v-if="stageKey"
                v-model="settings.automation[stageKey]"
                :label="`${label}使用时机`"
                :aria-label="`${label}使用时机`"
                size="small"
                :options="ranchFeedStages"
                :disabled="!settings.automation[key]"
              />
            </div>
            <div class="col-span-full text-xs text-gray-500 dark:text-gray-400">
              两种兑换可独立开启；松果按 8 小时、4 小时、1 小时兑换，粑粑按 4 小时、1 小时兑换。到访或货币到账后排队，登录、重连和日常巡查时核对集市状态。
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.automation.ranch_grass_threshold_percent" class="w-full" label="牧草余量不超过（%）时补充" type="number" min="1" max="100" step="1" :disabled="!settings.automation.ranch_grass" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.automation.ranch_check_min_seconds" class="w-full" label="巡查随机间隔最小（秒）" type="number" min="1" max="86400" step="1" />
            </div>
            <div class="automation-setting-item">
              <BaseInput v-model.number="settings.automation.ranch_check_max_seconds" class="w-full" label="巡查随机间隔最大（秒）" type="number" min="1" max="86400" step="1" />
            </div>
          </div>
          <div v-if="panel === 'automation'" class="mt-4">
            <h4 class="mb-2 text-sm font-bold">
              好友互动
            </h4>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div v-for="[key, label] in ranchFriendSwitches" :key="key" class="automation-setting-item">
                <BaseSwitch v-model="settings.automation[key]" :label="label" />
              </div>
            </div>
            <div class="automation-setting-item mt-2">
              <BaseInput v-model.number="settings.automation.ranch_friend_check_min_seconds" class="w-full" label="好友巡查随机间隔最小（秒）" type="number" min="1" max="86400" step="1" />
            </div>
            <div class="automation-setting-item mt-2">
              <BaseInput v-model.number="settings.automation.ranch_friend_check_max_seconds" class="w-full" label="好友巡查随机间隔最大（秒）" type="number" min="1" max="86400" step="1" />
            </div>
          </div>
          <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <BaseSelect v-model="settings.automation.ranch_strategy" label="养殖策略" :options="ranchStrategies" />
            <BaseSelect v-if="settings.automation.ranch_strategy === 'bag_priority'" v-model="settings.automation.ranch_bag_fallback" label="同类幼崽用完后" :options="ranchStrategies.slice(0, 2)" />
            <template v-if="settings.automation.ranch_strategy === 'preferred' || settings.automation.ranch_strategy === 'bag_priority' && settings.automation.ranch_bag_fallback === 'preferred'">
              <p v-if="ranchAnimalOptionsLoading" class="col-span-full text-sm text-gray-500 dark:text-gray-400" role="status">
                正在读取牧场动物选项…
              </p>
              <div v-else-if="ranchAnimalOptionsError" class="col-span-full flex flex-wrap items-center gap-2">
                <p class="text-sm text-red-600 dark:text-red-400" role="alert">
                  {{ ranchAnimalOptionsError }}
                </p>
                <BaseButton variant="secondary" size="sm" @click="emit('reloadAnimals')">
                  重试
                </BaseButton>
              </div>
              <template v-else>
                <BaseSelect v-model="settings.automation.ranch_coop_animal" label="窝 · 指定动物" :options="[{ value: 0, label: '不购买' }, ...ranchAnimalOptions.filter(animal => animal.kind === '窝')]" />
                <BaseSelect v-model="settings.automation.ranch_shed_animal" label="棚 · 指定动物" :options="[{ value: 0, label: '不购买' }, ...ranchAnimalOptions.filter(animal => animal.kind === '棚')]" />
              </template>
            </template>
          </div>
          <RanchCubPriority
            v-if="panel === 'strategy' && settings.automation.ranch_strategy === 'bag_priority'"
            v-model="settings.automation"
            :account-id="accountId"
            :connected="connected"
            class="mt-4"
          />
        </section>
      </div>

      <div v-if="!inRanch" class="automation-card-column">
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-green-50 text-green-600 dark:bg-green-900/25 dark:text-green-400">
              <span class="i-carbon-sprout text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                日常农场
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                管理巡田、种植、任务和产出处理
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm" class="automation-setting-item" label="自动种植收获" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm_harvest_tiangong" label="自动收获天工作物" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.farm_push" class="automation-setting-item" label="推送触发巡田" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.skip_own_weed_bug" class="automation-setting-item" label="巡田时跳过一键务农" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.skip_auto_social_cleanup" class="automation-setting-item" label="巡田时保留农场放置道具" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.land_upgrade" class="automation-setting-item" label="自动升级土地" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.task" class="automation-setting-item" label="自动做任务" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.sell" class="automation-setting-item" label="自动卖果实" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_gift" class="automation-setting-item" label="自动填充化肥" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.pet_guard_dog_auto_switch" class="automation-setting-item" label="宠物自动切换" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.pet_food_auto_buy" class="automation-setting-item" label="自动购买狗粮" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.pet_food_auto_feed" class="automation-setting-item" label="自动投喂狗粮" />
            </div>
            <div class="automation-setting-item">
              <HourInput
                v-model="settings.emailClaimHour"
                class="w-full"
                label="自动邮箱领取（时）"
                help="默认 10 时，每天检查一次；0 时为午夜。加减到边界会循环。"
              />
            </div>
          </div>
          <p v-if="settings.automation.pet_guard_dog_auto_switch" class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            护主犬今日的「同气连枝」礼包次数用完后自动换比熊上场；次日次数恢复或检测到还有礼包次数时自动换回护主犬。需要同时拥有护主犬和比熊。
          </p>
          <p v-if="settings.automation.pet_food_auto_buy || settings.automation.pet_food_auto_feed" class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            登录后检查一次，之后每天早上 8:00 检查一次。自动购买：狗粮不足 2 天且背包没有狗粮时，从商城购买 33 点券狗粮礼包，每次 1 份。自动投喂：狗粮不足 2 天时使用 1 份，优先 1 天，其次 3 天、5 天；没有狗粮且自动购买开启时，会先购买礼包再投喂。
          </p>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-900/25 dark:text-sky-400">
              <span class="i-carbon-earth text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                宠物旅行自动化
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                自动选狗出游、缺货买食物，并领取信件 / 游历结算 / 川蜀纪行奖励
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_enabled" class="automation-setting-item" label="开启宠物旅行自动化" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_letter" class="automation-setting-item" label="自动领取信件奖励" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_settle" class="automation-setting-item" label="自动领取游历结算 / 日记奖励" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_pass" class="automation-setting-item" label="自动领取川蜀纪行战令" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_initial" class="automation-setting-item" label="自动领取初始道具（见面礼）" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_card" class="automation-setting-item" label="自动收取好友赠送的明信片" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_book_progress" class="automation-setting-item" label="自动领取图鉴进度奖励" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_activate_collection" class="automation-setting-item" label="自动激活收集到的文创藏品" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.travel_auto_claim_collection_score" class="automation-setting-item" label="自动领取藏品评分奖励" />
            </div>
          </div>

          <div v-if="settings.automation.travel_auto_enabled" class="mt-3 border-t pt-3 dark:border-gray-700">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.travel_auto_guard_swap" class="automation-setting-item" label="高加点狗在看护时自动收回并换岗" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.travel_auto_buy_food" class="automation-setting-item" label="食物库存为 0 时自动购买" />
              </div>
            </div>
            <div v-if="settings.automation.travel_auto_buy_food" class="mt-3">
              <div class="mb-2 text-sm text-gray-800 font-medium dark:text-gray-200">
                允许用来买食物的货币（默认只开金币）
              </div>
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div class="automation-setting-item">
                  <BaseSwitch v-model="settings.automation.travel_auto_buy_allow_gold" class="automation-setting-item" label="金币" />
                </div>
                <div class="automation-setting-item">
                  <BaseSwitch v-model="settings.automation.travel_auto_buy_allow_coupon" class="automation-setting-item" label="点券" />
                </div>
                <div class="automation-setting-item">
                  <BaseSwitch v-model="settings.automation.travel_auto_buy_allow_diamond" class="automation-setting-item" label="钻石" />
                </div>
              </div>
            </div>
            <div class="mt-4 border-t pt-3 dark:border-gray-700">
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div class="automation-setting-item">
                  <BaseSwitch v-model="settings.automation.travel_auto_invite" class="automation-setting-item" label="自动邀请指定好友同游" />
                </div>
                <div class="automation-setting-item">
                  <BaseSwitch v-model="settings.automation.travel_auto_accept_invite" class="automation-setting-item" label="自动接受指定好友的同游邀请" />
                </div>
              </div>
              <div class="mt-3 flex flex-wrap items-center gap-2">
                <div class="mr-auto">
                  <div class="text-sm text-gray-800 font-medium dark:text-gray-200">
                    同游白名单
                  </div>
                  <p class="text-xs text-gray-500 dark:text-gray-400">
                    不勾 = 谁都不邀请 / 不接受；邀请只在出发后 60 分钟内发出。
                  </p>
                </div>
                <BaseInput v-model="friendFilter" placeholder="搜昵称或 ID" clearable class="w-44" />
                <span class="text-xs text-gray-500 dark:text-gray-400">邀请 {{ selectedInviteUids.length }} · 接受 {{ selectedAcceptUids.length }}</span>
                <BaseButton size="sm" variant="ghost" :loading="friendsLoading" @click="reloadFriends(true)">刷新好友</BaseButton>
              </div>
              <p v-if="friendsError" class="mt-2 text-xs text-red-500">{{ friendsError }}</p>
              <p v-else-if="friendChoices.length === 0" class="mt-2 text-xs text-gray-500 dark:text-gray-400">
                没有读到好友列表。确认该账号已连接后点「刷新好友」。
              </p>
              <div v-else class="mt-2 max-h-64 overflow-y-auto border border-gray-200 rounded-lg dark:border-gray-700">
                <div class="sticky top-0 z-1 grid grid-cols-[minmax(0,1fr)_56px_56px] gap-2 border-b border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400">
                  <span>好友</span>
                  <span class="text-center">邀请</span>
                  <span class="text-center">接受</span>
                </div>
                <div
                  v-for="option in filteredFriendChoices"
                  :key="option.value"
                  class="grid grid-cols-[minmax(0,1fr)_56px_56px] items-center gap-2 border-b border-gray-100 px-3 py-1.5 last:border-b-0 dark:border-gray-800"
                >
                  <div class="min-w-0 flex items-center gap-2">
                    <img
                      v-if="option.avatarUrl && !avatarErrors.has(option.value)"
                      :src="option.avatarUrl"
                      alt=""
                      class="h-6 w-6 shrink-0 rounded-full object-cover"
                      loading="lazy"
                      @error="markAvatarError(option.value)"
                    >
                    <span v-else class="h-6 w-6 shrink-0 flex items-center justify-center rounded-full bg-gray-200 text-[10px] text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                      {{ option.name.slice(0, 1) }}
                    </span>
                    <span class="truncate text-sm text-gray-800 dark:text-gray-200">{{ option.name }}</span>
                    <span class="shrink-0 text-xs text-gray-400">{{ option.value }}</span>
                  </div>
                  <span class="text-center">
                    <NCheckbox
                      :checked="selectedInviteUids.includes(option.value)"
                      @update:checked="(checked: boolean) => toggleWhitelistUid('invite', option.value, checked)"
                    />
                  </span>
                  <span class="text-center">
                    <NCheckbox
                      :checked="selectedAcceptUids.includes(option.value)"
                      @update:checked="(checked: boolean) => toggleWhitelistUid('accept', option.value, checked)"
                    />
                  </span>
                </div>
                <p v-if="!filteredFriendChoices.length" class="px-3 py-3 text-center text-xs text-gray-500 dark:text-gray-400">
                  没有匹配的好友
                </p>
              </div>
              <div v-if="friendChoices.length" class="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <span>邀请</span>
                <button type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="selectWhitelist('invite', true)">全选</button>
                <button type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="selectWhitelist('invite', false)">清空</button>
                <span>接受</span>
                <button type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="selectWhitelist('accept', true)">全选</button>
                <button type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="selectWhitelist('accept', false)">清空</button>
                <span>批量只作用于当前筛选结果</span>
              </div>
            </div>
            <details class="mt-3 text-xs text-gray-500 dark:text-gray-400">
              <summary>运行细节与出游条件</summary>
              <p class="mt-2">
                10 分钟检查一轮，首跑在连接就绪后约 3 分钟。先按「旅行加快 +X%」从高到低选狗：旅行中、休息中、疲劳中、未解锁、守护中的都不出游；加点最高的狗正在看护时先收回，出发成功后让另一条空闲狗接替看护。已有狗在旅行中则跳过本次出发。
              </p>
              <p class="mt-2">
                食物优先选已解锁的高等级：库存为 0 时按允许的货币买 1 份，买完重读状态确认库存才出发。玩具只从有库存的里挑，全没库存就不带玩具。
              </p>
              <p class="mt-2">
                图鉴进度奖励达标就自动领取（已领档位不会重复领）；文创藏品收集到后自动激活（只点亮到 1 星，后续升星仍需手动确认材料）；藏品总评分达标后自动领取对应档位的评分奖励（一次打包领取所有达标档）。这三项每 30 分钟检查一次，避免频繁读取卡册 / 藏品列表触发网关限流；也可以在「个人 → 宠物 → 旅行 → 旅行纪念」里手动领取和激活。
              </p>
            </details>
          </div>
          <p v-else class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            关闭后可在「个人 → 宠物 → 旅行」里手动出发与领取游历结算。
          </p>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-chemistry text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                施肥管理
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                设置施肥策略、范围和化肥补充
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_buy_organic" class="automation-setting-item" label="自动购买有机化肥" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_buy_normal" class="automation-setting-item" label="自动购买无机化肥" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.fertilizer_multi_season" class="automation-setting-item" label="多季补肥" :disabled="ripeningOnly" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.show_manual_fertilizer" class="automation-setting-item" label="显示手动施肥按钮" />
            </div>
          </div>

          <div
            v-if="settings.automation.fertilizer_buy_organic || settings.automation.fertilizer_buy_normal"
            class="mt-3 rounded-lg bg-green-50 p-3 text-sm space-y-3 dark:bg-green-900/20"
          >
            <div v-if="settings.automation.fertilizer_buy_organic" class="space-y-2">
              <div class="text-green-700 font-medium dark:text-green-400">
                有机化肥设置
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.fertilizerBuyOrganicCount" label="购买数量" type="number" min="1" max="10000" />
                <BaseInput v-model.number="settings.fertilizerBuyOrganicThresholdHours" label="触发阈值 (小时)" type="number" min="1" max="990" />
              </div>
            </div>
            <div v-if="settings.automation.fertilizer_buy_normal" class="space-y-2">
              <div class="text-green-700 font-medium dark:text-green-400">
                无机化肥设置
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.fertilizerBuyNormalCount" label="购买数量" type="number" min="1" max="10000" />
                <BaseInput v-model.number="settings.fertilizerBuyNormalThresholdHours" label="触发阈值 (小时)" type="number" min="1" max="990" />
              </div>
            </div>
            <BaseInput v-model.number="settings.fertilizerBuyCheckIntervalMinutes" label="检测间隔 (分钟)" type="number" min="1" max="1440" />
            <p class="text-xs text-gray-500 dark:text-gray-400">
              系统会按检测间隔检查化肥余量，低于阈值时自动购买。两种化肥同时开启时优先购买有机化肥。
            </p>
          </div>

          <div class="mt-3 border border-amber-200 rounded-lg bg-amber-50/60 p-3 dark:border-amber-800/60 dark:bg-amber-900/10">
            <div class="mb-2 text-sm text-amber-800 font-medium dark:text-amber-300">
              施肥范围
            </div>
            <NCheckboxGroup v-model:value="settings.automation.fertilizer_land_types">
              <div class="grid grid-cols-2 gap-2 md:grid-cols-3">
                <NCheckbox
                  v-for="option in fertilizerLandTypeOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label }}
                </NCheckbox>
              </div>
            </NCheckboxGroup>
            <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
              仅对选中土地类型的地块执行施肥策略。
            </p>
          </div>

          <div class="mt-3 space-y-3">
            <BaseSelect v-model="settings.automation.fertilizer" label="施肥策略" :options="fertilizerOptions" />
            <div
              v-if="ripeningEnabled"
              class="flex flex-wrap gap-4 rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-900/20"
            >
              <BaseInput
                v-model.number="settings.automation.fertilizer_smart_seconds"
                label="快成熟判定秒数"
                type="number"
                min="30"
                max="3600"
                class="w-40"
              />
              <span class="flex items-end pb-2 text-xs text-gray-500 dark:text-gray-400">
                距离成熟时间 ≤ 此秒数时施{{ ripeningFertilizerLabel }}（默认 300 秒）
              </span>
              <p v-if="ripeningOnly" class="w-full text-xs text-gray-500 dark:text-gray-400">
                只在巡田时催熟，不在播种后提前施肥；每季独立判断，不受「多季补肥」开关影响。
              </p>
            </div>
          </div>
        </section>
      </div>

      <div v-if="!inRanch" class="automation-card-column">
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-900/25 dark:text-blue-400">
              <span class="i-carbon-user-multiple text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                好友互动
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                管理好友农场互动和好友申请
              </p>
            </div>
          </div>

          <div class="automation-setting-item">
            <BaseSwitch v-model="settings.automation.friend" class="automation-setting-item" label="自动好友互动" />
          </div>
          <div v-if="settings.automation.friend" class="mt-3 rounded-lg bg-blue-50 p-3 dark:bg-blue-900/20">
            <div class="mb-2 text-xs text-blue-700 font-medium dark:text-blue-300">
              互动行为
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_steal" class="automation-setting-item" label="自动偷菜" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help" class="automation-setting-item" label="自动帮忙" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help_exp_limit" class="automation-setting-item" label="经验满不帮忙" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_help_protect_dog_ignore_exp_limit" class="automation-setting-item" label="护主犬经验满仍帮忙" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_close_help_harvest" class="automation-setting-item" label="密友4级自动帮收" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.friend_close_help_plant" class="automation-setting-item" label="密友4级自动帮种（用背包种子）" />
              </div>
            </div>
          </div>

          <div class="mt-3 rounded-lg bg-rose-50 p-3 dark:bg-rose-900/20">
            <BaseSwitch v-model="settings.automation.friend_bad" class="automation-setting-item" label="凌晨自动捣乱（00:30–07:30）" />
            <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
              独立于好友巡查执行：先确认对方当前是否上场护主犬；只有有护主犬的好友才继续，按需务农后放草/放虫，没有护主犬的直接跳过。有进展时每 1 分钟复查，无事可做自动拉长间隔；额度用完即停，到 07:30 窗口结束也会停止，次日 00:30 恢复。指定好友 GID 以策略页配置为准。
            </p>
          </div>

          <div class="mt-3 rounded-lg bg-blue-50 p-3 space-y-3 dark:bg-blue-900/20">
            <BaseSwitch v-model="settings.automation.friend_auto_accept" class="automation-setting-item" label="自动通过好友申请" />
            <template v-if="settings.automation.friend_auto_accept">
              <div class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                <BaseInput v-model.number="settings.autoAcceptFriendMinLevel" label="最低等级" type="number" min="0" max="200" />
                <BaseSwitch v-model="settings.autoAcceptRequireOwnLevel" class="automation-setting-item" label="不低于自己等级" />
              </div>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                最低等级设为 0 表示不限制固定等级；开启等级条件时需同时满足所有条件。
              </p>
              <div class="flex flex-wrap items-end gap-3">
                <BaseSwitch v-model="settings.autoAcceptHarvestStealEnabled" class="automation-setting-item" label="收偷比过滤" />
                <BaseInput
                  v-model.number="settings.autoAcceptHarvestStealHarvest"
                  label="收获"
                  type="number"
                  min="0"
                  max="9999"
                  class="w-28"
                  :disabled="!settings.autoAcceptHarvestStealEnabled"
                />
                <span class="pb-2 text-xs text-gray-500 dark:text-gray-400">:</span>
                <BaseInput
                  v-model.number="settings.autoAcceptHarvestStealSteal"
                  label="偷菜"
                  type="number"
                  min="1"
                  max="9999"
                  class="w-28"
                  :disabled="!settings.autoAcceptHarvestStealEnabled"
                />
              </div>
              <p class="text-xs text-gray-500 dark:text-gray-400">
                默认按 8:1 比较收获/偷菜数量，不合格的申请会直接拒绝。
              </p>
            </template>
          </div>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-400">
              <span class="i-carbon-store text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                神秘商人
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                自动购买商品并接收相关提醒
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.mystery_shop_auto_buy" class="automation-setting-item" label="自动购买" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.mystery_shop_arrival_notify" class="automation-setting-item" label="到货提醒" />
            </div>
            <div class="automation-setting-item sm:col-span-2">
              <BaseSwitch
                v-model="settings.automation.mystery_shop_purchase_notify"
                class="automation-setting-item"
                label="购买提醒"
                :disabled="!settings.automation.mystery_shop_auto_buy"
              />
            </div>
          </div>

          <div v-if="settings.automation.mystery_shop_auto_buy" class="mt-3 rounded-lg bg-gray-50 p-3 space-y-3 dark:bg-gray-800/60">
            <div class="text-sm text-gray-800 font-medium dark:text-gray-200">
              允许使用的货币
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_gold" class="automation-setting-item" label="金币" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_coupon" class="automation-setting-item" label="点券" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_gold_bean" class="automation-setting-item" label="金豆豆" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.mystery_shop_allow_diamond" class="automation-setting-item" label="钻石" />
              </div>
            </div>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              自动购买会先按标价币种筛选，再检查余额是否足够。提醒使用「系统设置 → 通知设置」中启用的类型和渠道。
            </p>
          </div>
          <p v-else class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            到货提醒可单独开启；购买提醒需先打开自动购买。
          </p>
        </section>

        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-900/25 dark:text-emerald-400">
              <span class="i-carbon-star text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                稀有商店
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                登录后及周一/周五货架刷新时自动领取稀有种子
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.rare_shop_auto_refresh" class="automation-setting-item" label="自动领取稀有种子" />
            </div>
            <div class="automation-setting-item">
              <BaseSwitch
                v-model="settings.automation.rare_shop_purchase_notify"
                class="automation-setting-item"
                label="领取提醒"
                :disabled="!settings.automation.rare_shop_auto_refresh"
              />
            </div>
          </div>

          <div v-if="settings.automation.rare_shop_auto_refresh" class="mt-3 rounded-lg bg-gray-50 p-3 space-y-3 dark:bg-gray-800/60">
            <div class="automation-setting-item">
              <BaseSwitch v-model="settings.automation.rare_shop_only_missing_illustrated" class="automation-setting-item" label="仅购买图鉴未解锁的种子" />
            </div>
            <div class="text-sm text-gray-800 font-medium dark:text-gray-200">
              允许使用的货币
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.rare_shop_allow_gold" class="automation-setting-item" label="金币" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.rare_shop_allow_diamond" class="automation-setting-item" label="钻石" />
              </div>
            </div>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              开启后登录时领取当前货架一次，每周一、周五 00:00 货架刷新后再领取一次；每格每轮只买一次，不会自动看广告刷新。
            </p>
          </div>
          <p v-else class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            关闭后仍可在「商城 → 稀有」手动购买；看广告刷新仍需在手机端完成。
          </p>
        </section>
        <section class="farm-card rounded-2xl p-4">
          <div class="mb-4 flex items-start gap-3">
            <div class="h-9 w-9 flex shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-900/25 dark:text-amber-400">
              <span class="i-carbon-restaurant text-xl" />
            </div>
            <div>
              <h4 class="text-base text-gray-900 font-bold dark:text-gray-100">
                餐厅自动化
              </h4>
              <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-300">
                自家与好友餐厅各自独立随机间隔运行
              </p>
            </div>
          </div>
          <div class="automation-setting-item">
            <BaseSwitch v-model="settings.automation.restaurant_auto_own" class="automation-setting-item" label="自身自动化" />
          </div>
          <div v-if="settings.automation.restaurant_auto_own" class="mt-3 rounded-lg bg-amber-50 p-3 dark:bg-amber-900/20">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_restock" class="automation-setting-item" label="自动补货" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_research" class="automation-setting-item" label="自动学习新菜/配菜" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_replace" class="automation-setting-item" label="自动上架最新主食与配菜" />
              </div>
            </div>
            <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <BaseInput v-model.number="settings.automation.restaurant_check_min_seconds" class="w-full" label="自身巡查最小间隔（秒）" type="number" min="1" max="86400" step="1" />
              <BaseInput v-model.number="settings.automation.restaurant_check_max_seconds" class="w-full" label="自身巡查最大间隔（秒）" type="number" min="1" max="86400" step="1" />
            </div>
          </div>
          <div class="automation-setting-item mt-3">
            <BaseSwitch v-model="settings.automation.restaurant_auto_friend" class="automation-setting-item" label="好友自动化" />
          </div>
          <div v-if="settings.automation.restaurant_auto_friend" class="mt-3 rounded-lg bg-amber-50 p-3 dark:bg-amber-900/20">
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_friend_mooch" class="automation-setting-item" label="一键偷吃" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_friend_clean" class="automation-setting-item" label="一键打扫" />
              </div>
              <div class="automation-setting-item">
                <BaseSwitch v-model="settings.automation.restaurant_study" class="automation-setting-item" label="自动偷师（等级优先，轮换好友）" />
              </div>
            </div>
            <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <BaseInput v-model.number="settings.automation.restaurant_friend_check_min_seconds" class="w-full" label="好友巡查最小间隔（秒）" type="number" min="1" max="86400" step="1" />
              <BaseInput v-model.number="settings.automation.restaurant_friend_check_max_seconds" class="w-full" label="好友巡查最大间隔（秒）" type="number" min="1" max="86400" step="1" />
            </div>
          </div>
        </section>
      </div>
    </div>

    <div v-if="!hideSave" class="flex justify-end gap-2 border-t pt-3 dark:border-gray-700">
      <BaseButton variant="primary" size="sm" :loading="saving" @click="emit('save')">
        保存自动控制
      </BaseButton>
    </div>
  </div>
</template>

<style scoped>
.automation-setting-item {
  display: flex;
  min-height: 42px;
  align-items: center;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.automation-card-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 1rem;
}

.automation-card-column {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1rem;
}

.automation-setting-item {
  display: flex;
  min-height: 42px;
  align-items: center;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-control);
  background: color-mix(in srgb, var(--ui-surface-strong) 58%, transparent);
}

.ranch-feed-setting {
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
}

@media (max-width: 1279px) {
  .automation-card-layout {
    display: block;
  }

  .automation-card-column {
    display: contents;
  }

  .automation-card-layout section {
    margin-bottom: 1rem;
  }
}
.automation-card-layout--single {
  display: block;
}
</style>
