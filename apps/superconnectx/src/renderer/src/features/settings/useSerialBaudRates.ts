import { nextTick, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { parseBaud } from '../connections/serialForm'
import type { SettingsTranslator } from './useSettingsPersistence'

export interface FocusableInput {
  focus: () => void
}

export interface UseSerialBaudRatesOptions {
  settings: Ref<Record<string, unknown>>
  isLoading: Ref<boolean>
  t: SettingsTranslator
  baudRateInputRef?: Ref<FocusableInput | null>
}

/**
 * 串口波特率编辑与跨窗口同步。
 *
 * 外部 settings-updated 事件只刷新列表显示：先临时把 isLoading 置真，
 * 等 splice 触发的 deep watch 调度结束后再恢复，避免把外部同步误当成用户修改再保存一次。
 */
export function useSerialBaudRates(options: UseSerialBaudRatesOptions) {
  const { settings, isLoading, t } = options

  const addingBaudRate = ref(false)
  const newBaudRate = ref('')
  const baudRateInputRef = options.baudRateInputRef ?? ref<FocusableInput | null>(null)

  const removeBaudRate = (rate: number) => {
    const rates = settings.value.supportedBaudRates as number[]
    if (rates.length > 1) {
      settings.value.supportedBaudRates = rates.filter((r: number) => r !== rate)
    } else {
      ElMessage.warning(t('serialSettings.atLeastOneRate'))
    }
  }

  const startAddBaudRate = () => {
    addingBaudRate.value = true
    nextTick(() => {
      baudRateInputRef.value?.focus()
    })
  }

  const confirmAddBaudRate = () => {
    if (!addingBaudRate.value) return
    const rate = parseBaud(newBaudRate.value)
    if (!rate) {
      ElMessage.warning(t('serialSettings.invalidBaudRate'))
    } else if ((settings.value.supportedBaudRates as number[]).includes(rate)) {
      ElMessage.warning(t('serialSettings.rateExists'))
    } else {
      const rates = settings.value.supportedBaudRates as number[]
      rates.push(rate)
      rates.sort((a, b) => a - b)
    }
    addingBaudRate.value = false
    newBaudRate.value = ''
  }

  const handleSettingsUpdated = (event: Event) => {
    const updatedSettings = (event as CustomEvent).detail as Record<string, unknown> | undefined
    if (updatedSettings && 'supportedBaudRates' in updatedSettings) {
      // 刷新波特率列表显示（使用 splice 保持响应性）
      if (!Array.isArray(settings.value.supportedBaudRates)) return
      const prior = isLoading.value
      isLoading.value = true
      settings.value.supportedBaudRates.splice(
        0,
        settings.value.supportedBaudRates.length,
        ...(updatedSettings.supportedBaudRates as number[])
      )
      nextTick(() => {
        isLoading.value = prior
      })
    }
  }

  return {
    addingBaudRate,
    newBaudRate,
    baudRateInputRef,
    removeBaudRate,
    startAddBaudRate,
    confirmAddBaudRate,
    handleSettingsUpdated
  }
}
