<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { DMCA_EMAIL } from '../config'

const { t, locale } = useI18n()
const router = useRouter()
const updated = computed(() =>
  new Date(2026, 2, 26).toLocaleDateString(locale.value, { day: 'numeric', month: 'long', year: 'numeric' }),
)
</script>

<template>
  <div class="dmca-page">
    <button class="dmca-back" @click="router.back()">&larr; {{ t('common.back') }}</button>
    <h1 class="dmca-title">{{ t('dmca.title') }}</h1>
    <p class="dmca-date">{{ t('dmca.updated', { date: updated }) }}</p>

    <section>
      <h2 class="dmca-heading">{{ t('dmca.noticeTitle') }}</h2>
      <p class="dmca-text">{{ t('dmca.noticeText') }}</p>
      <ul class="dmca-list">
        <li>{{ t('dmca.signature') }}</li>
        <li>{{ t('dmca.noticeWork') }}</li>
        <li>{{ t('dmca.noticeMaterial') }}</li>
        <li>{{ t('dmca.noticeContact') }}</li>
        <li>{{ t('dmca.noticeGoodFaith') }}</li>
        <li>{{ t('dmca.noticeAccurate') }}</li>
      </ul>
    </section>

    <section>
      <h2 class="dmca-heading">{{ t('dmca.agentTitle') }}</h2>
      <p class="dmca-text">
        {{ t('dmca.agentText') }}
        <a :href="`mailto:${DMCA_EMAIL}`" class="dmca-link">{{ DMCA_EMAIL }}</a>
      </p>
      <p class="dmca-text">{{ t('dmca.agentSubject') }}</p>
    </section>

    <section>
      <h2 class="dmca-heading">{{ t('dmca.counterTitle') }}</h2>
      <p class="dmca-text">{{ t('dmca.counterText') }}</p>
      <ul class="dmca-list">
        <li>{{ t('dmca.signature') }}</li>
        <li>{{ t('dmca.counterMaterial') }}</li>
        <li>{{ t('dmca.counterMistake') }}</li>
        <li>{{ t('dmca.counterContact') }}</li>
        <li>{{ t('dmca.counterCourt') }}</li>
      </ul>
    </section>

    <section>
      <h2 class="dmca-heading">{{ t('dmca.repeatTitle') }}</h2>
      <p class="dmca-text">{{ t('dmca.repeatText') }}</p>
    </section>
  </div>
</template>

<style scoped>
.dmca-page {
  max-width: 800px;
  margin: 0 auto;
}

.dmca-back {
  display: inline-block;
  min-height: 44px;
  margin-bottom: 12px;
  padding: 0;
  border: none;
  background: none;
  color: var(--t3);
  font-size: 13px;
  cursor: pointer;
  transition: color 0.15s;
}

.dmca-back:hover {
  color: var(--t1);
}

.dmca-title {
  font-size: 24px;
  font-weight: 800;
  color: var(--t1);
  margin-bottom: 4px;
}

.dmca-date {
  font-size: 13px;
  color: var(--t3);
  margin-bottom: 32px;
}

.dmca-heading {
  font-size: 18px;
  font-weight: 700;
  color: var(--t1);
  margin: 28px 0 10px;
}

.dmca-text {
  font-size: 14px;
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 12px;
}

.dmca-list {
  padding-left: 20px;
  margin-bottom: 12px;
}

.dmca-list li {
  font-size: 14px;
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 6px;
}

.dmca-link {
  color: var(--accent);
  text-decoration: none;
}

.dmca-link:hover {
  text-decoration: underline;
}
</style>
