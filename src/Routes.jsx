import React, { useEffect, useState, useRef } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  SlidersHorizontal,
  FileText,
  Search,
  Plus,
  X,
  CalendarClock,
  CircleCheck,
  Send,
  RotateCcw,
  GitCompareArrows,
} from 'lucide-react'
import { money, num, get, parts, Badge, sim, Modal, Field, Mode, Empty } from './ui'
import { cargoSize } from './Cargo'
import { legCost, NO_CAPACITY } from './engine'
import { quotablePlan } from './Operations'
import RouteBoard, { firstLine, packed, code, duration, feeDiff, timeDiff } from './RouteBoard'
import { RouteDetails, OfficialFlow, GapHelp } from './RouteDetails'
import './routes.css'

const defaults = { objective: 'cost', via: [], avoid: [], station: '' }
const objectives = { cost: '费用优先', fast: '时效优先', stable: '减少改线' }
const distinct = (plans) => plans.filter((p, i) => plans.findIndex((q) => code(p) === code(q)) === i)
const snapshot = (s, o) => ({ scenario: s.scenario, rev: s.rev, hour: s.hour, order: o.id })
const same = (plan, list) => !!plan && code(plan) === code({ parts: list })
const summary = (o) =>
  [o.goods, num(o.q) + ' 箱', cargoSize(o), o.cold && '冷藏', ...(o.conditions || [])]
    .filter(Boolean)
    .join(' · ')

function SelectOrder({ s, o, choose, onClose }) {
  const [q, query] = useState('')
  const rows = s.orders.filter((x) =>
    [x.id, x.name, x.goods, x.a, x.b, x.a + x.b].some((t) =>
      t?.toLowerCase().includes(q.trim().toLowerCase()),
    ),
  )
  return (
    <Modal title="选择要排运的订单" onClose={onClose}>
      <div className="rp-find">
        <Search size={17} />
        <input
          autoFocus
          placeholder="搜索单号、客户、货品或城市"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
      </div>
      <div className="rp-order-list">
        {!rows.length && <Empty>没有匹配的订单</Empty>}
        {rows.map((x) => (
          <button key={x.id} aria-pressed={o.id === x.id} onClick={() => choose(x.id)}>
            <span className="flex1">
              <b>
                {x.id}　{x.a} → {x.b}
              </b>
              <small>
                {x.name} · {x.goods} · {x.q} 箱
              </small>
            </span>
            <Badge v={x.status} />
            {o.id === x.id && <Check size={16} />}
          </button>
        ))}
      </div>
    </Modal>
  )
}

function Preferences({ s, o, value, onClose, apply }) {
  const [f, set] = useState(value)
  const update = (k, v) => set({ ...f, [k]: v })
  const stations = [...new Set(s.resources.map((x) => x.b))]
    .filter((n) => n !== o.a && n !== o.b)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
  return (
    <Modal title="规划条件" sub={o.id + ' · ' + o.a + ' → ' + o.b} onClose={onClose}>
      <div className="stack rp-fields">
        <Field label="满足订单要求后，优先考虑">
          <select value={f.objective} onChange={(e) => update('objective', e.target.value)}>
            {Object.entries(objectives).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="指定中转地">
          <select value={f.station} onChange={(e) => update('station', e.target.value)}>
            <option value="">不限中转地</option>
            {stations.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </Field>
        {['via', 'avoid'].map((k) => (
          <div key={k}>
            <Field label={k === 'via' ? '必须使用的班次' : '需要避开的班次'}>
              <select value="" onChange={(e) => e.target.value && update(k, [...f[k], e.target.value])}>
                <option value="">选择班次，可添加多条</option>
                {s.resources
                  .filter((r) => ![...f.via, ...f.avoid].includes(r.id))
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.a} → {r.b} · {r.mode} · {r.name} ({r.id})
                    </option>
                  ))}
              </select>
            </Field>
            {f[k].map((id) => (
              <button
                key={id}
                className="btn small soft"
                onClick={() =>
                  update(
                    k,
                    f[k].filter((x) => x !== id),
                  )
                }
              >
                {get(s.resources, id)?.name} {id}
                <X />
              </button>
            ))}
          </div>
        ))}
        <p>应用后将按新条件重新规划本单，清除当前页面的手动调整。已批准的调度安排保持不变。</p>
        <div className="row between">
          <button className="link" onClick={() => set(defaults)}>
            恢复默认
          </button>
          <button className="btn primary" onClick={() => apply(f)}>
            按条件规划
          </button>
        </div>
      </div>
    </Modal>
  )
}

function Compare({ s, o, options, plan, choose, risk, evidence, onClose }) {
  return (
    <Modal
      title="比较可行方案"
      sub={o.id + ' · ' + o.a + ' → ' + o.b + '，均已核对发运条件和交期。'}
      onClose={onClose}
      wide
    >
      <div className="stack">
        {options.map((x, i) => {
          const item = get(risk?.assessments, x.id)
          const stats = x.evidence || get(evidence, x.id)
          const current = code(x) === code(plan)
          return (
            <div key={x.id} className={'rp-compare' + (current ? ' active' : '')}>
              <div className="row wrap between">
                <div className="row wrap">
                  <b>{x.label}</b>
                  {i === 0 && <Badge tone="blue">调度推荐</Badge>}
                  {x.id === risk?.recommendedId && <Badge tone="green">AI 建议</Badge>}
                </div>
                <div className="row wrap">
                  <b>{money(x.cost)}</b> · {sim(x.arrival)} 到达
                </div>
              </div>
              {x.parts.map((p, j) => (
                <div className="rp-path" key={j}>
                  {x.parts.length > 1 && <b>{p.q} 箱</b>}
                  {o.a}
                  {p.legs.map((id) => {
                    const r = get(s.resources, id)
                    return (
                      <React.Fragment key={id}>
                        <span title={r.name}>
                          <Mode m={r.mode} />
                          {r.mode} {id} <ArrowRight size={14} />
                        </span>
                        {r.b}
                      </React.Fragment>
                    )
                  })}
                </div>
              ))}
              {stats && (
                <small>
                  {stats.historyCount
                    ? '同线运输 ' + stats.historyCount + ' 段，延误 ' + stats.delayedCount + ' 段'
                    : '无同线运输记录'}
                  {' · '}
                  {stats.activeCount ? '影响中 ' + stats.activeCount + ' 起 · ' : ''}已解除事件{' '}
                  {stats.resolvedCount} 起
                </small>
              )}
              {item && (
                <p>
                  风险{item.level} · {item.reason}
                </p>
              )}
              <div className="row between wrap">
                <small>
                  {current
                    ? '正在查看'
                    : feeDiff(x.cost - plan.cost) + ' · ' + timeDiff(x.arrival - plan.arrival)}
                </small>
                <button
                  disabled={current}
                  className={'btn small ' + (current ? '' : 'primary')}
                  onClick={() => choose(x)}
                >
                  {current ? '当前方案' : '选择此方案'}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

// Ignore completed responses after changing orders or after the clock moves.
// Never leave a previous order's recommendation available for submission.
function useRead(request, path, body, wait = 0, retry = 0) {
  const token = body && JSON.stringify([body, retry])
  const [response, set] = useState(null)
  useEffect(() => {
    if (!token) {
      set(null)
      return
    }
    let current = true
    const timer = setTimeout(
      () =>
        request(path, JSON.parse(token)[0])
          .then((data) => {
            if (current) set({ token, data })
          })
          .catch((e) => {
            if (current) set({ token, data: { error: e.message } })
          }),
      wait,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [request, path, token, wait])
  return response?.token === token ? response.data : null
}

function Evidence({ item }) {
  if (!item) return null
  return (
    <div className="rp-evidence">
      {!!item.activeCount && <strong className="danger">{item.activeCount} 起事件仍在影响这条路线</strong>}
      {item.historyCount ? (
        <>
          <div className="rp-history">
            <span>同线运输记录</span>
            <b>{item.historyCount} 段</b>
          </div>
          <div className="rp-history-bar" aria-hidden="true">
            <span style={{ width: (item.delayedCount / item.historyCount) * 100 + '%' }} />
          </div>
          <div className="rp-history-legend">
            <span>准时 {item.historyCount - item.delayedCount}</span>
            <span>延误 {item.delayedCount}</span>
          </div>
        </>
      ) : (
        <p>暂无同线运输记录。</p>
      )}
      <details>
        <summary>
          {item.eventCount
            ? '相关事件 ' + item.eventCount + ' 起 · 已解除 ' + item.resolvedCount + ' 起'
            : '统计依据'}
        </summary>
        {item.events.map((e) => (
          <div className="row between" key={e.id}>
            {e.kind}
            <small>{e.status === 'active' ? '影响中' : '已解除'}</small>
          </div>
        ))}
        <small>
          按同一承运商、起止点和运输方式统计{item.historySource === 'sample' ? '场景内' : ''}
          已完成的分段记录。历史延误占比不代表本单延误概率。
        </small>
      </details>
    </div>
  )
}

function DecisionBasis({ item, recommended, changed }) {
  const evidence = recommended || item
  const experience = evidence?.experience
  if (!experience?.reasons?.length) return null
  return (
    <details className="rp-basis">
      <summary>
        {recommended ? '研判依据' : '业务画像与履约记录'}
        <span>{experience.label}</span>
      </summary>
      <ul>
        {recommended && (
          <li>
            {changed ? '建议路线' : '当前路线'}
            {evidence.slackHours ? '预计比交期提前 ' + duration(evidence.slackHours) : '没有交期余量'}
            {evidence.minConnectionHours != null &&
              (evidence.minConnectionHours > 0
                ? '，最短接续余量 ' + duration(evidence.minConnectionHours)
                : '，固定班次接续没有余量')}
            {evidence.activeCount > 0 && '，仍有 ' + evidence.activeCount + ' 起异常影响运输'}。
          </li>
        )}
        {experience.reasons.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </details>
  )
}

function Discussions({ rows, options, choose }) {
  if (!rows?.length) return null
  return (
    <section className="rp-discuss" aria-label="客户沟通建议">
      <header>
        <b>与客户确认</b>
        <small>本单成本差额，报价另核</small>
      </header>
      {rows.map((row) => {
        const target = options[row.ordinal - 1]
        if (!target) return null
        const hours = timeDiff(row.arrivalDelta)
        const cost = row.costDelta > 0 ? '增加 ' + money(row.costDelta) : feeDiff(row.costDelta)
        const showSaving = row.kind === 'cheaper' || row.arrivalDelta === 0
        return (
          <div className="rp-discussion" key={target.id}>
            <div>
              <strong>
                {showSaving ? cost : hours}
                <span> · {showSaving ? hours : cost}</span>
              </strong>
              <button
                type="button"
                className="link"
                aria-label={'预览' + target.label + '，' + cost + '，' + hours}
                onClick={() => choose(target)}
              >
                预览 <ArrowRight size={14} />
              </button>
            </div>
            <small>
              {target.label} · {sim(target.arrival)} 到达
              {!row.slackHours && <em> · 无交期余量</em>}
              {!!row.activeCount && <em> · {row.activeCount} 起异常影响中</em>}
            </small>
            <p>
              {row.modelAdvice && <b>AI 建议</b>}
              {row.modelAdvice || row.advice}
            </p>
          </div>
        )
      })}
    </section>
  )
}

function RiskPanel({
  s,
  item,
  risk,
  choice,
  options,
  tradeoffs,
  plan,
  choose,
  auto,
  setAuto,
  ready,
  ai,
  canChat,
  canMaintain,
  go,
  retry,
}) {
  const assessment = get(risk?.assessments, plan.id)
  const rec = choice && choice.id !== plan.id
  const newLegs = rec
    ? [...new Set(choice.parts.flatMap((p) => p.legs))]
        .filter((id) => !plan.parts.some((p) => p.legs.includes(id)))
        .map((id) => get(s.resources, id))
    : []
  return (
    <section className="rp-risk">
      <div className="row between">
        <h3>路线研判</h3>
        {auto && (
          <button className="link" onClick={() => setAuto(false)}>
            停止自动研判
          </button>
        )}
      </div>
      <DecisionBasis item={item} recommended={get(risk?.evidence, choice?.id)} changed={rec} />
      <Discussions rows={tradeoffs} options={options} choose={choose} />
      <Evidence item={item} />
      {canChat &&
        (auto ? (
          <div aria-live="polite">
            {!ready ? (
              <p>运输时间正在推进，暂停后可重新研判。</p>
            ) : risk?.error ? (
              <>
                <p>{risk.error}</p>
                <button className="link" onClick={retry}>
                  重试研判
                </button>
              </>
            ) : !risk ? (
              <p>正在核对客户偏好、公司需求、承运商记录和路线风险…</p>
            ) : (
              <>
                <b className="rp-ai">{rec ? 'AI 建议换线' : 'AI 建议沿用当前方案'}</b>
                <p>{risk.reason}</p>
                {risk.carrierAdvice && (
                  <p>
                    <b>与承运商确认　</b>
                    {risk.carrierAdvice}
                  </p>
                )}
                {rec && (
                  <div className="rp-suggest">
                    {newLegs.length ? (
                      newLegs.slice(0, 3).map((r) => (
                        <div key={r.id}>
                          <Mode m={r.mode} size={14} /> {r.a} → {r.b} · {r.mode} {r.id}
                        </div>
                      ))
                    ) : (
                      <div>调整分批配载</div>
                    )}
                    <small>
                      {feeDiff(choice.cost - plan.cost)} · {timeDiff(choice.arrival - plan.arrival)}
                    </small>
                  </div>
                )}
                {assessment && (
                  <details>
                    <summary>当前风险 · {assessment.level}</summary>
                    <p>{assessment.reason}</p>
                  </details>
                )}
                {rec && (
                  <button className="btn soft" onClick={() => choose(choice)}>
                    {'采用建议 · ' + money(choice.cost) + ' / ' + sim(choice.arrival)}
                  </button>
                )}
              </>
            )}
          </div>
        ) : ai?.configured ? (
          <>
            <button className="btn soft" disabled={!ready} onClick={() => setAuto(true)}>
              开启 AI 自动研判
            </button>
            <small>
              {ready
                ? '由 ' +
                  ai.name +
                  ' 分析脱敏画像、履约记录、成本变化比例和路线风险。切换订单或调整路线可能产生费用。'
                : '暂停运输时钟后可启用。'}
            </small>
          </>
        ) : canMaintain ? (
          <button className="link" onClick={() => go('settings')}>
            连接模型，启用 AI 研判 <ArrowRight size={14} />
          </button>
        ) : (
          <small>联系管理员接入模型可启用 AI 研判。</small>
        ))}
    </section>
  )
}

function Summary({
  s,
  o,
  plan,
  base,
  options,
  compare,
  restore,
  isManual,
  canEdit,
  canChat,
  open,
  submit,
  submitted,
  review,
}) {
  const assigned = parts(s, o.id),
    booked = same(plan, assigned) && quotablePlan(s, o, assigned)
  const trip = plan.parts[0]
  const directQuote =
    plan.parts.length === 1 &&
    Math.abs(trip.legs.reduce((v, id) => v + legCost(get(s.resources, id), o.q), 0) - plan.cost) < 0.005
  const active = plan.parts.some((p) => p.tracking || p.times[0][0] < s.hour)
  const slack = Math.round(o.t * 24) - plan.arrival
  const original = code(plan) === code(base)
  const start = Math.min(...plan.parts.map((p) => p.times[0][0]))
  return (
    <section className="rp-total">
      <div className="row between">
        <h3>
          {submitted
            ? '待审方案'
            : isManual
              ? '手动方案'
              : booked
                ? '已批准方案'
                : original
                  ? '推荐方案'
                  : '所选方案'}
        </h3>
        {options.length > 1 && (
          <button className="link" onClick={compare}>
            <GitCompareArrows size={15} />
            比较方案 ({options.length})
          </button>
        )}
      </div>
      <div className="rp-amount" aria-live="polite">
        <small>全程运费</small>
        <strong key={plan.cost}>
          <span>¥</span>
          {num(plan.cost)}
        </strong>
      </div>
      <div className="rp-numbers">
        <div>
          运输用时<b key={plan.arrival - start}>{duration(plan.arrival - start)}</b>
        </div>
        <div>
          预计到达<b key={plan.arrival}>{sim(plan.arrival)}</b>
        </div>
        <div className="good">
          <span>交期余量</span>
          <span>
            <CircleCheck size={15} /> {slack > 0 ? '提前 ' + duration(slack) : '按时到达'}
          </span>
        </div>
      </div>
      {!original && (
        <div className="rp-changes">
          <span>
            相比推荐 · {feeDiff(plan.cost - base.cost)}，{timeDiff(plan.arrival - base.arrival)}
          </span>
          <button className="link" onClick={restore}>
            <RotateCcw size={13} />
            恢复推荐
          </button>
        </div>
      )}
      {canEdit && (
        <>
          <div className="rp-submit">
            <button
              className="btn primary"
              onClick={submitted ? review : booked ? () => open('info', { order: o.id }) : submit}
            >
              {booked && !submitted ? <CircleCheck /> : <Send />}
              {submitted ? '查看本单提案' : booked ? '查看已批安排' : '提交调度提案'}
            </button>
            {canChat &&
              !active &&
              (booked || directQuote ? (
                <button
                  className="btn"
                  onClick={() =>
                    open('quote', { order: o.id, ...(booked ? { planId: s.plan.id } : { legs: trip.legs }) })
                  }
                >
                  <FileText />
                  生成客户报价
                </button>
              ) : (
                <small>分批或合运报价请在审批通过后生成。</small>
              ))}
          </div>
          {submitted && <small>等待审批，当前安排尚未改变。</small>}
        </>
      )}
    </section>
  )
}

function OrderPlanner(props) {
  const {
    s,
    o,
    request,
    canEdit,
    canChat,
    canMaintain,
    lab,
    act,
    open,
    go,
    refresh,
    auto,
    setAuto,
    ai,
    changeOrder,
    toast,
  } = props
  const [dialog, show] = useState(''),
    [filters, apply] = useState(defaults),
    [nonce, reset] = useState(0)
  const [history, record] = useState([]),
    [selected, select] = useState(null),
    [retry, again] = useState(0)
  const snap = snapshot(s, o),
    body = { ...snap, ...filters }
  const key = JSON.stringify([body, nonce])
  const data = useRead(request, '/api/route-options', body, 0, nonce)
  const choices = data?.options || [],
    base = choices[0],
    prefix = data?.prefix || 0
  const assigned = parts(s, o.id)
  const started = assigned.some((p) => p.tracking || p.times[0]?.[0] < s.hour)
  const scoped = s.proposal?.orderIds?.length === 1 && s.proposal.orderIds[0] === o.id
  const review = () => open('replan', { order: o.id, review: s.proposal.id })
  const pending = scoped && !s.proposal.stale ? parts(s, o.id, s.proposal) : []
  const entry = history.at(-1)?.key === key ? history.at(-1) : null
  const currentDispatch = choices.find((p) => same(p, assigned))
  const noFilters =
    filters.objective === 'cost' && !filters.via.length && !filters.avoid.length && !filters.station
  const initial = noFilters ? choices.find((p) => same(p, pending)) || currentDispatch || base : base
  const plan = entry?.plan || initial
  const booked =
    !base &&
    data &&
    !data.error &&
    !o.cancel &&
    assigned.length > 0 &&
    assigned.every((p) => p.legs.length && p.legs.every((id) => get(s.resources, id)))
      ? { id: 'fixed', parts: assigned, fees: {} }
      : null
  const visible = plan || booked
  const position =
    selected?.key === key ? selected.pos : entry?.pos || (visible && firstLine(s, visible, prefix))
  const setPos = (pos) => select({ key, pos })
  const segment = useRead(
    request,
    '/api/route-options/segment',
    plan && position.leg >= prefix
      ? {
          ...body,
          parts: packed(plan),
          ...position,
          includeSpans: (position.endLeg ?? position.leg) === position.leg,
        }
      : null,
  )
  const options = plan
    ? distinct([base, ...(entry?.custom ? [entry.custom] : []), ...choices, plan]).slice(0, 3)
    : []
  if (plan && !options.some((x) => same(x, plan.parts))) options[2] = plan
  const current = options.find((x) => same(x, plan?.parts)) || plan
  const autoReady = !!(canChat && ai?.configured && !s.speed && plan)
  const comparison = { ...snap, lab: !!lab, options: options.map((x) => ({ id: x.id, parts: packed(x) })) }
  const riskBody =
    autoReady && auto ? { ...comparison, objective: filters === defaults ? null : filters.objective } : null
  const risk = useRead(request, '/api/ai/route-risk', riskBody, 750, [retry, ai?.version])
  const manualComparison = options.some((x) => x.id === 'edited')
  const manualData = useRead(
    request,
    '/api/route-options/tradeoffs',
    manualComparison && (!riskBody || risk?.error) ? comparison : null,
    180,
  )
  const local = manualComparison ? manualData : data
  const tradeoffs = (risk?.tradeoffsByBase || local?.tradeoffsByBase)?.[current?.id]
  const evidence = get(risk?.evidence, current?.id) || current?.evidence || get(data?.evidence, current?.id)
  const oldKey = useRef(key)
  useEffect(() => {
    if (oldKey.current !== key) {
      if (history.at(-1)?.manual) toast('订单或运力已更新，请重新核对路线。')
      oldKey.current = key
      record([])
      select(null)
    }
  }, [key])
  function pick(x, manual = false) {
    const found = choices.find((v) => same(v, x.parts))
    const adjustment = manual
      ? { ...x, id: 'edited', label: '手动调整', evidence: get(segment?.evidence, x.id) }
      : x
    const next = found || adjustment
    const custom = manual && !found ? adjustment : entry?.custom
    const leg = x.leg ?? position.leg
    const pos = manual
      ? { batch: position.batch, leg, endLeg: leg + x.replacement.length - 1 }
      : firstLine(s, next, prefix)
    record([
      ...(entry ? history.slice(-28, -1) : []),
      { ...(entry || { key, plan: initial }), pos: position },
      { key, plan: next, pos, manual: manual || next.id === 'edited', custom },
    ])
    setPos(pos)
    show('')
  }
  function undo() {
    const prior = history.at(-2)
    if (prior) {
      record(history.slice(0, -1))
      setPos(prior.pos)
    }
  }
  function clear() {
    record([])
    select(null)
  }
  function restore() {
    record([{ key, plan: base, pos: firstLine(s, base, prefix) }])
    select(null)
  }
  async function submit() {
    if (!plan || !canEdit) return
    if (
      s.proposal &&
      !window.confirm('已有待审提案 ' + s.proposal.id + '。提交后将用本单方案替换该提案，继续吗？')
    )
      return
    try {
      const next = await act('solve', {
        rev: s.rev,
        snapshotHour: s.hour,
        orderIds: [o.id],
        manual: plan.manual,
        requireComplete: true,
        objective: filters.objective,
      })
      clear()
      open('replan', { order: o.id, review: next.proposal.id })
    } catch (e) {
      if (!e.notified) toast(e.message)
    }
  }
  const addService =
    canEdit && canChat
      ? (r) =>
          open('edit', {
            type: 'resource',
            forOrder: o.id,
            fields: { a: r.a, b: r.b, cold: o.cold, pending: true },
          })
      : null
  const close = () => show('')
  const submitted = !!pending.length && same(plan, pending)
  const prefs = filters.via.length + filters.avoid.length + Number(!!filters.station)
  return (
    <div className="rt-work">
      <header className="rp-order">
        <div className="rp-order-main">
          <div className="rp-title">
            <button
              className="rp-select"
              onClick={() => show('pick')}
              aria-label={'切换订单 ' + o.id}
              title="切换订单"
            >
              {o.id}
              <ChevronDown size={16} />
            </button>
            <h1>
              <span>{o.a}</span>
              <ArrowRight size={23} />
              <span>{o.b}</span>
            </h1>
            <Badge v={o.status} />
          </div>
          <div className="rp-spec">
            <span>{o.name}</span>
            <span>{summary(o)}</span>
            <span>
              <CalendarClock size={15} />
              {sim(o.t * 24)} 前送达
            </span>
            <button className="link" onClick={() => open('info', { order: o.id })}>
              订单详情
            </button>
          </div>
        </div>
        <div className="rp-actions">
          {s.proposal && (
            <button className="btn" onClick={scoped ? review : () => open('plans')}>
              {scoped ? '本单提案' : '调度提案'}
            </button>
          )}
          <button className="btn" onClick={() => show('details')}>
            询价与条件试算
          </button>
          <button className="btn" onClick={() => show('filters')}>
            <SlidersHorizontal />
            规划条件{prefs ? ' (' + prefs + ')' : ''}
          </button>
        </div>
      </header>
      {lab && o.id === 'B01' && s.officialMessages && !started && <OfficialFlow {...props} />}
      {(prefs > 0 || filters.objective !== 'cost') && (
        <div className="rp-note row wrap between">
          <span>
            {[
              objectives[filters.objective],
              filters.station && '经 ' + filters.station,
              filters.via.length > 0 && '必经 ' + filters.via.join('、'),
              filters.avoid.length > 0 && '避开 ' + filters.avoid.join('、'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <button className="link" onClick={() => apply(defaults)}>
            清除条件
          </button>
        </div>
      )}
      {s.speed > 0 && <div className="rp-note">运输时钟正在推进，已发运段会固定。暂停后可连续调整路线。</div>}
      {!data ? (
        <section className="panel pad">
          <p>正在核对班次、货量和交期，计算本单方案…</p>
        </section>
      ) : data.error ? (
        <section className="panel pad">
          <p>{data.error}</p>
          <button
            className="link"
            onClick={async () => {
              await refresh()
              reset(nonce + 1)
            }}
          >
            刷新重算
          </button>
        </section>
      ) : (
        <div className={'rp-layout' + (!plan ? ' rp-static' : '')}>
          {visible && (
            <RouteBoard
              s={s}
              o={o}
              plan={visible}
              pos={position}
              focus={(leg, endLeg = leg) => setPos({ batch: position.batch, leg, endLeg })}
              batches={(batch) => setPos(firstLine(s, visible, prefix, batch))}
              segment={segment}
              replace={(x) => pick(x, true)}
              canUndo={!!entry && history.length > 1}
              undo={undo}
              prefix={prefix}
              operable={!!plan}
              addService={addService}
              extra={
                <span>
                  {!plan
                    ? '原调度安排'
                    : submitted
                      ? '提案待审'
                      : entry?.manual
                        ? '已手动调整'
                        : current === base
                          ? base.label
                          : current === currentDispatch
                            ? '已批准路线'
                            : current.label}
                </span>
              }
            />
          )}
          {plan ? (
            <aside className="rp-side" aria-label="本单方案与路线风险">
              <Summary
                {...{ s, o, plan, base, options, restore, canEdit, canChat, open, submit, submitted, review }}
                isManual={entry?.manual}
                compare={() => show('compare')}
              />
              <RiskPanel
                s={s}
                {...{ auto, setAuto, canChat, canMaintain, ai, go, risk, options, tradeoffs }}
                ready={autoReady}
                choice={get(options, risk?.recommendedId)}
                plan={current}
                item={evidence}
                choose={(x) => pick(x)}
                retry={() => again(retry + 1)}
              />
            </aside>
          ) : (
            <section className="panel rp-empty">
              <div className="pad stack">
                {data.issues.includes(NO_CAPACITY) ? (
                  <div role="alert" className="hint warn">
                    <b>{NO_CAPACITY}</b>
                  </div>
                ) : (
                  <h3>
                    {o.cancel || o.lock || o.phase === 'delivered' || started
                      ? '本单暂不可重新安排'
                      : '暂无符合要求的全程方案'}
                  </h3>
                )}
                {data.issues
                  .filter((x) => x !== NO_CAPACITY)
                  .map((x, i) => (
                    <p key={i}>{x}</p>
                  ))}
                <div className="row wrap">
                  {!o.cancel && !started && o.phase !== 'delivered' && !o.lock && addService && (
                    <button className="btn primary" onClick={() => addService(o)}>
                      <Plus />
                      录入运力
                    </button>
                  )}
                  {!!prefs && (
                    <button className="btn" onClick={() => apply(defaults)}>
                      清除规划条件
                    </button>
                  )}
                  <button className="btn" onClick={() => show('details')}>
                    {o.lock ? '查看锁定与询价' : '核对发运要求'}
                  </button>
                  <button className="link" onClick={() => go('orders')}>
                    订单与调度
                  </button>
                </div>
              </div>
              {!booked && !o.cancel && !o.hold && !o.lock && <GapHelp {...props} prefix={prefix} />}
            </section>
          )}
        </div>
      )}
      {dialog === 'pick' && (
        <SelectOrder
          {...{ s, o }}
          choose={(id) => {
            close()
            changeOrder(id)
          }}
          onClose={close}
        />
      )}
      {dialog === 'filters' && (
        <Preferences
          {...{ s, o }}
          value={filters}
          onClose={close}
          apply={(f) => {
            clear()
            apply(f)
            close()
          }}
        />
      )}
      {dialog === 'details' && <RouteDetails {...props} plan={visible} prefix={prefix} onClose={close} />}
      {dialog === 'compare' && plan && (
        <Compare
          {...{ s, o, options, risk, plan }}
          evidence={data.evidence}
          choose={(x) => pick(x)}
          onClose={close}
        />
      )}
    </div>
  )
}

export default function Routes(props) {
  const { s, context, go, ai } = props
  const [id, changeOrder] = useState(
    context?.order || s.orders.find((x) => !x.cancel && !x.lock && x.phase !== 'delivered')?.id,
  )
  const [enabled, enable] = useState(null)
  const o = get(s.orders, id) || s.orders[0]
  if (!o)
    return (
      <section className="panel pad">
        <h1>订单路线规划</h1>
        <Empty>请先建立运输订单</Empty>
        <button className="btn primary" onClick={() => go('orders')}>
          订单管理
        </button>
      </section>
    )
  // A new business snapshot or provider must not start a series of billable background calls.
  const service = JSON.stringify([ai?.provider, ai?.version, ai?.model, s.rev, s.hour, !!s.speed])
  return (
    <OrderPlanner
      {...props}
      key={o.id}
      o={o}
      changeOrder={changeOrder}
      auto={service === enabled}
      setAuto={(value) => enable(value ? service : null)}
    />
  )
}
