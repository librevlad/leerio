<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useNetwork } from '@/composables/useNetwork'
import { useServerFeatures } from '@/composables/useServerFeatures'
import { IconUpload, IconPlay, IconMicrophone, IconSmartphone } from '@/components/shared/icons'
import UploadTab from '@/components/upload/UploadTab.vue'
import TTSTab from '@/components/upload/TTSTab.vue'
import EmptyState from '@/components/shared/EmptyState.vue'
import LocalTab from '@/components/upload/LocalTab.vue'

const { t } = useI18n()
const { isOnline, saidByBar } = useNetwork()
const { serverReachable, isLoggedIn } = useAuth()
const { youtube } = useServerFeatures()
const route = useRoute()
const router = useRouter()
const isNative = Capacitor.isNativePlatform()

const forms = {
  upload: { label: 'upload.tabUpload', icon: IconUpload },
  tts: { label: 'upload.tabTts', icon: IconMicrophone },
  local: { label: 'upload.tabLocal', icon: IconSmartphone },
}
type Tab = keyof typeof forms

// The APK without the server offers what works on the device (as the "+" menu does)
const tabs = computed<Tab[]>(() => (isNative && !serverReachable.value ? ['local'] : ['upload', 'tts', 'local']))
// Uploading to a server must always be an explicit choice.
const chosen = ref<Tab>(String(route.query.tab) in forms ? (route.query.tab as Tab) : 'local')
const activeTab = computed(() => (tabs.value.includes(chosen.value) ? chosen.value : 'local'))

/** On a phone the row of tabs is wider than the screen */
const tabRow = ref<HTMLElement>()
function showActiveTab() {
  tabRow.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ inline: 'center', block: 'nearest' })
}
onMounted(showActiveTab)
watch(activeTab, showActiveTab, { flush: 'post' })

const dirty = reactive<Record<Tab, boolean>>({ upload: false, tts: false, local: false })
const unsaved = () => Object.values(dirty).some(Boolean)

onBeforeRouteLeave(() => !unsaved() || confirm(t('upload.leaveConfirm')))

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (unsaved()) e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload))
</script>

<template>
  <div>
    <h1 class="page-title mb-6">{{ t('upload.title') }}</h1>

    <div v-if="tabs.length > 1" ref="tabRow" class="scrollbar-hide mb-6 flex gap-2 overflow-x-auto">
      <button
        v-for="tab in tabs"
        :key="tab"
        :aria-current="activeTab === tab ? 'page' : undefined"
        class="flex min-h-11 flex-shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-[13px] font-medium transition-colors"
        :class="
          activeTab === tab
            ? 'border-(--accent)/30 bg-(--accent)/10 text-(--accent)'
            : 'border-transparent text-(--t3) hover:bg-white/5 hover:text-(--t2)'
        "
        @click="chosen = tab"
      >
        <component :is="forms[tab].icon" :size="16" />
        {{ t(forms[tab].label) }}
      </button>
      <button
        v-if="youtube"
        class="flex min-h-11 flex-shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-transparent px-4 py-2 text-[13px] font-medium text-(--t3) transition-colors hover:bg-white/5 hover:text-(--t2)"
        @click="router.push('/youtube-import')"
      >
        <IconPlay :size="16" />
        {{ t('upload.tabYouTube') }}
      </button>
    </div>

    <EmptyState
      v-if="!isLoggedIn && activeTab !== 'local'"
      :title="t('errors.signIn')"
      :action-label="t('nav.login')"
      @action="router.push('/login')"
    />
    <!-- Kept alive: what was entered in one form survives a look at another -->
    <KeepAlive v-else>
      <UploadTab v-if="activeTab === 'upload'" v-model:dirty="dirty.upload" />
      <TTSTab v-else-if="activeTab === 'tts'" v-model:dirty="dirty.tts" />
      <LocalTab v-else v-model:dirty="dirty.local" />
    </KeepAlive>

    <div
      v-if="!isOnline && !saidByBar() && activeTab !== 'local'"
      class="mt-5 max-w-xl rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-3 text-[13px] text-(--t2)"
    >
      {{ t('upload.offlineNote') }}
    </div>
  </div>
</template>
