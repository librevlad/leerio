import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n from '../../i18n'
import LongText from './LongText.vue'

const show = (text: string) => mount(LongText, { props: { text }, global: { plugins: [i18n] } })

it('a long text is collapsed until it is opened', async () => {
  i18n.global.locale.value = 'ru'
  const w = show('слово '.repeat(200))
  expect(w.get('p').classes()).toContain('line-clamp-6')
  expect(w.get('button').text()).toBe('Читать далее')
  await w.get('button').trigger('click')
  expect(w.get('p').classes()).not.toContain('line-clamp-6')
  expect(w.get('button').text()).toBe('Свернуть')
})

it('a short one has nothing to press', () => {
  expect(show('Реве та стогне').find('button').exists()).toBe(false)
})
