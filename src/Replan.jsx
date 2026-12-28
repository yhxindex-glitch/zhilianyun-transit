import React, { useEffect, useState } from 'react'
import { ArrowRight, Check, LoaderCircle, Plus, RefreshCw, Route } from 'lucide-react'
import { Badge, Field, get, Modal, money, parts, sim } from './ui'
import './replan.css'
import { NO_CAPACITY } from './engine'

const objectives = { cost: '费用最低', fast: '尽快送达', stable: '减少改线' }
const signed = (n) => (n > 0 ? '+' : '') + money(n)
export function ReplanButton({ o, open, canEdit, compact = false }) {
  if (!canEdit || o.cancel || o.phase === 'delivered') return null
  return (
    <button
      type="button"
      className={compact ? 'link rp-link' : 'btn soft'}
      onClick={() => open('replan', { order: o.id })}
    >
      {!compact && <RefreshCw size={15} />}重新规划
    </button>
  )
}

function Arrangement({ s, o, plan, label, highlight }) {
  const lines = parts(s, o.id, plan)
  return (
    <div className={'rp-card' + (highlight ? ' rp-next' : '')}>
      <div className="row between">
        <b>{label}</b>
        <strong>{lines.length ? money(plan.costs[o.id]) : '—'}</strong>
      </div>
      {!lines.length && (
        <span className="muted">{plan && highlight ? '没有可执行的运输安排' : '尚未安排运输'}</span>
      )}
      {lines.map((p, i) => (
        <div className="rp-trip" key={i}>
          <b>
            {p.q} 箱 ·{' '}
            {p.waiting || (plan === s.plan && o.missedConnection)
              ? '待接续'
              : sim(p.times.at(-1)[1]) + ' 计划到达'}
          </b>
          {p.legs.map((id, k) => {
            const r = get(s.resources, id)
            return (
              <div key={k}>
                <div className="row wrap">
                  <span>
                    {id} · {r?.mode}
                  </span>
                  {r?.a} → {r?.b}
                </div>
                <small>
                  {r?.name} · 计划 {sim(p.times[k][0])} 出发
                  {(p.tracking ? k < p.tracking.started : p.times[k][0] < s.hour) ? ' · 已启运' : ''}
                  {p.tracking?.leg === id &&
                    ' · ' +
                      (p.tracking.stage === 'arrived' ? '已到站 ' : '预计到站 ') +
                      sim(o.tracking?.handoffEta ?? p.tracking.eta)}
                </small>
                {plan.billableDays?.[id] > 0 && (
                  <small className="rp-vehicle">
                    {money(plan.rates[id])}/天 × {plan.billableDays[id]} 天 = {money(plan.charges[id])}
                    {Object.keys(plan.sharesCents[id]).length > 1 &&
                      ' · 本单分摊 ' + money(plan.sharesCents[id][o.id] / 100)}
                    {o.kgPerBox != null && ' · ' + Number((p.q * o.kgPerBox).toFixed(3)) + ' kg'}
                    {o.m3PerBox != null && ' · ' + Number((p.q * o.m3PerBox).toFixed(6)) + ' m³'}
                  </small>
                )}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export default function Replan({ s, context, open, close, request, act, go, isAdmin, canEdit, toast }) {
  const id = context.order,
    o = get(s.orders, id),
    pending = s.proposal
  const review = !!context.review
  const matching = pending?.orderIds?.length === 1 && pending.orderIds[0] === id
  const [objective, target] = useState(context.objective || 'cost')
  const [via, specify] = useState(context.via || [])
  const [avoid, exclude] = useState(context.avoid || [])
  const [budget, limit] = useState(''),
    [reason, note] = useState('')
  const [trial, set] = useState(null),
    [error, fail] = useState(''),
    [nonce, reload] = useState(0)
  const [snapshot, resync] = useState({ scenario: s.scenario, rev: s.rev })
  useEffect(() => {
    if (review || !canEdit) return
    let active = true
    set(null)
    fail('')
    request('/api/replan', { ...snapshot, order: id, objective, via, avoid })
      .then((r) => {
        if (active) set(r)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [objective, via, avoid, nonce, review, canEdit, id, snapshot])
  if (!o || (review && (!matching || context.review !== pending.id))) {
    return (
      <Modal title="提案已更新" onClose={close}>
        <div className="hint warn">原订单或待审提案已变化，请关闭后重新查看。</div>
      </Modal>
    )
  }
  const a = s.plan,
    b = review ? pending : trial?.proposal
  const stale = review ? b.stale : trial && (s.rev !== trial.rev || s.hour !== trial.hour)
  const blocked = b?.unassigned.includes(id)
  const assigned = a?.costs?.[id] != null && !a.unassigned.includes(id)
  const comparable = b && assigned && !blocked
  const impact = b?.changed.filter((n) => n !== id) || []
  const over = budget !== '' && (Number(budget) < 0 || (comparable && b.delta > Number(budget)))
  const unchanged = b && !blocked && !b.changed.length
  const toRoutes = () => go('routes', { order: id })
  const movingPart = parts(s, id).find((p) => p.tracking || p.times.some(([start]) => start < s.hour))
  const startedCount =
    movingPart?.tracking?.started || movingPart?.times.filter(([start]) => start < s.hour).length || 0
  const pickup = startedCount ? get(s.resources, movingPart.legs[startedCount - 1])?.b || o.a : o.a
  async function submit() {
    if (!b || blocked || stale || over || !canEdit) return
    if (
      pending &&
      !window.confirm(
        '已有' +
          (pending.stale ? '已过期待审' : '待审') +
          '提案 ' +
          pending.id +
          '，涉及 ' +
          (pending.orderIds?.length || s.orders.length) +
          ' 单。确认替换为 ' +
          id +
          ' 的单笔提案？当前已批准调度将保留。',
      )
    )
      return
    const result = await act('solve', {
      orderIds: [id],
      objective,
      via,
      avoid,
      rev: trial.rev,
      snapshotHour: trial.hour,
      requireComplete: true,
      ...(budget !== '' && comparable ? { maxAdditional: Number(budget) } : {}),
    })
    open('plans', { orderIds: [id], proposalId: result.proposal.id })
  }
  async function decide(action) {
    await act(action, { id: b.id, reason })
    toast(action === 'approve' ? '已批准 ' + id + ' 的运输安排' : '已驳回，保留原调度')
    close()
  }
  return (
    <Modal
      wide
      title={(review ? '本单提案' : '重新规划') + ' · ' + id}
      sub={
        o.a +
        ' → ' +
        o.b +
        '　' +
        o.goods +
        ' ' +
        o.q +
        ' 箱 · D+' +
        o.t +
        ' 内送达' +
        (o.cold ? ' · 全程冷藏' : '')
      }
      onClose={close}
    >
      <div className="stack rp-body">
        {!review && canEdit && (
          <>
            <div className="rp-controls">
              <Field label="优化目标">
                <select value={objective} onChange={(e) => target(e.target.value)}>
                  {Object.entries(objectives).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="避开班次">
                <select value="" onChange={(e) => e.target.value && exclude([...avoid, e.target.value])}>
                  <option value="">选择需避开的班次</option>
                  {s.resources
                    .filter((r) => !avoid.includes(r.id) && !via.includes(r.id))
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.id} · {r.a} → {r.b}
                      </option>
                    ))}
                </select>
              </Field>
              {assigned && (
                <Field label="追加运费上限（元）">
                  <input
                    value={budget}
                    type="number"
                    min="0"
                    placeholder="不限"
                    onChange={(e) => limit(e.target.value)}
                  />
                </Field>
              )}
            </div>
            {!!(avoid.length + via.length) && (
              <div className="row wrap">
                {[...via, ...avoid].map((r) => (
                  <button
                    key={r}
                    className="btn small"
                    onClick={() => {
                      specify(via.filter((x) => x !== r))
                      exclude(avoid.filter((x) => x !== r))
                    }}
                  >
                    {via.includes(r) ? '指定' : '避开'} {r} ×
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {!review && !canEdit && (
          <div className="hint">当前账号可查看已批准的路线。重新规划需要调度权限。</div>
        )}
        {!review && canEdit && !trial && !error && (
          <div className="row">
            <LoaderCircle className="spin" size={17} />
            正在核对可用班次和剩余舱位…
          </div>
        )}
        {error && (
          <div role="alert" className="hint warn">
            {error}
          </div>
        )}
        {stale && (
          <div role="alert" className="hint warn">
            运力、订单或运输进度已更新，请重新计算。
          </div>
        )}
        {b && (
          <>
            <div className="row wrap between">
              <div className="row wrap">
                <Badge tone={blocked ? 'orange' : 'blue'}>
                  {blocked
                    ? '运力未落实'
                    : unchanged
                      ? '原方案仍适用'
                      : objectives[b.objective] || '指定路线'}
                </Badge>
                {comparable && <strong>本单运费变化 {signed(b.costs[id] - a.costs[id])}</strong>}
              </div>
              <small>{review ? '提案 ' + b.id : '本次仅试算，不占用舱位'}</small>
            </div>
            <div className="pair">
              <Arrangement {...{ s, o }} plan={a} label="已批准安排" />
              <Arrangement {...{ s, o }} plan={b} label={review ? '待审批安排' : '本次试算'} highlight />
            </div>
            {blocked ? (
              <div className="hint warn" role="alert">
                <b>
                  {trial?.issues.includes(NO_CAPACITY)
                    ? NO_CAPACITY
                    : '本单没有可完整履约的方案，原调度保留。'}
                </b>
                {trial?.issues
                  .filter((msg) => msg !== NO_CAPACITY)
                  .map((msg) => (
                    <div key={msg}>{msg}</div>
                  ))}
                {!trial?.issues.includes(NO_CAPACITY) && (
                  <div>请核对提货和交付节点，或补录可用的直达、接续班次。</div>
                )}
              </div>
            ) : (
              <div className="hint">
                其余订单的路线和舱位保留。{o.phase === 'transit' && '本单已启运的区段保持不变。'}
                {impact.length > 0 && (
                  <div>
                    共用班次费用分摊调整　
                    {impact.map((n) => n + ' ' + signed((b.costs[n] || 0) - (a?.costs[n] || 0))).join('、')}
                  </div>
                )}
                {comparable && (
                  <div>
                    本次调度总运费变化 {signed(b.delta)}
                    {b.maxAdditional != null && ' · 追加上限 ' + money(b.maxAdditional)}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {!review && pending && (
          <small>
            当前另有{pending.stale ? '已过期的' : ''}待审提案 {pending.id}，涉及{' '}
            {pending.orderIds?.length || s.orders.length} 单。查看试算不会替换提案。
          </small>
        )}
        {over && (
          <span role="alert" className="danger">
            追加运费超出预算或上限无效，请核对预算。
          </span>
        )}
        {review && !isAdmin && <small>批准与驳回需要企业管理员权限。</small>}
        <div className="actions">
          <button className="btn" style={{ marginRight: 'auto' }} onClick={toRoutes}>
            <Route />
            查看路线
          </button>
          {blocked && canEdit && !review && (
            <button
              className="btn"
              onClick={() =>
                open('edit', {
                  type: 'resource',
                  forOrder: id,
                  fields: { a: pickup, b: o.b, cold: o.cold, pending: true },
                })
              }
            >
              <Plus />
              补录运输服务
            </button>
          )}
          {review && isAdmin && (
            <>
              <input
                className="flex1"
                aria-label="审批说明"
                placeholder="审批说明（可选）"
                value={reason}
                onChange={(e) => note(e.target.value)}
              />
              <button className="btn" onClick={() => decide('reject')}>
                驳回
              </button>
            </>
          )}
          {review && canEdit && (
            <button className="btn" onClick={() => open('replan', { order: id })}>
              重新规划
            </button>
          )}
          {review && isAdmin && (
            <button className="btn primary" disabled={stale || blocked} onClick={() => decide('approve')}>
              <Check />
              批准并更新运力
            </button>
          )}
          {!review &&
            canEdit &&
            (stale || error ? (
              <button
                className="btn"
                onClick={() => {
                  resync({ scenario: s.scenario, rev: s.rev })
                  reload(nonce + 1)
                }}
              >
                重新计算
              </button>
            ) : (
              <button className="btn primary" onClick={submit} disabled={!b || blocked || over || unchanged}>
                提交本单提案
                <ArrowRight />
              </button>
            ))}
        </div>
      </div>
    </Modal>
  )
}
