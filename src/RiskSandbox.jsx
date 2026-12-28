import React, { useRef, useState } from 'react'
import { ChevronDown, FlaskConical, LoaderCircle, Plus, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import { Field, ListPager, Modal, get, num, parts, sim, statusName } from './ui'
import { changeValue, eventField, scopeLabel, targets } from './Events'
import './risk-sandbox.css'

const MAX_EVENTS = 6
const MAX_HOURS = 720
const trafficModes = { 道路封闭: '公路', 铁路中断: '铁路', 机场停航: '航空', 港口拥堵: '海运' }

function choices(s, spec, kind) {
  const mode = trafficModes[kind]
  const pool = mode ? s.resources.filter((r) => r.mode === mode) : s.resources
  if (spec.id === 'customs' && kind !== '口岸关闭') {
    return [...new Set(pool.map((r) => r.b))].map((id) => ({ id, name: id }))
  }
  return targets({ ...s, resources: pool }, spec.scope, kind)
}

// Prefer the selected order's next unfinished leg, respecting carrier reports.
function nextService(s, order) {
  for (const p of parts(s, order)) {
    const t = p.tracking
    const index = t
      ? t.started - Number(['moving', 'departed'].includes(t.stage))
      : p.times.findIndex(([, end]) => end > s.hour)
    if (index >= 0 && p.legs[index]) return get(s.resources, p.legs[index])
  }
}

function initial(s, order, input = {}) {
  const leg = order && nextService(s, order.id)
  const fallback = (order && !leg) || (!s.resources.length && s.orders.length) ? 'document' : 'weather'
  const spec = get(s.catalog, input.type) || get(s.catalog, fallback)
  const [k, value] = spec.fields
  const kind = k.options.includes(input.kind) ? input.kind : k.default
  const rows = choices(s, spec, kind)
  const preferred = {
    resource: leg?.id,
    order: order?.id,
    location: spec.id === 'customs' || leg?.dispatched ? leg?.b : leg?.a,
    mode: leg?.mode,
  }[spec.scope]
  const target = input.target || get(rows, preferred)?.id || rows[0]?.id || ''
  return {
    type: spec.id,
    kind,
    target,
    value: input.value ?? value.default,
    offset: input.offset ?? 0,
    duration: input.duration ?? spec.duration,
    destination: input.destination || '',
    kgPerBox: input.kgPerBox ?? '',
    m3PerBox: input.m3PerBox ?? '',
  }
}

function payload(draft) {
  const { type, kind, target, value, offset, duration, destination, kgPerBox, m3PerBox } = draft
  return {
    type,
    kind,
    target,
    value: Number(value),
    offset: Number(offset),
    duration: Number(duration),
    ...(kind === '改址' && { destination }),
    ...(kind === '紧急插单' && { kgPerBox: Number(kgPerBox), m3PerBox: Number(m3PerBox) }),
  }
}

function RiskEditor({ s, order, draft, index, update, remove, hours }) {
  const { type, kind, target, offset, duration } = draft
  const spec = get(s.catalog, type)
  const rows = choices(s, spec, kind)
  const exists = get(rows, target)
  const field = eventField(spec.fields[1], kind)
  const destinations =
    kind === '改址'
      ? [...new Set(s.resources.map((r) => r.b))].filter(
          (name) => ![get(s.orders, target)?.a, get(s.orders, target)?.b].includes(name),
        )
      : []
  function set(key) {
    return (e) => update({ ...draft, [key]: e.target.value })
  }
  function select(type, kind) {
    const next = initial(s, order, {
      type,
      kind,
      offset,
      duration: type === draft.type ? duration : undefined,
    })
    const newSpec = get(s.catalog, type)
    if (spec.scope === newSpec.scope && get(choices(s, newSpec, next.kind), target)) next.target = target
    update(next)
  }
  return (
    <details className="rs-event" open>
      <summary>
        <span>{index + 1}</span>
        <b>
          {target || '待选择'} · {kind}
        </b>
        <ChevronDown size={15} />
      </summary>
      <div className="fields">
        <Field label="风险类别">
          <select value={type} onChange={(e) => select(e.target.value)}>
            {s.catalog.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="具体情况">
          <select value={kind} onChange={(e) => select(type, e.target.value)}>
            {spec.fields[0].options.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </Field>
        <Field label={scopeLabel[spec.scope]} full>
          <select value={exists ? target : ''} onChange={set('target')} required>
            {!exists && <option value="">{rows.length ? '请选择' : '暂无可选对象'}</option>}
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          {!exists && target && (
            <small className="danger">当前工作区中找不到「{target}」，请重新选择。</small>
          )}
        </Field>
        {changeValue(kind, 1) && (
          <Field
            full
            label={
              kind === '加急' ? '新交期（D+ 天）' : ['增量', '减量'].includes(kind) ? '变化箱数' : field.label
            }
          >
            <input
              type="number"
              required
              value={draft.value}
              min={field.min}
              max={field.max}
              onChange={set('value')}
            />
          </Field>
        )}
        {kind === '紧急插单' && (
          <>
            <Field label="每箱重量（kg）">
              <input
                type="number"
                required
                min="0.001"
                step="0.001"
                value={draft.kgPerBox}
                onChange={set('kgPerBox')}
              />
            </Field>
            <Field label="每箱体积（m³）">
              <input
                type="number"
                required
                min="0.000001"
                step="0.000001"
                value={draft.m3PerBox}
                onChange={set('m3PerBox')}
              />
            </Field>
          </>
        )}
        {kind === '改址' && (
          <Field full label="新目的地">
            <select
              value={destinations.includes(draft.destination) ? draft.destination : ''}
              onChange={set('destination')}
              required
            >
              <option value="">请选择收货节点</option>
              {destinations.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="几小时后发生">
          <input
            type="number"
            required
            min={0}
            max={Math.max(0, hours - 1)}
            value={offset}
            onChange={set('offset')}
          />
        </Field>
        <Field label="持续小时数">
          <input type="number" required min={0} max={MAX_HOURS} value={duration} onChange={set('duration')} />
        </Field>
        <small className="full">{spec.description} 持续时间填 0 表示直到推演结束。</small>
        {s.events.some((e) => e.status === 'active' && e.kind === kind && e.target === target) && (
          <small className="full warn">已有同类风险生效，本次假设会叠加在现有影响上。</small>
        )}
        {remove && (
          <button type="button" className="link danger full" onClick={remove}>
            <Trash2 size={14} />
            移除这项风险
          </button>
        )}
      </div>
    </details>
  )
}

function Timeline({ drafts, hours, start, result }) {
  const width = Math.min(MAX_HOURS, Math.max(1, Number(hours) || 1))
  return (
    <section className="panel rs-timeline">
      <div className="section-head wrap">
        <h3>风险时间线</h3>
        <small>
          {sim(start)} 至 {sim(start + width)}
        </small>
      </div>
      <div className="rs-axis" aria-hidden="true">
        <span>起点</span>
        <span>+{num(width / 2)} 小时</span>
        <span>+{num(width)} 小时</span>
      </div>
      {drafts.map((d, i) => {
        const e = result?.events[i]
        const left = Number(d.offset)
        const end = Number(d.duration) ? left + Number(d.duration) : width
        const valid = left >= 0 && left < width && end > left && d.offset !== '' && d.duration !== ''
        return (
          <div className="rs-lane" key={i}>
            <div className="between wrap">
              <b>
                {i + 1}. {d.target || '待选择'} · {d.kind}
              </b>
              <small>
                {valid
                  ? sim(start + left) + ' 起 · ' + (Number(d.duration) ? d.duration + ' 小时' : '持续到结束')
                  : '请核对时间范围'}
              </small>
              {e && (
                <small>
                  关联 {e.affected.length} 单 · {e.resources.length} 班次
                </small>
              )}
            </div>
            <div className="rs-track">
              {valid && (
                <span
                  style={{
                    left: (left / width) * 100 + '%',
                    width: ((Math.min(width, end) - left) / width) * 100 + '%',
                  }}
                />
              )}
            </div>
          </div>
        )
      })}
    </section>
  )
}

function eta(state) {
  if (state.deadline == null) return '无此订单'
  if (state.eta != null) return sim(state.eta)
  return state.phase === 'cancelled' ? '已取消' : '待安排'
}

function OrderImpact({ row, events, close }) {
  return (
    <Modal title={row.id + ' · ' + row.a + ' → ' + row.b} sub={row.name + ' · 只读推演结果'} onClose={close}>
      <div className="stack">
        <p className="hint">{row.reason}</p>
        <div>
          <h4>期间关联风险</h4>
          {row.events.map((i) => {
            const e = events[i]
            return (
              <p key={i}>
                {sim(e.at)}　{e.target} · {e.kind}
              </p>
            )
          })}
        </div>
        <div>
          <h4>影响最大时 · {sim(row.worst.hour)}</h4>
          <p>
            预计到达 {eta(row.worst)}　{row.worst.issues.join('、')}
          </p>
          {row.delay > 0 && <p>期间最多推迟 {num(row.delay)} 小时</p>}
        </div>
        <div>
          <h4>推演结束时</h4>
          <p>
            原安排　{eta(row.before)}　{row.before.issues.join('、')}
          </p>
          <p>
            新增风险后　{eta(row.after)}　{row.after.issues.join('、')}
          </p>
        </div>
      </div>
    </Modal>
  )
}

function Results({ result, s, order }) {
  const [filter, set] = useState('affected')
  const [page, setPage] = useState(1)
  const [query, search] = useState('')
  const [selected, select] = useState(null)
  const { summary, orders, events, timeline } = result
  const fields = [
    ['affected', '关联订单'],
    ['delayed', '到达推迟'],
    ['newLate', '新增超期'],
    ['blocked', '中断或待安排'],
  ]
  const list = orders.filter(
    (o) =>
      (filter === 'affected' || (filter === 'delayed' ? !!o.delay : o[filter])) &&
      [o.id, o.name, o.a, o.b].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  const take = 8
  const focused = order && get(orders, order.id)
  const first = timeline.find((x) => x.blocked || x.newLate || x.delayed)
  return (
    <section className="panel rs-results">
      <div className="section-head wrap">
        <h3>订单影响</h3>
        <small>共涉及 {summary.resources} 个班次 · 同一订单可有多项风险</small>
      </div>
      <div className="rs-kpis" role="group" aria-label="按影响筛选订单">
        {fields.map(([id, label]) => (
          <button
            key={id}
            aria-pressed={filter === id}
            onClick={() => {
              set(id)
              setPage(1)
            }}
          >
            <span>{label}</span>
            <strong className={summary[id] && ['newLate', 'blocked'].includes(id) ? 'danger' : ''}>
              {summary[id]}
            </strong>
          </button>
        ))}
      </div>
      {order && (
        <div className="hint rs-focus">
          <b>{order.id}　</b>
          {focused?.reason || '这次推演没有直接影响这笔订单。'}
        </div>
      )}
      {orders.length ? (
        <>
          <div className="rs-search wrap between">
            <small>{first ? sim(first.hour) + ' 首次出现新增影响' : '未发现新增延误、超期或中断'}</small>
            <input
              type="search"
              value={query}
              placeholder="单号、客户或地点"
              aria-label="查找关联订单"
              onChange={(e) => {
                search(e.target.value)
                setPage(1)
              }}
            />
          </div>
          <div className="rs-orders">
            <div className="rs-order rs-head">
              <span>订单 / 线路</span>
              <span>原预计到达</span>
              <span>推演后到达</span>
              <span>期间最大影响</span>
            </div>
            {list.slice((page - 1) * take, page * take).map((o) => (
              <article className="rs-order" key={o.id}>
                <div>
                  <button className="link" onClick={() => select(o)} title="查看订单推演详情">
                    {o.id}
                  </button>
                  <small>{o.name}</small>
                  <small>
                    {o.a} → {o.b}
                  </small>
                </div>
                {[o.before, o.after].map((x, i) => (
                  <div key={i}>
                    <span className="rs-mobile">{i ? '推演后到达' : '原预计到达'}</span>
                    <b>{eta(x)}</b>
                    {x.deadline != null && (
                      <small>
                        {statusName[x.phase]} · 交期 {sim(x.deadline)}
                      </small>
                    )}
                  </div>
                ))}
                <div>
                  <span className={o.blocked || o.newLate ? 'danger' : ''}>{o.reason}</span>
                  <small>
                    {sim(o.worst.hour)} · {o.events.map((n) => events[n].kind).join('、')}
                  </small>
                </div>
              </article>
            ))}
          </div>
          {!list.length && <p className="rs-empty">没有符合筛选条件的订单</p>}
          {list.length > take && <ListPager {...{ page, setPage, rows: list, take }} />}
          <p className="rs-footnote">
            到达时间按推演结束时的两套安排比较。期间影响包含已恢复的风险。点击单号查看推演详情。
          </p>
          {selected && <OrderImpact row={selected} events={events} close={() => select(null)} />}
        </>
      ) : (
        <p className="rs-empty">
          {s.plan?.parts?.length
            ? '本次没有关联订单。可调整风险发生时间，或选择其他节点与班次。'
            : '目前没有已批路线。先批准运输安排，再模拟对订单时效的影响。'}
        </p>
      )}
    </section>
  )
}

export default function RiskSandbox({ s, context, request }) {
  const order = get(s.orders, context.order)
  const initialHours = Math.max(72, Math.min(MAX_HOURS, Number(context.offset || 0) + 1))
  const [hours, setHours] = useState(initialHours)
  const [drafts, setDrafts] = useState(() => [initial(s, order, context)])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [result, show] = useState()
  const output = useRef()
  const stale = result && (result.rev !== s.rev || result.start !== s.hour || result.scenario !== s.scenario)
  const active = new Set(s.plan?.parts?.map((p) => p.order))
  const planned = s.orders.filter((o) => !o.cancel && o.phase !== 'delivered' && active.has(o.id)).length
  function edit(next) {
    setDrafts(next)
    fail('')
    show(null)
  }
  async function run(e) {
    e.preventDefault()
    if (busy) return
    wait(true)
    fail('')
    show(null)
    try {
      const response = await request('/api/risk-sandbox', {
        scenario: s.scenario,
        rev: s.rev,
        hour: s.hour,
        hours: Number(hours),
        events: drafts.map(payload),
      })
      show(response)
      requestAnimationFrame(() => {
        const el = output.current
        const top = el?.getBoundingClientRect().top
        if (el && (top > innerHeight * 0.5 || top < 0)) el.scrollIntoView({ block: 'start' })
      })
    } catch (err) {
      fail(err.message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack rs-root">
      <div className="rs-intro wrap">
        <ShieldCheck size={18} />
        <b>只读沙盘</b>
        <span>在当前业务副本中推演未来风险。订单、异常记录和业务时钟保持不变。</span>
        <small>
          {get(s.scenarios, s.scenario)?.name} · {planned} 单已安排运输
        </small>
      </div>
      <div className="rs-layout">
        <form
          onSubmit={run}
          className="panel rs-input"
          onInvalidCapture={(e) => {
            const item = e.target.closest('details')
            if (item) item.open = true
          }}
        >
          <fieldset disabled={busy}>
            <div className="section-head">
              <h3>设置风险</h3>
              <button
                type="button"
                className="link"
                onClick={() => {
                  edit([initial(s, order, context)])
                  setHours(initialHours)
                }}
              >
                <RotateCcw size={14} />
                重置
              </button>
            </div>
            {order && (
              <p className="rs-focus">
                关注 {order.id} · {order.a} → {order.b}。同时核查其他关联订单。
              </p>
            )}
            <label className="rs-window">
              <span>向未来推演</span>
              <input
                type="number"
                value={hours}
                required
                min={1}
                max={MAX_HOURS}
                onChange={(e) => {
                  edit(drafts)
                  setHours(e.target.value)
                }}
              />
              小时
            </label>
            {drafts.map((draft, i) => (
              <RiskEditor
                {...{ s, order, draft, index: i, hours }}
                key={i}
                update={(next) => edit(drafts.map((x, j) => (i === j ? next : x)))}
                remove={drafts.length === 1 ? null : () => edit(drafts.filter((_, j) => j !== i))}
              />
            ))}
            <div className="rs-controls stack">
              {drafts.length < MAX_EVENTS && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    edit([
                      ...drafts,
                      initial(s, order, { type: s.resources.length ? 'capacity' : 'document' }),
                    ])
                  }
                >
                  <Plus />
                  叠加风险 · {drafts.length}/{MAX_EVENTS}
                </button>
              )}
              {error && (
                <p role="alert" className="danger">
                  {error}
                </p>
              )}
              <button className="btn primary" type="submit">
                {busy ? <LoaderCircle className="spin" /> : <FlaskConical />}
                {busy ? '正在推演…' : result ? '重新推演' : '开始推演'}
              </button>
            </div>
          </fieldset>
        </form>
        <div className="stack rs-output" ref={output} aria-live="polite" aria-busy={busy}>
          {stale && (
            <p className="hint warn">当前业务或时钟已变化。下方保留上次结果，请重新推演以核对最新影响。</p>
          )}
          <Timeline {...{ drafts, hours, result }} start={result?.start ?? s.hour} />
          {result ? (
            <Results {...{ s, result, order }} />
          ) : (
            <section className="panel rs-await">
              <h3>订单影响</h3>
              <p>
                {busy
                  ? '正在比较原计划与新增风险下的运输安排…'
                  : planned
                    ? '开始推演后，查看哪些订单会晚到、超过交期或需要重新安排运输。'
                    : '目前没有已批路线。可模拟单证或客户需求变化，运输时效需在路线批准后比较。'}
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
