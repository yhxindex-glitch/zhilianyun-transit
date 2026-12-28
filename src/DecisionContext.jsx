import React, { useMemo, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  Route,
  TriangleAlert,
  Network,
  MessageSquarePlus,
  PackageSearch,
  Search,
  Truck,
  ClipboardList,
} from 'lucide-react'
import { Badge, get, money, num, parts, sim, Mode, statusName } from './ui'
import Atlas from './Atlas'
import './decision-context.css'
import { ReplanButton } from './Replan'
import { quoteBatches } from './CustomerQuote'
import { NO_CAPACITY } from './engine'
import { cargoSize } from './Cargo'

const objectives = { cost: '运费优先', fast: '时效优先', stable: '稳定优先' }
const present = (value) => Number.isFinite(value) && value >= 0
const amount = (value) => (present(value) ? money(value) : '待核算')
const pending = (value) => (Array.isArray(value) ? value.length > 0 : value === true)

// A tool result is evidence for a route only when the selected order, state
// revision and clock still match. Never extract a booking from the model prose.
function evidence(s, o, item, lab) {
  const choices = []
  const rs = new Map(s.resources.map((r) => [r.id, r]))
  const current =
    !!item &&
    s.rev != null &&
    s.hour != null &&
    s.rev === item.rev &&
    s.hour === item.hour &&
    (!item.order || item.order === o.id) &&
    (!item.oid || item.oid === o.id) &&
    (!item.scenario || item.scenario === s.scenario) &&
    (item.lab == null || item.lab === lab)
  function append(id, label, plan, opts = {}) {
    if (!plan || !Array.isArray(plan.parts)) return
    const rows = plan.parts
    if (rows.some((p) => !p)) return
    const incomplete = !!(plan.unassigned || plan.blocked || rows.some((p) => p.waiting))
    const valid = rows.every((p) => {
      if (
        !Number.isFinite(p.q) ||
        p.q <= 0 ||
        !Array.isArray(p.legs) ||
        !p.legs.length ||
        (p.order && p.order !== o.id)
      )
        return false
      let point = o.a
      for (const rid of p.legs) {
        const r = rs.get(rid)
        if (!r || r.a !== point) return false
        point = r.b
      }
      return p.waiting || point === (opts.destination || o.b)
    })
    if (!valid) return
    const quantity = rows.reduce((sum, p) => sum + p.q, 0)
    if (!incomplete && (!rows.length || quantity !== (opts.quantity ?? o.q))) return
    const eta =
      !incomplete && rows.length && rows.every((p) => present(p.day))
        ? Math.max(...rows.map((p) => p.day))
        : null
    const waiting = opts.pending || rows.some((p) => p.legs.some((id) => rs.get(id).pending))
    choices.push({
      id,
      label,
      eta,
      quantity,
      incomplete,
      waiting,
      price: plan.orderCost,
      rows: rows.map((p) => ({ ...p, order: o.id })),
      ...opts,
    })
  }
  if (current && item.quote) {
    const q = s.quotes?.find((q) => q.order === o.id && q.id === item.quote)
    if (
      q &&
      q.q === o.q &&
      q.b === o.b &&
      q.legs?.length &&
      q.legs.every((r) => rs.get(r.id)?.a === r.a && rs.get(r.id)?.b === r.b)
    ) {
      append(
        'saved',
        '报价草案 · ' + q.id,
        {
          orderCost: q.total,
          parts: quoteBatches(q).map(({ q: boxes, legs }) => ({
            q: boxes,
            day: legs.at(-1).day ?? q.day,
            legs: legs.map((r) => r.id),
            times: legs.map((r) => [r.start, r.end]),
          })),
        },
        { customer: true, pending: pending(q.pending) },
      )
    }
  }
  const traces = current && Array.isArray(item.traces) ? item.traces : []
  // Present the most recent calculation first. All other alternatives are
  // separately selectable so an exploratory calculation is never called final.
  for (let i = traces.length - 1; i >= 0; i--) {
    const { name, data: d } = traces[i] || {}
    if (!d || d.error) continue
    const p = d.params || {},
      key = 'tool-' + i
    if (name === 'simulate' && p.orderIds?.includes(o.id)) {
      const change = p.overrides?.[o.id] || {}
      append(key, '试算 · ' + (objectives[p.objective] || '单票重排'), d.result, {
        quantity: change.q ?? o.q,
        deadline: change.t,
        note: p.avoid?.length ? '避开班次 ' + p.avoid.join('、') : '',
      })
    } else if (name === 'fleet' || name === 'impact') {
      const changed = name === 'impact' && p.target === o.id
      const qty = !changed
        ? o.q
        : p.kind === '增量'
          ? o.q + p.value
          : p.kind === '减量'
            ? Math.max(1, o.q - p.value)
            : o.q
      append(key, name === 'fleet' ? '全池试算 · 本单' : '试算 · ' + (p.kind || '异常变更'), d.order, {
        quantity: qty,
        destination: changed && p.kind === '改址' ? p.destination : undefined,
        deadline: changed && p.kind === '加急' ? p.value : undefined,
        note: name === 'impact' ? '假设 ' + p.target + ' 发生' + p.kind : '本单费用按全池结果分摊',
      })
    } else if (name === 'quote' && p.id === o.id && Array.isArray(p.legs)) {
      append(
        key,
        '客户报价试算',
        { orderCost: d.total, parts: [{ q: o.q, day: d.day, legs: p.legs }] },
        { customer: true, pending: pending(d.pending) },
      )
    }
  }
  const planChoice = (plan, id, label) => {
    const rows = parts(s, o.id, plan)
    if (!rows.length) return
    const vehicles = [...new Set(rows.flatMap((p) => p.legs))].filter((rid) => plan?.billableDays?.[rid] > 0)
    const vehicleDays = vehicles.reduce((n, rid) => n + plan.billableDays[rid], 0)
    const shared = vehicles.some((rid) => plan.parts.some((p) => p.order !== o.id && p.legs.includes(rid)))
    append(
      id,
      label,
      { parts: rows, orderCost: plan.costs?.[o.id], unassigned: plan.unassigned?.includes(o.id) },
      {
        approved: id === 'approved',
        ...(id === 'approved' && o.tracking
          ? { eta: o.missedConnection || o.eta == null ? null : o.eta / 24 }
          : {}),
        draft: id === 'draft',
        note: vehicles.length
          ? '涉及 ' +
            vehicles.length +
            ' 个按天计费班次，共 ' +
            vehicleDays +
            ' 车天。' +
            (shared ? '本单成本已按拼车占用分摊。' : '')
          : '',
        quantity: rows.reduce((n, p) => n + p.q, 0),
        destination: rs.get(rows[0]?.legs.at(-1))?.b,
      },
    )
  }
  planChoice(s.plan, 'approved', '已批准路线')
  const draft = s.proposal
  if (
    draft &&
    !draft.stale &&
    draft.createdAt === s.hour &&
    (draft.baseId ?? null) === (s.plan?.id ?? null) &&
    (draft.changed?.includes(o.id) || draft.orderIds?.includes(o.id))
  ) {
    planChoice(draft, 'draft', '待审批提案')
  }
  const routes = traces
    .slice()
    .reverse()
    .find((t) => t?.name === 'routes' && !t.data?.error)?.data
  if (!routes?.originOnly && Array.isArray(routes?.options)) {
    routes.options.forEach((path, i) => {
      if (!path || path.issues?.length) return
      append(
        'candidate-' + i,
        '候选路线 ' + (i + 1),
        {
          orderCost: path.p,
          parts: [
            {
              q: o.q,
              legs: path.legs,
              day: path.t,
              times: path.times,
            },
          ],
        },
        { pending: pending(path.pending), independent: true },
      )
    })
  }
  return { choices, stale: !!item && !current }
}

function MapBox({ s, rows, onSelect, track = true }) {
  return (
    <div className="dc-map">
      <Atlas state={track ? s : { ...s, hour: 0 }} parts={rows} onSelect={onSelect} compact />
    </div>
  )
}

const orderStates = ['risk', 'pending', 'transit', 'planned', 'delivered', 'cancelled']
const orderRank = new Map(orderStates.map((key, i) => [key, i]))
const normalize = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
const perPage = 6

export function searchOrders(orders, query, state = '') {
  const terms = normalize(query).split(/\s+/).filter(Boolean)
  return orders.filter((o) => {
    if (state && o.status !== state && !(state === 'transit' && o.phase === state && !o.cancel)) return false
    if (!terms.length) return true
    const labels = normalize(
      [
        o.id,
        o.name,
        o.goods,
        o.productId,
        o.a,
        o.b,
        o.a + o.b,
        statusName[o.status],
        statusName[o.phase],
        o.phase === 'transit' ? '在途' : '',
        o.status === 'risk' ? '异常' : '',
      ].join(' '),
    )
    return terms.every((term) => labels.includes(term))
  })
}

export function OrderDirectory({ s, start, autoFocus = false, open, canEdit }) {
  const [filter, change] = useState('')
  const [state, setState] = useState('')
  const [index, setIndex] = useState(0)
  const rows = useMemo(() => {
    const exact = normalize(filter)
    return searchOrders(s.orders, filter, state).sort(
      (a, b) =>
        Number(normalize(b.id) === exact) - Number(normalize(a.id) === exact) ||
        (orderRank.get(a.status) ?? 6) - (orderRank.get(b.status) ?? 6) ||
        (b.risk || 0) - (a.risk || 0) ||
        a.t - b.t,
    )
  }, [s.orders, state, filter])
  const pages = Math.ceil(rows.length / perPage)
  const page = Math.max(0, Math.min(index, pages - 1))
  const visible = rows.slice(page * perPage, (page + 1) * perPage)
  function reset() {
    change('')
    setState('')
    setIndex(0)
  }
  return (
    <div className="dc-directory">
      <div className="dc-find">
        <div className="dc-heading">
          <h3>
            <MessageSquarePlus size={16} />
            订单对话
            <small aria-live="polite">{rows.length} 笔</small>
          </h3>
          {pages > 1 && (
            <div className="dc-pager">
              <button
                type="button"
                disabled={!page}
                aria-label="上一页订单"
                onClick={() => setIndex(page - 1)}
              >
                <ChevronLeft size={15} />
              </button>
              <span>
                {page + 1} / {pages}
              </span>
              <button
                type="button"
                disabled={page + 1 === pages}
                aria-label="下一页订单"
                onClick={() => setIndex(page + 1)}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
        </div>
        <div className="dc-search">
          <label>
            <Search size={15} />
            <input
              type="search"
              autoFocus={autoFocus}
              aria-label="搜索全部订单"
              placeholder="单号、客户、货品或地点"
              value={filter}
              onChange={(e) => {
                change(e.target.value)
                setIndex(0)
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  visible.length &&
                  (rows.length === 1 || normalize(visible[0].id) === normalize(filter))
                ) {
                  e.preventDefault()
                  start(visible[0].id)
                }
              }}
            />
          </label>
          <select
            aria-label="筛选订单状态"
            value={state}
            onChange={(e) => {
              setState(e.target.value)
              setIndex(0)
            }}
          >
            <option value="">全部状态</option>
            {orderStates.map((key) => (
              <option value={key} key={key}>
                {statusName[key]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {!rows.length ? (
        <div className="dc-muted">
          <span>{s.orders.length ? '没有匹配的订单。' : '尚未登记订单。'}</span>
          {s.orders.length > 0 ? (
            <button className="link" onClick={reset}>
              清除筛选
            </button>
          ) : canEdit && open ? (
            <button className="link" onClick={() => open('edit', { type: 'order' })}>
              新增订单
            </button>
          ) : null}
        </div>
      ) : (
        <div className="dc-work" key={page}>
          {visible.map((o) => (
            <div className="dc-row" key={o.id}>
              <button
                type="button"
                className="dc-order"
                onClick={() => start(o.id)}
                title={'为 ' + o.id + ' 新建对话 · ' + o.name + ' · ' + o.goods + ' · ' + o.a + ' → ' + o.b}
              >
                <span>
                  <b>{o.id}</b> · {o.name}
                </span>
                <small>
                  {o.a} → {o.b} · {o.goods}
                </small>
              </button>
              {open ? (
                <button
                  type="button"
                  className="dc-detail"
                  title={'查看 ' + o.id + ' 详情'}
                  aria-label={'查看 ' + o.id + ' 详情'}
                  onClick={() => open('info', { order: o.id })}
                >
                  <Badge v={o.status} />
                  <ChevronRight size={14} />
                </button>
              ) : (
                <Badge v={o.status} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Overview({ s, go, open, canEdit, start }) {
  const groups = [
    ['pending', '待调度', ClipboardList],
    ['risk', '异常', TriangleAlert],
    ['transit', '在途', Truck],
  ]
  const approved = s.plan?.parts || []
  const rows = approved.length
    ? approved
    : s.resources.filter((r) => !r.closed).map((r) => ({ order: '', q: 0, legs: [r.id] }))
  const select = (id) => (id ? start(id) : go('assets'))
  return (
    <>
      <div className="dc-heading">
        <h3>
          <Network size={17} />
          运输概览
        </h3>
        <button className="link" onClick={() => go('home')}>
          运营总览
          <ArrowUpRight />
        </button>
      </div>
      <MapBox s={s} rows={rows} onSelect={select} />
      <div className="dc-caption">
        {approved.length
          ? '已批准路线 · ' + new Set(approved.map((p) => p.order)).size + ' 笔订单'
          : '运输服务网络 · 暂无已批准路线'}
      </div>
      <div className="dc-figures">
        {groups.map(([filter, name, Icon]) => {
          const n = s.orders.filter(
            (o) => o.status === filter || (filter === 'transit' && o.phase === 'transit' && !o.cancel),
          ).length
          return (
            <button key={filter} type="button" onClick={() => go('orders', { filter })}>
              <span>
                <Icon size={14} /> {name}
              </span>
              <strong className={n && filter === 'risk' ? 'danger' : ''}>{n}</strong>
            </button>
          )
        })}
      </div>
      <OrderDirectory {...{ s, start, open, canEdit }} />
      <button type="button" className="dc-action" onClick={() => go('risks')}>
        <TriangleAlert size={15} />
        查看风险与事件
        <small>{s.events.filter((e) => e.status === 'active').length} 起待处理</small>
        <ChevronRight size={14} />
      </button>
    </>
  )
}

// With no plan yet, show only the supplied carrier connections which link the
// two endpoints. This layer has no ETA, cost, reservation or moving vehicle.
function quotedSegments(s, o) {
  const outgoing = new Map(),
    incoming = new Map()
  function edge(map, a, b) {
    if (!map.has(a)) map.set(a, [])
    map.get(a).push(b)
  }
  for (const r of s.resources) {
    edge(outgoing, r.a, r.b)
    edge(incoming, r.b, r.a)
  }
  function walk(map, origin) {
    const seen = new Set([origin])
    for (const a of seen) for (const b of map.get(a) || []) seen.add(b)
    return seen
  }
  const start = walk(outgoing, o.a),
    end = walk(incoming, o.b)
  return s.resources
    .filter((r) => start.has(r.a) && end.has(r.b) && r.a !== o.b && r.b !== o.a)
    .map((r) => ({ order: '', q: 0, legs: [r.id] }))
}

function Selected({ s, o, item, go, open, lab, canEdit, picked, choose }) {
  const { choices, stale } = useMemo(() => evidence(s, o, item, lab), [s, o, item, lab])
  const cur = choices.find((c) => c.id === picked) || choices[0]
  const links = useMemo(() => (!cur && !o.cancel ? quotedSegments(s, o) : []), [s, o, cur])
  const missingCapacity =
    !cur &&
    !links.length &&
    o.phase === 'pending' &&
    !o.hold &&
    !o.cancel &&
    !o.lock &&
    !parts(s, o.id).length
  const docs = s.documents?.filter((d) => d.order === o.id) || []
  const verified = docs.filter((d) => d.status === '已核验').length
  const events = s.events.filter(
    (e) => e.status === 'active' && (e.affected?.includes(o.id) || o.affected?.includes(e.id)),
  )
  const info = (tab) => open('info', { order: o.id, tab })
  const scope = cur?.approved
    ? '已批准'
    : cur?.draft
      ? '待审批'
      : cur?.id === 'saved'
        ? '报价草案'
        : cur
          ? '试算'
          : '未规划'
  const status = o.cancel
    ? '已取消'
    : cur?.incomplete
      ? cur.rows.length
        ? '待接续'
        : '未安排'
      : cur?.waiting
        ? '待确认运力'
        : scope
  return (
    <>
      <div className="dc-heading">
        <h3>
          <PackageSearch size={17} />
          订单 {o.id}
        </h3>
        <button className="link" onClick={() => info('tracking')}>
          订单详情
          <ArrowUpRight />
        </button>
      </div>
      <div className="dc-meta">
        <div>
          <b>{o.a}</b>
          <ArrowRight size={14} />
          <b>{o.b}</b>
        </div>
        <small>
          {o.name} · {o.goods} {num(o.q)} 箱 · {o.cold ? '全程冷藏' : '常温'} · 限 {o.t} 天
          {(cargoSize(o) || o.conditions?.length > 0) && (
            <>
              <br />
              {[cargoSize(o), ...(o.conditions || [])].filter(Boolean).join(' · ')}
            </>
          )}
        </small>
      </div>
      <MapBox
        s={s}
        rows={cur?.rows || links}
        onSelect={() => (cur ? info('tracking') : go('routes', { order: o.id }))}
        track={cur?.approved === true}
      />
      <div className="dc-choice">
        {choices.length > 1 ? (
          <select aria-label="查看路线来源" value={cur.id} onChange={(e) => choose(e.target.value)}>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        ) : (
          <b>{cur?.label || (links.length ? '承运商报价区段' : '运输安排')}</b>
        )}
        <Badge
          tone={cur?.waiting || cur?.incomplete ? 'orange' : cur?.approved ? 'green' : cur ? 'blue' : ''}
        >
          {status}
        </Badge>
      </div>
      {stale && <p className="dc-note">订单或班次信息已更新。请重新试算后再查看建议路线。</p>}
      {cur ? (
        <div className="dc-trip">
          <div className="dc-price">
            <div>
              <small>
                {cur.customer
                  ? '对客总价'
                  : cur.independent
                    ? '单票运费估算'
                    : cur.incomplete
                      ? '已安排区段费用'
                      : '本单运输成本'}
              </small>
              <strong>{amount(cur.price)}</strong>
            </div>
            <div>
              <small>预计到仓</small>
              <strong>{cur.eta == null ? '待确定' : sim(cur.eta * 24)}</strong>
            </div>
          </div>
          {cur.note && <p>{cur.note}</p>}
          {(cur.quantity !== o.q || cur.deadline != null || (cur.destination && cur.destination !== o.b)) && (
            <p>
              本方案 {cur.quantity} 箱 · 限 {cur.deadline ?? o.t} 天 · {cur.destination ?? o.b}
            </p>
          )}
          {cur.rows.map((p, i) => (
            <div className="dc-legs" key={i}>
              {cur.rows.length > 1 && (
                <small>
                  批次 {i + 1} · {cargoSize(o, p.q) || '待补充重量和体积'}
                </small>
              )}
              {p.legs.map((rid, j) => {
                const r = get(s.resources, rid)
                return (
                  <div className="dc-stop" key={j} title={rid + ' · ' + r.name + ' · ' + r.mode}>
                    <Mode m={r.mode} size={15} />
                    <span>
                      {r.a} → {r.b}
                    </span>
                    <small>{rid}</small>
                  </div>
                )
              })}
            </div>
          ))}
          {cur.incomplete && <p>本单未完整安排，请核对接续运力和送达期限。</p>}
          {cur.waiting && <p>运力尚待确认，费用与交期仅供参考。</p>}
          {cur.draft && (
            <button className="link" onClick={() => open('plans')}>
              查看调度提案
              <ArrowRight />
            </button>
          )}
        </div>
      ) : missingCapacity ? (
        <div className="dc-note">
          <div className="hint warn" role="alert">
            {NO_CAPACITY}
            {canEdit && (
              <button
                type="button"
                className="link"
                onClick={() =>
                  open('edit', {
                    type: 'resource',
                    forOrder: o.id,
                    fields: { a: o.a, b: o.b, cold: o.cold, pending: true },
                  })
                }
              >
                维护运力
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="dc-note">
          {links.length
            ? '图中为已登记的运输区段，可在路线规划中核对班次衔接和运力。'
            : '暂无可核实的路线。可在路线规划中核对班次和报价。'}
        </p>
      )}
      {parts(s, o.id).length > 0 && (
        <button type="button" className="dc-action" onClick={() => go('tracking', { order: o.id })}>
          <Truck size={16} />
          在途追踪
          <small className={o.missedConnection ? 'danger' : ''}>
            {o.missedConnection
              ? '错过接续，需重排'
              : o.tracking
                ? o.location + ' · ' + o.tracking.label
                : '暂无上报'}
          </small>
          <ChevronRight size={14} />
        </button>
      )}
      <button type="button" className="dc-action" onClick={() => info('papers')}>
        <FileCheck2 size={16} />
        单证核验<small>{docs.length ? verified + ' / ' + docs.length + ' 已核验' : '暂无单证'}</small>
        <ChevronRight size={14} />
      </button>
      <button
        type="button"
        className="dc-action"
        onClick={() => go('risks', { order: o.id, event: events[0]?.id })}
      >
        <TriangleAlert size={16} />
        风险与事件
        <small className={events.length || o.issues?.length ? 'danger' : ''}>
          {events.length ? events[0].kind + ' · ' + events.length + ' 起' : o.issues?.[0] || '暂无关联异常'}
        </small>
        <ChevronRight size={14} />
      </button>
      <div className="dc-bottom">
        <button className="btn primary" onClick={() => go('routes', { order: o.id })}>
          <Route />
          查看路线
        </button>
        <ReplanButton {...{ o, open, canEdit }} />
        <button className="btn" onClick={() => info('quotes')}>
          报价记录
        </button>
      </div>
    </>
  )
}

export default function DecisionContext({
  s,
  o,
  item,
  go,
  open,
  lab = false,
  canEdit,
  selection,
  onChoose,
  start,
}) {
  const key = [s.scenario, o?.id, item?.at, item?.rev, item?.thread].join(':')
  return (
    <section className="panel decision-context" aria-label={o ? '关联订单与路线' : '运输概览与订单对话'}>
      {o ? (
        <Selected
          key={key}
          {...{ s, o, item, go, open, lab, canEdit }}
          picked={selection?.key === key ? selection.value : null}
          choose={(value) => onChoose({ key, value })}
        />
      ) : (
        <Overview {...{ s, go, open, canEdit, start }} />
      )}
    </section>
  )
}
