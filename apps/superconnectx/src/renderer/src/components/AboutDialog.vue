<template>
  <el-dialog
    :title="t('about.title')"
    v-model="dialogVisible"
    width="min(488px, calc(100vw - 32px))"
    class="about-dialog"
    :close-on-click-modal="true"
  >
    <div class="about-content">
      <div class="about-logo">
        <img src="../assets/icon.png" alt="SuperConnectX" />
      </div>
      <h2 class="about-title">SuperConnectX</h2>
      <p class="about-version">{{ t('about.version', { version }) }}</p>
      <p v-if="buildDate" class="about-version">{{ t('about.buildDate', { date: buildDate }) }}</p>
      <p class="about-desc">{{ t('about.description') }}</p>
      <div class="about-divider"></div>
      <div class="about-contributors">
        <p class="about-contributors-title">{{ t('about.contributors') }}</p>
        <div class="contributor-list">
          <a
            v-for="contributor in contributors"
            :key="contributor.url"
            class="contributor-item"
            href="#"
            :title="contributor.url"
            @click.prevent="openContributor(contributor.url)"
          >
            <img class="contributor-avatar" :src="contributor.avatar" :alt="contributor.name" />
            <span class="contributor-name">{{ contributor.name }}</span>
          </a>
        </div>
      </div>
      <div class="about-divider"></div>
      <p class="about-links">
        <a href="#" @click.prevent="openGithub">GitHub</a> |
        <a v-if="joinGroupUrl" href="#" @click.prevent="openGroup">{{ t('about.group') }}</a>
      </p>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const dialogVisible = defineModel<boolean>()

const props = defineProps<{ appVersion?: string; openLink?: (url: string) => void }>()
const openLink = (url: string) =>
  props.openLink ? props.openLink(url) : window.toolApi.openExternalUrl(url)
const version = ref(props.appVersion || '')
const buildDate = typeof __APP_BUILD_DATE__ === 'string' ? __APP_BUILD_DATE__ : ''

const loadVersion = async () => {
  try {
    version.value = await window.windowApi.getAppVersion()
  } catch (error) {
    version.value = '1.0.0'
  }
}

if (!props.appVersion) loadVersion()

const openGithub = () => {
  openLink(__APP_REPOSITORY_URL__)
}

const joinGroupUrl = __APP_JOIN_GROUP_URL__
const openGroup = () => {
  if (joinGroupUrl) openLink(joinGroupUrl)
}

const openContributor = (github: string) => {
  openLink(github)
}

// 构建时收集 about 目录下的本地头像，按贡献者 name 拼接查找（支持 .png/.jpg）
const avatarModules = import.meta.glob('../assets/about/*.{png,jpg}', {
  eager: true,
  import: 'default'
}) as Record<string, string>
const resolveLocalAvatar = (name: string): string => {
  const found = Object.entries(avatarModules).find(([path]) => {
    const base = path.split('/').pop()?.split('.')[0]
    return base === name
  })
  return found ? found[1] : ''
}

const contributors = __APP_CONTRIBUTORS__.map((c) => ({ ...c, avatar: resolveLocalAvatar(c.name) }))
</script>

<style scoped>
.about-dialog :deep(.el-dialog__body) {
  text-align: center;
  padding: 20px;
}

.about-content {
  text-align: center;
}

.about-logo {
  width: clamp(40px, 10vh, 72px);
  height: clamp(40px, 10vh, 72px);
  margin: 0 auto 16px;
}

.about-logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.about-title {
  color: var(--about-title-color);
  font-size: 20px;
  margin: 0 0 8px 0;
}

.about-version {
  color: var(--about-version-color);
  font-size: 14px;
  margin: 0 0 8px 0;
}

.about-desc {
  color: var(--about-desc-color);
  font-size: 13px;
  margin: 0 0 16px 0;
}

.about-divider {
  height: 1px;
  background: var(--about-divider-bg);
  margin: 16px 0;
}

.about-author,
.about-copyright {
  color: var(--about-desc-color);
  font-size: 12px;
  margin: 4px 0;
}

.about-links {
  color: var(--about-link-color);
  font-size: 13px;
  margin: 8px 0 0 0;
}

.about-links a {
  color: var(--about-link-color);
  text-decoration: none;
  margin: 0 8px;
}

.about-links a:hover {
  text-decoration: underline;
}

.about-contributors-title {
  color: var(--about-desc-color);
  font-size: 13px;
  margin: 0 0 12px 0;
}

.contributor-list {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}

.contributor-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 72px;
  text-decoration: none;
  color: var(--about-desc-color);
  transition: transform 0.2s ease;
}

.contributor-item:hover {
  transform: translateY(-4px);
}

.contributor-avatar {
  width: clamp(32px, 7vh, 48px);
  height: clamp(32px, 7vh, 48px);
  border-radius: 50%;
  object-fit: cover;
  border: 2px solid transparent;
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.contributor-item:hover .contributor-avatar {
  border-color: var(--about-link-color);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
}

.contributor-name {
  margin-top: 8px;
  font-size: 12px;
  transition: color 0.2s ease;
}

.contributor-item:hover .contributor-name {
  color: var(--about-link-color);
}
@media (max-height: 550px) {
  .about-content
    :is(
      .about-logo,
      .about-title,
      .about-version,
      .about-desc,
      .about-contributors-title,
      .about-links
    ) {
    margin-bottom: 5px;
  }
  .about-divider {
    margin: 7px 0;
  }
}
</style>
