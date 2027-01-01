<script setup lang="ts">
import { NCheckbox, NCheckboxGroup } from 'naive-ui/es/checkbox'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api, { getApiErrorMessage } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import { useAccountStore } from '@/stores/account'
import { useSettingStore } from '@/stores/setting'
import { useToastStore } from '@/stores/toast'

type CopyScope = 'farm' | 'ranch' | 'restaurant'

const props = withDefaults(defineProps<{
  defaultScopes?: Partial<Record<CopyScope, boolean>>
}>(), { defaultScopes: () => ({ farm: true }) })

const emit = defineEmits<{
  (e: 'copied', payload: any): void
}>()

const accountStore = useAccountStore()
const settingStore = useSettingStore()
const toast = useToastStore()
const { accounts, currentAccountId } = storeToRefs(accountStore)

const sourceAccountId = ref('')
const targetIds = ref<string[]>([])
const scopeValues = ref<CopyScope[]>(
  (Object.keys(props.defaultScopes) as CopyScope[]).filter(key => props.defaultScopes[key] === true),
)
const includeFriendIds = ref(false)
const copying = ref(false)
const error = ref('')

function accountLabel(account: any): string {
  const name = String(account?.name || account?.nick || account?.id || '')
  const uin = account?.uin ? ` (${account.uin})` : ''
  return `${name}${uin}`
}

const accountOptions = computed(() => accounts.value.map((account: any) => ({
  value: String(account.id),
  label: `${accountLabel(account)}${account.running ? ' · 运行中' : ' · 已停止'}`,
})))

const targetAccounts = computed(() => accounts.value.filter((account: any) => String(account.id) !== sourceAccountId.value))
const allTargetsSelected = computed(() => targetAccounts.value.length > 0
  && targetAccounts.value.every((account: any) => targetIds.value.includes(String(account.id))))

function toggleAllTargets(checked: boolean) {
  targetIds.value = checked ? targetAccounts.value.map((account: any) => String(account.id)) : []
}

function syncSource() {
  const ids = accounts.value.map((account: any) => String(account.id))
  if (!sourceAccountId.value || !ids.includes(sourceAccountId.value))
    sourceAccountId.value = ids.includes(String(currentAccountId.value)) ? String(currentAccountId.value) : (ids[0] || '')
  targetIds.value = targetIds.value.filter(id => id !== sourceAccountId.value && ids.includes(id))
}

watch([accounts, currentAccountId], syncSource, { immediate: true })
watch(sourceAccountId, () => {
  targetIds.value = targetIds.value.filter(id => id !== sourceAccountId.value)
})

onMounted(() => {
  if (!accounts.value.length && !accountStore.loading)
    void accountStore.fetchAccounts()
})

async function copyConfig() {
  const sourceId = sourceAccountId.value
  const validTargets = targetIds.value.filter(id => targetAccounts.value.some((account: any) => String(account.id) === id))
  if (!sourceId) {
    toast.warning('请选择源账号')
    return
  }
  if (!validTargets.length) {
    toast.warning('请选择至少一个目标账号')
    return
  }
  if (!scopeValues.value.length) {
    toast.warning('请至少选择一个配置范围')
    return
  }
  copying.value = true
  error.value = ''
  try {
    const { data } = await api.post('/api/settings/copy', {
      sourceAccountId: sourceId,
      targetAccountIds: validTargets,
      scopes: {
        farm: scopeValues.value.includes('farm'),
        ranch: scopeValues.value.includes('ranch'),
        restaurant: scopeValues.value.includes('restaurant'),
      },
      includeFriendIds: includeFriendIds.value,
    }, { timeout: 30000 })
    if (!data?.ok)
      throw new Error(data?.error || '配置复制失败')
    const results = Array.isArray(data.data?.results) ? data.data.results : []
    const unconfirmed = results.filter((row: any) => row.unconfirmed || !row.confirmed).length
    if (unconfirmed)
      toast.warning(`配置已保存到 ${results.length} 个账号，其中 ${unconfirmed} 个运行进程尚未确认生效`)
    else
      toast.success(`配置已复制到 ${results.length} 个账号`)
    if (validTargets.includes(String(currentAccountId.value)))
      await settingStore.fetchSettings(currentAccountId.value)
    emit('copied', data.data)
  }
  catch (cause) {
    error.value = getApiErrorMessage(cause, '配置复制失败')
    toast.error(error.value)
  }
  finally {
    copying.value = false
  }
}
</script>

<template>
  <details class="farm-card rounded-lg p-4">
    <summary class="cursor-pointer text-sm text-gray-900 font-bold dark:text-gray-100">
      配置复制（农场 / 牧场 / 餐厅）
    </summary>
    <div class="mt-4 space-y-4">
      <p class="text-xs text-gray-500 leading-relaxed dark:text-gray-400">
        将源账号所选范围的设置复制到其他账号（农场范围包含种植、好友、任务、宠物、旅行、商店与施肥等设置）。不同账号的好友可能不同，好友 ID 相关设置默认保留目标账号自己的值，需要时再手动勾选。
      </p>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BaseSelect
          v-model="sourceAccountId"
          label="源账号"
          :options="accountOptions"
          :disabled="copying || !accounts.length"
        />
        <div class="min-w-0">
          <div class="base-field__label mb-2">
            复制范围
          </div>
          <NCheckboxGroup v-model:value="scopeValues" class="flex flex-wrap gap-4" :disabled="copying">
            <NCheckbox value="farm" label="农场设置" />
            <NCheckbox value="ranch" label="牧场设置" />
            <NCheckbox value="restaurant" label="餐厅设置" />
          </NCheckboxGroup>
        </div>
      </div>

      <div class="min-w-0">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span class="base-field__label">目标账号（{{ targetIds.length }}/{{ targetAccounts.length }}）</span>
          <NCheckbox
            :checked="allTargetsSelected"
            :disabled="copying || !targetAccounts.length"
            label="全选"
            @update:checked="toggleAllTargets"
          />
        </div>
        <p v-if="!targetAccounts.length" class="text-xs text-gray-500 dark:text-gray-400">
          暂无其他账号可复制
        </p>
        <NCheckboxGroup v-else v-model:value="targetIds" class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" :disabled="copying">
          <NCheckbox
            v-for="account in targetAccounts"
            :key="String(account.id)"
            :value="String(account.id)"
            :label="`${accountLabel(account)}${account.running ? ' · 运行中' : ' · 已停止'}`"
          />
        </NCheckboxGroup>
      </div>

      <div class="rounded-lg border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-800/60 dark:bg-amber-900/15">
        <NCheckbox
          v-model:checked="includeFriendIds"
          :disabled="copying"
          label="同时复制好友 ID 相关设置"
        />
        <p class="mt-1 pl-6 text-xs text-gray-500 leading-relaxed dark:text-gray-400">
          包含好友黑名单、自动捣乱目标、牧场好友黑名单、餐厅好友白名单 / 黑名单 / 赠花目标、同游邀请 / 接受白名单等。未勾选时目标账号保留自己原有的好友 ID 配置。
        </p>
      </div>

      <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">
        {{ error }}
      </p>

      <div class="flex flex-wrap items-center justify-end gap-2">
        <span class="mr-auto text-xs text-gray-500 dark:text-gray-400">
          将覆盖目标账号所选范围的设置
        </span>
        <BaseButton
          variant="primary"
          size="sm"
          :loading="copying"
          :disabled="copying || !sourceAccountId || !targetIds.length || !scopeValues.length"
          @click="copyConfig"
        >
          开始复制
        </BaseButton>
      </div>
    </div>
  </details>
</template>
