import React, { useMemo, useState } from 'react'
import { ArrowRight, ChevronRight, Lock, RotateCcw, SlidersHorizontal, Unlock } from 'lucide-react'
import { money, num, get, parts, sim, Badge, Modal, Field } from './ui'
import {
  routes,
  cargoIssues,
  previewPool,
  pricingMode,
  rateUnit,
  billedDays,
  legCost,
  boxLimit,
  NO_CAPACITY,
} from './engine'
import { capacityText } from './Cargo'
import './route-details.css'

const rateText = (r) =>
  money(r.p) + '/' + rateUnit(r) + (pricingMode(r) === 'vehicle_day' ? ' × ' + billedDays(r) + ' 天' : '')
const price = (x) =>
  x.issues.includes('需重新询价') ? '待核价' : x.overCapacity ? '单车余量不足' : money(x.p)
const timing = (n) => (n === 0 ? '0 天' : n % 24 ? num(n) + ' 小时' : n / 24 + ' 天')
const codes = (x) => x.legs.map((r) => r.id)
const idOf = (x) => codes(x).join('/')
const canUse = (x) => !x.issues.length && !x.pending
const byPrice = (a, b) => a.p - b.p || a.t - b.t

// Preserve the original record for provenance while keeping internal fixture
// descriptions out of the customer's inquiry and the carrier's price.
function Source({ text, fallback }) {
  const raw = String(text ?? '').trim()
  const clean = raw
    .replace(/^(团队仿真|自建模拟|自建批测|参数生成|模拟竞争插单)\s*[·：:]?\s*/, '')
    .replace(/^(多路径仿真|自建合单模拟订单|自建共享运力|自建模拟订单).*$/, '')
    .replace(/^自建整车包价/, '整车包价')
    .replace(/ 模拟报价$/, ' 报价')
  return (
    <>
      <p>{clean || fallback}</p>
      {raw !== clean && (
        <details>
          <summary>来源说明</summary>
          <p>{raw}</p>
        </details>
      )}
    </>
  )
}

function OrderBrief({ s, o, paths, open, fixed, canEdit }) {
  const offers = [...new Map(paths.flatMap((x) => x.legs).map((r) => [r.id, r])).values()]
  const docs = (s.documents || []).filter((doc) => doc.order === o.id)
  const quotes = (s.quotes || []).filter((quote) => quote.order === o.id)
  return (
    <div className="row wrap rd-brief">
      <details>
        <summary>{offers.length ? '客户询价与沿线报价（' + offers.length + ' 份）' : '客户询价'}</summary>
        <b>{o.name}</b>
        <Source text={o.source} fallback={o.goods + '，' + o.q + ' 箱，' + o.a + '至' + o.b + '。'} />
        {offers.map((r) => (
          <div key={r.id}>
            <b>
              {r.id} · {r.name}　{rateText(r)}
            </b>
            <Source text={r.source} fallback={r.a + '至' + r.b + '，预计 ' + num(r.t) + ' 天。'} />
          </div>
        ))}
      </details>
      <button className="link" onClick={() => open('info', { order: o.id, tab: 'quotes' })}>
        报价记录（{quotes.length}）
      </button>
      <button className="link" onClick={() => open('info', { order: o.id, tab: 'papers' })}>
        查看单证（{docs.length}）
      </button>
      {!fixed && canEdit && (
        <button className="link" onClick={() => open('edit', { type: 'order', id: o.id })}>
          修改交期与发货要求
        </button>
      )}
    </div>
  )
}

// Only check connectivity here. A matching place name or a chain of services
// does not establish that a carrier can take this shipment.
function networkGap(resources, origin, destination, prefix) {
  const names = new Set()
  const edges = new Map()
  const visited = new Set(prefix.map(({ r }) => r.a))
  for (const r of resources) {
    names.add(r.a)
    names.add(r.b)
    if (visited.has(r.b)) continue
    if (!edges.has(r.a)) edges.set(r.a, [])
    edges.get(r.a).push(r.b)
  }
  const ends = [origin, destination].map((name, i) => {
    const count = resources.filter((r) => r[i ? 'b' : 'a'] === name).length
    const key = name.trim()
    return {
      name,
      count,
      nearby: count ? [] : [...names].filter((n) => n !== name && (n.includes(key) || key.includes(n))),
    }
  })
  const options = ends.map((end) => (end.count ? [end.name] : end.nearby))
  const targets = new Set(options[1])
  const connected = options[0].some((start) => {
    const reachable = new Set([start])
    for (const a of reachable) {
      for (const b of edges.get(a) || []) {
        if (b !== start && targets.has(b)) return true
        reachable.add(b)
      }
    }
    return false
  })
  return { ends, connected, canCompare: options.every((list) => list.length > 0) }
}

function NetworkGap({ resources, draft, prefix, go, adjustNodes }) {
  const origin = prefix.at(-1)?.r.b || draft.a
  const { ends, connected, canCompare } = networkGap(resources, origin, draft.b, prefix)
  const missing = ends.some((end) => !end.count)
  if (!missing && connected) return null
  const labels = [prefix.length ? '接续点' : '起点', '终点']
  return (
    <div className="rt-gap">
      <h3>
        {!resources.length
          ? '尚未录入运输服务'
          : missing
            ? labels.filter((_, i) => !ends[i].count).join('和') + '没有完全匹配的班次'
            : '已录入的班次无法连通这两个节点'}
      </h3>
      {ends.map(({ name, count, nearby }, i) => (
        <div key={i} className="rt-node">
          <div className="row wrap between">
            <b>
              {labels[i]} · {name}
            </b>
            <span>
              {i ? '到达' : '出发'}班次 {count} 条
            </span>
          </div>
          {!!nearby.length && (
            <div className="row wrap">
              <small>相近节点（{nearby.length}）</small>
              {nearby.map((n) => (
                <button
                  key={n}
                  className="link"
                  title={'查看涉及' + n + '的运输服务'}
                  onClick={() => go('assets', { type: 'resource', search: n })}
                >
                  {n}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <p>
        {missing &&
          canCompare &&
          (connected
            ? '采用相近节点可能连通两端，仍需核实具体地址、班次和余量。'
            : '即使考虑上述相近节点，现有服务也无法连通两端。')}
        {prefix.length > 0 && '接续路线不能折返已发运节点。'}
        {missing ? '请核对节点全名，或补录缺少的运输服务。' : '请补录直达服务或缺少的接驳班次。'}
      </p>
      <button className="link" onClick={adjustNodes}>
        <SlidersHorizontal size={14} />
        核对发货要求
      </button>
    </div>
  )
}

function search(s, o, prefix) {
  const visited = new Set(prefix.map((p) => p.r.a))
  const rs = previewPool(s, [o.id], { independent: true }).filter((r) => !visited.has(r.b))
  const origin = prefix.at(-1)?.r.b || o.a
  const baseline = routes({ ...o, a: origin }, rs),
    early = Math.max(Math.ceil(s.hour), Math.ceil(o.readyAt || 0), prefix.at(-1)?.times[1] || 0)
  if (prefix.length && origin === o.b) baseline.push({ issues: [], legs: [], title: '已安排线路', p: 0 })
  const paths = baseline.map((x) => {
    const issues = new Set(x.issues.filter((i) => !i.startsWith('超期') && i !== '错过班次'))
    let day = early
    const times = prefix.map((p) => p.times),
      waits = prefix.map((p, i) => p.times[0] - (prefix[i - 1]?.times[1] || 0))
    for (const r of x.legs) {
      const departure = r.depart == null ? day : Math.round(r.depart * 24)
      if (departure < day) issues.add('错过班次')
      const first = Math.max(departure, day)
      waits.push(first - day)
      day = first + Math.round(r.t * 24)
      times.push([first, day])
    }
    if (o.cancel) issues.add('已取消')
    if (o.hold) issues.add(o.hold)
    if (!x.legs.length && prefix.length) day = prefix.at(-1).times[1]
    if (day > o.t * 24) issues.add('超期 ' + timing(day - o.t * 24))
    const legs = prefix.map((p) => p.r).concat(x.legs)
    const overCapacity = x.legs.some(
      (r) =>
        pricingMode(r) === 'vehicle_day' &&
        (boxLimit(r) < o.q ||
          cargoIssues(o, r).some((issue) => issue === '载重不足' || issue === '容积不足')),
    )
    const p = prefix.reduce((sum, part) => sum + legCost(part.r, o.q), x.p)
    const title = prefix.length && x.legs.length ? '接续 · ' + x.title : x.title
    return {
      ...x,
      legs,
      overCapacity,
      title,
      p,
      prefix: prefix.length,
      key: idOf({ legs }),
      t: day / 24,
      waits,
      times,
      issues: [...issues],
    }
  })
  return { paths, truncated: baseline.truncated }
}

function Official({ s, o, act, canEdit, toast, paths }) {
  const pending = get(s.resources, 'BR2')?.pending
  const change = s.events.find(
    (e) => e.status === 'active' && e.type === 'demand' && e.target === o.id && e.kind === '加急',
  )
  const rail = paths.find((x) => codes(x).includes('BR2')),
    road = paths.find((x) => codes(x).includes('BR1'))
  if (!rail || !road) return null
  const valid = [rail, road].every((p) => !p.issues.includes('需重新询价'))
  const delta = road.p - rail.p,
    late = rail.t - o.t
  const msg = pending
    ? '请提供装箱单，铁路方确认本班冷藏舱位后再答复交期。'
    : late > 0
      ? '铁路预计超期 ' + timing(Math.round(late * 24)) + '。'
      : '铁路运力已确认。'
  const compare = valid
    ? '联运 ' +
      price(rail) +
      '，预计 ' +
      num(rail.t) +
      ' 天到仓。直送 ' +
      price(road) +
      '，预计 ' +
      num(road.t) +
      ' 天，' +
      (delta === 0 ? '同价。' : (delta > 0 ? '多付 ' : '节省 ') + money(Math.abs(delta)) + '。')
    : '箱数与整批报价不符，请重新核价。'
  const reply =
    msg +
    compare +
    (late > 0 && canUse(road)
      ? '建议改为冷藏车直送。'
      : !pending && canUse(rail) && delta > 0
        ? '建议采用公铁联运。'
        : '')
  async function step() {
    if (pending) await act('confirm', { id: 'BR2', sampleConfirmation: true })
    else if (!change)
      await act('event', {
        type: 'demand',
        target: o.id,
        kind: '加急',
        value: 9,
        duration: 0,
        note: s.officialMessages[7],
      })
    else await act('recover', { id: change.id })
    toast(
      pending ? '铁路舱位已核实，已按确认结果重算。' : change ? '已恢复原交期' : '已更新交期并重新比较方案。',
    )
  }
  return (
    <section className="panel rt-official">
      <div className="row wrap between">
        <div className="row wrap">
          <Badge tone="blue">B02 · 鲜花冷链演练</Badge>
          <b>客户询价</b>
          <ChevronRight size={14} />
          <span className={pending ? 'muted' : 'good'}>铁路确认</span>
          <ChevronRight size={14} />
          <span className={change ? 'accent' : 'muted'}>客户改期</span>
        </div>
        <button
          className="btn small primary"
          disabled={!canEdit || o.cancel}
          onClick={() =>
            step().catch((e) => {
              if (!e.notified) toast(e.message)
            })
          }
        >
          {pending ? '确认车次与装箱单' : change ? '撤销客户改期' : '客户改为 9 天收货'}
          <ArrowRight />
        </button>
      </div>
      <div className="row wrap between">
        <p className="flex1">
          <b>费用与交期对比　</b>
          {reply}
        </p>
        <button
          className="link"
          onClick={() =>
            navigator.clipboard
              .writeText(reply)
              .then(() => toast('已复制方案对比'))
              .catch(() => toast('请选中上方文字复制'))
          }
        >
          复制方案对比
        </button>
      </div>
      <details>
        <summary>查看业务消息 · 包含 5 份运输报价</summary>
        {s.officialMessages.slice(0, pending ? 6 : change ? 8 : 7).map((msg, i) => (
          <p key={i}>
            <b>{i === 0 || i === 7 ? '客户' : i === 6 ? '单证同事' : get(s.resources, 'BR' + i)?.name}</b>　
            {msg}
          </p>
        ))}
      </details>
    </section>
  )
}

export function OfficialFlow({ s, o, act, canEdit, toast }) {
  const { paths } = useMemo(() => search(s, o, []), [s, o])
  return <Official {...{ s, o, act, canEdit, toast, paths }} />
}

// The approved dispatch remains the source of truth during a replan, including
// while route options are refreshing or no replacement route can be found.
function dispatched(s, o, prefix) {
  const assigned = parts(s, o.id)
  if (assigned.length !== 1) return []
  const part = assigned[0]
  const n = Math.max(prefix, part.tracking?.started ?? part.times.filter(([start]) => start < s.hour).length)
  return part.legs.slice(0, n).map((id, i) => {
    const r = get(s.resources, id)
    const [start, end] = part.times[i]
    const arrival = part.tracking?.leg === id ? (o.tracking?.handoffEta ?? part.tracking.eta) : end > s.hour ? Math.max(end, start + Math.round(24 * r.t)) : end
    return { r: { ...r, t: (arrival - start) / 24, p: s.plan.rates?.[id] ?? r.p }, times: [start, arrival] }
  })
}

export function GapHelp({ s, o, go, open, canEdit, canChat, prefix = 0 }) {
  const sent = dispatched(s, o, prefix)
  if (o.cancel || o.hold || o.lock || o.phase === 'delivered' || sent.at(-1)?.r.b === o.b) return null
  const editable = canEdit && canChat !== false && !sent.length && o.phase !== 'transit'
  return (
    <NetworkGap
      resources={s.resources}
      draft={o}
      prefix={sent}
      go={go}
      adjustNodes={() =>
        editable ? open('edit', { type: 'order', id: o.id }) : open('info', { order: o.id, tab: 'origin' })
      }
    />
  )
}

function Estimate({ x, canQuote, canConfirm, quote, confirm }) {
  return (
    <div className="rd-estimate">
      <div className="row wrap">
        <Badge tone={x.pending ? 'pending' : 'green'}>{x.pending ? '待确认' : '满足要求'}</Badge>
        <b>{x.title}</b>
        <span className="flex1" />
        <strong>{money(x.p)}</strong>
      </div>
      <div className="rd-legs">
        {x.legs.map((r, i) => (
          <span key={r.id} title={r.name + ' · ' + rateText(r)}>
            {r.a}{' '}
            <small>
              {r.mode} {r.id}
            </small>
            <ArrowRight size={14} />
            {i === x.legs.length - 1 && r.b}
          </span>
        ))}
      </div>
      <small>预计送达 {sim(x.t * 24)}</small>
      {x.pending && <small>承运商确认前，报价需注明运力待定。</small>}
      <div className="row wrap">
        {canQuote && (
          <button className="btn small soft" onClick={() => quote(x)}>
            {x.pending ? '生成条件报价' : '生成客户报价'}
          </button>
        )}
        {canConfirm &&
          x.legs
            .filter((r) => r.pending)
            .map((r) => (
              <button className="btn small" key={r.id} onClick={() => confirm(r)}>
                确认运力 · {r.id}
              </button>
            ))}
      </div>
    </div>
  )
}

const fields = [
  ['a', '起点'],
  ['b', '终点'],
  ['q', '发运箱数'],
  ['t', '交期（D+天数）'],
]

function wholeRoute(s, o, plan) {
  if (plan?.parts?.length !== 1 || plan.id === 'fixed' || o.hold) return null
  const [part] = plan.parts
  if (part.q !== o.q || !part.legs?.length) return null
  let origin = o.a
  for (const id of part.legs) {
    const r = get(s.resources, id)
    if (!r || r.a !== origin || r.pending || r.closed) return null
    origin = r.b
  }
  return origin === o.b ? part.legs : null
}

function TrialInputs({ s, draft, active, adjust }) {
  return (
    <div className="rd-fields">
      {fields.map(([key, label], i) => (
        <Field key={key} label={label}>
          {i < 2 ? (
            <>
              <input
                list={'rd-' + key}
                disabled={active && key === 'a'}
                value={draft[key]}
                onChange={(e) => adjust(key, e.target.value)}
              />
              <datalist id={'rd-' + key}>
                {[...new Set(s.resources.map((r) => r[key]))].map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </>
          ) : (
            <input
              type="number"
              min={1}
              max={100000}
              step={1}
              value={draft[key] ?? ''}
              disabled={active && key === 'q'}
              onChange={(e) => adjust(key, e.target.value === '' ? '' : Number(e.target.value))}
            />
          )}
        </Field>
      ))}
      <label className="row">
        <input
          type="checkbox"
          checked={!!draft.cold}
          disabled={active}
          onChange={(e) => adjust('cold', e.target.checked)}
        />
        全程冷藏
      </label>
    </div>
  )
}

export function RouteDetails({
  s,
  o,
  open,
  act,
  canEdit,
  canChat,
  isAdmin,
  toast,
  plan,
  prefix = 0,
  onClose,
}) {
  const [changes, set] = useState({})
  const [busy, wait] = useState(false)
  const assigned = parts(s, o.id)
  const sent = useMemo(() => dispatched(s, o, prefix), [s, o, prefix])
  const active = !!sent.length || o.phase === 'transit' || assigned.some((p) => p.times[0]?.[0] < s.hour)
  const ended = o.cancel || o.phase === 'delivered'
  const fixed = ended || o.lock || active
  const operator = canEdit && canChat !== false
  const blocked =
    ended || (active && (assigned.length !== 1 || assigned[0].q !== o.q || sent.at(-1)?.r.b === o.b))
  const draft = useMemo(() => ({ ...o, ...changes }), [o, changes])
  const dirty = Object.keys(changes).length > 0
  function adjust(key, value) {
    const next = { ...changes, [key]: value }
    if (value === o[key]) delete next[key]
    set(next)
  }
  const conflict = s.events.some(
    (e) =>
      e.status === 'active' &&
      e.type === 'demand' &&
      e.target === o.id &&
      { 加急: 't', 增量: 'q', 减量: 'q', 改址: 'b' }[e.kind] in changes,
  )
  const invalid =
    !draft.a.trim() ||
    !draft.b.trim() ||
    draft.a.trim() === draft.b.trim() ||
    ![draft.q, draft.t].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 100000)
  const original = useMemo(() => search(s, o, sent), [s, o, sent])
  const trial = useMemo(
    () =>
      dirty && !invalid && !blocked
        ? search(s, { ...draft, a: draft.a.trim(), b: draft.b.trim() }, sent)
        : original,
    [s, draft, sent, dirty, invalid, blocked, original],
  )
  const eligible = invalid || blocked ? [] : trial.paths.filter((x) => !x.issues.length).sort(byPrice)
  const locked =
    o.lock && !dirty && eligible.find((x) => canUse(x) && assigned.some((p) => p.legs.join('/') === x.key))
  const estimates = [locked || eligible.find(canUse), eligible.find((x) => x.pending)].filter(Boolean)
  const problems = [...new Set(trial.paths.flatMap((x) => x.issues))].slice(0, 3)
  // Lock only the exact full route currently selected on the board. Trial
  // estimates are independently priced and may refer to a different route.
  const chosen = wholeRoute(s, o, plan)
  const canLock = isAdmin && operator && !fixed && !dirty && !!chosen?.length
  function jump(dialog, context) {
    onClose()
    open(dialog, context)
  }
  async function apply(action, payload, prompt, message) {
    if (busy || !window.confirm(prompt)) return
    wait(true)
    try {
      await act(action, { rev: s.rev, snapshotHour: s.hour, ...payload })
      toast(message)
      if (action !== 'confirm') onClose()
    } catch (e) {
      if (!e.notified) toast(e.message)
    } finally {
      wait(false)
    }
  }
  const confirmService = (r) =>
    apply(
      'confirm',
      { id: r.id },
      '请核实' +
        r.name +
        '已确认 ' +
        r.id +
        '（' +
        r.a +
        ' → ' +
        r.b +
        '）可承运 ' +
        capacityText(r) +
        '。仅更新运力状态，单证需单独核验。',
      '已记录承运商确认，正在重新核算路线。',
    )
  const save = () =>
    apply(
      'order',
      { id: o.id, ...changes },
      '保存 ' + o.id + ' 的发运要求？委托内容变动后可能需要重新核验单证。原运输安排需重新核准。',
      '已更新发运要求，请核对调度安排。',
    )
  const lock = () =>
    apply(
      'lock',
      { id: o.id, legs: chosen },
      '确认锁定 ' +
        o.id +
        ' 的路线 ' +
        chosen.join(' → ') +
        '？将直接替换本单安排并占用运力。' +
        (s.proposal ? '待审提案 ' + s.proposal.id + ' 将被清除。' : ''),
      '已核验并锁定所选路线。',
    )
  const unlock = () =>
    apply(
      'unlock',
      { id: o.id },
      '解除 ' + o.id + ' 的路线锁定？原调度安排会保留。',
      '已解锁，原调度安排已保留。',
    )
  return (
    <Modal
      wide
      title="询价与条件试算"
      sub={o.id + ' · ' + o.name + ' · ' + o.goods + ' · ' + num(o.q) + ' 箱'}
      onClose={onClose}
    >
      <div className="stack rd-body">
        <OrderBrief s={s} o={o} paths={original.paths} open={jump} fixed={fixed} canEdit={operator} />
        {blocked ? (
          <p>
            {ended
              ? '订单已结束，可查看询价、报价及单证。'
              : '本单已发运，当前安排没有可单独调整的后续区段。'}
          </p>
        ) : (
          <>
            <TrialInputs {...{ s, draft, active, adjust }} />
            <div className="row between wrap">
              <small>
                {active ? '已发运区段固定，费用含已发运部分。' : '按整单独立计价，不含合运分摊。'}
                试算不占用运力。
              </small>
              {dirty && (
                <div className="row wrap">
                  <button className="btn small" onClick={() => set({})}>
                    <RotateCcw />
                    还原本单要求
                  </button>
                  {operator && !fixed && (
                    <button
                      className="btn small primary"
                      disabled={invalid || conflict || busy}
                      onClick={save}
                    >
                      保存发运要求
                    </button>
                  )}
                </div>
              )}
            </div>
            {dirty && (
              <small>
                {conflict
                  ? '客户变更生效中，请先核对变更记录。'
                  : '当前仅供试算，报价和运力确认以已保存的发运要求为准。'}
              </small>
            )}
            <div aria-live="polite" className="rd-estimates">
              {invalid ? (
                <p className="danger">请设置不同的起终点，箱数和交期应为正整数且不超过 100000。</p>
              ) : !trial.truncated && !trial.paths.length && !o.hold ? (
                <p className="danger" role="alert">
                  {NO_CAPACITY}
                </p>
              ) : !estimates.length ? (
                <p>
                  暂无满足条件的整单报价。{problems.length ? problems.join('、') : '请核对起终点及可用班次。'}
                </p>
              ) : (
                estimates.map((x) => (
                  <Estimate
                    key={x.key}
                    x={x}
                    canQuote={
                      operator &&
                      !dirty &&
                      !active &&
                      !busy &&
                      (!o.lock || assigned.some((p) => p.legs.join('/') === x.key))
                    }
                    canConfirm={canEdit && !dirty && !fixed && !busy}
                    confirm={confirmService}
                    quote={(x) => jump('quote', { order: o.id, legs: codes(x) })}
                  />
                ))
              )}
            </div>
            {!invalid && trial.truncated && <small>班次组合较多，仅列出已核算结果中的首选报价。</small>}
          </>
        )}
        {o.lock ? (
          <div className="rd-lock row wrap between">
            <b>本单路线已锁定</b>
            {isAdmin && operator ? (
              <button className="btn small" disabled={busy} onClick={unlock}>
                <Unlock />
                解除锁定
              </button>
            ) : (
              <small>请联系主管解除锁定。</small>
            )}
          </div>
        ) : (
          canLock && (
            <div className="rd-lock row wrap between">
              <div>
                <b>主界面所选路线</b>
                <p>{chosen.join(' → ')}</p>
              </div>
              <button className="btn small" onClick={lock} disabled={busy}>
                <Lock />
                锁定所选路线
              </button>
            </div>
          )
        )}
      </div>
    </Modal>
  )
}
