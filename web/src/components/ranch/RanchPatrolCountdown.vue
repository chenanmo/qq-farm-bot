<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { ref, watch } from 'vue'
import { formatDuration } from '@/components/ranch/ranch-shared'
import { useStatusStore } from '@/stores/status'

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })

const { status, currentAccountConnected: isOnline } = storeToRefs(useStatusStore())
const text = ref('--:--:--')
let remainSec = 0

function update() {
  if (!isOnline.value) {
    text.value = '账号未登录'
    return
  }
  const nextChecks = status.value?.nextChecks || {}
  const automation = status.value?.automation || {}
  const ranchEnabled = nextChecks.ranchEnabled ?? Object.entries(automation).some(([key, enabled]) => key.startsWith('ranch_') && enabled === true)
  if (!ranchEnabled) {
    text.value = '未开启此功能'
  }
  else if (nextChecks.ranchRemainSec == null && nextChecks.ranchDoneToday) {
    text.value = '暂无待巡查任务'
  }
  else if (remainSec > 0) {
    text.value = formatDuration(remainSec)
    remainSec--
  }
  else {
    text.value = '巡查中...'
  }
}

watch(() => status.value?.nextChecks, (nextChecks) => {
  remainSec = nextChecks?.ranchRemainSec ?? 0
  update()
}, { immediate: true })
useIntervalFn(update, 1000)
</script>

<template>
  <span v-if="compact" class="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
    <span class="i-carbon-timer" aria-hidden="true" />
    <span>下次巡查</span>
    <b class="text-gray-700 tabular-nums dark:text-gray-200">{{ text }}</b>
  </span>
  <div v-else class="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-xs dark:bg-gray-900">
    <span class="flex items-center gap-1.5 text-gray-500 dark:text-gray-400">
      <span class="i-carbon-timer" aria-hidden="true" />下次巡查
    </span>
    <b class="tabular-nums">{{ text }}</b>
  </div>
</template>
