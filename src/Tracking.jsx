import React, { useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  LocateFixed,
  MapPin,
  MessageSquareText,
  RefreshCw,
  Search,
} from 'lucide-react'
import { Badge, Empty, Field, get, Modal, Mode, parts, sim } from './ui'
import Atlas from './Atlas'
import './tracking.css'

const active = (o) => !o.cancel && o.phase !== 'delivered'
const reported = (o) => o.tracking && !o.cancel
const date = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false })
const label = (o) =>
  o.cancel
    ? '已取消'
    : reported(o)
      ? o.phase === 'delivered'
        ? '已签收'
        : o.tracking.label === '已签收'
          ? '部分签收'
          : o.tracking.label
      : o.phase === 'delivered'
        ? '预计已到'
        : o.phase === 'transit'
          ? '预计在途'
          : '待发车'
const stageNames = { departed: '已发车', moving: '运输中', arrived: '已到站', signed: '已签收' }

// A forecast arrival can still need a real delivery report. Use the actual
// batch milestones, just as the progress form does, for both chat entry points.
export function progressPrompt(s, o, batch) {
  if (!o || o.cancel || o.status === 'cancelled') return ''
  const lines = parts(s, o.id)
  const eligible = lines.some((p, i) => {
    if ((batch && batch !== i + 1) || !p.legs.length || p.tracking?.stage === 'signed') return false
    if (p.tracking?.stage !== 'arrived' || p.tracking.started !== p.legs.length) return true
    return !p.waiting && get(s.resources, p.legs.at(-1))?.b === o.b
  })
  if (!eligible) return ''
  const scope = batch && lines.length > 1 ? '第 ' + batch + ' 批' : ''
  return '请上报订单 ' + o.id + ' ' + scope + '的运输进度，'
}

function Moment({ label, name, initial, optional }) {
  const hours = initial == null ? null : Math.ceil(initial)
  return (
    <Field label={label} full>
      <span className="tr-time-fields">
        D+
        <input
          name={name + 'Day'}
          type="number"
          min={0}
          max={100000}
          aria-label={label + '天数'}
          required={!optional}
          defaultValue={hours == null ? '' : Math.floor(hours / 24)}
          placeholder="天"
        />
        <input
          name={name + 'Hour'}
          type="number"
          min={0}
          max={23}
          aria-label={label + '小时'}
          defaultValue={hours == null ? '' : hours % 24}
          placeholder="00"
        />
        时
      </span>
    </Field>
  )
}

function Update({ s, o, part, batch, act, toast, close }) {
  const latest = part.tracking
  const current = latest ? latest.started - 1 : Math.max(0, part.times.filter(([a]) => a < s.hour).length - 1)
  const next = latest?.stage === 'arrived' && current + 1 < part.legs.length
  const index = next ? current + 1 : current
  const leg = part.legs[index]
  const r = get(s.resources, leg)
  const due = part.times[index][1]
  const final = index + 1 === part.legs.length && !part.waiting && r.b === o.b
  const available =
    latest?.stage === 'arrived' && !next
      ? ['signed']
      : [...(!latest || next ? ['departed'] : []), 'moving', 'arrived', ...(final ? ['signed'] : [])]
  const [stage, set] = useState(available[0])
  const [rev] = useState(s.rev)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const stopped = ['arrived', 'signed'].includes(stage)
  const incidents = [
    '设备故障',
    ...(o.cold ? ['制冷故障'] : []),
    { 公路: '道路封闭', 铁路: '铁路中断', 航空: '机场停航' }[r.mode],
  ].filter(Boolean)
  async function submit(e) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget))
    const moment = (key) => Number(f[key + 'Day']) * 24 + Number(f[key + 'Hour'] || 0)
    if (!stopped && !f.etaDay && f.etaHour) return fail('请填写预计到站的 D+ 天数')
    const payload = {
      rev,
      scenario: s.scenario,
      planId: s.plan.id,
      order: o.id,
      batch,
      leg,
      stage,
      at: moment('at'),
      note: f.note,
      position: f.position || '',
      incident: f.incident || '',
    }
    if (f.etaDay) payload.eta = moment('eta')
    if (f.lat || f.lon) {
      if (!f.lat || !f.lon) return fail('请同时填写经纬度')
      payload.lat = Number(f.lat)
      payload.lon = Number(f.lon)
    }
    wait(true)
    try {
      const result = await act('tracking', payload)
      const order = get(result.orders, o.id)
      toast(order.risk ? '进度已更新，请复核运输风险和接续班次' : '运输进度已更新')
      close()
    } catch (err) {
      fail(err.message)
      wait(false)
    }
  }
  return (
    <Modal title="更新进度" sub={o.id + ' · 第 ' + batch + ' 批 · ' + leg} onClose={close}>
      <form className="stack tr-report" onSubmit={submit}>
        <div>
          <div className="row">
            <Mode m={r.mode} />{' '}
            <b>
              {r.a} → {r.b}
            </b>{' '}
            {r.name}
          </div>
          <small>
            计划 {sim(part.times[index][0])} 出发，{sim(due)} 到站
          </small>
        </div>
        <div className="fields">
          <Field full label="运输状态">
            <select
              value={stage}
              onChange={(e) => {
                set(e.target.value)
                fail('')
              }}
            >
              {available.map((v) => (
                <option value={v} key={v}>
                  {stageNames[v]}
                </option>
              ))}
            </select>
          </Field>
          <Moment label="实际发生时间" name="at" initial={Math.max(s.hour, latest?.at || 0)} />
          {!stopped && (
            <>
              <Field full label="当前位置">
                <input
                  name="position"
                  placeholder={stage === 'moving' ? '填写所在地点，或在下方提供经纬度' : r.a}
                  maxLength={120}
                />
              </Field>
              <Moment label="本段预计到站时间（选填）" name="eta" optional />
              <Field full label="同时登记异常">
                <select name="incident" defaultValue="">
                  <option value="">无新增异常</option>
                  {incidents.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field full label="备注">
            <textarea name="note" rows={2} maxLength={500} placeholder="填写承运商反馈或交接情况" />
          </Field>
        </div>
        {!stopped && (
          <details>
            <summary>补充定位坐标</summary>
            <div className="fields">
              <Field label="经度">
                <input name="lon" type="number" min={-180} max={180} step="any" />
              </Field>
              <Field label="纬度">
                <input name="lat" type="number" min={-90} max={90} step="any" />
              </Field>
            </div>
          </details>
        )}
        <small>
          {stage === 'signed'
            ? '确认收货并完成本批运输。'
            : '实报后，本批需逐段确认到站、发车和签收。预计晚点会自动预警。'}
          {s.proposal && ' 更新进度后，待审提案需要重新计算。'}
        </small>
        {error && (
          <p className="hint warn" role="alert">
            {error}
          </p>
        )}
        <div className="row between">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {stage === 'signed' ? '确认签收' : '保存进度'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Detail({ s, o, go, open, canChat, act, toast }) {
  const lines = parts(s, o.id)
  const [selected, select] = useState(0)
  const [updating, edit] = useState(false)
  const idx = selected >= lines.length ? 0 : selected
  const part = lines[idx]
  const t = part.tracking
  const history = (o.trackingLog || []).filter((x) => x.batch === idx + 1).reverse()
  const events = (o.affected || []).map((id) => get(s.events, id)).filter(Boolean)
  const risk = active(o) && (events.length || o.issues.length)
  const final = !part.waiting && get(s.resources, part.legs.at(-1)).b === o.b
  const exhausted =
    (t?.started ?? part.times.filter(([a]) => a < s.hour).length) === part.legs.length && final
  const canPlan =
    canChat && active(o) && !o.lock && !exhausted && !(o.phase === 'transit' && lines.length > 1)
  const prompt = canChat && progressPrompt(s, o, idx + 1)
  const canReport = !!prompt
  const onRoute = t && !['signed', 'arrived'].includes(t.stage)
  const handoff = o.tracking?.id === t?.id ? o.tracking?.handoffEta : t?.eta
  const isLate = o.eta > o.t * 24
  return (
    <div className="panel tr-detail">
      <div className="tr-summary">
        <div className="row between wrap">
          <div>
            <div className="row wrap">
              <h2>{o.a}</h2>
              <ArrowRight size={17} />
              <h2>{o.b}</h2>
            </div>
            <small>
              {o.id} · {o.name} · {o.goods} {o.q} 箱
            </small>
          </div>
          <div className="row wrap">
            <button className="btn" onClick={() => open('info', { order: o.id })}>
              订单详情
            </button>
            {canReport && (
              <button className="btn" onClick={() => go('ai', { order: o.id, prompt })}>
                <MessageSquareText />
                对话上报
              </button>
            )}
            {canReport && (
              <button className="btn primary" onClick={() => edit(true)}>
                <LocateFixed />
                更新进度
              </button>
            )}
          </div>
        </div>
        {lines.length > 1 && (
          <div className="row wrap">
            {lines.map((p, i) => (
              <button
                className={'btn small ' + (i === idx ? 'soft' : '')}
                key={i}
                aria-pressed={i === idx}
                onClick={() => select(i)}
              >
                第 {i + 1} 批 · {p.q} 箱 {p.tracking?.label}
              </button>
            ))}
          </div>
        )}
        <div className="tr-facts">
          <div>
            <small>{t ? '最新上报位置' : '计划进度'}</small>
            <strong>{t ? t.position : '暂无上报'}</strong>
            <small>{t ? sim(t.at) + ' · ' + t.label : '按批准班次推算'}</small>
          </div>
          <div>
            <small>{t?.stage === 'signed' ? '实际签收' : '整单预计送达'}</small>
            <strong className={isLate ? 'tr-danger' : ''}>
              {t?.stage === 'signed'
                ? sim(t.at)
                : o.missedConnection || lines.some((p) => p.waiting)
                  ? '待接续'
                  : sim(o.eta)}
            </strong>
            <small>交期 {sim(o.t * 24)}</small>
          </div>
          <div>
            <small>{onRoute ? '本段预计到站' : '执行班次'}</small>
            <strong>{onRoute ? sim(handoff) : t?.leg || o.current || part.legs[0]}</strong>
            <small>
              {t ? get(s.resources, t.leg).name : '共 ' + part.legs.length + ' 段'}
              {onRoute && (handoff !== t.eta ? ' · 已计入新增延误' : t.etaReported ? ' · 上报' : ' · 推算')}
            </small>
          </div>
        </div>
        {t?.lat != null && t?.lon != null && (
          <div className="tr-map">
            <Atlas state={s} parts={[part]} focus={o.id} compact />
          </div>
        )}
        {!!risk && (
          <div className="tr-alert" role="alert">
            <CircleAlert size={17} />
            <div className="flex1">
              <b>{o.issues.join('、') || '运输异常待处理'}</b>
              {events.map((e) => (
                <button className="link" key={e.id} onClick={() => go('risks', { event: e.id })}>
                  {e.kind}
                  {e.trackedOrder ? ' ' + e.value + ' 小时' : ''}
                  <ChevronRight size={14} />
                </button>
              ))}
              {exhausted && <small>末段已启运，请联系承运商确认到站时间。</small>}
              {o.phase === 'transit' && lines.length > 1 && <small>已有拆分批次启运，需逐批核实交接。</small>}
            </div>
            {canPlan && (
              <button
                className="btn small"
                onClick={() => open('replan', { order: o.id, objective: 'fast' })}
              >
                <RefreshCw />
                重新规划
              </button>
            )}
          </div>
        )}
      </div>
      <section className="tr-section">
        <div className="row between wrap">
          <h3>运输节点</h3>
          <div className="row wrap">
            {canPlan && !risk && (
              <button className="link" onClick={() => open('replan', { order: o.id })}>
                重新规划
              </button>
            )}
            {canChat && active(o) && (
              <button
                className="link"
                onClick={() =>
                  open('inject', { type: 'capacity', target: t?.leg || o.current || part.legs[0] })
                }
              >
                登记异常
              </button>
            )}
            <button className="link" onClick={() => go('routes', { order: o.id })}>
              查看路线
              <ArrowRight />
            </button>
          </div>
        </div>
        <ol className="tr-legs">
          {part.legs.map((id, i) => {
            const r = get(s.resources, id)
            const [a, b] = part.times[i]
            const current = t?.leg === id
            const past = t ? i < t.started - 1 || (current && !onRoute) : b <= s.hour
            const moving = t ? current && onRoute : a < s.hour && b > s.hour
            return (
              <li key={id} className={moving ? 'live' : past ? 'done' : ''}>
                <span className="tr-marker">
                  {past && t ? <Check size={15} /> : <Mode m={r.mode} size={15} />}
                </span>
                <div>
                  <b>
                    {r.a} → {r.b}
                  </b>
                  <small>
                    {id} · {r.name} · {r.mode}
                  </small>
                </div>
                <div>
                  <small>计划出发 / 到站</small>
                  {sim(a)} → {sim(b)}
                </div>
                <div className="tr-right">
                  {current ? (
                    <b>{t.label}</b>
                  ) : past ? (
                    t ? (
                      '已交接'
                    ) : (
                      '预计已到'
                    )
                  ) : moving ? (
                    '预计在途'
                  ) : (
                    '待发车'
                  )}
                  {current && <small>{onRoute ? '预计 ' + sim(handoff) : sim(t.at)}</small>}
                </div>
              </li>
            )
          })}
        </ol>
      </section>
      <section className="tr-section">
        <h3>上报记录</h3>
        {!history.length && (
          <p>暂未收到承运商回传。{canReport && '收到发车、到站或签收信息后，可点击“更新进度”登记。'}</p>
        )}
        {history.map((r) => (
          <div className="tr-record" key={r.id}>
            <span>{sim(r.at)}</span>
            <div>
              <b>
                {r.label} · {r.leg}　{r.position}
              </b>
              {r.incident && <Badge tone="orange">{r.incident}</Badge>}
              {r.lat != null && (
                <small>
                  <MapPin size={12} /> {r.lat}, {r.lon}
                </small>
              )}
              {['moving', 'departed'].includes(r.stage) && <small>预计到站 {sim(r.eta)}</small>}
              {r.note && <p>{r.note}</p>}
              <small>
                {r.actor} · {date(r.received)} 录入
              </small>
            </div>
          </div>
        ))}
      </section>
      {updating && <Update {...{ s, o, part, batch: idx + 1, act, toast }} close={() => edit(false)} />}
    </div>
  )
}

export default function Tracking(props) {
  const { s, context, go } = props
  const [search, find] = useState('')
  const [picked, pick] = useState(context.order)
  const assigned = new Set(s.plan?.parts.map((p) => p.order))
  const orders = s.orders.filter((o) => assigned.has(o.id) && !o.cancel)
  const filters = [
    ['all', '全部', () => true],
    ['risk', '有风险', (o) => active(o) && o.risk],
    ['moving', '在途', (o) => o.phase === 'transit'],
    ['planned', '待发车', (o) => o.phase === 'planned'],
    ['done', '已到达', (o) => o.phase === 'delivered'],
  ]
  const [mode, set] = useState('all')
  const rows = orders
    .filter((o) => filters.find(([k]) => k === mode)[2](o))
    .filter((o) =>
      [o.id, o.name, o.a, o.b, o.goods, o.location]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(active(b)) - Number(active(a)) ||
        b.risk - a.risk ||
        Number(!!b.tracking) - Number(!!a.tracking),
    )
  const o = get(rows, picked) || rows[0]
  return (
    <div className="tr-grid">
      <aside className="panel tr-queue">
        <div className="tr-tools">
          <label>
            <Search size={16} />
            <input
              type="search"
              value={search}
              onChange={(e) => find(e.target.value)}
              placeholder="搜索订单号、客户、地点或货品"
            />
          </label>
          <div className="row between">
            <b>已调度订单 · {rows.length}</b>
            <select aria-label="运输状态筛选" value={mode} onChange={(e) => set(e.target.value)}>
              {filters.map(([k, n, f]) => (
                <option key={k} value={k}>
                  {n} {orders.filter(f).length}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="tr-list">
          {rows.map((x) => (
            <button
              key={x.id}
              className={'tr-order' + (x.id === o?.id ? ' selected' : '')}
              onClick={() => pick(x.id)}
              aria-pressed={x.id === o?.id}
            >
              <span className="row between">
                <b>{x.id}</b>
                <Badge tone={x.risk ? 'orange' : x.phase === 'delivered' ? 'green' : 'blue'}>
                  {x.risk ? '有风险' : label(x)}
                </Badge>
              </span>
              <span>
                {x.a} → {x.b}
              </span>
              <small>
                {x.name} · {x.goods}
              </small>
            </button>
          ))}
          {!rows.length && <Empty>{orders.length ? '没有匹配的订单' : '暂无已调度订单'}</Empty>}
        </div>
      </aside>
      {o ? (
        <Detail {...props} o={o} key={o.id} />
      ) : (
        <div className="panel pad">
          <Empty>
            {orders.length
              ? '更改关键词或筛选状态后再查找。'
              : '批准调度方案后，可在此查看执行进度和登记在途异常。'}
          </Empty>
          <button className="btn" onClick={() => go('orders')}>
            订单与调度
            <ArrowRight />
          </button>
        </div>
      )}
    </div>
  )
}
