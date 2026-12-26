(async () => {
  const put = (name, store, rows) => new Promise((ok, no) => {
    const r = indexedDB.open(name)
    r.onupgradeneeded = () => r.result.createObjectStore(store)
    r.onerror = () => no(r.error)
    r.onsuccess = () => {
      const t = r.result.transaction(store, 'readwrite')
      for (const [k, v] of Object.entries(rows)) t.objectStore(store).put(v, k)
      t.oncomplete = () => { r.result.close(); ok() }
      t.onerror = () => no(t.error)
    }
  })
  const now = '2026-11-27T12:40:00.000Z', fs = {}, pos = {}, prog = {}, status = {}
  const dirs = ['Кабейн Оливия - Харизма', 'Трейси Брайан - Нет оправданий!', "O'Reilly - Ёжик в тумане й"]
  dirs.forEach((d, i) => {
    const id = 'fs:' + d
    fs[id] = {id, title: d.split(' - ')[1], author: d.split(' - ')[0], folderPath: 'Audiobooks/' + d, sizeBytes: 1000, synced: false, addedAt: now,
      tracks: [1, 2, 10].map((n, j) => ({index: j, filename: n + '.mp3', path: `Audiobooks/${d}/${n}.mp3`, duration: 0}))}
    pos[id] = {track_index: i, position: 63.25 + i}
    localStorage.setItem('leerio_pos_' + id, JSON.stringify(pos[id]))
    prog[id] = 20 + i; status[id] = {status: i ? 'reading' : 'done', updated: now}
  })
  const [a, b, c] = Object.keys(fs)
  localStorage.setItem('leerio_fs_books', JSON.stringify(fs))
  localStorage.setItem('leerio_last_played', JSON.stringify({id: b, title: fs[b].title, author: fs[b].author}))
  localStorage.setItem('leerio_playback_rate', '1.25')
  localStorage.setItem('leerio_onboarded', '1')
  localStorage.setItem('leerio_locale', 'ru')
  await put('leerio-position', 'position', pos)
  await put('leerio-progress', 'progress', prog)
  await put('leerio-status', 'book-status', status)
  await put('leerio-notes', 'notes', {[a]: 'Заметка к «Харизме»', [c]: 'Вторая\nзаметка'})
  await put('leerio-ratings', 'ratings', {[a]: 5, [b]: 3})
  await put('leerio-tags', 'tags', {[a]: ['дорога', 'перечитать']})
  await put('leerio-bookmarks', 'bookmarks', {[b]: [{id: 1795773600000, track: 1, time: 4.5, note: 'важное место', ts: now}]})
  await put('leerio-quotes', 'quotes', {1795773600001: {id: 1795773600001, text: 'Цитата из книги', book: fs[a].title, author: fs[a].author, ts: now}})
  return 'seeded ' + dirs.length
})()
