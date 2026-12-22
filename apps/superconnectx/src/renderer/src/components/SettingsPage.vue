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
          <SearchInput :key="searchVersion" :placeholder="t('settings.search')" @search="onSettingsSearch" />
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
              <el-switch v-model="settings.minimizeToTray" class="terminal-switch" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.preventSleep')" id="basic.preventSleep">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.preventSleep') }}</span>
              </div>
              <el-switch v-model="settings.preventSleep" class="terminal-switch" />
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
              <el-switch v-model="settings.autoCheckUpdate" class="terminal-switch" />
            </SettingItem>
          </SettingGroup>

          <SettingGroup id="basic.display" :title="t('basicSettings.display')">
            <SettingItem id="basic.autoScrollOnFocus">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollOnFocus') }}</span>
              </div>
              <el-switch v-model="settings.autoScrollOnFocus" class="terminal-switch" />
            </SettingItem>
            <SettingItem id="basic.autoScrollAfterSend">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollAfterSend') }}</span>
              </div>
              <el-switch v-model="settings.autoScrollAfterSend" class="terminal-switch" />
            </SettingItem>
            <SettingItem v-if="!props.enabled || props.enabled('basic.autoScrollOnWheel')" id="basic.autoScrollOnWheel">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoScrollOnWheel') }}</span>
                <span class="label-desc">{{ t('basicSettings.autoScrollOnWheelDesc') }}</span>
              </div>
              <el-switch v-model="settings.autoScrollOnWheel" class="terminal-switch" />
            </SettingItem>
            <SettingItem id="basic.clearInputAfterSend">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.clearInputAfterSend') }}</span>
                <span class="label-desc">{{ t('basicSettings.clearInputAfterSendDesc') }}</span>
              </div>
              <el-switch v-model="settings.clearInputAfterSend" class="terminal-switch" />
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
                v-model="settings.confirmCloseWithActiveConnections"
                class="terminal-switch"
              />
            </SettingItem>
          </SettingGroup>

        </div>

        <div v-else-if="activeCategory === 'notifications'" class="settings-group notification-settings">
          <SettingGroup id="notifications.general" :title="t('basicSettings.notifications')">
            <SettingItem id="notifications.notificationPosition">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.notificationPosition') }}</span>
                <span class="label-desc">{{ t('basicSettings.notificationPositionDesc') }}</span>
              </div>
              <div class="notice-controls">
                <select v-model="settings.notificationPosition" :aria-label="t('basicSettings.notificationPosition')">
                  <option value="corner">{{ t('basicSettings.corner') }}</option>
                  <option value="island">{{ t('basicSettings.island') }}</option>
                  <option value="off">{{ t('basicSettings.off') }}</option>
                </select>
                <el-button size="small" :disabled="!!isSavingSettings || settings.notificationPosition === 'off'" @click="notify.info(t('basicSettings.previewText'))">{{ t('basicSettings.preview') }}</el-button>
              </div>
            </SettingItem>
            <SettingItem id="notifications.notificationDuration">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.notificationDuration') }}</span>
                <span class="label-desc">{{ t('basicSettings.notificationDurationDesc') }}</span>
              </div>
              <select v-model="settings.notificationDuration" :aria-label="t('basicSettings.notificationDuration')" :disabled="settings.notificationPosition === 'off'">
                <option :value="0">{{ t('basicSettings.notificationPermanent') }}</option>
                <option v-for="seconds in 60" :key="seconds" :value="seconds * 1000">{{ t('basicSettings.noticeSeconds', { seconds }) }}</option>
              </select>
            </SettingItem>
            <SettingItem id="notifications.systemNotifications">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.systemNotifications') }}</span>
                <span class="label-desc">{{ t('basicSettings.systemNotificationsDesc') }}</span>
                <span v-if="noticeFeedback" class="label-desc" role="status">{{ t(noticeFeedback) }}</span>
              </div>
              <div class="notice-controls">
                <select :value="settings.systemNotifications" :aria-label="t('basicSettings.systemNotifications')" :disabled="checkingNotice" @change="changeSystemNotifications">
                  <option value="off">{{ t('basicSettings.off') }}</option>
                  <option value="background">{{ t('basicSettings.background') }}</option>
                  <option value="always">{{ t('basicSettings.always') }}</option>
                </select>
                <el-button size="small" :disabled="checkingNotice || !!isSavingSettings || settings.systemNotifications === 'off'" @click="testNotification">{{ t('basicSettings.sendTest') }}</el-button>
              </div>
            </SettingItem>
          </SettingGroup>
          <SettingGroup id="notifications.events" :title="t('basicSettings.eventList')">
            <div class="notice-grid notice-heading">
              <span>{{ t('basicSettings.noticeDetail') }}</span>
              <strong>{{ t('basicSettings.appChannel') }}</strong>
              <strong>{{ t('basicSettings.systemChannel') }}</strong>
            </div>
            <SettingItem v-for="event in noticeEvents" :id="'notifications.' + event" :key="event" class="notice-grid">
              <span class="label-text">{{ t('basicSettings.' + event) }}</span>
              <el-switch v-for="channel in noticeColumns" :key="channel.key"
                class="terminal-switch"
                :aria-label="t('basicSettings.' + event) + ' · ' + t('basicSettings.' + channel.label)"
                :disabled="channel.key === 'app' ? settings.notificationPosition === 'off' : settings.systemNotifications === 'off'"
                :model-value="channels(settings, event)[channel.key]"
                @change="setChannel(event, channel.key, $event === true)" />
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
                  class="baudrate-tag"
                  @close="removeBaudRate(rate)"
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
              <el-switch v-model="settings.showPortType" class="terminal-switch" />
            </SettingItem>
            <SettingItem id="serial.showFriendlyName">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.showFriendlyName') }}</span>
                <span class="label-desc">{{ t('serialSettings.showFriendlyNameDesc') }}</span>
              </div>
              <el-switch v-model="settings.showSerialPortFriendlyName" class="terminal-switch" />
            </SettingItem>
            <SettingItem id="serial.showPortDetails">
              <div class="setting-label">
                <span class="label-text">{{ t('serialSettings.showPortDetails') }}</span>
                <span class="label-desc">{{ t('serialSettings.showPortDetailsDesc') }}</span>
              </div>
              <el-switch v-model="settings.showSerialPortDetails" class="terminal-switch" />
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
              <el-switch v-model="settings.enableLogStorage" class="terminal-switch" />
            </SettingItem>
            <template v-if="settings.enableLogStorage">
            <SettingItem id="log.logSplit">
              <div class="setting-label">
                <span class="label-text">{{ t('logSettings.logSplit') }}</span>
                <span class="label-desc">{{ t('logSettings.logSplitDesc') }}</span>
              </div>
              <el-switch v-model="settings.logSplit" class="terminal-switch" />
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
                <el-button size="small" class="btn-primary path-btn" @click="selectLogDir">{{ t('logSettings.selectDir') }}</el-button>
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
                :loading="isCleaningUp || isSavingSettings"
                :disabled="isCleaningUp || isSavingSettings"
                @click="handleCleanupLogs"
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
              <el-switch v-model="settings.showCommandHistory" class="terminal-switch" />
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
              <el-button size="small" class="btn-primary" @click="handleManualBackup">
                {{ t('basicSettings.manualBackup') }}
              </el-button>
            </SettingItem>
            <SettingItem id="backup.autoBackup">
              <div class="setting-label">
                <span class="label-text">{{ t('basicSettings.autoBackup') }}</span>
              </div>
              <el-switch v-model="settings.autoBackup" class="terminal-switch" />
            </SettingItem>
            <SettingItem v-if="settings.autoBackup" id="backup.backupInterval">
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
              <el-button class="scx-button" icon="Refresh" size="small" @click="refreshBackupList">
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
                class="btn-primary"
                @click="handleRestoreBackup"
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
              <el-switch v-model="mcpSettings.enabled" class="terminal-switch" @change="saveMcpSettings" />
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
              <el-radio-group v-model="mcpSettings.accessMode" class="mode-radio-group" size="small" @change="saveMcpSettings">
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
                v-model="mcpSettings.allowExport"
                class="terminal-switch"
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
            <SettingItem v-if="mcpConfig.token" id="mcp.token">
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
              <el-button size="small" class="btn-primary" :disabled="!mcpStatus.enabled" @click="rotateMcpToken">
                {{ t('mcpSettings.rotateTokenButton') }}
              </el-button>
            </SettingItem>
            <SettingItem id="mcp.refreshTokenOnRestart">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.refreshTokenOnRestart') }}</span>
                <span class="label-desc">{{ t('mcpSettings.refreshTokenOnRestartDesc') }}</span>
              </div>
              <!-- 样式测试依赖该开关属性顺序；此处仅保留原有 class/v-model 排列。 -->
              <!-- eslint-disable vue/attributes-order -->
              <el-switch
                class="terminal-switch"
                v-model="mcpSettings.refreshTokenOnRestart"
                @change="saveMcpSettings"
              />
              <!-- eslint-enable vue/attributes-order -->
            </SettingItem>
            <SettingItem id="mcp.refresh">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.refresh') }}</span>
                <span class="label-desc">{{ t('mcpSettings.refreshDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" @click="loadMcpConfig">{{ t('mcpSettings.refreshButton') }}</el-button>
            </SettingItem>
            <SettingItem id="mcp.importTemplate">
              <div class="setting-label">
                <span class="label-text">{{ t('mcpSettings.importTemplate') }}</span>
                <span class="label-desc">{{ t('mcpSettings.importTemplateDesc') }}</span>
              </div>
              <el-button size="small" class="btn-primary" @click="importMcpTemplate">{{ t('mcpSettings.importTemplateButton') }}</el-button>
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
            <SettingItem v-if="mcpSkillInfo.targets.length" id="mcp.installTargets">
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
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { EditPen } from '@element-plus/icons-vue'
import { channels, noticeEvents, type Channels, type NoticeEvent } from '../features/settings/noticeEvents'
import { notify } from '../notifications'
import { prepareMonaco } from '../utils/MonacoTheme'
import { setLocale } from '../locales'
import SearchInput from './SearchInput.vue'
import SettingGroup from './settings/SettingGroup.vue'
import SettingItem from './settings/SettingItem.vue'
import SettingsJsonView from './settings/SettingsJsonView.vue'
import SettingsLayout from '@superx/foundation/settings/SettingsLayout.vue'
import { provideSettingsFilter } from '../features/settings/settingsFilterContext'
import { useSettingsNavigation } from '../features/settings/useSettingsNavigation'
import { useSettingsPersistence } from '../features/settings/useSettingsPersistence'
import { useSerialBaudRates } from '../features/settings/useSerialBaudRates'
import { useSettingsLog } from '../features/settings/useSettingsLog'
import { useSettingsBackup } from '../features/settings/useSettingsBackup'
import { useMcpSettings } from '../features/settings/useMcpSettings'
import { TERMINAL_HISTORY_FIXED_TIERS } from '../../../shared/TerminalHistory'

const SyntaxHighlightPage = defineAsyncComponent(async () => {
  await prepareMonaco(locale.value)
  return import('./SyntaxHighlightPage.vue')
})

const { t, locale } = useI18n()

// 设置搜索：提供过滤上下文，由 SettingGroup / SettingItem 消费
// 不同宿主共享表单、搜索和序列化保存逻辑。仅展示当前宿主可执行的选项。
const emit = defineEmits<{ 'syntax-opened': [] }>()
const props = defineProps<{
  syntaxRequested?: boolean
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

const noticeColumns = [
  { key: 'app', label: 'appChannel' },
  { key: 'system', label: 'systemChannel' }
] as const
function setChannel(event: NoticeEvent, channel: keyof Channels, value: boolean) {
  const doc = settings.value
  doc.noticeChannels = {
    ...doc.noticeChannels,
    [event]: { ...channels(doc, event), [channel]: value }
  }
}

const checkingNotice = ref(false)
const noticeFeedback = ref('')
async function changeSystemNotifications(event: Event) {
  const select = event.target as HTMLSelectElement
  const mode = select.value
  const previous = settings.value
  select.value = String(previous.systemNotifications)
  noticeFeedback.value = ''
  checkingNotice.value = true
  try {
    // 授权期间不持久化新值；如果已恢复默认设置，忽略旧请求的结果。
    if (mode === 'off' || await notify.testSystem()) {
      if (settings.value === previous) previous.systemNotifications = mode
    } else noticeFeedback.value = 'basicSettings.noticeDenied'
  } finally {
    checkingNotice.value = false
  }
}
async function testNotification() {
  checkingNotice.value = true
  try {
    noticeFeedback.value = await notify.testSystem(true) ? 'basicSettings.noticeSent' : 'basicSettings.noticeDenied'
  } finally {
    checkingNotice.value = false
  }
}

const storage = props.store ?? window.storageApi
const settingsFilter = provideSettingsFilter(t, props.enabled)
const isFiltering = computed(() => settingsFilter.isFiltering.value)
const searchResultCount = computed(() => settingsFilter.resultCount.value)
const isSettingVisible = (id: string) => settingsFilter.isVisible(id)

const {
  activeCategory,
  visibleCategories,
  onSettingsSearch,
  clearSettingsSearch,
  switchToSyntaxCategory,
  loadActiveCategory,
  saveActiveCategory
} = useSettingsNavigation({ filter: settingsFilter, storage, t, enabled: props.enabled })

/** false = 表单视图，true = JSON 编辑视图 */
const jsonMode = ref(false)
const searchVersion = ref(0)
// 设置页可能尚未加载或正在编辑 JSON。保留草稿，等用户正常退出编辑器再跳转。
watch([() => props.syntaxRequested, jsonMode], ([requested, editing]) => {
  if (!requested || editing) return
  clearSettingsSearch()
  searchVersion.value++
  switchToSyntaxCategory()
  emit('syntax-opened')
}, { immediate: true })

const {
  defaultSettings,
  settings,
  isLoading,
  isSavingSettings,
  serializedSettingsSave,
  commandHistoryMaxCountSelection,
  loadDefaultSettings,
  loadSettings,
  applyJsonSettings,
  saveSettings,
  resetSettings
} = useSettingsPersistence({ storage, t, storeMode: Boolean(props.store) })

const {
  logWriteIntervalSelection,
  handleLogWriteIntervalChange,
  isCleaningUp,
  handleCleanupLogs,
  selectLogDir
} = useSettingsLog({ settings, t, store: props.store, serializedSettingsSave, saveSettings })

const {
  backupList,
  selectedBackup,
  nextBackupDate,
  todayStr,
  refreshNextBackupDate,
  refreshBackupList,
  formatSize,
  handleRestoreBackup,
  handleManualBackup
} = useSettingsBackup({ settings, storage, t })

// 波特率输入框模板 ref 由组件持有，聚焦时机仍由 useSerialBaudRates 控制。
const baudRateInputRef = ref<{ focus: () => void } | null>(null)
const {
  addingBaudRate,
  newBaudRate,
  removeBaudRate,
  startAddBaudRate,
  confirmAddBaudRate,
  handleSettingsUpdated
} = useSerialBaudRates({ settings, isLoading, t, baudRateInputRef })

const {
  mcpStatus,
  mcpConfig,
  mcpSettings,
  mcpSkillInfo,
  loadMcpConfig,
  saveMcpSettings,
  importMcpTemplate,
  copyMcpConfig,
  rotateMcpToken,
  installMcpSkill,
  copySkillGitCommand,
  copyCliInstallCommand
} = useMcpSettings({ mcp: props.mcp, t })

// 历史最大条数滑块只在拖动结束后写回 settings；赋值语句形式由设置索引测试校验。
const handleCommandHistoryMaxCountChange = (value: number): void => {
  settings.value.commandHistoryMaxCount = value
}

// 监听语言设置变化，实时切换界面语言
watch(() => settings.value.language, (newLocale) => {
  if (newLocale && (newLocale === 'zh-CN' || newLocale === 'en-US')) {
    if (!props.store) setLocale(newLocale)
  }
})

// 监听分类切换，进入备份页时自动刷新列表
watch(activeCategory, (newCat) => {
  if (newCat === 'backup') {
    void refreshBackupList()
    void refreshNextBackupDate()
  }
  void saveActiveCategory()
})

// 监听 autoBackup 开关变化
watch(() => settings.value?.autoBackup, () => {
  void refreshNextBackupDate()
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
</script>

<style scoped>
.notification-settings .notice-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 74px 74px;
  align-items: center;
  gap: 6px;
  padding: 9px 0;
}
.notice-grid > :not(:first-child) { justify-self: center; }
.notice-heading { font-size: 12px; color: var(--text-secondary); }
.notice-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.notice-controls select { min-width: 122px; }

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

.baudrate-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 300px;
  align-items: center;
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


.mcp-path-input {
  width: 280px;
}

.mcp-path-input-wide {
  width: 420px;
  max-width: 100%;
}
</style>
