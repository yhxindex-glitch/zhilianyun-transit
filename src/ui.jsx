import React, { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, X, Truck, Ship, Plane, TrainFront, Boxes, Warehouse, Clock } from 'lucide-react'
export const num = (n) => Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
export const money = (n) => '¥' + num(n)
export function sim(h = 0) {
  let t = Math.round(h * 60)
  return (
    (t < 0 ? 'D' : 'D+') +
    Math.floor(t / 1440) +
    ' ' +
    String(((Math.floor(t / 60) % 24) + 24) % 24).padStart(2, '0') +
    ':' +
    String(((t % 60) + 60) % 60).padStart(2, '0')
  )
}
export const modes = ['公路', '铁路', '航空', '海运']
export const Mode = ({ m, size = 16 }) => {
  const Icon =
    { 公路: Truck, 铁路: TrainFront, 海运: Ship, 航空: Plane, 仓储: Warehouse, 等待: Clock, 装卸: Boxes }[
      m
    ] || Boxes
  return <Icon size={size} />
}
export const get = (rows, id) => rows?.find((x) => x.id === id)
export const parts = (s, id, p = s.plan) => (p?.parts || []).filter((x) => x.order === id)
export const pathNames = (s, p) => p.legs.map((id) => get(s.resources, id)?.name || id).join(' → ')
export const hasRisk = (o) => o.status === 'risk' || !!o.affected?.length
export const statusName = {
  risk: '有风险',
  transit: '运输中',
  planned: '已调度',
  pending: '待调度',
  delivered: '已送达',
  cancelled: '已取消',
  active: '处置中',
  scheduled: '待发生',
  resolved: '已恢复',
  locked: '已锁定',
  blocked: '受阻',
}
export function Badge({ v, children, tone }) {
  return <span className={'badge ' + (tone || v || '')}>{children || statusName[v] || v}</span>
}
export function Empty({ children }) {
  return (
    <div className="empty">
      <Boxes size={28} strokeWidth={1.5} />
      {children || '暂无记录'}
    </div>
  )
}
export function Modal({ title, sub, onClose, children, wide = false }) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="veil" />
        <Dialog.Content className={'modal' + (wide ? ' wide' : '')} aria-describedby={undefined}>
          <div className="modalhead">
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              {sub && <p>{sub}</p>}
            </div>
            <Dialog.Close className="iconbtn" aria-label="关闭">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="modalbody">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Tabs({ items, value, onChange }) {
  return (
    <div className="tabs">
      {items.map(([v, label, count]) => (
        <button className={value === v ? 'active' : ''} key={v} onClick={() => onChange(v)}>
          {label}
          {count != null && <small>{count}</small>}
        </button>
      ))}
    </div>
  )
}
export function Section({ title, sub, actions, children, className = '' }) {
  return (
    <section className={'panel ' + className}>
      <div className="section-head">
        <div>
          <h3>{title}</h3>
          {sub && <small>{sub}</small>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}
export function Field({ label, children, full }) {
  return (
    <label className={'field ' + (full ? 'full' : '')}>
      <span>{label}</span>
      {children}
    </label>
  )
}
export function Table({ heads, rows, empty }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
      {!rows?.length && <Empty>{empty}</Empty>}
    </div>
  )
}
export function Link({ children, onClick }) {
  return (
    <button className="link" onClick={onClick}>
      {children}
      <ArrowRight size={14} />
    </button>
  )
}
export function Picker({ rows, value, set, label, none, required = true }) {
  return (
    <select required={required} value={value ?? ''} onChange={(e) => set(e.target.value)}>
      {none && <option value="">{none}</option>}
      {rows.map((r) => (
        <option key={r.id} value={r.id}>
          {label ? label(r) : r.name || r.id}
        </option>
      ))}
    </select>
  )
}
export function ListPager({ rows, page, setPage, take = 12 }) {
  const max = Math.max(1, Math.ceil(rows.length / take))
  return (
    <div className="pager">
      <small>共 {rows.length} 条</small>
      <button className="btn small" disabled={page === 1} onClick={() => setPage(page - 1)}>
        上一页
      </button>
      {page} / {max}
      <button className="btn small" disabled={page >= max} onClick={() => setPage(page + 1)}>
        下一页
      </button>
    </div>
  )
}
export function routeLabel(o) {
  return [o.id, o.name, o.a + ' → ' + o.b].join('　')
}
export function od(o) {
  return (
    <span className="od">
      {o.a}
      <ArrowRight size={14} />
      {o.b}
    </span>
  )
}
export const eventNames = {
  weather: '气象灾害',
  traffic: '交通异常',
  customs: '口岸通关',
  capacity: '运力异常',
  cold: '冷链异常',
  market: '市场波动',
  demand: '客户需求',
  document: '单证异常',
  supplier: '供应商异常',
  competition: '订单竞争',
}
export const eventColor = {
  weather: '#2465cc',
  traffic: '#d57621',
  customs: '#7f55ce',
  capacity: '#d54f48',
  cold: '#129aad',
  market: '#d47c15',
  demand: '#265ce8',
  document: '#7f55ce',
  supplier: '#cd6451',
  competition: '#475ac3',
}
export function eventTarget(s, e) {
  return get(s.resources, e.target)?.name || get(s.orders, e.target)?.name || e.target
}
export function evtTitle(s, e) {
  return e.kind || e.name || eventNames[e.type]
}
