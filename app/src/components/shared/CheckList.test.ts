import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import i18n from '../../i18n'
import CheckList from './CheckList.vue'

it('a long list is shown to its end, page by page', async () => {
  i18n.global.locale.value = 'ru'
  const items = Array.from({ length: 250 }, (_, i) => ({ key: String(i), label: `Тег ${i}`, checked: false }))
  const w = mount(CheckList, { props: { items, placeholder: 'Тег' }, global: { plugins: [i18n] } })
  const rows = () => w.findAll('[role="checkbox"]').length
  const more = () => w.findAll('button').find((b) => b.text() === 'Показать ещё')
  expect(rows()).toBe(100)
  await more()!.trigger('click')
  await more()!.trigger('click')
  expect(rows()).toBe(250)
  expect(more()).toBeUndefined()
})
