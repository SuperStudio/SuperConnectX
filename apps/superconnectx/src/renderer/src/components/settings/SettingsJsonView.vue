<template>
  <div class="settings-json-view">
    <div class="settings-json-toolbar">
      <el-button size="small" class="btn-primary path-btn" @click="tryLeave">
        <el-icon><Back /></el-icon>{{ t('settings.viewForm') }}
      </el-button>

      <span class="settings-json-spacer" />

      <span v-if="status === 'applied'" class="settings-json-status applied">{{ t('settings.jsonApplied') }}</span>
    </div>

    <div v-if="error" class="settings-json-error">{{ error }}</div>

    <SettingsJsonEditor :text="editorText" @change="onChange" />
  </div>
</template>

<script setup lang="ts">
import { notify } from '../../notifications'
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Back } from '@element-plus/icons-vue'
import SettingsJsonEditor from './SettingsJsonEditor.vue'
import {
  isSameSettings,
  mergeSettingsWithDefaults,
  parseSettingsJson,
  stringifySettings
} from '../../features/settings/jsonSettings'

const props = defineProps<{
  /** Currently effective settings (defaults already merged). */
  settings: Record<string, any>
  /** Factory defaults used to backfill keys removed while editing. */
  defaults: Record<string, any>
}>()

const emit = defineEmits<{
  leave: []
  apply: [value: Record<string, any>]
}>()

const { t } = useI18n()

const editorText = ref(stringifySettings(props.settings))
const error = ref('')
const status = ref<'idle' | 'applied'>('idle')
/** Snapshot of the last object this view pushed upwards, used to ignore self-triggered updates. */
let lastEmitted: Record<string, any> | null = null

watch(() => props.settings, (value) => {
  // Ignore echo: the change originated from this editor.
  if (lastEmitted && isSameSettings(value, lastEmitted)) return
  lastEmitted = null
  status.value = 'idle'
  error.value = ''
  editorText.value = stringifySettings(value)
})

const onChange = (text: string) => {
  const result = parseSettingsJson(text)
  if (!result.ok) {
    error.value = `${t('settings.jsonInvalid')}：${result.error}`
    status.value = 'idle'
    return
  }
  error.value = ''
  const merged = mergeSettingsWithDefaults(props.defaults, result.value)
  if (isSameSettings(merged, props.settings)) {
    lastEmitted = merged
    status.value = 'idle'
    return
  }
  lastEmitted = merged
  status.value = 'applied'
  emit('apply', merged)
}

const tryLeave = () => {
  if (error.value) {
    notify.warning(t('settings.jsonLeaveBlocked'))
    return
  }
  emit('leave')
}
</script>

<style scoped>
.settings-json-view {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
  box-sizing: border-box;
}

.settings-json-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.settings-json-spacer {
  flex: 1;
}

.settings-json-status {
  font-size: 12px;
  color: var(--color-success);
}

/* 错误提示是危险语义的状态条：沿用按钮的危险令牌生成半透明底，文字在深浅主题都保持可读。 */
.settings-json-error {
  --action-face: var(--action-danger);
  --action-face-alpha: 0.18;
  --action-edge: var(--action-danger);
  --action-edge-alpha: 0.55;
  flex-shrink: 0;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-all;
  color: var(--session-error);
  background: rgb(var(--action-face) / var(--action-face-alpha));
  border: 1px solid rgb(var(--action-edge) / var(--action-edge-alpha));
  -webkit-backdrop-filter: var(--action-glass);
  backdrop-filter: var(--action-glass);
}
</style>
