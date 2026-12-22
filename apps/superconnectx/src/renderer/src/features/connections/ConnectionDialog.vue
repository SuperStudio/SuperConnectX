<template>
  <el-dialog
    v-model="visible"
    class="connection-dialog"
    :transition="animate ? undefined : { name: 'dialog-fade', css: false }"
    :title="original ? t('dialog.editConnection') : t('dialog.newConnection')"
    width="min(640px,96vw)"
    :close-on-click-modal="false"
    :show-close="!busy"
    :close-on-press-escape="!busy"
  >
    <el-tabs v-model="kind" class="protocol-tabs" @tab-change="switchKind">
      <el-tab-pane
        v-for="(protocolLabel, key) in protocols"
        :key="key"
        :disabled="!!original || busy"
        :name="key"
        :label="protocolLabel"
      />
    </el-tabs>
    <el-form label-width="110px" :disabled="busy" @submit.prevent="submit">
      <el-form-item :label="t('dialog.connectionName')" required>
        <el-input
          v-model="label"
          class="profile-name"
          :placeholder="t('dialog.namePlaceholder')"
          maxlength="64"
        />
      </el-form-item>
      <template v-if="kind === 'serial'">
        <el-form-item :label="$t('desktop.serial')" required>
          <select
            v-model="name"
            aria-label="配置串口"
            :title="name"
            :disabled="busy"
            @change="chooseSerial"
          >
            <option disabled value="">
              {{
                visiblePorts.length
                  ? '请选择串口'
                  : ports.length
                    ? '没有可显示的串口'
                    : '未检测到串口'
              }}
            </option>
            <option v-if="name && !ports.some((p) => p.path === name)" :value="name">
              {{ portLabel(name) }}（离线）
            </option>
            <option
              v-for="device in visiblePorts"
              :key="device.path"
              :value="device.path"
              :title="device.path"
            >
              {{ serialOption(device, showFriendlyName) }}
            </option>
          </select>
          <el-button @click="$emit('refresh')">{{ $t('desktop.refresh') }}</el-button>
        </el-form-item>
        <div class="serial-fields">
          <el-form-item label="波特率" required>
            <BaudRatePicker
              v-if="rates && saveRates"
              v-model="baud"
              :rates="rates"
              :save="saveRates"
              :busy="busy"
            />
            <el-input
              v-else
              v-model="baud"
              list="scx-baud-rates"
              type="number"
              min="1"
              max="4294967295"
            />
          </el-form-item>
          <el-form-item v-for="field in portFields" :key="field.key" :label="field.label">
            <select v-model="serialOptions[field.key]" :disabled="busy" :aria-label="field.label">
              <option
                v-for="{ key, label: text } in serialChoices(field)"
                :key="key"
                :value="field.key.endsWith('Bits') ? Number(key) : key"
              >
                {{ text }}
              </option>
            </select>
          </el-form-item>
          <el-form-item label="流控">
            <select v-model="serialOptions.flowControl" aria-label="流控" :disabled="busy">
              <option v-for="(text, key) in flowOptions" :key="key" :value="key">{{ text }}</option>
            </select>
          </el-form-item>
          <el-form-item v-for="item in timeoutFields" :key="item.key" :label="item.label + ' (ms)'">
            <el-input-number
              v-model="serialOptions[item.key]"
              :aria-label="item.label"
              :min="0"
              :max="60000"
              :precision="0"
              :controls="false"
            />
          </el-form-item>
          <el-form-item
            v-for="line in controlLines"
            :key="line"
            :label="line.toUpperCase() + ' 初始'"
          >
            <select
              v-model="serialOptions[line]"
              :aria-label="line.toUpperCase()"
              :disabled="busy || (line === 'rts' && serialOptions.flowControl === 'hardware')"
            >
              <option :value="null">跟随驱动</option>
              <option :value="false">低</option>
              <option :value="true">高</option>
            </select>
          </el-form-item>
          <el-form-item label="HEX 接收">
            <el-switch v-model="serialOptions.hexDisplayMode" aria-label="HEX 接收" />
          </el-form-item>
        </div>
        <p
          v-if="['mark', 'space'].includes(serialOptions.parity) || serialOptions.stopBits === 1.5"
        >
          Mark / Space 需要支持的 Windows 或 Linux 驱动，1.5 停止位需要 Windows 和 5 数据位。
        </p>
      </template>
      <template v-else-if="kind !== 'loop'">
        <el-form-item :label="t('dialog.serverAddress')" required
          ><el-input v-model="host" :placeholder="t('dialog.addressPlaceholder')"
        /></el-form-item>
        <el-form-item :label="t('dialog.port')" required
          ><el-input v-model="port" type="number" min="1" max="65535"
        /></el-form-item>
        <el-form-item v-if="kind === 'telnet'" label="编码">
          <select v-model="encoding" aria-label="Telnet 编码" :disabled="busy">
            <option v-for="(text, key) in encodings" :key="key" :value="key">{{ text }}</option>
          </select>
        </el-form-item>
        <template v-if="kind === 'ftp'">
          <el-form-item :label="$t('desktop.mode')"
            ><select v-model="ftpMode" @change="port = ftpMode === 'server' ? 2121 : 21">
              <option value="client">{{ $t('desktop.client') }}</option>
              <option value="server">{{ $t('desktop.server') }}</option>
            </select></el-form-item
          >
          <el-form-item :label="t('dialog.username')"><el-input v-model="user" /></el-form-item>
          <el-form-item v-if="ftpMode === 'server'" :label="$t('desktop.allow')"
            ><label v-for="op in ftpOps" :key="op"
              ><input v-model="permissions" type="checkbox" :value="op" />{{ op }}　</label
            ></el-form-item
          >
          <p>{{ $t('desktop.ftpHint') }}</p>
        </template>
        <template v-if="kind === 'ssh'">
          <el-form-item :label="t('dialog.username')" required
            ><el-input v-model="user"
          /></el-form-item>
          <el-form-item label="主机指纹"
            ><el-input v-model="pin" placeholder="连接前须核实 SHA256 指纹"
          /></el-form-item>
          <el-form-item :label="t('ssh.authMethod')">
            <select v-model="useKey" :disabled="busy">
              <option :value="false">连接时填写密码</option>
              <option :value="true">{{ $t('desktop.key') }}</option>
            </select>
          </el-form-item>
        </template>
      </template>
      <el-form-item v-if="kind !== 'ftp'" label="终端回滚">
        <select v-model="history" :disabled="busy" aria-label="终端回滚">
          <option :value="-1">{{ t('basicSettings.autoHistory') }}</option>
          <option v-for="n in TERMINAL_HISTORY_FIXED_TIERS" :key="n" :value="n">{{ n }} 行</option>
        </select>
      </el-form-item>
      <el-form-item v-if="connectionId && kind !== 'ssh' && kind !== 'ftp'" label="MCP 连接 ID"
        ><code style="user-select: text">{{ connectionId }}</code></el-form-item
      >
      <div v-if="error" role="alert">{{ error }}</div>
    </el-form>
    <template #footer>
      <el-button :disabled="busy" @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button class="btn-primary submit-btn" type="primary" :loading="busy" @click="submit">{{
        t('dialog.confirmSave')
      }}</el-button>
    </template>
  </el-dialog>
</template>
<script setup lang="ts">
import BaudRatePicker from './BaudRatePicker.vue'
import { serialName, serialOption } from '../../../../shared/SerialPortName'
import { serialPortTypes, type SerialPortType } from '../../../../shared/SerialPortType'
import {
  DEFAULT_TERMINAL_HISTORY,
  TERMINAL_HISTORY_FIXED_TIERS
} from '../../../../shared/TerminalHistory'
import {
  flowOptions,
  portFields,
  timeoutFields,
  controlLines,
  serialChoices
} from './serialForm'
import { encodings } from './encodings'
import { useI18n } from 'vue-i18n'
import { ElTabs, ElTabPane } from 'element-plus'
import {
  ftpOps,
  protocols,
  type ConnectionSubmission,
  type SerialConnectionParams
} from './connectionDialogModel'
import { useConnectionDialog } from './useConnectionDialog'

const { t } = useI18n()
const props = withDefaults(
  defineProps<{
    ports?: SerialPortInfo[]
    rates?: number[]
    saveRates?: (rates: number[]) => Promise<void>
    portLabel?: (path: string) => string
    serialFor?: (path: string) => Partial<SerialConnectionParams> & { baud?: number }
    showFriendlyName?: boolean
    visiblePortTypes?: SerialPortType[]
    defaultHistory?: number
  }>(),
  {
    ports: () => [],
    portLabel: serialName,
    showFriendlyName: true,
    visiblePortTypes: () => [...serialPortTypes],
    defaultHistory: DEFAULT_TERMINAL_HISTORY
  }
)
const emit = defineEmits<{
  submit: [submission: ConnectionSubmission]
  refresh: []
}>()

const {
  connectionId,
  animate,
  visible,
  busy,
  original,
  error,
  kind,
  label,
  name,
  host,
  encoding,
  user,
  pin,
  useKey,
  port,
  baud,
  history,
  serialOptions,
  ftpMode,
  permissions,
  visiblePorts,
  switchKind,
  chooseSerial,
  open,
  openEdit,
  submit,
  closeOnSuccess,
  onSaveError
} = useConnectionDialog({
  props,
  t,
  onSubmit: submission => emit('submit', submission)
})

defineExpose({ open, openEdit, closeOnSuccess, onSaveError })
</script>
<style scoped>
.serial-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.serial-fields :deep(.el-form-item__content) {
  min-width: 0;
}
.serial-fields select {
  margin-right: 0;
  width: 100%;
}
@media (max-width: 520px) {
  .serial-fields {
    grid-template-columns: 1fr;
  }
}
select {
  flex: 1;
  min-width: 0;
  margin-right: 8px;
  padding: 0 8px;
  color: var(--text-primary);
  background: var(--bg-input);
  border: 1px solid var(--border-input);
  border-radius: 4px;
}
</style>
