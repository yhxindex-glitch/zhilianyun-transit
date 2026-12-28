import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  ChevronRight,
  GripVertical,
  LockKeyhole,
  ChevronLeft,
  Check,
  Plus,
  Map as MapIcon,
  GitCommitHorizontal,
  Undo2,
  ArrowRightLeft,
} from 'lucide-react'
import { get, money, Mode, sim } from './ui'
import Atlas, { railInk } from './Atlas'
import Freight from './Freight'
import { physical } from './engine'

const inks = { 公路: '#2565d7', 铁路: railInk, 航空: '#00836f', 海运: '#bc6715' }
const ink = (r) => ({ '--track': inks[r?.mode] || '#63748a' })
export function duration(h) {
  const n = Math.max(0, Math.round(h))
  return [n >= 24 ? Math.floor(n / 24) + ' 天' : '', n % 24 || !n ? (n % 24) + ' 小时' : '']
    .filter(Boolean)
    .join(' ')
}
export const packed = (plan) => plan.parts.map(({ q, legs }) => ({ q, legs }))
export const code = (plan) => JSON.stringify(packed(plan))
export const feeDiff = (n) =>
  Math.abs(n) < 0.005 ? '费用不变' : (n > 0 ? '多付 ' : '节省 ') + money(Math.abs(n))
export const timeDiff = (n) =>
  n === 0 ? '到达时间不变' : (n > 0 ? '晚到 ' : '早到 ') + duration(Math.abs(n))
export const firstLine = (s, plan, prefix = 0, batch = 0) => {
  const legs = plan.parts[batch]?.legs || []
  const points = legs.map((id) => get(s.resources, id)?.a)
  points.push(get(s.resources, legs.at(-1))?.b)
  const stops = new Map(points.map((name, i) => [name, i]))
  let best = -1,
    pick = prefix
  legs.forEach((id, i) => {
    if (i < prefix) return
    const r = get(s.resources, id)
    if (!r) return
    const ways = s.resources.filter((x) => {
      if (x.id === id || x.pending || x.closed || (!physical(x) && x.used)) return false
      const from = stops.get(x.a),
        to = stops.get(x.b)
      return from >= prefix && from <= i && to > i
    }).length
    const score = Math.min(ways, 5) * 3 - Math.abs((legs.length - 1) / 2 - i) * 0.2
    if (score > best) {
      best = score
      pick = i
    }
  })
  return { batch, leg: Math.min(legs.length - 1, pick) }
}

function Track({ vehicles }) {
  return (
    <span className="line-wire" style={ink(vehicles[0])}>
      {vehicles.map((r, i) => (
        <span className="line-mode" key={r.id + i} style={ink(r)}>
          <Mode m={r.mode} size={17} />
          {r.mode}
        </span>
      ))}
      <ChevronRight className="line-point" size={17} strokeWidth={3.2} />
    </span>
  )
}

function Stop({ index, services, times, prefix, operable, focus, span, preview, gesture, selected }) {
  const end = index === services.length
  const name = end ? services.at(-1).b : services[index].a
  const at = index ? times[index - 1][1] : times[0][0]
  const dep = times[index]?.[0]
  const editable = operable && index >= prefix && services.length - prefix > 1
  const boundary = index === prefix || end
  const first = boundary ? prefix : index - 1
  const last = boundary ? services.length - 1 : index
  const label = editable
    ? (boundary ? '选择' : '调整' + name + '中转，选择') + services[first].a + '到' + services[last].b
    : undefined
  const interior = index > span.leg && index <= span.endLeg
  const bypassed = interior && preview && !preview.some((r) => r.b === name)
  const handle = editable && index > selected.leg && index <= selected.endLeg
  const Tag = editable ? 'button' : 'span'
  return (
    <Tag
      className={'line-stop' + (!index || end ? ' line-terminal' : '')}
      data-route-node={index}
      data-edge={index === span.leg || index === span.endLeg + 1 ? '' : undefined}
      data-skipped={bypassed ? '' : undefined}
      aria-label={label}
      title={label}
      {...(handle ? gesture('route', null) : {})}
      {...(editable ? { type: 'button', onClick: () => focus(first, last) } : {})}
    >
      <b>{name}</b>
      <i aria-hidden="true" />
      <small>{sim(at)}</small>
      {dep > at && <em>等候 {duration(dep - at)}</em>}
    </Tag>
  )
}

function RouteDiagram({
  trip,
  services,
  leg,
  endLeg,
  prefix,
  focus,
  gesture,
  drag,
  operable,
  preview,
  plan,
}) {
  const ref = useRef()
  useEffect(() => {
    const frame = ref.current
    const reveal = () => {
      const targets = frame.querySelectorAll('.line-hit[aria-pressed=true]')
      if (!targets.length) return
      const { left } = targets[0].getBoundingClientRect()
      const { right } = targets[targets.length - 1].getBoundingClientRect()
      const bounds = frame.getBoundingClientRect()
      const margin = (frame.querySelector('.line-stop')?.offsetWidth || 0) / 2
      if (left - margin < bounds.left || right + margin > bounds.right) {
        frame.scrollLeft += left - bounds.left + Math.min((right - left - bounds.width) / 2, -margin)
      }
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [leg, endLeg, trip])
  const rs = services
  const selected = { leg, endLeg }
  const span = preview?.choice || selected
  const joined = span.endLeg > span.leg
  const station = (index) => (
    <Stop
      {...{ index, services, times: trip.times, prefix, operable, focus, span, gesture, selected }}
      preview={preview?.services}
    />
  )
  return (
    <div className="line-scroll" ref={ref}>
      <div
        className={
          'line-canvas' +
          (rs.some((r) => r.a.length > 4 || r.b.length > 4) ? ' line-long' : '') +
          (rs.length <= 3 && rs.every((x) => x.a.length <= 4 && x.b.length <= 4) ? ' line-short' : '')
        }
        style={{ '--legs': rs.length }}
      >
        {rs.map((r, i) => {
          const [a, b] = trip.times[i],
            active = i >= leg && i <= endLeg,
            highlighted = i >= span.leg && i <= span.endLeg,
            locked = !operable || i < prefix
          const target = highlighted && drag?.source === 'option'
          return (
            <div key={i} className="line-block" style={ink(r)}>
              {station(i)}
              {joined && i === span.leg && (
                <span
                  aria-hidden="true"
                  className={
                    'line-span' + (target ? ' dropzone' : '') + (target && drag.valid ? ' over' : '')
                  }
                  style={{ '--span': span.endLeg - span.leg + 1 }}
                />
              )}
              <button
                type="button"
                aria-label={r.a + '到' + r.b + '，' + r.mode + '，' + r.name + '，' + r.id}
                data-current={active ? 'yes' : undefined}
                data-route-leg={i}
                aria-pressed={active}
                aria-describedby={active && !locked ? 'swap-help' : undefined}
                className={
                  'line-hit ' +
                  (highlighted ? 'highlighted ' : '') +
                  (joined && highlighted ? 'joined ' : '') +
                  (locked ? 'frozen ' : '') +
                  (target ? 'dropzone ' : '') +
                  (target && drag.valid ? 'over' : '')
                }
                title={locked ? '该段已固定' : r.name + ' · ' + r.id + '，点击查看可替换运力'}
                {...(active && !locked ? gesture('route', null) : {})}
                onClick={(e) => {
                  if (!e.defaultPrevented) focus(i)
                }}
              >
                <span
                  className="line-caption"
                  title={duration(b - a) + (plan.fees?.[r.id] != null ? ' · ' + money(plan.fees[r.id]) : '')}
                >
                  <b>
                    {locked && <LockKeyhole size={13} />} {r.mode}
                  </b>
                  <span>
                    {duration(b - a)}
                    {plan.fees?.[r.id] != null && <> · {money(plan.fees[r.id])}</>}
                  </span>
                </span>
                {/* Keep the focus and pointer target stable. Only a changed service arrives again. */}
                <Freight key={r.id} mode={r.mode} />
                <span className="line-rail" key={'rail-' + r.id}>
                  <ChevronRight size={16} strokeWidth={2.75} />
                </span>
                {(!target || joined) && (
                  <span className="line-company" title={r.name}>
                    {r.name}
                  </span>
                )}
                {target && !joined && (
                  <span className="line-release">{drag.valid ? '松开替换' : '拖到这里'}</span>
                )}
              </button>
              {i === rs.length - 1 && station(i + 1)}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function RangePicker({ services, leg, endLeg, prefix, focus, frozen }) {
  const multi = endLeg > leg
  const last = services.length - 1
  return (
    <div className="line-section-title">
      <h3>区段运力</h3>
      <span className="line-from">
        {frozen || last === prefix ? (
          <>
            {services[leg].a}
            <ArrowRight size={16} />
            {services[endLeg].b}
          </>
        ) : (
          <>
            <select
              aria-label="替换起点"
              value={leg}
              onChange={(e) => {
                const start = Number(e.target.value)
                focus(start, Math.max(start, endLeg))
              }}
            >
              {services.map(
                (r, i) =>
                  i >= prefix && (
                    <option key={i} value={i}>
                      {r.a}
                    </option>
                  ),
              )}
            </select>
            <ArrowRight size={16} />
            <select aria-label="替换终点" value={endLeg} onChange={(e) => focus(leg, Number(e.target.value))}>
              {services.map(
                (r, i) =>
                  i >= leg && (
                    <option key={i} value={i}>
                      {r.b}
                    </option>
                  ),
              )}
            </select>
            <button
              className="link"
              type="button"
              onClick={() => focus(prefix, last)}
              aria-pressed={leg === prefix && endLeg === last}
            >
              {prefix ? '余下全程' : '全程'}
            </button>
          </>
        )}
      </span>
      {last > 0 && (
        <div className="line-cycle">
          <button type="button" aria-label="上一段" disabled={leg === 0} onClick={() => focus(leg - 1)}>
            <ChevronLeft size={15} />
          </button>
          <span>
            {leg + 1}
            {multi && '–' + (endLeg + 1)} / {services.length}
          </span>
          <button
            type="button"
            aria-label="下一段"
            disabled={endLeg === last}
            onClick={() => focus(endLeg + 1)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
    </div>
  )
}

const itinerary = (rs) => rs.map((r) => r.a + ' → ' + r.b + ' · ' + r.name + ' ' + r.id).join(' / ')

function ServiceLabel({ services, before }) {
  const direct = before?.length > 1 && services.length === 1
  const first = services[0]
  const via = services.slice(0, -1).map((r) => r.b)
  const skipped = before
    ?.slice(0, -1)
    .map((r) => r.b)
    .filter((name) => !via.includes(name))
  return (
    <span className="line-service" title={itinerary(services)}>
      {before ? <GripVertical size={17} /> : <Check size={16} />}
      <span>
        <b>
          {direct ? first.a + ' → ' + first.b + ' 直达' : via.length ? '经 ' + via.join(' → ') : first.name}
        </b>
        <small>
          {direct || via.length
            ? services.map((x) => x.name + ' ' + x.id).join(' / ')
            : first.id + (first.cold ? ' · 冷藏' : '')}
        </small>
        {!!skipped?.length && <small className="line-skipped">不经{skipped.join('、')}</small>}
      </span>
    </span>
  )
}

export default function RouteBoard({
  s,
  o,
  plan,
  pos,
  focus,
  batches,
  segment,
  replace,
  undo,
  canUndo,
  prefix,
  operable,
  extra,
  addService,
}) {
  const [geo, map] = useState(false),
    [drag, showDrag] = useState(null),
    [peek, previewChoice] = useState(null)
  const ref = useRef(null),
    ignore = useRef(false),
    card = useRef(null)
  const { batch, leg, endLeg = leg } = pos,
    trip = plan.parts[batch],
    vehicles = (ids) => ids.map((id) => get(s.resources, id)),
    services = vehicles(trip.legs),
    current = services.slice(leg, endLeg + 1)
  const alternatives = segment?.options || []
  const frozen = leg < prefix || !operable
  const from = trip.times[leg][0],
    to = trip.times[endLeg][1]
  function stop() {
    ref.current = null
    showDrag(null)
    previewChoice(null)
  }
  useEffect(() => {
    const dismiss = (e) => {
      if (e.type === 'blur' || e.key === 'Escape') {
        if (ref.current) ignore.current = true
        stop()
      }
    }
    window.addEventListener('keydown', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener('keydown', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [])
  useEffect(() => {
    stop()
  }, [batch, leg, endLeg, plan, geo])
  // Pointer capture supports a mouse, a pen, and dragging from the grip on a phone.
  // Both the coloured main line and an alternative are handles, with click/keyboard parity.
  function gesture(source, index) {
    if (!alternatives.length || frozen) return {}
    function locate(e) {
      const state = ref.current
      if (!state || e.pointerId !== state.pointer) return null
      const { clientX: x, clientY: y } = e
      if (!state.moved && Math.hypot(x - state.x, y - state.y) < 6) return null
      if (!state.moved && source === 'option') {
        card.current.querySelector('.line-scroll')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      state.moved = true
      const hit = document.elementFromPoint(x, y)
      const target = hit?.closest('[data-option]')
      const id = source === 'route' ? (target ? Number(target.dataset.option) : -1) : index
      const option = alternatives[id]
      const legHit = Number(hit?.closest('[data-route-leg]')?.dataset.routeLeg)
      const nodeHit = Number(hit?.closest('[data-route-node]')?.dataset.routeNode)
      const valid =
        !!option &&
        !!card.current?.contains(hit) &&
        (source === 'route' ||
          (legHit >= option.leg && legHit <= option.endLeg) ||
          (nodeHit >= option.leg && nodeHit <= option.endLeg + 1))
      return { x, y, source, index: id, valid }
    }
    return {
      onPointerDown(e) {
        if (e.button !== 0 || !e.isPrimary) return
        ignore.current = false
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        ref.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
      },
      onPointerMove(e) {
        const point = locate(e)
        if (point) {
          e.preventDefault()
          showDrag(point)
        }
      },
      onPointerUp(e) {
        const point = locate(e)
        stop()
        if (point) {
          ignore.current = true
          if (point.valid && alternatives[point.index]) replace(alternatives[point.index])
        }
      },
      onClickCapture(e) {
        if (ignore.current && e.detail) {
          ignore.current = false
          e.preventDefault()
          e.stopPropagation()
        }
      },
      onLostPointerCapture: stop,
      onPointerCancel: stop,
    }
  }
  const hovering = drag?.valid ? alternatives[drag.index] : null
  const choice = drag ? alternatives[drag.index] : peek
  const preview =
    choice && alternatives.includes(choice) ? { choice, services: vehicles(choice.replacement) } : null
  const floating = drag?.source === 'option' ? preview?.services : current
  return (
    <section className={'line-board' + (drag ? ' line-dragging' : '')} ref={card} aria-label="运输线路">
      <div className="line-itinerary">
        <div className="line-top">
          <div className="row wrap">
            <h2>{geo ? '运输地图' : '运输路线'}</h2>
            <span className="line-detail">
              {trip.legs.length} 段 {extra}
            </span>
            {canUndo && (
              <button className="link line-undo" onClick={undo}>
                <Undo2 size={15} />
                撤销调整
              </button>
            )}
          </div>
          <div className="route-switch" data-map={geo}>
            <button onClick={() => map(false)} aria-pressed={!geo}>
              <GitCommitHorizontal size={16} />
              线路图
            </button>
            <button onClick={() => map(true)} aria-pressed={geo}>
              <MapIcon size={15} />
              地图
            </button>
          </div>
        </div>
        {operable && (
          <div className="line-mobile-total" aria-live="polite">
            <b key={plan.cost}>{money(plan.cost)}</b>
            <span>{duration(plan.arrival - Math.min(...plan.parts.map((x) => x.times[0][0])))}</span>
            <span>{sim(plan.arrival)} 到达</span>
          </div>
        )}
        {plan.parts.length > 1 && (
          <div className="line-batches" aria-label="分批安排">
            {plan.parts.map((p, i) => (
              <button key={i} aria-pressed={batch === i} onClick={() => batches(i)}>
                第 {i + 1} 批 · {p.q} 箱
              </button>
            ))}
          </div>
        )}
        {geo ? (
          <div className="line-map">
            <Atlas state={s} parts={plan.parts.map((p) => ({ ...p, order: o.id }))} focus={o.id} />
          </div>
        ) : (
          <RouteDiagram
            {...{ plan, trip, services, leg, endLeg, prefix, focus, gesture, drag, operable, preview }}
          />
        )}
      </div>
      {geo ? (
        <div className="line-map-back">
          <span>地图显示当前方案的全部批次</span>
          <button className="link" onClick={() => map(false)}>
            返回线路图调整运力 <ArrowRight size={14} />
          </button>
        </div>
      ) : (
        <div className="line-palette">
          <div className="line-heading">
            <RangePicker {...{ services, leg, endLeg, prefix, focus, frozen }} />
            {addService && !frozen && (
              <button onClick={() => addService({ a: current[0].a, b: current.at(-1).b })} className="link">
                <Plus size={15} />
                录入运力
              </button>
            )}
          </div>
          {!frozen && (
            <p id="swap-help" className="line-hint">
              {services.length - prefix > 1 && '点中转站选前后两段，也可自选起终点。'}
              把备选运力拖到上方高亮区，或点击替换。
            </p>
          )}
          <div className="line-list">
            <div className="line-row line-columns" aria-hidden>
              <span>承运商 / 班次</span>
              <span>运输方式</span>
              <span>发运 / 到达</span>
              <span>全程运费</span>
              <span>全程时效</span>
              <span />
            </div>
            <div
              className="line-row line-current"
              key={'current-' + leg + '-' + endLeg + '-' + current.map((r) => r.id).join(':')}
            >
              <ServiceLabel services={current} />
              <span className="line-pick">
                <Track vehicles={current} />
              </span>
              <span className="line-schedule">
                {sim(from)}
                <small>{sim(to)}</small>
              </span>
              <span className="line-fare">{plan.cost != null ? money(plan.cost) : '—'}</span>
              <span className="line-arrival">
                {plan.arrival != null
                  ? duration(plan.arrival - Math.min(...plan.parts.map((p) => p.times[0][0])))
                  : '—'}
              </span>
              <span className="line-state">{frozen ? '已固定' : '当前'}</span>
            </div>
            {!frozen &&
              alternatives.map((choice, i) => {
                const rs = vehicles(choice.replacement)
                const before = services.slice(choice.leg, choice.endLeg + 1)
                const direct = before.length > 1 && rs.length === 1
                const slots = choice.parts[batch].times
                const delta = choice.cost - plan.cost
                const arrival = choice.arrival - plan.arrival
                return (
                  <button
                    key={choice.id}
                    type="button"
                    data-option={i}
                    aria-label={
                      '换用' +
                      (direct ? rs[0].a + '到' + rs[0].b + '直达，' : '') +
                      rs.map((x) => x.name + ' ' + x.id + ' ' + x.mode).join('、')
                    }
                    title={itinerary(rs)}
                    aria-description={
                      '全程运费' + money(choice.cost) + '，' + feeDiff(delta) + '，' + timeDiff(arrival)
                    }
                    onFocus={() => previewChoice(choice)}
                    onBlur={() => previewChoice(null)}
                    onPointerEnter={() => previewChoice(choice)}
                    onPointerLeave={() => previewChoice(null)}
                    {...gesture('option', i)}
                    onClick={() => replace(choice)}
                    className={
                      'line-row line-option ' + (drag?.source === 'route' && drag.index === i ? 'over' : '')
                    }
                  >
                    <ServiceLabel services={rs} before={before} />
                    <span className="line-pick">
                      <Track vehicles={rs} />
                    </span>
                    <span className="line-schedule">
                      {sim(slots[choice.leg][0])}
                      <small>{sim(slots[choice.leg + rs.length - 1][1])}</small>
                    </span>
                    <span className="line-fare">
                      {money(choice.cost)}
                      <small className={delta < 0 ? 'good' : ''}>{feeDiff(delta)}</small>
                    </span>
                    <span className="line-arrival">
                      {duration(choice.arrival - Math.min(...choice.parts.map((p) => p.times[0][0])))}
                      <small className={arrival < 0 ? 'good' : ''}>{timeDiff(arrival)}</small>
                    </span>
                    <span className="line-swap">
                      <ArrowRightLeft size={14} />
                      替换
                    </span>
                  </button>
                )
              })}
          </div>
          {(frozen || !alternatives.length) && (
            <p className="line-feedback" role="status">
              {frozen
                ? '此段已固定。'
                : !segment
                  ? '正在核对班次和运力…'
                  : segment.error || segment.issues?.[0] || '此段暂无其他可用班次。'}
            </p>
          )}
        </div>
      )}
      {drag &&
        floating?.length > 0 &&
        createPortal(
          <div
            aria-hidden="true"
            className={'line-ghost ' + (drag.valid ? 'over' : '')}
            style={{
              left: Math.max(100, Math.min(window.innerWidth - 100, drag.x)),
              top: Math.max(121, drag.y),
            }}
          >
            {drag.source === 'option' && choice?.endLeg > choice?.leg && (
              <div className="line-ghost-span">
                {drag.valid ? '松开替换' : '拖至'} {services[choice.leg].a} → {services[choice.endLeg].b}
              </div>
            )}
            <Track vehicles={floating} />
            <small>
              {hovering
                ? money(hovering.cost) + ' · ' + timeDiff(hovering.arrival - plan.arrival)
                : floating.map((r) => r.name).join(' → ')}
            </small>
          </div>,
          document.body,
        )}
    </section>
  )
}
