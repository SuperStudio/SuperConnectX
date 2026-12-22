<template>
  <Teleport to="body">
    <section
      v-if="items.length"
      ref="container"
      class="notification-center"
      :class="{ island: position === 'island' }"
      aria-live="polite"
      aria-relevant="additions text"
    >
      <article
        v-for="item in items"
        :key="item.id"
        class="notification-item"
        :class="item.level"
        @contextmenu.prevent="showMenu($event)"
      >
        <span class="notice-symbol" aria-hidden="true">{{ symbols[item.level] }}</span>
        <div class="notice-copy">
          <strong>{{ item.title }}</strong>
          <span v-if="item.count > 1" class="notice-count">×{{ item.count }}</span>
          <div class="notice-body">{{ item.message }}</div>
        </div>
        <button
          v-if="items.length > 1 && item === items[0]"
          class="notice-clear"
          type="button"
          @click="clear"
        >
          {{ clearAllLabel }}
        </button>
        <button
          type="button"
          class="notice-close"
          :aria-label="closeLabel"
          @click="remove(item.id)"
        >
          ×
        </button>
      </article>
    </section>
    <div
      v-if="menu && items.length"
      class="notice-overlay"
      @mousedown.self="menu = null"
      @contextmenu.prevent="menu = null"
      @keydown.esc="menu = null"
    >
      <button
        ref="clearButton"
        class="notice-action"
        :style="menu"
        type="button"
        @click="clear"
        @blur="menu = null"
      >
        {{ clearAllLabel }}
      </button>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onUnmounted, ref, watch } from 'vue'
import { useNotificationCenter } from './useNotificationCenter'

const props = defineProps<{ position: string; clearAllLabel: string; closeLabel: string }>()
const symbols = { success: '✓', error: '!', warning: '!', info: 'i' }
const container = ref<HTMLElement>()
const clearButton = ref<HTMLButtonElement>()
const menu = ref<{ left: string; top: string } | null>(null)
const { items, add, remove, clear } = useNotificationCenter(() => {
  if (container.value) container.value.scrollTop = 0
})
// 计时结束也可能清空队列，不能遗留遮罩拦截终端点击。
watch(
  () => items.value.length,
  (count) => {
    if (!count) menu.value = null
  }
)
watch(
  () => props.position,
  (position) => {
    if (position === 'off') clear()
    if (container.value) container.value.scrollTop = 0
  }
)
function showMenu(event: MouseEvent) {
  menu.value = {
    left: Math.max(4, Math.min(event.clientX, innerWidth - 134)) + 'px',
    top: Math.max(4, Math.min(event.clientY, innerHeight - 44)) + 'px'
  }
  nextTick(() => clearButton.value?.focus())
}
defineExpose({ add, remove, clear })
onUnmounted(clear)
</script>

<style scoped>
.notification-center {
  position: fixed;
  right: 10px;
  bottom: 25px;
  z-index: 10000;
  width: min(380px, calc(100vw - 20px));
  max-height: calc(100vh - 68px);
  display: flex;
  flex-direction: column-reverse;
  gap: 8px;
  overflow-y: auto;
  padding: 10px;
  box-sizing: border-box;
  scrollbar-width: none;
  pointer-events: none;
}
.notification-center::-webkit-scrollbar {
  display: none;
}
.notification-center.island {
  top: 34px;
  bottom: auto;
  left: 50%;
  right: auto;
  transform: translateX(-50%);
  width: min(460px, calc(100vw - 20px));
  align-items: center;
  flex-direction: column;
}
.notification-item,
.notice-action {
  color: var(--text-primary);
  background: var(--popup-surface, var(--bg-secondary));
  border: 1px solid var(--popup-rim, var(--border-primary));
  border-radius: 12px;
  -webkit-backdrop-filter: blur(24px) saturate(160%);
  backdrop-filter: blur(24px) saturate(160%);
  box-shadow: 0 3px 10px rgb(0 0 0 / 16%);
  pointer-events: auto;
}
.notification-item {
  display: flex;
  flex: none;
  gap: 9px;
  align-items: flex-start;
  padding: 11px 12px;
  max-width: 100%;
  font-size: 13px;
  line-height: 20px;
  box-sizing: border-box;
}
.island .notification-item {
  border-radius: 25px;
  padding: 9px 15px;
}
.notice-symbol {
  flex: none;
  border-radius: 50%;
  width: 20px;
  text-align: center;
  background: #2363c1;
  color: white;
  font-weight: 700;
}
.success .notice-symbol {
  background: #15794c;
}
.warning .notice-symbol {
  background: #9d5506;
}
.error .notice-symbol {
  background: #bd3030;
}
.notice-copy {
  min-width: 0;
  flex: auto;
  overflow-wrap: anywhere;
}
.notice-body {
  user-select: text;
  white-space: pre-wrap;
  max-height: 30vh;
  overflow: auto;
}
.island .notice-body {
  display: inline;
  margin-left: 8px;
}
.notice-count {
  padding-left: 5px;
  font-size: 12px;
}
.notice-clear,
.notice-close {
  flex: none;
  border: none;
  background: transparent;
  padding: 0 3px;
  color: inherit;
  line-height: 20px;
  cursor: pointer;
  font-size: 12px;
}
.notice-close {
  font-size: 19px;
}
.notice-clear:hover,
.notice-close:hover {
  background: var(--bg-secondary);
  border-radius: 5px;
}
.notice-overlay {
  position: fixed;
  inset: 0;
  z-index: 10001;
}
.notice-action {
  position: absolute;
  width: 130px;
  padding: 8px;
  cursor: pointer;
}
@media (prefers-reduced-transparency: reduce) {
  .notification-item,
  .notice-action {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
</style>
