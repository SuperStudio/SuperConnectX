<template>
  <div class="settings-page">
    <!-- JSON 编辑模式：直接编辑 settings.json，再次点击切换回表单 -->
    <SettingsJsonView
      v-if="jsonMode"
      :settings="settings"
      :defaults="defaultSettings"
      @leave="jsonMode = false"
      @apply="applyJsonSettings"
      @reset="resetSettings"
    />

    <!-- 设置内容区 -->
    <SettingsLayout
      v-else
      v-model="activeCategory"
      :categories="visibleCategories"
      :fill-panel="activeCategory === 'syntax'"
    >
      <template #header>
        <div class="settings-search-bar" @keydown.esc.stop="clearSettingsSearch">
          <SearchInput :placeholder="t('settings.search')" @search="onSettingsSearch" />
          <span v-if="isFiltering" class="settings-search-count">
            {{ t('settings.resultCount', { count: searchResultCount }) }}
          </span>
          <el-button class="btn-primary path-btn json-mode-toggle" size="small" @click="jsonMode = true">
            <el-icon><EditPen /></el-icon>{{ t('settings.editJson') }}
          </el-button>
        </div>
      </template>

      <template #category="{ category }">
        <span class="nav-item-label">{{ category.label }}</span>
        <span v-if="isFiltering" class="nav-badge">{{ settingsFilter.countByCategory(category.key) }}</span>
      </template>

      <template #footer>
          <el-button class="scx-button" size="small" @click="resetSettings">{{ t('settings.reset') }}</el-button>
      </template>

      <div>
        <!-- 基本设置 -->
        <div v-if="activeCategory === 'basic'" class="settings-group">
          <!-- 基本配置 -->
          <SettingGroup id="basic.config" :title="t('basicSettings.title')">
            <SettingItem id="basic.language">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.language') }}</span>
              </div>
              <select v-model="settings.language" style="width: 120px">
                <option value="zh-CN">{{ t('languages.zh-CN') }}</option>
                <option value="en-US">{{ t('languages.en-US') }}</option>
              </select>
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.minimizeToTray')" id="basic.minimizeToTray">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.minimizeToTray') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.minimizeToTray" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.preventSleep')" id="basic.preventSleep">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.preventSleep') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.preventSleep" />
            </SettingItem>
            <SettingItem id="basic.terminalHistoryLines">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.terminalHistoryLines') }}</span>
                <span class="label-desc">{{ t('basicSettings.terminalHistoryLinesDesc') }}</span>
              </div>
              <select
                v-model="settings.terminalHistoryLines"
                style="width: 120px"
                aria-label="终端回滚行数"
              >
                <option v-if="props.store" :value="-1">{{ t('basicSettings.autoHistory') }}</option>
                <option v-for="n in TERMINAL_HISTORY_FIXED_TIERS" :key="n" :value="n">{{ String(n) }}</option>
              </select>
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.maxDisplayText')" id="basic.maxDisplayText">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.maxDisplayText') }}</span>
                <span class="label-desc">{{ t('basicSettings.maxDisplayTextDesc') }}</span>
              </div>
              <div class="slider-control">
                <el-slider
                  v-model="settings.maxDisplayText"
                  :min="1"
                  :max="100"
                  :step="1"
                  :show-tooltip="false"
                  style="width: 120px"
                />
                <span class="slider-value">{{ settings.maxDisplayText }} MB</span>
              </div>
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.autoCheckUpdate')" id="basic.autoCheckUpdate">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoCheckUpdate') }}</span>
                <span class="label-desc">{{ t('basicSettings.autoCheckUpdateDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoCheckUpdate" />
            </SettingItem>
          </SettingGroup>

          <!-- 显示 -->
          <SettingGroup id="basic.display" :title="t('basicSettings.display')">
            <SettingItem v-if="!props.enabled || props.enabled('basic.autoScrollToast')" id="basic.autoScrollToast">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollToast') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoScrollToast" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.notificationDuration')" id="basic.notificationDuration">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.notificationDuration') }}</span>
                <span class="label-desc">{{ t('basicSettings.notificationDurationDesc') }}</span>
              </div>
              <select v-model="settings.notificationDuration" style="width: 120px">
                <option :value="0">{{ t('basicSettings.notificationPermanent') }}</option>
                <option :value="1000">{{ t('basicSettings.notificationOneSecond') }}</option>
                <option :value="3000">{{ t('basicSettings.notificationThreeSeconds') }}</option>
                <option :value="5000">{{ t('basicSettings.notificationFiveSeconds') }}</option>
              </select>
            </SettingItem>
            <SettingItem id="basic.autoScrollOnFocus">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollOnFocus') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoScrollOnFocus" />
            </SettingItem>
            <SettingItem id="basic.autoScrollAfterSend">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollAfterSend') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoScrollAfterSend" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.autoScrollOnWheel')" id="basic.autoScrollOnWheel">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollOnWheel') }}</span>
                <span class="label-desc">{{ t('basicSettings.autoScrollOnWheelDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoScrollOnWheel" />
            </SettingItem>
            <SettingItem id="basic.clearInputAfterSend">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.clearInputAfterSend') }}</span>
                <span class="label-desc">{{ t('basicSettings.clearInputAfterSendDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.clearInputAfterSend" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.sendDisplayText')" id="basic.sendDisplayText">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.sendDisplayText') }}</span>
                <span class="label-desc">{{ t('basicSettings.sendDisplayTextDesc') }}</span>
              </div>
              <el-input
                v-model="settings.sendDisplayText"
                size="small"
                style="width: 200px"
                :placeholder="defaultSettings.sendDisplayText || 'SEND>>>>>>>>>>>>>'"
                :spellcheck="false"
              />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.recvDisplayText')" id="basic.recvDisplayText">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.recvDisplayText') }}</span>
                <span class="label-desc">{{ t('basicSettings.recvDisplayTextDesc') }}</span>
              </div>
              <el-input
                v-model="settings.recvDisplayText"
                size="small"
                style="width: 200px"
                :placeholder="defaultSettings.recvDisplayText || ''"
                :spellcheck="false"
              />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.confirmCloseWithActiveConnections')" id="basic.confirmCloseWithActiveConnections">
              <div class="setting-label">
                <span class="label-text">{{
                  t('basicSettings.confirmCloseWithActiveConnections')
                }}</span>
                <span class="label-desc">{{
                  t('basicSettings.confirmCloseWithActiveConnectionsDesc')
                }}</span>
              </div>
              <el-switch
                class="terminal-switch"
                v-model="settings.confirmCloseWithActiveConnections"
              />
            </SettingItem>
          </SettingGroup>

        </div>

        <!-- 串口设置 -->
        <div v-else-if="activeCategory === 'serial'" class="settings-group">
          <SettingGroup id="serial.general" :title="t('serialSettings.title')">
            <SettingItem id="serial.supportedBaudRates">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.supportedBaudRates') }}</span>
              </div>
              <div class="baudrate-tags">
                <el-tag
                  v-for="rate in settings.supportedBaudRates"
                  :key="rate"
                  closable
                  size="small"
                  effect="dark"
                  @close="removeBaudRate(rate)"
                  class="baudrate-tag"
                >
                  {{ rate }}
                </el-tag>
                <el-input
                  v-if="addingBaudRate"
                  ref="baudRateInputRef"
                  v-model="newBaudRate"
                  size="small"
                  style="width: 80px"
                  :spellcheck="false"
                  @keyup.enter="confirmAddBaudRate"
                  @blur="confirmAddBaudRate"
                />
                <el-button v-else size="small" class="scx-button" @click="startAddBaudRate">+ {{ t('serialSettings.addNew') }}</el-button>
              </div>
            </SettingItem>
            <SettingItem id="serial.visiblePortTypes">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.visiblePortTypes') }}</span>
              </div>
              <el-checkbox-group v-model="settings.visiblePortTypes" :aria-label="t('serialSettings.visiblePortTypes')">
                <el-checkbox value="usb">USB</el-checkbox>
                <el-checkbox value="bluetooth">{{ t('sidebar.bluetooth') }}</el-checkbox>
                <el-checkbox value="virtual">{{ t('sidebar.virtual') }}</el-checkbox>
                <el-checkbox value="none">{{ t('serialSettings.otherPorts') }}</el-checkbox>
              </el-checkbox-group>
            </SettingItem>
            <SettingItem id="serial.showPortType">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.showPortType') }}</span>
                <span class="label-desc">{{ t('serialSettings.showPortTypeDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.showPortType" />
            </SettingItem>
            <SettingItem id="serial.showFriendlyName">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.showFriendlyName') }}</span>
                <span class="label-desc">{{ t('serialSettings.showFriendlyNameDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.showSerialPortFriendlyName" />
            </SettingItem>
            <SettingItem id="serial.showPortDetails">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.showPortDetails') }}</span>
                <span class="label-desc">{{ t('serialSettings.showPortDetailsDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.showSerialPortDetails" />
            </SettingItem>
          </SettingGroup>
        </div>

        <!-- 日志 -->
        <div v-else-if="activeCategory === 'log'" class="settings-group">
          <SettingGroup id="log.general" :title="t('logSettings.title')">
            <p v-if="props.store">以下设置用于新建的串口会话和勾选日志的网络会话。日志包含收发内容，请勿发送敏感信息。原始接收录制单独开启。</p>
            <SettingItem id="log.enableLogStorage">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.enableLogStorage') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.enableLogStorage" />
            </SettingItem>
            <template v-if="settings.enableLogStorage">
            <SettingItem id="log.logSplit">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logSplit') }}</span>
                <span class="label-desc">{{ t('logSettings.logSplitDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.logSplit" />
            </SettingItem>
            <SettingItem id="log.logSplitSize">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logSplitSize') }}</span>
                <span class="label-desc">{{ t('logSettings.logSplitSizeDesc') }}</span>
              </div>
              <div class="slider-control">
                <el-slider
                  v-model="settings.logSplitSize"
                  :disabled="!settings.logSplit"
                  :min="1"
                  :max="100"
                  :step="1"
                  :show-tooltip="false"
                  style="width: 120px"
                />
                <span class="slider-value">{{ settings.logSplitSize }} MB</span>
              </div>
            </SettingItem>
            <SettingItem id="log.logWriteInterval">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logWriteInterval') }}</span>
                <span class="label-desc">{{ t('logSettings.logWriteIntervalDesc') }}</span>
              </div>
              <select v-model="logWriteIntervalSelection" style="width: 140px" @change="handleLogWriteIntervalChange(logWriteIntervalSelection)">
                <option :value="0">{{ t('logSettings.writeIntervalImmediate') }}</option>
                <option :value="100">100 ms</option>
                <option :value="500">500 ms</option>
                <option :value="1000">1 s</option>
                <option :value="2000">2 s</option>
                <option :value="5000">5 s</option>
                <option :value="10000">10 s</option>
              </select>
            </SettingItem>
            <SettingItem id="log.logPath">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logPath') }}</span>
              </div>
              <div class="path-input-wrapper">
                <el-input v-model="settings.logPath" :readonly="!!props.store" size="small" :placeholder="t('logSettings.logPathPlaceholder')" class="path-input" :spellcheck="false" />
                <el-button v-if="props.store && settings.logPath" size="small" @click="settings.logPath=''">默认</el-button>
                <el-button size="small" @click="selectLogDir" class="btn-primary path-btn">{{ t('logSettings.selectDir') }}</el-button>
              </div>
            </SettingItem>
            <div v-if="!props.store" class="setting-item filename-hint-item">
              <div class="filename-hint">
                <span class="hint-title">{{ t('logSettings.dirNameHint') }}</span>
              </div>
            </div>
            <SettingItem id="log.logFileName">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logFileName') }}</span>
              </div>
              <el-input v-model="settings.logFileName" size="small" :placeholder="t('logSettings.logFileNamePlaceholder')" style="width: 280px" :spellcheck="false" />
            </SettingItem>
            <div v-if="!props.enabled || props.enabled('log.logFileName')" class="setting-item filename-hint-item">
              <div class="filename-hint">
                <span class="hint-title">{{ t('logSettings.fileNameHint') }}:</span>
                <div class="hint-grid">
                  <span class="hint-tag"><code>%C</code> {{ t('logSettings.hintC') }}</span>
                  <span class="hint-tag"><code>%R</code> {{ t('logSettings.hintR') }}</span>
                  <span class="hint-tag"><code>%Y</code> {{ t('logSettings.hintY') }}</span>
                  <span class="hint-tag"><code>%M</code> {{ t('logSettings.hintM') }}</span>
                  <span class="hint-tag"><code>%D</code> {{ t('logSettings.hintD') }}</span>
                  <span class="hint-tag"><code>%h</code> {{ t('logSettings.hintH') }}</span>
                  <span class="hint-tag"><code>%m</code> {{ t('logSettings.hintm') }}</span>
                  <span class="hint-tag"><code>%s</code> {{ t('logSettings.hints') }}</span>
                  <span class="hint-tag"><code>%f</code> {{ t('logSettings.hintf') }}</span>
                </div>
                <span class="hint-subtitle">{{ t('logSettings.fileNameHintPad') }}: <code>%MM</code> <code>%DD</code> <code>%hh</code> <code>%mm</code> <code>%ss</code> <code>%fff</code></span>
              </div>
            </div>
            <SettingItem id="log.maxLogAgeDays">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.maxLogAgeDays') }}</span>
                <span class="label-desc">{{ t('logSettings.maxLogAgeDaysDesc') }}</span>
              </div>
              <select v-model="settings.maxLogAgeDays" style="width: 120px">
                <option :value="0">{{ t('logSettings.noLimit') }}</option>
                <option :value="7">7d</option>
                <option :value="30">30d</option>
                <option :value="90">90d</option>
                <option :value="180">180d</option>
                <option :value="365">365d</option>
              </select>
            </SettingItem>
            <SettingItem id="log.maxLogCount">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.maxLogCount') }}</span>
                <span class="label-desc">{{ t('logSettings.maxLogCountDesc') }}</span>
              </div>
              <select v-model="settings.maxLogCount" style="width: 120px">
                <option :value="0">{{ t('logSettings.noLimit') }}</option>
                <option :value="50">50</option>
                <option :value="100">100</option>
                <option :value="200">200</option>
                <option :value="500">500</option>
              </select>
            </SettingItem>
            <SettingItem id="log.exportTimeRange">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.exportTimeRange') }}</span>
                <span class="label-desc">{{ t('logSettings.exportTimeRangeDesc') }}</span>
              </div>
              <select v-model="settings.exportTimeRange" style="width: 120px">
                <option :value="0">{{ t('logSettings.exportAll') }}</option>
                <option :value="1">1h</option>
                <option :value="6">6h</option>
                <option :value="24">24h</option>
                <option :value="168">{{ t('logSettings.days').replace('{n}', '7') }}</option>
              </select>
            </SettingItem>
            <SettingItem id="log.cleanupNow">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.cleanupNow') }}</span>
                <span class="label-desc">{{ t('logSettings.cleanupNowDesc') }}</span>
              </div>
              <el-button
                size="small"
                class="btn-danger"
                @click="handleCleanupLogs"
                :loading="isCleaningUp || isSavingSettings"
                :disabled="isCleaningUp || isSavingSettings"
              >
                {{ t('logSettings.cleanupButton') }}
              </el-button>
            </SettingItem>
            </template>
          </SettingGroup>
        </div>

        <!-- 语法高亮 -->
        <div
          v-else-if="activeCategory === 'syntax'"
          v-show="isSettingVisible('syntax.rules')"
          class="settings-group syntax-embed-group"
        >
          <SyntaxHighlightPage
            v-if="props.store?.syntaxMatches && settings.syntaxRuleGroups"
            :initial="settings.syntaxRuleGroups"
            :match="props.store.syntaxMatches"
            @save="settings.syntaxRuleGroups = $event"
          />
        </div>

        <!-- 命令历史 -->
        <div v-else-if="activeCategory === 'history'" class="settings-group">
          <SettingGroup id="history.general" :title="t('historySettings.title')">
            <SettingItem id="history.showCommandHistory">
              <div class="setting-label">
                <span class="label-text">{{ t('historySettings.showCommandHistory') }}</span>
                <span class="label-desc">{{ t('historySettings.showCommandHistoryDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.showCommandHistory" />
            </SettingItem>
            <SettingItem id="history.commandHistoryMaxCount">
              <div class="setting-label">
                <span class="label-text">{{ t('historySettings.commandHistoryMaxCount') }}</span>
                <span class="label-desc">{{ t('historySettings.commandHistoryMaxCountDesc') }}</span>
              </div>
              <div class="slider-control">
                <el-slider
                  v-model="commandHistoryMaxCountSelection"
                  :min="1"
                  :max="1000"
                  :step="1"
                  :show-tooltip="false"
                  style="width: 120px"
                  @change="handleCommandHistoryMaxCountChange"
                />
                <span class="slider-value">
                  {{ commandHistoryMaxCountSelection }}
                  {{ t('historySettings.commandHistoryMaxCountUnit') }}
                </span>
              </div>
            </SettingItem>
          </SettingGroup>
        </div>

        <!-- 备份与恢复 -->
        <div v-else-if="activeCategory === 'backup'" class="settings-group">
          <SettingGroup id="backup.create" :title="t('basicSettings.backup')">
            <SettingItem id="backup.manualBackup">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.manualBackup') }}</span>
                <span class="label-desc">{{ t('basicSettings.manualBackupDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" style="width: auto !important" @click="handleManualBackup">
                {{ t('basicSettings.manualBackup') }}
              </el-button>
            </SettingItem>
            <SettingItem id="backup.autoBackup">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoBackup') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="settings.autoBackup" />
            </SettingItem>
            <SettingItem id="backup.backupInterval" v-if="settings.autoBackup">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.backupInterval') }}</span>
                <span class="label-desc">
                  <template v-if="nextBackupDate">
                    {{ t('basicSettings.nextBackupDate') }}：
                    <span class="next-backup-value" :class="{ today: nextBackupDate === todayStr }">
                      {{ nextBackupDate === todayStr ? t('basicSettings.nextBackupDateToday') : nextBackupDate }}
                    </span>
                  </template>
                </span>
              </div>
              <select v-model="settings.backupInterval" style="width: 100px" @change="refreshNextBackupDate">
                <option :value="1">{{ `1 ${t('basicSettings.day')}` }}</option>
                <option :value="3">{{ `3 ${t('basicSettings.day')}` }}</option>
                <option :value="7">{{ `7 ${t('basicSettings.day')}` }}</option>
                <option :value="15">{{ `15 ${t('basicSettings.day')}` }}</option>
                <option :value="30">{{ `30 ${t('basicSettings.day')}` }}</option>
                <option :value="60">{{ `60 ${t('basicSettings.day')}` }}</option>
                <option :value="180">{{ `180 ${t('basicSettings.day')}` }}</option>
              </select>
            </SettingItem>
          </SettingGroup>

          <!-- 恢复 -->
          <SettingGroup id="backup.restore" :title="t('basicSettings.restore')">
            <div class="setting-item restore-header-item">
              <div class="setting-label">
                <span class="label-text">
                  {{ t('basicSettings.restoreList') }}
                  <span class="backup-list-count">({{ backupList.length }})</span>
                </span>
                <span class="label-desc">{{ t('basicSettings.restoreListDesc') }}</span>
              </div>
              <el-button class="scx-button" icon="Refresh" @click="refreshBackupList" size="small">
                {{ t('common.refresh') }}
              </el-button>
            </div>
            <div v-if="backupList.length === 0" class="no-backups">
              {{ t('basicSettings.noBackups') }}
            </div>
            <div v-else class="backup-list">
              <div
                v-for="item in backupList"
                :key="item.date"
                class="backup-item"
                :class="{ selected: selectedBackup === item.date }"
                @click="selectedBackup = item.date"
              >
                <div class="backup-date">{{ item.date }}</div>
                <div class="backup-size">{{ formatSize(item.size) }}</div>
              </div>
            </div>
            <div v-if="backupList.length > 0" class="restore-action">
              <el-button
                size="small"
                :disabled="!selectedBackup"
                @click="handleRestoreBackup"
                class="btn-primary"
              >
                {{ t('basicSettings.restoreBtn') }}
              </el-button>
            </div>
          </SettingGroup>

        </div>

        <!-- MCP -->
        <div v-else-if="activeCategory === 'mcp'" class="settings-group">
          <SettingGroup id="mcp.service" :title="t('mcpSettings.serviceTitle')">
            <SettingItem id="mcp.enable">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.enable') }}</span>
                <span class="label-desc">{{ t('mcpSettings.enableDesc') }}</span>
              </div>
              <el-switch class="terminal-switch" v-model="mcpSettings.enabled" @change="saveMcpSettings" />
            </SettingItem>
            <SettingItem id="mcp.port">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.port') }}</span>
                <span class="label-desc">{{ t('mcpSettings.portDesc') }}</span>
              </div>
              <el-input-number v-model="mcpSettings.port" :min="1024" :max="65535" size="small" @change="saveMcpSettings" />
            </SettingItem>
            <SettingItem id="mcp.accessMode">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.accessMode') }}</span>
                <span class="label-desc">{{ t('mcpSettings.accessModeDesc') }}</span>
              </div>
              <el-radio-group class="mode-radio-group" v-model="mcpSettings.accessMode" size="small" @change="saveMcpSettings">
                <el-radio-button label="read-only">{{ t('mcpSettings.modeReadOnly') }}</el-radio-button>
                <el-radio-button label="read-write">{{ t('mcpSettings.modeReadWrite') }}</el-radio-button>
                <el-radio-button label="full">{{ t('mcpSettings.modeFull') }}</el-radio-button>
              </el-radio-group>
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('mcp.allowExport')" id="mcp.allowExport">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.allowExport') }}</span>
                <span class="label-desc">{{ t('mcpSettings.allowExportDesc') }}</span>
              </div>
              <el-switch
                class="terminal-switch"
                v-model="mcpSettings.allowExport"
                :disabled="mcpSettings.accessMode !== 'full'"
                @change="saveMcpSettings"
              />
            </SettingItem>
            <SettingItem id="mcp.status">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.status') }}</span>
              </div>
              <el-tag size="small" effect="dark" class="mcp-status-tag" :class="{ 'is-enabled': mcpStatus.enabled }">
                {{ mcpStatus.enabled ? t('mcpSettings.statusRunning') : t('mcpSettings.statusDisabled') }}
              </el-tag>
            </SettingItem>
          </SettingGroup>

          <SettingGroup id="mcp.access" :title="t('mcpSettings.accessTitle')">
            <SettingItem id="mcp.endpoint">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.endpoint') }}</span>
                <span class="label-desc">{{ t('mcpSettings.endpointDesc') }}</span>
              </div>
              <div class="path-input-wrapper">
                <el-input :model-value="mcpConfig.endpoint || t('mcpSettings.endpointDisabled')" readonly size="small" class="path-input mcp-path-input" />
                <el-button size="small" class="btn-primary path-btn" :disabled="!mcpConfig.endpoint" @click="copyMcpConfig">{{ t('mcpSettings.copy') }}</el-button>
              </div>
            </SettingItem>
            <SettingItem id="mcp.token" v-if="mcpConfig.token">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.token') }}</span>
                <span class="label-desc">{{ t('mcpSettings.tokenDesc') }}</span>
              </div>
              <div class="path-input-wrapper">
                <el-input type="password" :model-value="mcpConfig.token" readonly size="small" show-password class="path-input mcp-path-input" />
                <el-button size="small" class="btn-primary path-btn" @click="copyMcpConfig">{{ t('mcpSettings.copy') }}</el-button>
              </div>
            </SettingItem>
            <SettingItem id="mcp.rotateToken">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.rotateToken') }}</span>
                <span class="label-desc">{{ t('mcpSettings.rotateTokenDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" style="width: auto !important" :disabled="!mcpStatus.enabled" @click="rotateMcpToken">
                {{ t('mcpSettings.rotateTokenButton') }}
              </el-button>
            </SettingItem>
            <SettingItem id="mcp.refreshTokenOnRestart">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.refreshTokenOnRestart') }}</span>
                <span class="label-desc">{{ t('mcpSettings.refreshTokenOnRestartDesc') }}</span>
              </div>
              <el-switch v-model="mcpSettings.refreshTokenOnRestart" @change="saveMcpSettings" />
            </SettingItem>
            <SettingItem id="mcp.refresh">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.refresh') }}</span>
                <span class="label-desc">{{ t('mcpSettings.refreshDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" style="width: auto !important" @click="loadMcpConfig">{{ t('mcpSettings.refreshButton') }}</el-button>
            </SettingItem>
            <SettingItem id="mcp.importTemplate">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.importTemplate') }}</span>
                <span class="label-desc">{{ t('mcpSettings.importTemplateDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" style="width: auto !important" @click="importMcpTemplate">{{ t('mcpSettings.importTemplateButton') }}</el-button>
            </SettingItem>
          </SettingGroup>

          <SettingGroup id="mcp.skill" :title="t('mcpSettings.skillTitle')">
            <SettingItem id="mcp.installSkill">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.installSkill') }}</span>
                <span class="label-desc">{{ t('mcpSettings.installSkillDesc') }}</span>
              </div>
              <div class="path-input-wrapper">
                <el-button size="small" class="btn-primary path-btn" @click="installMcpSkill">{{ t('mcpSettings.installSkillButton') }}</el-button>
                <el-button size="small" class="btn-primary path-btn" @click="copySkillGitCommand">{{ t('mcpSettings.copyGitCommand') }}</el-button>
                <el-button size="small" class="btn-primary path-btn" @click="copyCliInstallCommand">{{ t('mcpSettings.copyCliCommand') }}</el-button>
              </div>
            </SettingItem>
            <SettingItem id="mcp.installTargets" v-if="mcpSkillInfo.targets.length">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.installTargets') }}</span>
                <span class="label-desc">{{ t('mcpSettings.installTargetsDesc') }}</span>
              </div>
              <el-input
                :model-value="mcpSkillInfo.targets.map((item) => item.path).join(' | ')"
                readonly
                size="small"
                class="mcp-path-input mcp-path-input-wide"
              />
            </SettingItem>
          </SettingGroup>
        </div>

        <!-- 搜索态：全部无命中时的空态（无命中的分类已从导航隐藏） -->
        <div v-if="isFiltering && searchResultCount === 0" class="settings-search-empty">
          <p class="empty-text">{{ t('settings.noResults') }}</p>
        </div>
      </div>
    </SettingsLayout>

  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent, ref, watch, onMounted, onUnmounted, nextTick, computed, h } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { EditPen } from '@element-plus/icons-vue'
import { setLocale } from '../locales'
import SearchInput from './SearchInput.vue'
import SettingGroup from './settings/SettingGroup.vue'
import SettingItem from './settings/SettingItem.vue'
import SettingsJsonView from './settings/SettingsJsonView.vue'
import SettingsLayout from '@superx/foundation/settings/SettingsLayout.vue'
import { SettingsRegistry } from '@superx/foundation/settings/SettingsRegistry'
import { useSerializedSettingsSave } from '@superx/foundation/settings/useSerializedSettingsSave'
import { provideSettingsFilter } from '../features/settings/settingsFilterContext'

const SyntaxHighlightPage = defineAsyncComponent(() => import('./SyntaxHighlightPage.vue'))

const { t } = useI18n()

// 设置搜索：提供过滤上下文，由 SettingGroup / SettingItem 消费
// 不同宿主共享表单、搜索和序列化保存逻辑。仅展示当前宿主可执行的选项。
import {parseBaud} from '../features/connections/serialForm'
import { TERMINAL_HISTORY_FIXED_TIERS } from '../../../shared/TerminalHistory'
const props = defineProps<{
  mcp?: Pick<Window['mcpApi'],'getSkillInstallInfo'|'rotateToken'|'saveSettings'> & {
    status: () => Promise<{ settings: Awaited<ReturnType<Window['mcpApi']['getSettings']>>; enabled: boolean; endpoint: string|null; token:string|null }>
    importTemplate: () => Promise<{name:string;version:number}|undefined>
    installSkill: () => Promise<{installed: Array<{path:string}>}>
  }
  store?: Pick<Window['storageApi'], 'getBackupList'|'getNextBackupDate'|'restoreBackup'|'performBackup'|'getSettings' | 'getDefaultSettings' | 'saveSettings' | 'getAppSettings' | 'saveAppSettings'> & {
    cleanupLogs:Window['connectApi']['cleanupLogs']
    chooseLogDirectory:()=>Promise<string|null>
    syntaxMatches?: (rules:unknown[],lines:string[])=>Promise<number[][]>
  }
  enabled?: (id: string) => boolean
}>()
const storage = props.store ?? window.storageApi
const settingsFilter = provideSettingsFilter(t, props.enabled)
const isFiltering = computed(() => settingsFilter.isFiltering.value)
const searchResultCount = computed(() => settingsFilter.resultCount.value)
const isSettingVisible = (id: string) => settingsFilter.isVisible(id)
const clearSettingsSearch = () => settingsFilter.clear()

/** false = 表单视图，true = JSON 编辑视图 */
const jsonMode = ref(false)

const activeCategory = ref('basic')

// 标记：是否已通过事件切换到指定分类（避免 loadActiveCategory 覆盖）
let pendingCategorySwitch: string | null = null

// 加载上次选中的设置分类
const loadActiveCategory = async () => {
  try {
    const appSettings = await storage.getAppSettings()
    // 如果有 pending 切换，优先使用 pending 值
    if (pendingCategorySwitch) {
      activeCategory.value = pendingCategorySwitch
      pendingCategorySwitch = null
    } else if (appSettings?.settingsActiveCategory) {
      activeCategory.value = appSettings.settingsActiveCategory
    }
  } catch {
    // ignore
  }
}

// 保存选中的设置分类
const saveActiveCategory = async () => {
  try {
    const currentSettings = await storage.getAppSettings()
    await storage.saveAppSettings({
      ...currentSettings,
      settingsActiveCategory: activeCategory.value
    })
  } catch {
    // ignore
  }
}

const settingsRegistry = new SettingsRegistry()
settingsRegistry.register({ key: 'basic', getLabel: () => t('settingsNav.basic'), order: 0 })
settingsRegistry.register({ key: 'serial', getLabel: () => t('settingsNav.serial'), order: 10 })
settingsRegistry.register({ key: 'log', getLabel: () => t('settingsNav.log'), order: 20 })
settingsRegistry.register({ key: 'syntax', getLabel: () => t('settingsNav.syntax'), order: 30 })
settingsRegistry.register({ key: 'history', getLabel: () => t('settingsNav.history'), order: 40 })
settingsRegistry.register({ key: 'backup', getLabel: () => t('settingsNav.backup'), order: 50 })
settingsRegistry.register({ key: 'mcp', getLabel: () => t('settingsNav.mcp'), order: 60 })
/** 搜索时左侧导航只保留有命中的分类 */
const visibleCategories = computed(() => {
  const all = settingsRegistry.getCategories().filter(c => !props.enabled || props.enabled(c.key))
  if (!isFiltering.value) return all
  return all.filter((c) => settingsFilter.countByCategory(c.key) > 0)
})

const onSettingsSearch = (value: string) => {
  settingsFilter.setQuery(value)
  // 当前分类无命中时自动切到第一个有命中的分类，避免右侧空白
  if (settingsFilter.isFiltering.value && settingsFilter.countByCategory(activeCategory.value) === 0) {
    const first = visibleCategories.value[0]
    if (first) activeCategory.value = first.key
  }
}

// 默认配置从后端获取
const defaultSettings = ref<Record<string, any>>({})

const settings = ref<Record<string, any>>({})
let isLoading = true
// 日志落盘间隔下拉的本地值：“立即写入”需要二次确认后才写回 settings
const logWriteIntervalSelection = ref<number>(10 * 1000)
const commandHistoryMaxCountSelection = ref(10)
const mcpStatus = ref({ enabled: false, port: null as number | null, endpoint: null as string | null })
const mcpConfig = ref({ endpoint: null as string | null, token: null as string | null })
const mcpSettings = ref({ enabled: false, port: 32180, accessMode: 'read-only' as 'read-only' | 'read-write' | 'full', refreshTokenOnRestart:true, allowExport: false })
const mcpSkillInfo = ref({
  targets: [] as Array<{ id: string; path: string }>,
  commands: { gitClone: '', cliInstall: '', symlink: '' }
})

const loadMcpConfig = async () => {
  try {
    if (props.mcp) {
      const {settings,enabled,endpoint,token} = await props.mcp.status()
      mcpSettings.value={refreshTokenOnRestart:true,...settings,enabled}
      mcpStatus.value={enabled,endpoint,port:enabled?settings.port:null}
      mcpConfig.value={endpoint,token}
      mcpSkillInfo.value=await props.mcp.getSkillInstallInfo()
      return
    }
    mcpSettings.value = {refreshTokenOnRestart:true,...await window.mcpApi.getSettings()}
    mcpStatus.value = await window.mcpApi.getStatus()
    mcpConfig.value = await window.mcpApi.getClientConfig()
    mcpSkillInfo.value = await (props.mcp ?? window.mcpApi).getSkillInstallInfo()
  } catch (e) { if(props.mcp) ElMessage.error(String(e)) }
}
const saveMcpSettings = async () => {
  try {
    // Vue ref values are reactive proxies and cannot cross Electron's structured-clone IPC boundary.
    const payload = {
      enabled: Boolean(mcpSettings.value.enabled),
      port: Number(mcpSettings.value.port),
      accessMode: mcpSettings.value.accessMode,
      refreshTokenOnRestart:mcpSettings.value.refreshTokenOnRestart,
      allowExport: Boolean(mcpSettings.value.allowExport)
    }
    await (props.mcp ?? window.mcpApi).saveSettings(payload)
    await loadMcpConfig()
    ElMessage.success(t('mcpSettings.saved'))
  } catch (error) {
    await loadMcpConfig()
    ElMessage.error(String(error))
  }
}
const importMcpTemplate = async () => {
  try {
    if (props.mcp) {
      const template=await props.mcp.importTemplate()
      if(template) ElMessage.success(t('mcpSettings.templateImported', { name: template.name, version: template.version }))
      return
    }
    const result = await window.dialogApi.openFileDialog({ properties: ['openFile'], filters: [{ name: 'MCP Template', extensions: ['json'] }] })
    const filePath = result?.filePaths?.[0]
    if (!filePath) return
    const template = await window.mcpApi.importTemplate(filePath)
    ElMessage.success(t('mcpSettings.templateImported', { name: template.name, version: template.version }))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('mcpSettings.templateImportFailed'))
  }
}
const copyMcpConfig = async () => {
  if (!mcpConfig.value.endpoint || !mcpConfig.value.token) return
  await navigator.clipboard.writeText(JSON.stringify({ endpoint: mcpConfig.value.endpoint, token: mcpConfig.value.token }, null, 2))
  ElMessage.success(t('mcpSettings.configCopied'))
}
const rotateMcpToken = async () => {
  try {
    await ElMessageBox.confirm(t('mcpSettings.rotateConfirm'), t('mcpSettings.rotateTitle'), { type: 'warning' })
    const token = await (props.mcp ?? window.mcpApi).rotateToken()
    if (token) {
      mcpConfig.value.token = token
      ElMessage.success(t('mcpSettings.rotateSuccess'))
    }
  } catch { /* cancelled */ }
}
const installMcpSkill = async () => {
  try {
    const result = await (props.mcp ?? window.mcpApi).installSkill()
    mcpSkillInfo.value = await (props.mcp ?? window.mcpApi).getSkillInstallInfo()
    ElMessage.success(t('mcpSettings.skillInstalled', { paths: result.installed.map((item) => item.path).join(' , ') }))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('mcpSettings.skillInstallFailed'))
  }
}
const copySkillGitCommand = async () => {
  if (!mcpSkillInfo.value.commands.gitClone) mcpSkillInfo.value = await (props.mcp ?? window.mcpApi).getSkillInstallInfo()
  await navigator.clipboard.writeText(mcpSkillInfo.value.commands.gitClone)
  ElMessage.success(t('mcpSettings.gitCopied'))
}
const copyCliInstallCommand = async () => {
  if (!mcpSkillInfo.value.commands.cliInstall) mcpSkillInfo.value = await (props.mcp ?? window.mcpApi).getSkillInstallInfo()
  await navigator.clipboard.writeText(mcpSkillInfo.value.commands.cliInstall)
  ElMessage.success(t('mcpSettings.cliCopied'))
}

const loadDefaultSettings = async () => {
  try {
    const data = await storage.getDefaultSettings()
    if (data && typeof data === 'object') {
      defaultSettings.value = data
    }
  } catch (error) {
    console.error(t('common.loadFailed'), error)
  }
}

const loadSettings = async () => {
  try {
    const data = await storage.getSettings()
    if (data && typeof data === 'object') {
      settings.value = { ...defaultSettings.value, ...data }
      // 兼容旧版使用 logSplitSize=0 表示“不分片”的配置。
      if (settings.value.logSplitSize === 0) {
        settings.value.logSplit = false
        settings.value.logSplitSize = defaultSettings.value.logSplitSize || 20
      }
      if (props.store) await nextTick()
      isLoading = false
    }
  } catch (error) {
    console.error(t('common.loadFailed'), error)
  }
}

const serializedSettingsSave = useSerializedSettingsSave((plainSettings) => storage.saveSettings(plainSettings))
const isSavingSettings = ref(0)

/** JSON 编辑模式：编辑器内容解析通过后整体替换，由 deep watch 负责落盘与广播 */
const applyJsonSettings = (value: Record<string, any>) => {
  settings.value = value
}

const saveSettings = async (): Promise<boolean> => {
  isSavingSettings.value++
  try {
    const saved = await serializedSettingsSave.save(settings.value)
    if (!saved) throw new Error('Settings save returned false')
    const plainSettings = JSON.parse(JSON.stringify(settings.value))
    window.dispatchEvent(new CustomEvent('settings-updated', { detail: plainSettings }))
    // 通知主进程设置更新（用于防止屏幕息屏功能）
    window.toolApi?.notifySettingsUpdate(plainSettings)
    return true
  } catch (error) {
    console.error(t('common.saveFailed'), error)
    return false
  } finally {
    isSavingSettings.value--
  }
}

// 日志落盘间隔选择：选中“立即写入”时必须二次确认
const buildLogWriteIntervalWarningMessage = () => h('div', { class: 'log-write-interval-warning' }, [
  h('p', { class: 'log-write-interval-warning-intro' }, t('logSettings.logWriteIntervalImmediateIntro')),
  h('ul', { class: 'log-write-interval-warning-points' }, [
    h('li', t('logSettings.logWriteIntervalImmediatePoint1')),
    h('li', t('logSettings.logWriteIntervalImmediatePoint2'))
  ]),
  h('p', { class: 'log-write-interval-warning-tip' }, t('logSettings.logWriteIntervalImmediateTip'))
])

const handleLogWriteIntervalChange = async (value: number): Promise<void> => {
  if (value !== 0) {
    settings.value.logWriteInterval = value
    return
  }

  try {
    await ElMessageBox.confirm(
      buildLogWriteIntervalWarningMessage(),
      t('logSettings.logWriteIntervalImmediateTitle'),
      {
        type: 'warning',
        confirmButtonText: t('logSettings.logWriteIntervalImmediateConfirm'),
        cancelButtonText: t('settings.cancel'),
        customClass: 'log-write-interval-warning-dialog'
      }
    )
  } catch {
    // 取消或关闭弹窗：恢复上一次的选择，不落库“立即写入”
    logWriteIntervalSelection.value = typeof settings.value.logWriteInterval === 'number'
      ? settings.value.logWriteInterval
      : 10 * 1000
    return
  }

  settings.value.logWriteInterval = 0
}

const handleCommandHistoryMaxCountChange = (value: number): void => {
  settings.value.commandHistoryMaxCount = value
}

// 手动清理日志
const isCleaningUp = ref(false)
const handleCleanupLogs = async () => {
  if (isCleaningUp.value) return
  isCleaningUp.value = true
  try {
    await ElMessageBox.confirm(
      t('logSettings.cleanupConfirm'),
      t('logSettings.cleanupNow'),
      { type: 'warning' }
    )
  } catch {
    isCleaningUp.value = false
    return
  }

  try {
    if (!await serializedSettingsSave.waitForLatest()) {
      ElMessage.error(t('common.saveFailed'))
      return
    }
    if (!await saveSettings()) {
      ElMessage.error(t('common.saveFailed'))
      return
    }
    const result = await (props.store ?? window.connectApi).cleanupLogs()
    if (result.success) {
      ElMessage.success(t('logSettings.cleanupSuccess', { count: result.deletedCount }))
    } else {
      ElMessage.warning(t('logSettings.cleanupPartial', {
        count: result.deletedCount,
        failed: result.failedCount
      }))
    }
  } catch (error) {
    ElMessage.error(t('logSettings.cleanupFailed'))
  } finally {
    isCleaningUp.value = false
  }
}

// 监听设置变化，自动保存
watch(settings, () => {
  if (!isLoading) {
    void saveSettings().then(ok => { if (!ok) ElMessage.error(t('common.saveFailed')) })
  }
}, { deep: true })

// 设置加载/重置/外部更新时同步下拉的本地显示值
watch(() => settings.value.logWriteInterval, (value) => {
  if (typeof value === 'number') logWriteIntervalSelection.value = value
}, { immediate: true })

watch(
  () => settings.value.commandHistoryMaxCount,
  (value) => {
    if (typeof value === 'number') commandHistoryMaxCountSelection.value = value
  },
  { immediate: true }
)

// 监听语言设置变化，实时切换界面语言
watch(() => settings.value.language, (newLocale) => {
  if (newLocale && (newLocale === 'zh-CN' || newLocale === 'en-US')) {
    if (!props.store) setLocale(newLocale)
  }
})

const resetSettings = async () => {
  try {
    await ElMessageBox.confirm(t('settings.resetConfirm'), t('settings.reset'), {
      confirmButtonText: t('settings.confirm'),
      cancelButtonText: t('settings.cancel'),
      type: 'warning',
      center: true,
      cancelButtonClass: 'el-button--danger'
    })
    settings.value = JSON.parse(JSON.stringify(defaultSettings.value))
    ElMessage.success(t('settings.resetSuccess'))
  } catch (error: any) {
    if (error !== 'cancel') {
      console.error(t('common.operationFailed'), error)
    }
  }
}

// 波特率管理
const addingBaudRate = ref(false)
const newBaudRate = ref('')
const baudRateInputRef = ref()

const removeBaudRate = (rate: number) => {
  const rates = settings.value.supportedBaudRates
  if (rates.length > 1) {
    settings.value.supportedBaudRates = rates.filter(r => r !== rate)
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
  if(!addingBaudRate.value)return
  const rate = parseBaud(newBaudRate.value)
  if (!rate) {
    ElMessage.warning(t('serialSettings.invalidBaudRate'))
  } else if (settings.value.supportedBaudRates.includes(rate)) {
    ElMessage.warning(t('serialSettings.rateExists'))
  } else {
    settings.value.supportedBaudRates.push(rate)
    settings.value.supportedBaudRates.sort((a, b) => a - b)
  }
  addingBaudRate.value = false
  newBaudRate.value = ''
}

// 选择日志保存目录
const selectLogDir = async () => {
  try {
    if(props.store){
      const path=await props.store.chooseLogDirectory()
      if(path)settings.value.logPath=path
      return
    }
    const result = await window.dialogApi.openFileDialog({
      properties: ['openDirectory']
    })
    if (result && !result.canceled && result.filePaths && result.filePaths.length > 0) {
      settings.value.logPath = result.filePaths[0]
    }
  } catch (error) {
    console.error('Failed to select directory:', error)
  }
}

// 备份恢复相关
const backupList = ref<{ date: string; size: number }[]>([])
const selectedBackup = ref<string | null>(null)
const nextBackupDate = ref<string | null>(null)

// 今天日期字符串
const todayStr = (() => {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
})()

const refreshNextBackupDate = async () => {
  if (!settings.value.autoBackup) {
    nextBackupDate.value = null
    return
  }
  try {
    nextBackupDate.value = await storage.getNextBackupDate(settings.value.backupInterval)
  } catch (error) {
    console.error('Failed to get next backup date:', error)
  }
}

const refreshBackupList = async () => {
  try {
    backupList.value = await storage.getBackupList()
    selectedBackup.value = null
  } catch (error) {
    console.error('Failed to get backup list:', error)
  }
}

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

const handleRestoreBackup = async () => {
  if (!selectedBackup.value) return
  try {
    await ElMessageBox.confirm(
      t('basicSettings.restoreConfirm', { date: selectedBackup.value }),
      t('basicSettings.restoreBtn'),
      {
        confirmButtonText: t('settings.confirm'),
        cancelButtonText: t('settings.cancel'),
        type: 'warning',
        center: true,
        cancelButtonClass: 'el-button--danger'
      }
    )
    const result = await storage.restoreBackup(selectedBackup.value)
    if (result.success) {
      ElMessage.success(t('basicSettings.restoreSuccess', { date: selectedBackup.value }))
      selectedBackup.value = null
    } else {
      ElMessage.error(result.message || t('basicSettings.restoreFailed'))
    }
  } catch (error: any) {
    if (error !== 'cancel') {
      ElMessage.error(t('basicSettings.restoreFailed'))
    }
  }
}

// 立即备份：弹出备份数据类型提示，确认后执行备份
const handleManualBackup = async () => {
  try {
    await ElMessageBox.confirm(
      t('basicSettings.manualBackupTip'),
      t('basicSettings.manualBackupTitle'),
      {
        confirmButtonText: t('basicSettings.manualBackup'),
        cancelButtonText: t('settings.cancel'),
        type: 'info',
        center: true,
        customClass: 'backup-manual-dialog'
      }
    )
    const result = await storage.performBackup()
    if (result.success) {
      ElMessage.success(t('basicSettings.manualBackupSuccess'))
      await refreshBackupList()
    } else {
      ElMessage.error(result.message || t('basicSettings.manualBackupFailed'))
    }
  } catch (error: any) {
    if (error !== 'cancel') {
      ElMessage.error(t('basicSettings.manualBackupFailed'))
    }
  }
}

// 监听分类切换，进入备份页时自动刷新列表
watch(activeCategory, (newCat) => {
  if (newCat === 'backup') {
    refreshBackupList()
    refreshNextBackupDate()
  }
  saveActiveCategory()
})

// 监听 autoBackup 开关变化
watch(() => settings.value?.autoBackup, () => {
  refreshNextBackupDate()
})

onMounted(async () => {
  // 先注册事件监听，确保在 loadActiveCategory 完成前收到事件也能处理
  window.addEventListener('settings-updated', handleSettingsUpdated)
  window.addEventListener('open-syntax-highlight-page', switchToSyntaxCategory)

  await loadDefaultSettings()
  await loadSettings()
  await loadActiveCategory()
  if (!props.enabled || props.enabled('mcp')) await loadMcpConfig()
})

onUnmounted(() => {
  window.removeEventListener('settings-updated', handleSettingsUpdated)
  window.removeEventListener('open-syntax-highlight-page', switchToSyntaxCategory)
})

// 切换到语法高亮分类
const switchToSyntaxCategory = () => {
  activeCategory.value = 'syntax'
  pendingCategorySwitch = 'syntax'
  saveActiveCategory()
}

// 设置更新处理
const handleSettingsUpdated = (event: Event) => {
  const updatedSettings = (event as CustomEvent).detail
  if (updatedSettings && 'supportedBaudRates' in updatedSettings) {
    // 刷新波特率列表显示（使用 splice 保持响应性）
    if(!Array.isArray(settings.value.supportedBaudRates)) return
    const prior=isLoading
    isLoading=true
    settings.value.supportedBaudRates.splice(0, settings.value.supportedBaudRates.length, ...updatedSettings.supportedBaudRates)
    nextTick(()=>{isLoading=prior})
  }
}
</script>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
}

.settings-search {
  flex-shrink: 0;
  padding: 8px;
  background: transparent;
}

.search-inner {
  position: relative;
  width: 100%;
  height: 32px;
}

.search-input {
  width: 100%;
  height: 100%;
  padding: 0 28px 0 12px;
  border: 1px solid transparent;
  background-color: var(--bg-input);
  color: var(--search-input-color);
  border-radius: 4px;
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.2s;
}

.search-input:focus {
  border-color: var(--focus-border-color);
  box-shadow: 0 0 0 1px var(--focus-border-color) inset;
}

.clear-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--search-clear);
  font-size: 14px;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}

.clear-btn:hover {
  color: var(--search-clear-hover);
}

.settings-group {
  max-width: 700px;
}

.syntax-embed-group {
  max-width: none;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.syntax-embed-group :deep(.syntax-page) {
  height: 100%;
  background: transparent;
}

.group-section {
  background: var(--settings-group-bg);
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 16px;
}

/* ---- 设置项搜索（过滤模式，横跨顶栏） ---- */
.settings-search-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
}

.settings-search-bar :deep(.sidebar-search) {
  flex: 1;
  margin-top: 0;
}

.settings-search-count {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--settings-search-empty);
  white-space: nowrap;
}

.json-mode-toggle {
  flex-shrink: 0;
  white-space: nowrap;
}

.nav-item-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 0;
  font-size: 14px;
  text-align: center;
  color: var(--settings-search-empty);
}

.settings-search-empty .empty-text {
  margin: 0;
}

.group-section:last-child {
  margin-bottom: 0;
}

/* ---- 搜索结果 ---- */
.search-results {
  max-width: 700px;
}

.search-empty {
  color: var(--settings-search-empty);
  font-size: 14px;
  text-align: center;
  padding: 40px 0;
}

.search-result-section {
  background: var(--settings-search-section-bg);
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 12px;
}

.search-section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--settings-search-section-header-border);
  font-size: 12px;
  color: var(--settings-search-section-header-color);
  cursor: pointer;
  transition: color 0.15s;
}

.search-section-header:hover {
  color: var(--settings-search-section-header-hover);
}

.search-category {
  color: var(--focus-border-color);
  font-weight: 600;
}

.search-section {
  color: var(--settings-search-section-header-hover);
  font-weight: 600;
}

.search-result-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 0;
  border-bottom: 1px solid var(--settings-search-result-item-border);
  cursor: pointer;
  transition: background 0.15s;
}

.search-result-item:last-child {
  border-bottom: none;
}

.search-result-item:hover {
  background: var(--settings-search-result-item-hover);
  margin: 0 -12px;
  padding-left: 12px;
  padding-right: 12px;
  border-radius: 4px;
}

.search-label {
  color: var(--settings-search-label-color);
  font-size: 13px;
}

.search-label :deep(.search-highlight),
.search-desc :deep(.search-highlight) {
  background: var(--settings-highlight-bg);
  color: var(--settings-highlight-color);
  border-radius: 2px;
  padding: 0 2px;
  font-weight: 600;
}

.search-desc {
  color: var(--settings-search-desc-color);
  font-size: 11px;
}

/* 左侧导航匹配计数 */
.nav-item .match-count {
  margin-left: auto;
  background: var(--focus-border-color);
  color: var(--settings-nav-match-color);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 10px;
  min-width: 18px;
  text-align: center;
}

.nav-item.has-match {
  color: var(--focus-border-color);
}

.nav-item.has-match:hover {
  color: var(--settings-nav-match-hover);
}

.group-title {
  color: var(--settings-group-title-color);
  font-size: 15px;
  font-weight: 700;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 2px solid var(--settings-group-title-border);
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid var(--settings-item-border);
}

.setting-item:last-child {
  border-bottom: none;
}

/* 危险操作按钮（立即清理日志）：与主/取消按钮同一套变量，只换红色。
   全局 .btn-primary 是 width:100%，此处显式改回自适应宽度，与设置页其他操作按钮一致 */
.btn-danger {
  width: auto !important;
  background-color: var(--btn-danger-bg) !important;
  border-color: var(--btn-danger-bg) !important;
  color: var(--btn-danger-text) !important;
}

.btn-danger:hover:not(:disabled):not(:loading) {
  background-color: var(--btn-danger-hover) !important;
  border-color: var(--btn-danger-hover) !important;
}

.btn-danger:active:not(:disabled):not(:loading) {
  background-color: var(--btn-danger-active) !important;
  border-color: var(--btn-danger-active) !important;
}

.btn-danger:disabled {
  background-color: var(--btn-primary-disabled-bg) !important;
  border-color: var(--btn-primary-disabled-border) !important;
  color: var(--btn-primary-disabled-text) !important;
  cursor: not-allowed;
  opacity: 1 !important;
}

.setting-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.label-text {
  color: var(--settings-label-text);
  font-size: 13px;
}

.label-desc {
  color: var(--settings-label-desc);
  font-size: 11px;
}

.slider-control {
  display: flex;
  align-items: center;
  gap: 12px;
}

.slider-value {
  color: var(--settings-slider-value);
  font-size: 12px;
  min-width: 50px;
  text-align: right;
}

.path-input-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
}

.path-input {
  width: 240px;
}

.path-btn {
  flex-shrink: 0;
  width: auto !important;
}

.filename-hint-item {
  flex-direction: column;
  align-items: flex-start !important;
}

.filename-hint {
  width: 100%;
  padding: 8px 0 0 0;
}

.hint-title {
  color: var(--settings-label-desc);
  font-size: 11px;
  font-weight: 600;
  margin-bottom: 4px;
  display: block;
}

.hint-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 4px 0;
}

.hint-tag {
  color: var(--notify-meta);
  font-size: 11px;
  white-space: nowrap;
}

.hint-tag code {
  background: var(--settings-filename-code-bg);
  color: var(--settings-filename-code-color);
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 10px;
}

.hint-subtitle {
  color: var(--settings-label-desc);
  font-size: 11px;
  display: block;
  margin-top: 4px;
}

.hint-subtitle code {
  background: var(--settings-filename-code-bg);
  color: var(--settings-filename-code-color);
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 10px;
}

/* Switch 样式与 TerminalControl 一致 */
:deep(.el-switch) {
  --el-switch-on-color: var(--settings-slider-bar);
  --el-switch-off-color: var(--terminal-control-switch-off);
}

/* Slider 样式与 Switch 一致 */
:deep(.el-slider__runway) {
  background-color: var(--terminal-control-switch-off);
}

:deep(.el-slider__bar) {
  background-color: var(--settings-slider-bar);
}

.baudrate-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 300px;
  align-items: center;
}

.baudrate-tag {
  background: var(--settings-baudrate-tag-bg);
  border-color: var(--settings-baudrate-tag-border);
  color: var(--settings-baudrate-tag-color);
}

.baudrate-tag :deep(.el-tag__close) {
  color: var(--settings-baudrate-tag-color);
}

.baudrate-tag :deep(.el-tag__close:hover) {
  background-color: var(--settings-baudrate-tag-hover);
  color: var(--settings-baudrate-tag-color);
}

.baudrate-tag:hover {
  background: var(--settings-baudrate-tag-hover);
}

/* 滚动条美化 */
.settings-panel::-webkit-scrollbar {
  width: 10px;
}

.settings-panel::-webkit-scrollbar-track {
  background: var(--bg-primary);
}

.settings-panel::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-light);
  border-radius: 5px;
}

.settings-panel::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-light-hover);
}

.settings-panel::-webkit-scrollbar-corner {
  background: var(--bg-primary);
}

/* 备份恢复样式 */
.restore-header-item {
  padding-bottom: 4px;
}

/* 可恢复备份列表标题右侧的数量徽标，如 "(12)" */
.backup-list-count {
  margin-left: 4px;
  color: var(--settings-backup-size);
  font-size: 13px;
  font-weight: normal;
}

.no-backups {
  color: var(--settings-no-backups);
  font-size: 13px;
  text-align: center;
  padding: 20px 0;
}

.backup-list {
  max-height: 200px;
  overflow-y: auto;
  margin: 0;
}

.backup-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--settings-backup-item-border);
  cursor: pointer;
  transition: background 0.15s;
}

.backup-item:last-child {
  border-bottom: none;
}

.backup-item:hover {
  background: var(--settings-backup-item-hover);
}

.backup-item.selected {
  background: var(--settings-backup-item-selected);
}

.backup-date {
  color: var(--settings-backup-date);
  font-size: 13px;
}

.backup-size {
  color: var(--settings-backup-size);
  font-size: 12px;
}

.restore-action {
  padding: 12px 0 0 0;
  border-top: 1px solid var(--settings-restore-border);
  margin-top: 8px;
}

.restore-action .el-button {
  width: 100%;
}

.backup-list::-webkit-scrollbar {
  width: 6px;
}

.backup-list::-webkit-scrollbar-track {
  background: var(--settings-group-bg);
}

.backup-list::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-light);
  border-radius: 3px;
}

.backup-list::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-light-hover);
}

.next-backup-value {
  color: var(--settings-next-backup-value);
  font-size: 13px;
  font-weight: 500;
}

.next-backup-value.today {
  color: var(--settings-next-backup-today);
}


.mcp-status-tag {
  background: var(--settings-baudrate-tag-bg);
  border-color: var(--settings-baudrate-tag-border);
  color: var(--settings-baudrate-tag-color);
}

.mcp-status-tag.is-enabled {
  background: color-mix(in srgb, var(--focus-border-color) 28%, var(--settings-baudrate-tag-bg));
  border-color: var(--focus-border-color);
  color: var(--settings-label-text);
}

.mcp-path-input {
  width: 280px;
}

.mcp-path-input-wide {
  width: 420px;
  max-width: 100%;
}
</style>
