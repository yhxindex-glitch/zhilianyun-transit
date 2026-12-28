import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  GitBranch,
  History,
  ListFilter,
  LocateFixed,
  LoaderCircle,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Quote,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { Modal } from './ui'
import './conversation-history.css'

// Group by the same calendar day as the server's date filters, even on another device.
const beijing = (at) => new Date(new Date(at).getTime() + 8 * 3600000).toISOString()
const todayKey = () => beijing(Date.now()).slice(0, 10)
const shortTime = (at, today) => {
  const stamp = beijing(at)
  if (stamp.startsWith(today)) return stamp.slice(11, 16)
  return stamp.slice(stamp.startsWith(today.slice(0, 4)) ? 5 : 0, 10).replaceAll('-', '/')
}
function groupLabel(row, today) {
  if (row.pinned) return '置顶'
  const day = beijing(row.at).slice(0, 10)
  const age = (Date.parse(today) - Date.parse(day)) / 86400000
  if (age === 0) return '今天'
  if (age === 1) return '昨天'
  if (age > 1 && age < 7) return '近七天'
  return day.slice(0, 4) + ' 年 ' + Number(day.slice(5, 7)) + ' 月'
}
const titleOf = (row) => row.title || row.question || '业务对话'
const filters = { order: '', customer: '', start: '', end: '' }
function Highlight({ text, term }) {
  const index = term && text ? text.toLowerCase().indexOf(term.toLowerCase()) : -1
  return index === -1 ? (
    text
  ) : (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + term.length)}</mark>
      {text.slice(index + term.length)}
    </>
  )
}

function HistoryFilters({ s, value, change }) {
  const id = useId()
  const field = (key) => ({
    value: value[key],
    onChange: (event) => change({ ...value, [key]: event.target.value }),
  })
  return (
    <div className="ch-filters">
      <label>
        订单
        <input {...field('order')} maxLength={96} list={id + 'orders'} placeholder="输入订单号" />
      </label>
      <datalist id={id + 'orders'}>
        {s.orders?.map((order) => (
          <option key={order.id} value={order.id}>
            {order.name}
          </option>
        ))}
      </datalist>
      <label>
        客户
        <input {...field('customer')} maxLength={80} list={id + 'clients'} placeholder="输入客户名称" />
      </label>
      <datalist id={id + 'clients'}>
        {s.clients?.map((client) => (
          <option key={client.id} value={client.name} />
        ))}
      </datalist>
      <label>
        开始日期
        <input type="date" {...field('start')} max={value.end || undefined} />
      </label>
      <label>
        结束日期
        <input type="date" {...field('end')} min={value.start || undefined} />
      </label>
      <div>
        <small>按北京时间筛选</small>
        <button className="link" onClick={() => change(filters)}>
          清空筛选
        </button>
      </div>
    </div>
  )
}

function HistoryMenu({ menu, dismiss, perform, current, busy }) {
  const { row, anchor } = menu
  const ref = useRef(null)
  useLayoutEffect(() => {
    const el = ref.current
    const bounds = el.parentElement.getBoundingClientRect()
    const rect = anchor.getBoundingClientRect()
    const y = rect.bottom + 3 - bounds.top
    el.style.top =
      Math.max(6, y + el.offsetHeight > bounds.height - 6 ? rect.top - 3 - bounds.top - el.offsetHeight : y) +
      'px'
    el.querySelector('button:enabled')?.focus({ preventScroll: true })
  }, [anchor])
  useEffect(() => {
    const outside = (e) => {
      if (!anchor.contains(e.target) && !ref.current?.contains(e.target)) dismiss()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [anchor, dismiss])
  const items = [
    [
      'reference',
      Quote,
      '引用到当前对话',
      current.thread === row.thread || !!current.busy || !!current.decision,
    ],
    ['pin', row.pinned ? PinOff : Pin, row.pinned ? '取消置顶' : '置顶'],
    ['rename', Pencil, '重命名'],
    ['archive', row.archived ? ArchiveRestore : Archive, row.archived ? '恢复对话' : '归档'],
    ['delete', Trash2, '删除对话', busy],
  ]
  return (
    <div className="ch-menu" role="group" aria-label="管理对话" ref={ref}>
      {items.map(([action, Icon, text, disabled]) => (
        <button
          key={action}
          className={action === 'delete' ? 'ch-danger' : ''}
          disabled={disabled}
          onClick={() => perform(action, row)}
        >
          <Icon size={15} />
          {text}
        </button>
      ))}
    </div>
  )
}

function HistoryDialog({ dialog, close, save, pending, error, busy }) {
  const { row, action } = dialog
  const [title, setTitle] = useState(titleOf(row))
  const remove = action === 'delete'
  return (
    <Modal title={remove ? '删除对话' : '重命名对话'} onClose={close}>
      <form
        className="ch-edit"
        onSubmit={(e) => {
          e.preventDefault()
          if (!pending && (remove ? !busy : title.trim())) save(action, row, title.trim())
        }}
      >
        {remove ? (
          <>
            <strong>确定删除「{titleOf(row)}」吗？</strong>
            <p>对话及其草稿将无法恢复。已创建的分支会独立保留，已执行的业务操作不受影响。</p>
            {busy && <p>当前请求尚未完成，请稍后再删除。</p>}
          </>
        ) : (
          <label>
            对话标题
            <input
              autoFocus
              required
              maxLength={100}
              value={title}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p className="ch-danger" role="alert">
            {error}
          </p>
        )}
        <div>
          <button className="btn" type="button" disabled={pending} onClick={close}>
            取消
          </button>
          <button
            className={remove ? 'btn ch-remove' : 'btn primary'}
            disabled={pending || (remove ? busy : !title.trim())}
          >
            {pending && <LoaderCircle className="ai-spin" size={15} />}
            {remove ? '确认删除' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const typeNames = {
  order: '订单',
  client: '客户',
  carrier: '承运商',
  product: '货品',
  resource: '班次',
  candidate: '候选路线',
  plan: '执行方案',
  proposal: '待审方案',
  quote: '报价',
  event: '异常事件',
  past: '历史运输',
  conversation: '引用对话',
}
function MemoryReferences({ entries, onLocate }) {
  const [all, reveal] = useState(false)
  return (
    <section>
      <h4>
        关联业务记录 <small>{entries.length} 条</small>
      </h4>
      <dl>
        {(all ? entries : entries.slice(0, 8)).map((row, i) => {
          const label = String(row.label || row.id)
          const showCode =
            row.id && !label.includes(row.id) && !['candidate', 'conversation'].includes(row.type)
          return (
            <div key={i}>
              <dt>{typeNames[row.type] || '业务记录'}</dt>
              <dd>
                {label}
                {showCode && <small> · {row.id}</small>}
                {row.type === 'resource' && row.carrier && <small> · {row.carrier}</small>}
                {!!onLocate && !!row.messageId && (
                  <button
                    className="ch-locate"
                    aria-label={'定位关联问答 ' + label}
                    title="定位关联问答"
                    onClick={() => onLocate(row.messageId)}
                  >
                    <LocateFixed size={15} />
                  </button>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
      {entries.length > 8 && (
        <button className="link" onClick={() => reveal(!all)}>
          {all ? '收起记录' : '展开其余 ' + (entries.length - 8) + ' 条记录'}
        </button>
      )}
    </section>
  )
}

export function ConversationMemory({ request, lab, scenario, current, close, revision, onLocate, order }) {
  const { thread } = current
  const [data, show] = useState(null)
  const [error, fail] = useState('')
  const [reload, refresh] = useState(0)
  const [loading, wait] = useState(false)
  useEffect(() => {
    if (!thread || !current.items.length) return
    let active = true
    fail('')
    wait(true)
    request('/api/ai/memory?' + new URLSearchParams({ lab, scenario, thread }))
      .then((result) => {
        if (active) show(result)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
      .finally(() => {
        if (active) wait(false)
      })
    return () => {
      active = false
    }
  }, [thread, lab, scenario, revision, reload, current.items.length, request])
  return (
    <Modal title="会话记忆" sub={current.title || current.oid || '当前对话'} onClose={close}>
      <div className="ch-memory">
        {!thread || !current.items.length ? (
          <p>完成问答后，你可以在这里查看这次对话的业务条件和关联记录。</p>
        ) : (
          <>
            <div className="ch-memory-head">
              <small>
                {data ? '共 ' + data.total + ' 轮问答' : '当前对话'}
                {data?.updated && (
                  <span> · 摘要更新于 {beijing(data.updated).slice(0, 16).replace('T', ' ')}</span>
                )}
              </small>
              <button className="link" disabled={loading} onClick={() => refresh((n) => n + 1)}>
                <RefreshCw size={14} className={loading ? 'ai-spin' : ''} />
                {loading ? '读取中' : '刷新'}
              </button>
            </div>
            {error && (
              <p className="ch-danger" role="alert">
                {error}
              </p>
            )}
            {data && (
              <>
                {order && (
                  <section>
                    <h4>
                      当前订单条件 <small>{order.id}</small>
                    </h4>
                    <dl>
                      <div>
                        <dt>起讫地</dt>
                        <dd>
                          {order.a} → {order.b}
                        </dd>
                      </div>
                      <div>
                        <dt>货品</dt>
                        <dd>
                          {order.goods} · {order.q} 箱
                          {order.kgPerBox != null && ' · ' + order.kgPerBox + ' kg/箱'}
                          {order.m3PerBox != null && ' · ' + order.m3PerBox + ' m³/箱'}
                        </dd>
                      </div>
                      <div>
                        <dt>发运要求</dt>
                        <dd>
                          {[
                            order.t != null && '限 ' + order.t + ' 天',
                            order.cold && '全程冷藏',
                            ...(order.conditions || []),
                          ]
                            .filter(Boolean)
                            .join(' · ') || '未指定'}
                        </dd>
                      </div>
                    </dl>
                  </section>
                )}
                <section>
                  <h4>对话摘要 {data.covered > 0 && <small>已整理前 {data.covered} 轮</small>}</h4>
                  {data.summary ? (
                    <div className="ch-abstract">{data.summary}</div>
                  ) : (
                    <p>近期问答会直接用于追问。对话变长后，系统会自动整理摘要。</p>
                  )}
                </section>
                {[
                  ['constraints', '运输条件'],
                  ['preferences', '调度偏好'],
                  ['decisions', '决策与操作记录'],
                  ['pending', '待核对事项'],
                ].map(
                  ([key, title]) =>
                    data[key]?.length > 0 && (
                      <section key={key}>
                        <h4>{title}</h4>
                        <ul>
                          {data[key].map((value, i) => (
                            <li key={i}>{value}</li>
                          ))}
                        </ul>
                      </section>
                    ),
                )}
                {!!data.references?.length && (
                  <MemoryReferences
                    entries={data.references}
                    onLocate={
                      onLocate &&
                      ((id) => {
                        close()
                        onLocate(id)
                      })
                    }
                  />
                )}
                <p className="ch-note">
                  这些记录来自历史对话，仅供追问时参考。运力、价格、审批结果等以当前业务数据为准。
                </p>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

export default function ConversationHistory({
  request,
  lab,
  scenario,
  s,
  current,
  open,
  close,
  select,
  onReference,
  onDelete,
  onRename,
  isBusy,
  revision,
}) {
  const panel = useRef(null)
  const list = useRef(null)
  const [overlay, setOverlay] = useState(false)
  const [q, search] = useState('')
  const [filter, setFilter] = useState(filters)
  const [filtering, expand] = useState(false)
  const [archived, archive] = useState(false)
  const [page, setPage] = useState({ rows: [], more: false })
  const [loading, setLoading] = useState(true)
  const [error, fail] = useState('')
  const [pending, setPending] = useState(false)
  const [saveError, refuse] = useState('')
  const [menu, setMenu] = useState(null)
  const [dialog, edit] = useState(null)
  const [reload, refresh] = useState(0)
  const sequence = useRef(0)
  const term = q.trim()
  const query = new URLSearchParams({ lab, scenario, archived, q: term, ...filter }).toString()
  const badDates = filter.start && filter.end && filter.start > filter.end
  const activeFilters = Object.values(filter).filter(Boolean).length
  const today = todayKey()

  useLayoutEffect(() => {
    if (!open) return
    const sidebar = panel.current
    const container = sidebar.parentElement
    const previous = document.activeElement
    const chat = sidebar.nextElementSibling
    const inert = chat?.inert
    const update = () => {
      const floating = container.clientWidth < 850
      setOverlay(floating)
      // Keep keyboard navigation away from the composer when covered.
      if (chat && !inert) chat.inert = floating
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    sidebar.focus({ preventScroll: true })
    return () => {
      observer.disconnect()
      if (chat && !inert) chat.inert = false
      if (sidebar.contains(document.activeElement) || document.activeElement === document.body)
        previous?.focus({ preventScroll: true })
    }
  }, [open])

  async function load(offset, id) {
    setLoading(true)
    fail('')
    try {
      const data = await request('/api/ai/history?' + query + '&offset=' + offset)
      if (sequence.current !== id) return
      setPage((prev) => {
        const rows = offset ? prev.rows.concat(data.threads) : data.threads
        return {
          rows: Array.from(new Map(rows.map((row) => [row.thread, row])).values()),
          more: data.hasMore,
        }
      })
    } catch (e) {
      if (sequence.current === id) fail(e.message)
    } finally {
      if (sequence.current === id) setLoading(false)
    }
  }
  useEffect(() => {
    if (!open) {
      setMenu(null)
      edit(null)
      return
    }
    const id = ++sequence.current
    setMenu(null)
    if (badDates) {
      setLoading(false)
      fail('结束日期不能早于开始日期')
      return
    }
    fail('')
    setLoading(true)
    const timer = setTimeout(() => load(0, id), term || activeFilters ? 220 : 0)
    return () => {
      clearTimeout(timer)
      sequence.current++
    }
  }, [open, query, revision, reload])
  useEffect(() => {
    setPage({ rows: [], more: false })
    if (list.current) list.current.scrollTop = 0
  }, [query])
  if (!open) return null
  async function save(action, row, title) {
    if (pending || (action === 'delete' && isBusy(row.thread))) return
    const value = action === 'pin' ? !row.pinned : !row.archived
    setPending(true)
    refuse('')
    try {
      await request('/api/ai/conversation', {
        lab,
        scenario,
        thread: row.thread,
        action,
        ...(action === 'rename' ? { title } : action === 'delete' ? {} : { value }),
      })
      if (action === 'delete') onDelete(row)
      if (action === 'rename') onRename({ ...row, title })
      edit(null)
      refresh((n) => n + 1)
    } catch (e) {
      refuse(e.message)
    } finally {
      setPending(false)
    }
  }
  function perform(action, row) {
    menu?.anchor.focus({ preventScroll: true })
    setMenu(null)
    refuse('')
    if (action === 'reference') {
      onReference(row)
      close()
    } else if (action === 'rename' || action === 'delete') edit({ action, row })
    else save(action, row)
  }
  function escape(e) {
    if (e.key !== 'Escape' || dialog || e.nativeEvent.isComposing) return
    e.stopPropagation()
    if (menu) {
      menu.anchor.focus({ preventScroll: true })
      setMenu(null)
    } else if (filtering) expand(false)
    else close()
  }
  return (
    <>
      {overlay && <div className="ch-scrim" aria-hidden="true" onClick={close} />}
      <aside
        tabIndex={-1}
        ref={panel}
        className={'ch-panel' + (overlay ? ' ch-floating' : '')}
        aria-label="历史对话"
        onKeyDown={escape}
      >
        <div className="ch-head">
          <h3>
            <History />
            历史对话
          </h3>
          <button className="iconbtn" title="收起历史对话" aria-label="收起历史对话" onClick={close}>
            <PanelLeftClose />
          </button>
        </div>
        <div className="ch-search">
          <label>
            <Search size={15} />
            <input
              type="search"
              placeholder="搜索标题或消息"
              aria-label="搜索标题或消息"
              maxLength={120}
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <button
            className="iconbtn"
            title="按订单、客户和日期筛选"
            aria-label="筛选历史对话"
            aria-expanded={filtering}
            onClick={() => expand(!filtering)}
          >
            <ListFilter />
            {!!activeFilters && <b>{activeFilters}</b>}
          </button>
        </div>
        {filtering && <HistoryFilters {...{ s }} value={filter} change={setFilter} />}
        <div className="ch-switch" role="group" aria-label="历史范围">
          <button aria-pressed={!archived} onClick={() => archive(false)}>
            最近对话
          </button>
          <button aria-pressed={archived} onClick={() => archive(true)}>
            <Archive size={14} />
            已归档
          </button>
        </div>
        {saveError && !dialog && (
          <div className="ch-status" role="alert">
            {saveError}
            <button onClick={() => refuse('')} aria-label="关闭提示">
              <X size={15} />
            </button>
          </div>
        )}
        <div className="ch-list" ref={list} onScroll={() => menu && setMenu(null)} aria-busy={loading}>
          {page.rows.map((row, index) => {
            const group = groupLabel(row, today)
            const heading = !index || groupLabel(page.rows[index - 1], today) !== group
            const title = titleOf(row)
            const place = [row.order?.startsWith('@') ? '' : row.order, row.customer]
              .filter(Boolean)
              .join(' · ')
            const here = row.thread === current.thread
            const showMenu = menu?.row.thread === row.thread
            return (
              <React.Fragment key={row.thread}>
                {heading && (
                  <h4>
                    {group === '置顶' && <Pin size={12} />}
                    {group}
                  </h4>
                )}
                <div className={'ch-entry' + (here ? ' is-active' : '') + (showMenu ? ' is-managed' : '')}>
                  <button
                    className="ch-open"
                    aria-current={here ? 'true' : undefined}
                    title={title + (place ? ' · ' + place : '')}
                    onClick={() => {
                      select(row)
                      if (overlay) close()
                    }}
                  >
                    <strong>
                      {row.parent && <GitBranch size={13} aria-label="对话分支" />}
                      <Highlight text={title} term={term} />
                    </strong>
                    <small>
                      <span>{place || (row.count ? row.count + ' 轮问答' : '业务对话')}</span>
                      <time
                        dateTime={row.at}
                        title={beijing(row.at).slice(0, 16).replace('T', ' ') + ' 北京时间'}
                      >
                        {shortTime(row.at, today)}
                      </time>
                    </small>
                    {term && row.preview && row.preview !== title && (
                      <span className="ch-preview">
                        <Highlight text={row.preview} term={term} />
                      </span>
                    )}
                  </button>
                  <button
                    className="iconbtn ch-tools"
                    aria-label={'管理对话 ' + title}
                    aria-expanded={showMenu}
                    title="管理对话"
                    disabled={pending}
                    onClick={(e) => setMenu(showMenu ? null : { row, anchor: e.currentTarget })}
                  >
                    <Ellipsis />
                  </button>
                </div>
              </React.Fragment>
            )
          })}
          {error ? (
            <div className="ch-empty" role="alert">
              {error}
              {!badDates && (
                <button className="link" onClick={() => refresh((n) => n + 1)}>
                  重新加载
                </button>
              )}
            </div>
          ) : loading ? (
            <div className="ch-empty" role="status">
              <LoaderCircle size={16} className="ai-spin" />
              正在读取对话
            </div>
          ) : !page.rows.length ? (
            <div className="ch-empty">
              {term || activeFilters ? (
                <>
                  没有匹配的对话
                  <button
                    className="link"
                    onClick={() => {
                      search('')
                      setFilter(filters)
                    }}
                  >
                    清除搜索和筛选
                  </button>
                </>
              ) : archived ? (
                '还没有归档的对话'
              ) : (
                '开始对话后，记录会保存在这里。'
              )}
            </div>
          ) : (
            page.more && (
              <button className="ch-more" onClick={() => load(page.rows.length, ++sequence.current)}>
                加载更多对话
              </button>
            )
          )}
        </div>
        {menu && (
          <HistoryMenu
            {...{ menu, current, perform }}
            dismiss={() => setMenu(null)}
            busy={isBusy(menu.row.thread)}
          />
        )}
        {dialog && (
          <HistoryDialog
            {...{ dialog, save, pending }}
            close={() => {
              if (!pending) {
                edit(null)
                refuse('')
              }
            }}
            error={saveError}
            busy={isBusy(dialog.row.thread)}
          />
        )}
      </aside>
    </>
  )
}
