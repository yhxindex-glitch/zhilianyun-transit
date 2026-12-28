import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpenText,
  ChevronDown,
  History,
  LoaderCircle,
  MessageSquarePlus,
  Package,
  MessagesSquare,
  X,
} from 'lucide-react'
import { get } from './ui'
import './conversation-tabs.css'

const uid = () => crypto.randomUUID().replaceAll('-', '')
function conversation(seed = {}) {
  return {
    id: 'conversation-' + uid(),
    thread: uid(),
    oid: '',
    text: '',
    intent: '',
    boundQuote: null,
    items: [],
    hasMore: false,
    selection: null,
    reference: null,
    decision: null,
    busy: '',
    error: '',
    modal: null,
    unread: false,
    review: null,
    loadingThread: null,
    ...seed,
  }
}
const empty = (t) =>
  !t.oid &&
  !t.busy &&
  !t.decision &&
  !t.items.length &&
  !t.review &&
  !t.boundQuote &&
  !t.modal?.choice &&
  !t.reference &&
  !t.title &&
  !t.error
const writing = (t) => !!(t.busy || t.decision)
const needsReview = (t) =>
  !!(
    t.review ||
    t.modal?.choice ||
    t.items.some((x) => x.operation?.status === 'pending' && x.operation.expires * 1000 > Date.now())
  )
// Upload only UI state. The server owns messages, summaries, references to
// business operations and their current confirmation status.
function composer(t) {
  return {
    oid: t.oid,
    text: t.text,
    intent: t.intent,
    boundQuote: t.boundQuote ?? null,
    reference: t.reference ?? null,
  }
}
function snapshot({ tabs, selected }) {
  return JSON.stringify({
    tabs: tabs.map((t) => ({
      id: t.id,
      thread: t.thread,
      ...composer(t),
      unread: !!t.unread,
      selection: t.selection ?? null,
    })),
    selected,
  })
}
function deskState(tabs, selected) {
  if (!tabs.length) tabs = [conversation()]
  return { tabs, selected: tabs.find((t) => t.id === selected)?.id || tabs[0].id }
}
function fromServer(data) {
  if (!Array.isArray(data?.tabs) || !Number.isInteger(data.version))
    throw Error('无法读取工作台记录，请重新加载。')
  return deskState(
    data.tabs.map((t) => conversation(t)),
    data.selected,
  )
}

// Another browser may save first. Reapply only local changes relative to
// the acknowledged version. Never move a draft to a different order.
function reconcile(base, local, remote) {
  const index = (d) => new Map(d.tabs.map((t) => [t.thread, t]))
  const before = index(base)
  const latest = index(remote)
  const unchanged = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const sameDraft = (a, b) => b && unchanged(composer(a), composer(b))
  let selected = local.selected
  const tabs = []
  for (const t of local.tabs) {
    const old = before.get(t.thread)
    const other = latest.get(t.thread)
    if (!other) {
      if (!sameDraft(t, old) || writing(t) || needsReview(t)) tabs.push(t)
      continue
    }
    latest.delete(t.thread)
    // In-flight responses are bound to the local tab ID and must land there.
    const live = writing(t) || needsReview(t)
    if (live) {
      tabs.push(t)
      if (other.text && !sameDraft(other, old) && !sameDraft(t, other)) {
        tabs.push(conversation({ ...composer(other), error: '另一窗口的草稿已单独保留，请核对后再发送。' }))
      }
      continue
    }
    const changed = !sameDraft(t, old)
    if (changed && other.text && !sameDraft(other, old) && !sameDraft(t, other)) {
      tabs.push({ ...other, id: t.id })
      if (t.text) {
        const copy = conversation({ ...composer(t), error: '另一窗口已修改原对话，本页草稿已单独保留。' })
        if (selected === t.id) selected = copy.id
        tabs.push(copy)
      }
      continue
    }
    tabs.push({
      ...other,
      id: t.id,
      ...(changed ? composer(t) : {}),
      selection: unchanged(t.selection, old?.selection) ? other.selection : t.selection,
      unread: t.id === selected ? false : t.unread !== old?.unread ? t.unread : other.unread,
    })
  }
  for (const t of latest.values()) {
    const old = before.get(t.thread)
    if (!old || !sameDraft(t, old)) tabs.push(t)
  }
  return deskState(tabs, selected)
}

const endpoint = '/api/ai/desk'
function useDeskStorage({ request, scenario, lab, user }, desk, setDesk) {
  const [ready, setReady] = useState(false)
  const [saveError, setError] = useState('')
  const storage = useRef()
  const actor = user.name
  useLayoutEffect(() => {
    const scope = { scenario, lab: !!lab, actor }
    let stopped = false,
      pending = false,
      version,
      saved,
      local,
      timer
    async function read() {
      const data = await request(endpoint + '?' + new URLSearchParams(scope))
      return { state: fromServer(data), version: data.version, initial: data.tabs.length === 0 }
    }
    async function load() {
      if (pending || stopped) return
      pending = true
      setError('')
      try {
        const result = await read()
        if (stopped) return
        version = result.version
        local = result.state
        saved = result.initial ? snapshot({ tabs: [], selected: '' }) : snapshot(local)
        setDesk(local)
        setReady(true)
      } catch (e) {
        if (!stopped) setError(e.message || '上次打开的对话加载失败。')
      } finally {
        pending = false
      }
    }
    async function flush() {
      clearTimeout(timer)
      if (!local || pending || stopped) return
      const current = snapshot(local)
      if (current === saved) return
      pending = true
      let success = false
      try {
        const body = JSON.stringify({ ...scope, version, ...JSON.parse(current) })
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          keepalive: new Blob([body]).size < 64000,
        })
        if (stopped) return
        if (response.status === 401) window.dispatchEvent(new Event('expired'))
        if (response.status === 409) {
          const remote = await read()
          if (stopped) return
          if (remote.version === version) throw Error('工作区已变化，请重新加载。')
          const merged = reconcile(JSON.parse(saved), local, remote.state)
          version = remote.version
          saved = snapshot(remote.state)
          local = merged
          setDesk(merged)
        } else {
          const data = await response.json().catch(() => null)
          if (stopped) return
          if (!response.ok || !Number.isInteger(data?.version))
            throw Error(typeof data?.detail === 'string' ? data.detail : '请检查连接后重试。')
          version = data.version
          saved = current
        }
        setError('')
        success = true
      } catch (e) {
        if (!stopped) setError('标签和草稿未同步。' + e.message)
      } finally {
        pending = false
        if (success && !stopped && saved !== snapshot(local)) timer = setTimeout(flush, 60)
      }
    }
    function update(state) {
      if (!local) return
      const next = snapshot(state)
      if (
        snapshot(local) !== next ||
        (!local.tabs.some((t) => t.items.length) && state.tabs.some((t) => t.items.length))
      ) {
        clearTimeout(timer)
        if (next !== saved) timer = setTimeout(flush, 180)
        else if (!pending) setError('')
      }
      local = state
    }
    storage.current = { update, retry: () => (local ? flush() : load()) }
    const onHidden = () => {
      if (document.hidden) flush()
    }
    const onComposerBlur = (e) => {
      if (e.target.matches?.('.ai-compose textarea')) flush()
    }
    document.addEventListener('focusout', onComposerBlur)
    window.addEventListener('pagehide', flush)
    window.addEventListener('online', flush)
    document.addEventListener('visibilitychange', onHidden)
    load()
    return () => {
      flush()
      stopped = true
      document.removeEventListener('focusout', onComposerBlur)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', flush)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [request, scenario, lab, actor, setDesk])
  useLayoutEffect(() => {
    if (ready) storage.current.update(desk)
  }, [desk, ready])
  return { ready, saveError, retrySave: () => storage.current.retry() }
}

// Each asynchronous operation receives a writer bound to its originating tab.
// Switching the visible tab never changes the destination of a pending response.
export function useConversations({ visible, context, navigation, request, lab, scenario, user }) {
  const [desk, setDesk] = useState(() => deskState([]))
  const storage = useDeskStorage({ request, lab, scenario, user }, desk, setDesk)
  const { tabs, selected } = desk
  const current = tabs.find((t) => t.id === selected)
  const foreground = useRef(null)
  const positions = useRef(new Map())
  const nav = useRef(null)
  useLayoutEffect(() => {
    foreground.current = visible ? selected : null
    return () => {
      foreground.current = null
    }
  }, [visible, selected])
  function patch(id, change) {
    const visibleHere = foreground.current === id
    setDesk((prev) => {
      const pos = prev.tabs.findIndex((t) => t.id === id)
      if (pos < 0) return prev
      const old = prev.tabs[pos]
      const updated = { ...old, ...(typeof change === 'function' ? change(old) : change) }
      if (writing(old) && !writing(updated) && (!visibleHere || prev.selected !== id)) updated.unread = true
      const list = prev.tabs.slice()
      list[pos] = updated
      return { ...prev, tabs: list }
    })
  }
  const setField = (field) => (value) =>
    patch(selected, (t) => ({ [field]: typeof value === 'function' ? value(t[field]) : value }))
  function focus(id) {
    setDesk((prev) =>
      prev.tabs.some((t) => t.id === id)
        ? {
            selected: id,
            tabs: prev.tabs.map((t) => (t.id === id ? { ...t, unread: false } : t)),
          }
        : prev,
    )
  }
  function add(seed = {}, replaceBlank = false) {
    if (tabs.length >= 200 && !(replaceBlank && empty(current) && !current.text.trim())) {
      window.alert('已打开 200 个对话，请先关闭不需要的标签。')
      return null
    }
    const tab = conversation(seed)
    setDesk((prev) => {
      const active = prev.tabs.find((t) => t.id === prev.selected)
      const reuse = replaceBlank && empty(active) && !active.text.trim()
      return {
        selected: tab.id,
        tabs: reuse ? prev.tabs.map((t) => (t === active ? tab : t)) : [...prev.tabs, tab],
      }
    })
    return tab.id
  }
  function close(t) {
    if (writing(t)) return
    const pending = needsReview(t)
    if (
      (pending || t.text.trim()) &&
      !window.confirm(
        pending
          ? '这条对话还有待确认的内容。关闭标签不会执行变更，确定关闭吗？'
          : '关闭后会丢弃这条对话的未发送草稿，确定关闭吗？',
      )
    )
      return
    remove(t.thread)
  }
  function remove(thread, deleted = false) {
    const id = tabs.find((t) => t.thread === thread)?.id
    if (id) positions.current.delete(id)
    const fallback = conversation()
    setDesk((prev) => {
      const index = prev.tabs.findIndex((row) => row.thread === thread)
      if (!deleted && (index < 0 || writing(prev.tabs[index]))) return prev
      const list = prev.tabs.filter((row) => row.thread !== thread)
      if (!list.length) return { tabs: [fallback], selected: fallback.id }
      const selected =
        prev.tabs[index]?.id === prev.selected ? list[Math.min(index, list.length - 1)].id : prev.selected
      return {
        tabs: list.map((row) => {
          const current = deleted && row.reference?.thread === thread ? { ...row, reference: null } : row
          return current.id === selected ? { ...current, unread: false } : current
        }),
        selected,
      }
    })
  }
  function discard(thread) {
    remove(thread, true)
  }
  function route(oid, ctx = {}) {
    const found = tabs.find((t) => t.oid === oid && !t.boundQuote)
    if (empty(current) && !ctx.prompt && !ctx.quote) {
      // Bind a blank tab (including its draft) without touching other conversations.
      patch(selected, { oid, modal: null, error: '' })
    } else if (!ctx.prompt && !ctx.quote && found) focus(found.id)
    else add({ oid, text: ctx.prompt || '', intent: ctx.role || '', boundQuote: ctx.quote || null }, true)
  }
  function restore(entry) {
    const previous = tabs.find((t) => t.thread === entry.thread)
    if (previous) {
      focus(previous.id)
      return null
    }
    return add(
      {
        oid: entry.order?.startsWith('@') ? '' : entry.order || '',
        thread: entry.thread,
        title: entry.title || '',
        busy: '读取历史对话…',
        loadingThread: entry.thread,
      },
      true,
    )
  }
  function move(id, target) {
    setDesk((prev) => {
      const from = prev.tabs.findIndex((t) => t.id === id)
      const to = prev.tabs.findIndex((t) => t.id === target)
      if (from === -1 || to === -1 || from === to) return prev
      const tabs = prev.tabs.slice()
      tabs.splice(to, 0, ...tabs.splice(from, 1))
      return { ...prev, tabs }
    })
  }
  useLayoutEffect(() => {
    if (!storage.ready || !visible || nav.current === navigation) return
    nav.current = navigation
    if (context.tabId && tabs.some((t) => t.id === context.tabId)) focus(context.tabId)
    else if (context.order || context.prompt) route(context.order || '', context)
    else if (current.unread) focus(selected)
  }, [visible, navigation, storage.ready])
  return {
    ...storage,
    tabs,
    current,
    focus,
    close,
    move,
    discard,
    add,
    route,
    restore,
    patch,
    setField,
    positions,
    foreground,
  }
}

function describe(t, s) {
  const order = get(s.orders, t.oid)
  const title = t.title || t.items[0]?.question?.trim().replace(/\s+/g, ' ').slice(0, 48)
  if (order)
    return {
      title: title || order.id + ' · ' + order.goods,
      detail: (title ? order.id + ' · ' : '') + order.a + ' → ' + order.b,
    }
  if (t.oid) return { title: title || t.oid, detail: t.oid + ' · 订单已变更' }
  return {
    title: title || '新对话',
    detail: t.items.length ? (t.items.at(-1)?.kind === 'overview' ? '业务概览' : '业务对话') : '自动关联订单',
  }
}

export default function ConversationTabs({ s, desk, onHistory, onMemory, historyOpen, memoryOpen }) {
  const { tabs, current, focus, close, add, move } = desk
  const rail = useRef()
  const indicator = useRef()
  const list = useRef()
  const [overflow, markOverflow] = useState(false)
  const tabOrder = tabs.map((t) => t.id).join('|')
  const drag = useRef(null)
  const [dropAt, setDropAt] = useState(null)
  const counts = new Map()
  const labels = tabs.map((t) => {
    const { title, detail } = describe(t, s)
    const key = JSON.stringify([t.oid, title])
    const number = (counts.get(key) || 0) + 1
    counts.set(key, number)
    return { title: number > 1 ? title + ' (' + number + ')' : title, detail }
  })
  useLayoutEffect(() => {
    const bar = rail.current,
      group = list.current,
      marker = indicator.current
    const selected = group.querySelector('[aria-selected=true]')?.parentElement
    if (!selected) return
    function position() {
      markOverflow(group.offsetWidth > bar.clientWidth + 1)
      marker.style.width = selected.offsetWidth + 'px'
      marker.style.transform = 'translateX(' + selected.offsetLeft + 'px)'
      if (selected.offsetLeft < bar.scrollLeft) bar.scrollLeft = selected.offsetLeft
      else if (selected.offsetLeft + selected.offsetWidth > bar.scrollLeft + bar.clientWidth)
        bar.scrollLeft = selected.offsetLeft + selected.offsetWidth - bar.clientWidth
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(bar)
    observer.observe(group)
    return () => observer.disconnect()
  }, [current.id, tabOrder])
  function keyboard(e, index) {
    const dest = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[e.key]
    if (dest != null) {
      e.preventDefault()
      if (e.altKey) move(tabs[index].id, tabs[dest].id)
      else {
        focus(tabs[dest].id)
        list.current.querySelectorAll('[role=tab]')[dest].focus({ preventScroll: true })
      }
    } else if (e.key === 'Delete') {
      e.preventDefault()
      close(tabs[index])
    }
  }
  return (
    <div className="ai-controls conversation-bar">
      <div
        className="conversation-rail"
        ref={rail}
        onWheel={(e) => {
          const bar = rail.current
          if (!e.deltaX && bar.scrollWidth > bar.clientWidth) bar.scrollLeft += e.deltaY
        }}
      >
        <div ref={list} className="conversation-list" role="tablist" aria-label="工作台对话">
          {tabs.map((t, index) => {
            const selected = t === current
            const { title, detail } = labels[index]
            const state = writing(t)
              ? '处理中'
              : t.error
                ? '处理失败'
                : needsReview(t)
                  ? '待确认'
                  : t.unread
                    ? '新回复'
                    : t.text.trim()
                      ? '有草稿'
                      : ''
            const Icon = writing(t) ? LoaderCircle : t.oid ? Package : MessagesSquare
            return (
              <div
                className={'conversation-tab' + (selected ? ' selected' : '')}
                key={t.id}
                data-drop={
                  dropAt === t.id
                    ? tabs.findIndex((row) => row.id === drag.current) < index
                      ? 'after'
                      : 'before'
                    : undefined
                }
                onDragOver={(e) => {
                  if (!drag.current) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  setDropAt(drag.current === t.id ? null : t.id)
                }}
                onDrop={(e) => {
                  if (!drag.current) return
                  e.preventDefault()
                  move(drag.current, t.id)
                  setDropAt(null)
                }}
              >
                <button
                  type="button"
                  id={t.id}
                  draggable={tabs.length > 1}
                  onDragStart={(e) => {
                    drag.current = t.id
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('application/x-transit-tab', t.id)
                  }}
                  onDragEnd={() => {
                    drag.current = null
                    setDropAt(null)
                  }}
                  className="conversation-switch"
                  role="tab"
                  aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete"
                  aria-selected={selected}
                  aria-controls={selected ? 'active-conversation' : undefined}
                  tabIndex={selected ? 0 : -1}
                  title={title + '　' + detail + (state ? ' · ' + state : '')}
                  onKeyDown={(e) => keyboard(e, index)}
                  onClick={() => focus(t.id)}
                >
                  <Icon size={16} className={writing(t) ? 'ai-spin' : ''} />
                  <span className="conversation-name">
                    <b>
                      <span>{title}</span>
                      {state && !writing(t) && (!selected || state === '待确认') && (
                        <i data-state={state}>{state}</i>
                      )}
                    </b>
                    <small>{detail}</small>
                  </span>
                </button>
                <button
                  type="button"
                  className="conversation-close"
                  onClick={() => close(t)}
                  disabled={writing(t)}
                  aria-label={'关闭 ' + title}
                  title={writing(t) ? '请等待当前请求完成' : '关闭标签，保留历史对话'}
                >
                  <X size={14} />
                </button>
              </div>
            )
          })}
          <span aria-hidden="true" ref={indicator} className="conversation-marker" />
        </div>
      </div>
      {overflow && (
        <label className="conversation-overflow" title="切换已打开的对话">
          <ChevronDown size={17} />
          <select aria-label="切换已打开的对话" value={current.id} onChange={(e) => focus(e.target.value)}>
            {tabs.map((t, i) => {
              const { title, detail } = labels[i]
              return (
                <option key={t.id} value={t.id}>
                  {i + 1}. {title}　{detail}
                  {writing(t) ? ' · 处理中' : t.unread ? ' · 新回复' : ''}
                </option>
              )
            })}
          </select>
        </label>
      )}
      <div className="conversation-tools">
        <button
          className="desk-command"
          aria-label="历史对话"
          title="历史对话"
          aria-expanded={!!historyOpen}
          onClick={onHistory}
        >
          <History size={16} />
          <span>历史对话</span>
        </button>
        <button
          className="desk-command"
          aria-label="会话记忆"
          title="会话记忆"
          aria-expanded={!!memoryOpen}
          onClick={onMemory}
        >
          <BookOpenText size={16} />
          <span>会话记忆</span>
        </button>
        <button className="desk-command desk-new" aria-label="新对话" title="新对话" onClick={() => add()}>
          <MessageSquarePlus size={16} />
          <span>新对话</span>
        </button>
      </div>
    </div>
  )
}
