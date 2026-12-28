import React, { useState } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { Modal, modes } from './ui'
import './business-profile.css'

export const orderPriorities = { cost: '费用优先', fast: '时效优先', stable: '减少改线' }
const names = { client: '客户画像', carrier: '承运商画像', company: '本公司画像' }
const purpose = {
  client: '推荐备选路线时，先考虑本单明确的要求，再参考客户平时的偏好。',
  carrier: '安排运输时，AI 会结合合作意向，提醒调度员向承运商核实关键事项。',
  company: 'AI 会结合未完成订单和公司的运营重点比较方案。此设置适用于公司全体调度员。',
}
const choices = {
  priority: orderPriorities,
  mode: Object.fromEntries(modes.map((m) => [m, m])),
  flexibility: { fixed: '严守原交期', ask: '调整交期需协商', flexible: '交期有弹性，仍需确认' },
  communication: { price: '费用明细', time: '到货与节点', risk: '预警与预案', booking: '订舱与运力确认' },
  cooperation: { preferred: '优先合作', normal: '常规合作', cautious: '谨慎合作' },
}
const labels = {
  priority: '规划偏好',
  mode: '偏好运输方式',
  flexibility: '交期要求',
  communication: '沟通重点',
  cooperation: '合作意向',
}
const fields = (kind) =>
  kind === 'carrier' ? ['cooperation', 'communication'] : ['priority', 'mode', 'flexibility', 'communication']

export function ProfileLink({ kind, row, data, onOpen }) {
  if (!data) return <small>暂无画像</small>
  const keys = fields(kind)
  const summary = keys.map((key) => choices[key][data.effective[key]]).filter(Boolean)
  return (
    <button
      type="button"
      className="bp-open"
      aria-label={row.name + ' · ' + names[kind]}
      title={summary.join(' · ') || '查看画像'}
      onClick={() => onOpen(kind, row.id)}
    >
      <span>{summary.slice(0, 2).join(' · ') || '偏好未明确'}</span>
      <small>
        {keys.some((key) => data.manual[key]) ? '已人工调整' : '查看画像'}
        <ChevronRight size={13} />
      </small>
    </button>
  )
}

export function BusinessProfile({ kind, id, name, data, rev, editable, stale, reload, close, act, toast }) {
  const [manual, setManual] = useState(data.manual)
  const [saving, setSaving] = useState(false)
  const keys = fields(kind)
  const changed = [...keys, 'note'].some((key) => (manual[key] || '') !== (data.manual[key] || ''))
  const canWrite = editable && !stale && !saving
  function update(key, value) {
    setManual((previous) => ({ ...previous, [key]: value }))
  }
  async function save(e) {
    e.preventDefault()
    if (!canWrite || !changed) return
    setSaving(true)
    try {
      await act('profile', { rev, kind, id, manual })
      toast('已保存' + names[kind])
      close()
    } catch (error) {
      if (!error.notified) toast(error.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title={names[kind] + (name ? ' · ' + name : '')} sub={purpose[kind]} onClose={close}>
      <form className="stack bp-form" onSubmit={save}>
        <section className="bp-facts">
          <h4>{kind === 'company' ? '当前经营需求' : kind === 'carrier' ? '班次记录' : '订单记录'}</h4>
          {data.facts.map((fact, i) => (
            <p key={i}>{fact}</p>
          ))}
        </section>
        <div className="fields">
          {keys.map((key) => {
            const automatic = choices[key][data.auto[key]]
            const canInfer = key === 'priority' || key === 'communication'
            const label = kind === 'company' && key === 'priority' ? '当前运营重点' : labels[key]
            return (
              <label className="field" key={key}>
                <span className="row between">
                  {label}
                  {manual[key] && <small className="bp-manual">人工设置</small>}
                </span>
                <select
                  aria-label={label}
                  disabled={!canWrite}
                  value={manual[key] || ''}
                  onChange={(e) => update(key, e.target.value)}
                >
                  <option value="">{canInfer ? '自动 · ' + (automatic || '尚未明确') : '未指定'}</option>
                  {Object.entries(choices[key]).map(([key, text]) => (
                    <option key={key} value={key}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
          <label className="field full">
            <span className="row between">
              内部备注
              <small>{(manual.note || '').length} / 240</small>
            </span>
            <textarea
              aria-label="内部备注"
              rows={2}
              maxLength={240}
              value={manual.note || ''}
              readOnly={!canWrite}
              placeholder={canWrite ? '记录内部沟通要点，仅供同事查阅' : '暂无备注'}
              onChange={(e) => update('note', e.target.value)}
            />
            <small>AI 只参考上方选项，内部备注不会发送给模型。</small>
          </label>
        </div>
        {stale ? (
          <div className="hint warn row wrap between" role="alert">
            {changed ? '数据已更新，重新载入会丢弃未保存的更改。' : '数据已更新，请重新载入。'}
            <button type="button" className="link" onClick={reload}>
              重新载入
            </button>
          </div>
        ) : !editable ? (
          <small>{kind === 'company' ? '仅企业管理员可修改本公司画像。' : '当前账号仅可查看画像。'}</small>
        ) : (
          <small>人工设置优先。恢复自动会清除偏好设置并保留内部备注，保存后生效。</small>
        )}
        <div className="actions">
          {editable && (
            <button
              type="button"
              className="link bp-reset"
              disabled={!canWrite || !keys.some((key) => manual[key])}
              onClick={() => setManual(manual.note ? { note: manual.note } : {})}
            >
              <RotateCcw />
              恢复自动
            </button>
          )}
          <button type="button" className="btn" onClick={close} disabled={saving}>
            {editable ? '取消' : '关闭'}
          </button>
          {editable && (
            <button className="btn primary" disabled={!canWrite || !changed}>
              {saving ? '保存中…' : '保存画像'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
