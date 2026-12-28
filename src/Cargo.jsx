import React, { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Field, get, money, num } from './ui'
import { pricingMode, billedDays, legCost, physical, capacityLimit } from './engine'
import './Cargo.css'

const presets = ['防潮', '防震', '易碎', '禁止倒置', '禁止堆叠', '避光', '专车', '温控记录']
const unique = (values) => [...new Set(values.filter(Boolean))]
const tags = (values) =>
  unique((Array.isArray(values) ? values : String(values || '').split('|')).map((s) => s.trim()))
const equipment = (type) => type === 'resource' || type === 'carrier'
const capacity = [
  ['maxKg', '最大载重（kg）', 0.001],
  ['maxM3', '最大容积（m³）', 0.000001],
  ['capabilities', '支持条件'],
]
const shipment = [
  ['kgPerBox', '每箱重量（kg）', 0.001],
  ['m3PerBox', '每箱体积（m³）', 0.000001],
  ['conditions', '特殊发运条件'],
]
const dimensions = (type) => (equipment(type) ? capacity : shipment)
const coldLabel = (type) => (equipment(type) ? '提供冷藏' : '全程冷藏')
export const extractedSpecs = (type) => [
  ...dimensions(type),
  ['cold', coldLabel(type)],
  ...(type === 'resource'
    ? [
        ['billing', '计费方式'],
        ['p', '计费单价'],
        ['vehicleCount', '车辆数'],
      ]
    : []),
]
const valueOf = (v) => (v === '' || v == null ? null : Number(v))
const linkKey = { product: 'clientId', order: 'productId', resource: 'carrierId' }
export function cargoPayload(type, form) {
  const key = linkKey[type]
  const result = { cold: !!form.cold }
  if (type === 'carrier') result.dailyRate = valueOf(form.dailyRate)
  if (type === 'resource') {
    result.billing = pricingMode(form)
    result.unit = result.billing === 'box'
    result.p = valueOf(form.p)
  }
  if (key) result[key] = form[key] || null
  for (const [name, , step] of dimensions(type)) result[name] = step ? valueOf(form[name]) : tags(form[name])
  return result
}

// Profiles supply initial values. Opening an existing document never refreshes
// its measurements. An explicit selection or refresh starts a new snapshot.
export function updateSpecs(s, type, current, patch, refresh = false) {
  const next = { ...current, ...patch }
  if (type === 'resource') {
    const carrier = get(s.carriers, next.carrierId)
    const changeMode = 'mode' in patch && patch.mode !== current.mode
    const loadCarrier = carrier && ('carrierId' in patch || refresh)
    // Unqualified prices extracted from legacy messages are whole-trip prices.
    if (!patch.billing) {
      if ('unit' in patch || ('source' in patch && patch.p != null))
        next.billing = patch.unit ? 'box' : 'batch'
      else if (changeMode && (next.mode === '公路' || pricingMode(current) === 'vehicle_day'))
        next.billing = next.mode === '公路' ? 'vehicle_day' : 'batch'
    }
    const daily = next.billing === 'vehicle_day'
    next.unit = next.billing === 'box'
    if (!daily) next.vehicleCount = 1
    if (!('p' in patch) && (next.billing !== pricingMode(current) || (loadCarrier && daily)))
      next.p = daily ? (carrier?.dailyRate ?? '') : ''
    if (loadCarrier) {
      const snapshot = cargoPayload('resource', {
        ...carrier,
        carrierId: next.carrierId,
        billing: next.billing,
        p: next.p,
      })
      return { ...next, name: carrier.name, ...snapshot, ...patch }
    }
    if ('name' in patch && next.name !== current.name) next.carrierId = null
  }
  if (type !== 'order') return next
  let product = get(s.products, next.productId)
  const choose = !!product && ('productId' in patch || refresh)
  if (
    product &&
    !choose &&
    (('goods' in patch && next.goods !== current.goods) ||
      ('name' in patch && next.name !== current.name && product.clientId))
  ) {
    product = null
    next.productId = null
  }
  const owner = get(s.clients, product?.clientId)
  const customer = owner || s.clients.find((c) => c.name === next.name)
  if (!choose && !(customer && (next.name !== current.name || refresh))) return next
  return {
    ...next,
    name: customer?.name || next.name,
    goods: product?.name || next.goods,
    kgPerBox: product?.kgPerBox ?? customer?.kgPerBox ?? null,
    m3PerBox: product?.m3PerBox ?? customer?.m3PerBox ?? null,
    conditions: unique([...(customer?.conditions || []), ...(product?.conditions || [])]),
    cold: !!(customer?.cold || product?.cold),
    ...patch,
  }
}

export function CargoLink({ s, type, form, set, refresh }) {
  const key = linkKey[type]
  if (!key) return null
  const customer = s.clients.find((c) => c.name === form.name)
  const products = (s.products || []).filter(
    (p) => !customer || !p.clientId || p.clientId === customer.id || p.id === form.productId,
  )
  const options = { order: products, resource: s.carriers || [], product: s.clients }[type]
  const label = { order: '货品档案', resource: '承运商档案', product: '所属客户' }[type]
  const canRefresh = type !== 'product' && (form[key] || (type === 'order' && customer))
  return (
    <div className="cargo-link">
      <Field label={label}>
        <select value={form[key] || ''} onChange={(e) => set(key, e.target.value || null)}>
          <option value="">{type === 'product' ? '通用货品，适用于所有客户' : '手动填写，不关联档案'}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {type === 'order' && ' · ' + (get(s.clients, p.clientId)?.name || '通用')} · {p.id}
              {type === 'resource' && p.dailyRate != null && ' · ' + money(p.dailyRate) + '/车·天'}
            </option>
          ))}
        </select>
      </Field>
      {canRefresh && (
        <button type="button" className="link" onClick={refresh}>
          重新载入档案
        </button>
      )}
    </div>
  )
}

const validHours = (days) => Math.abs(days * 24 - Math.round(days * 24)) <= 0.0001
export function durationLabel(days) {
  const hours = Math.round(days * 24)
  return hours % 24 ? num(hours) + ' 小时' : num(hours / 24) + ' 天'
}

export function TripDuration({ form, set }) {
  const [hours, setHours] = useState(false)
  const days = form.t ?? ''
  const valid =
    days === '' || (validHours(days) && (form.billing !== 'vehicle_day' || Math.round(days * 24) > 0))
  const value = hours && days !== '' ? (valid ? Math.round(days * 24) : Number((days * 24).toFixed(6))) : days
  return (
    <div className="field">
      <span>运输用时</span>
      <div className="trip-duration">
        <input
          required
          type="number"
          aria-label={hours ? '运输小时数' : '运输天数'}
          min={form.billing === 'vehicle_day' ? (hours ? 1 : 0.041666) : 0}
          max={hours ? 2400000 : 100000}
          step={hours ? 1 : 'any'}
          value={value}
          ref={(el) => el?.setCustomValidity(valid ? '' : '请填写可换算为整小时的天数，或改用小时。')}
          onChange={(e) => {
            const raw = e.target.value
            set('t', !hours || raw === '' ? raw : Number((Number(raw) / 24).toFixed(6)))
          }}
        />
        <select
          aria-label="用时单位"
          value={hours ? 'hours' : 'days'}
          onChange={(e) => {
            if (!valid) set('t', '')
            setHours(e.target.value === 'hours')
          }}
        >
          <option value="days">天</option>
          <option value="hours">小时</option>
        </select>
      </div>
      {!valid && (
        <small role="alert">
          {form.billing === 'vehicle_day' ? '占车时间至少 1 小时，按整小时填写' : '用时须精确到整小时'}
        </small>
      )}
    </div>
  )
}

export function VehiclePricing({ form, set, newService, available, locked }) {
  const mode = pricingMode(form)
  const daily = mode === 'vehicle_day'
  const count = newService ? Number(form.vehicleCount) : 1
  const rate = Number(form.p)
  const trip = { ...form, p: rate, t: Number(form.t) }
  const ready =
    rate > 0 &&
    Number.isInteger(rate) &&
    rate <= 10000000 &&
    Math.round(trip.t * 24) > 0 &&
    validHours(trip.t)
  return (
    <section aria-label="运输计费" className="vehicle-pricing">
      <div className="fields">
        <Field label="计费方式">
          <select value={mode} onChange={(e) => set('billing', e.target.value)} disabled={locked}>
            {form.mode === '公路' && <option value="vehicle_day">整车按天</option>}
            <option value="batch">按批</option>
            <option value="box">按箱</option>
          </select>
        </Field>
        <Field label={daily ? '每车每天（元）' : mode === 'box' ? '每箱运费（元）' : '整批运费（元）'}>
          <input
            type="number"
            min={daily ? 1 : 0}
            max={10000000}
            required
            step={1}
            value={form.p ?? ''}
            onChange={(e) => set('p', e.target.value)}
          />
        </Field>
      </div>
      {locked && <small>本班次已有调度安排，计费方式已锁定。</small>}
      {daily && (
        <>
          <div className="vehicle-charge">
            {newService && (
              <Field label="车辆数">
                <input
                  type="number"
                  min={1}
                  max={available}
                  required
                  step={1}
                  value={form.vehicleCount ?? ''}
                  onChange={(e) => set('vehicleCount', e.target.value)}
                />
              </Field>
            )}
            <div aria-live="polite">
              <div className="row wrap between">
                <span>每车全程</span>
                <strong>{ready ? money(legCost(trip, 1)) : '—'}</strong>
              </div>
              <small>
                {ready
                  ? durationLabel(trip.t) + ' 计 ' + billedDays(trip) + ' 天 × ' + money(rate) + '/天'
                  : '请填写用时和日单价'}
              </small>
              {ready && count > 1 && Number.isInteger(count) && count <= available && (
                <small>
                  {num(count)} 辆全部发车合计 {money(legCost(trip, 1) * count)}
                </small>
              )}
            </div>
          </div>
          <small>
            每辆车独立排班。发车即收整车费用，每 24 小时计 1 天，不足 1 天按 1 天计。发车前等待不计费。
          </small>
          {newService && count > available && (
            <small role="alert" className="danger">
              当前工作区还可新增 {available} 个班次。
            </small>
          )}
          {count > 1 && <small>载重及容积按单车填写。订单允许拆单时可分车运输。</small>}
          {form.share && (
            <small>
              拼车需指定发车日。同车订单须允许合单、温区一致，且均满足承运条件。整车费用只计一次。
            </small>
          )}
        </>
      )}
    </section>
  )
}

function Conditions({ label, value, change }) {
  const [draft, type] = useState('')
  const current = tags(value)
  function add() {
    if (draft.trim()) change(unique([...current, ...tags(draft)]))
    type('')
  }
  return (
    <div className="cargo-conditions">
      <div className="row wrap">
        <b>{label}</b>
        <small>逐项匹配，冷藏单独核对</small>
      </div>
      <div className="row wrap">
        {unique([...presets, ...current]).map((tag) => (
          <button
            key={tag}
            type="button"
            aria-pressed={current.includes(tag)}
            onClick={() =>
              change(current.includes(tag) ? current.filter((v) => v !== tag) : [...current, tag])
            }
          >
            {tag}
            {!presets.includes(tag) && <X size={12} />}
          </button>
        ))}
      </div>
      <div className="row">
        <input
          placeholder="自定义条件，多项用 | 分隔"
          aria-label={'自定义' + label}
          value={draft}
          onChange={(e) => type(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add()
            }
          }}
        />
        <button type="button" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={add}>
          <Plus />
          添加
        </button>
      </div>
    </div>
  )
}

export function CargoFields({ type, form, set, requireCapacity = false }) {
  const fields = dimensions(type)
  const [name, label] = fields[2]
  const master = !['resource', 'order'].includes(type)
  return (
    <div className="cargo-fields">
      <div className="row between wrap">
        <h3>
          {master ? '默认' : ''}
          {equipment(type) ? '承运能力' : '货品规格'}
        </h3>
        <label>
          <input type="checkbox" checked={!!form.cold} onChange={(e) => set('cold', e.target.checked)} />
          {coldLabel(type)}
        </label>
      </div>
      <div className="fields">
        {fields.slice(0, 2).map(([k, title, step]) => (
          <Field
            label={
              type === 'carrier' || (type === 'resource' && form.billing === 'vehicle_day')
                ? '每车' + title
                : title
            }
            key={k}
          >
            <input
              type="number"
              min={step}
              max={100000000}
              step={step}
              value={form[k] ?? ''}
              required={requireCapacity}
              placeholder={requireCapacity ? '必填' : '未知留空'}
              onChange={(e) => set(k, e.target.value)}
            />
          </Field>
        ))}
      </div>
      {type === 'order' && form.q > 0 && cargoSize(form) && <b>整单合计　{cargoSize(form)}</b>}
      <Conditions label={label} value={form[name]} change={(v) => set(name, v)} />
      <small>
        {master
          ? '修改档案不影响已保存的订单和班次。'
          : '当前填写值仅用于本' + (type === 'order' ? '单。' : '班次。')}
        {requireCapacity
          ? '按实际载重、容积和支持条件核算，已配货物自动占用运力。'
          : '重量和体积分别核对。仅一方填写时须补齐另一方，双方均留空时跳过该项。'}
      </small>
    </div>
  )
}

const fmt = (n, digits) => n.toLocaleString('zh-CN', { maximumFractionDigits: digits })
export function cargoSize(row, count = row.q || 1) {
  return [
    valueOf(row.kgPerBox) != null && fmt(row.kgPerBox * count, 3) + ' kg',
    valueOf(row.m3PerBox) != null && fmt(row.m3PerBox * count, 6) + ' m³',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function CargoDisplay({ row, type = 'order', detail = false }) {
  const service = equipment(type)
  const master = type !== 'order' && type !== 'resource'
  const conditions = row[service ? 'capabilities' : 'conditions'] || []
  const size = service ? cargoSize({ kgPerBox: row.maxKg, m3PerBox: row.maxM3 }) : cargoSize(row)
  const labels = [master && row.cold && coldLabel(type), ...conditions].filter(Boolean)
  if (!size && !labels.length && !master && !detail) return null
  return (
    <div className="cargo-display">
      {size ? (
        <span>
          {master ? (service ? '限额 ' : '每箱 ') : type === 'order' ? '合计 ' : '限额 '}
          {size}
          {detail && type === 'order' && <small>（每箱 {cargoSize(row, 1)}）</small>}
        </span>
      ) : (
        (master || detail) && <span>{service ? '未录载重和容积' : '未录重量和体积'}</span>
      )}
      {labels.length > 0 && <span>{labels.join(' · ')}</span>}
    </div>
  )
}

const usage = (row) =>
  [
    [capacityLimit(row, 'maxKg'), row.loadKg, 'kg', 3],
    [capacityLimit(row, 'maxM3'), row.loadM3, 'm³', 6],
  ]
    .filter(([limit]) => limit != null)
    .map(([limit, load, unit, digits]) => {
      const used = load == null && !row.load ? 0 : load
      const remaining = used == null ? null : Number((limit - used).toFixed(digits))
      return {
        limit,
        used,
        unit,
        digits,
        remaining,
        amount: fmt(limit, digits) + ' ' + unit,
        occupied: used == null ? '未知' : fmt(used, digits),
      }
    })

export function capacityText(row, withLoad = false) {
  if (!physical(row)) return '载重和容积待补录'
  return usage(row)
    .map(({ occupied, amount }) => (withLoad ? occupied + ' / ' : '') + amount)
    .join(' · ')
}

export function Capacity({ row, detail = false, bars = false }) {
  if (!physical(row)) return <small>请补录载重和容积</small>
  return (
    <div className="cargo-display">
      {usage(row).map(({ limit, used, unit, digits, remaining, amount, occupied }) => {
        return (
          <span key={unit} className={remaining < 0 ? 'danger' : ''}>
            {detail && '已配 '}
            {occupied} / {amount}
            {detail &&
              remaining != null &&
              ' · ' + (remaining < 0 ? '超出 ' : '余 ') + fmt(Math.abs(remaining), digits) + ' ' + unit}
            {bars && used != null && limit > 0 && (
              <progress
                aria-label={unit === 'kg' ? '载重占用' : '容积占用'}
                value={Math.min(used, limit)}
                max={limit}
              />
            )}
          </span>
        )
      })}
      {!!row.cargoIssues?.length && <span className="danger">{row.cargoIssues.join(' · ')}</span>}
    </div>
  )
}

export function matchesCargo(row, filter) {
  if (!filter) return true
  if (filter === 'cold') return row.cold
  if (filter === 'issues') return !!row.cargoIssues?.length
  const complete = (row.kgPerBox ?? row.maxKg) != null && (row.m3PerBox ?? row.maxM3) != null
  if (filter === 'complete') return complete
  if (filter === 'missing') return !complete
  return (row.conditions || row.capabilities || []).includes(filter.slice(4))
}

export function CargoFilter({ rows, value, set, resource = false }) {
  const options = unique(rows.flatMap((r) => r.conditions || r.capabilities || []))
  return (
    <select
      className="cargo-filter"
      aria-label="按规格与条件筛选"
      value={value}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">全部规格与条件</option>
      <option value="complete">重量与体积齐全</option>
      <option value="missing">规格待补齐</option>
      {resource && <option value="issues">装载异常</option>}
      <option value="cold">冷藏</option>
      {options.map((tag) => (
        <option value={'tag:' + tag} key={tag}>
          {tag}
        </option>
      ))}
    </select>
  )
}
