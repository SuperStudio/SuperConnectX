<script setup>
import { computed, ref } from 'vue'
import desktopGuide from '../../../doc/Tauri桌面端.md?raw'
import cliGuide from '../../../doc/cx使用指南.md?raw'
const guide = desktopGuide + '\n' + cliGuide.replace(/^# .*\n/, '\n## CLI 使用指南\n')
defineEmits(['online'])
// 复用仓库内的操作说明，只渲染文本，不执行 Markdown 中的 HTML 或链接。
const chapters = guide
  .split('\n## ')
  .slice(1)
  .map((section) => {
    const [title, ...lines] = section.trim().split('\n')
    return {
      title,
      paragraphs: lines
        .filter((line) => line.trim() && !line.startsWith('| ---'))
        .map((line) =>
          line
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replaceAll('`', '')
            .replace(/^\| | \|$/g, '')
            .replaceAll(' | ', '　')
        )
    }
  })
const query = ref('')
const selected = ref(chapters[0].title)
const matches = computed(() =>
  chapters.filter((c) =>
    [c.title, ...c.paragraphs].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
  )
)
const current = computed(
  () => matches.value.find((c) => c.title === selected.value) ?? matches.value[0]
)
</script>
<template>
  <div class="guide">
    <nav>
      <el-input v-model="query" clearable placeholder="搜索使用说明" aria-label="搜索使用说明" />
      <button
        v-for="c in matches"
        :key="c.title"
        :aria-current="current === c"
        @click="selected = c.title"
      >
        {{ c.title }}
      </button>
      <button class="scx-button online" @click="$emit('online')">在线项目文档 ↗</button>
    </nav>
    <section v-if="current" :key="current.title">
      <h2>{{ current.title }}</h2>
      <p v-for="(text, i) in current.paragraphs" :key="i">{{ text }}</p>
    </section>
    <section v-else>未找到匹配内容</section>
  </div>
</template>
<style scoped>
.guide {
  flex: 1;
  display: flex;
  min-height: 0;
  background: var(--bg-primary);
}
nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 175px;
  flex-shrink: 0;
  padding: 12px;
  background: var(--bg-secondary);
  overflow: auto;
}
button {
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  background: none;
  border: none;
  border-radius: 4px;
  padding: 8px;
}
button:hover,
button[aria-current='true'] {
  background: var(--overlay-hover);
  color: var(--btn-icon-text);
}
.online {
  margin-top: auto;
}
section {
  padding: 22px 26px;
  overflow: auto;
  max-width: 860px;
}
p {
  line-height: 1.8;
  margin: 12px 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
</style>
