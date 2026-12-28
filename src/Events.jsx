import React, { useState } from 'react'
import {
  Play,
  Pause,
  ChevronRight,
  ChartGantt,
  RotateCcw,
  CloudLightning,
  TrafficCone,
  Landmark,
  TriangleAlert,
  Snowflake,
  TrendingUp,
  Package,
  FileWarning,
  Truck,
  Boxes,
  Plus,
  BrainCircuit,
  Network,
  FastForward,
  Activity,
  History,
  Database,
  Check,
  Undo2,
} from 'lucide-react'
import {
  money,
  num,
  sim,
  parts,
  get,
  Section,
  Badge,
  Table,
  Link,
  Empty,
  hasRisk,
  od,
  eventTarget,
  evtTitle,
  eventColor,
  Modal,
  Field,
  Picker,
  Tabs,
  pathNames,
  routeLabel,
} from './ui'
import Atlas from './Atlas'
import { capacityText } from './Cargo'
import './events.css'
import Replan from './Replan'
const icons = {
  weather: CloudLightning,
  traffic: TrafficCone,
  customs: Landmark,
  capacity: Boxes,
  cold: Snowflake,
  market: TrendingUp,
  demand: Package,
  document: FileWarning,
  supplier: Truck,
  competition: Activity,
}
const objectives = { cost: '费用最低', fast: '尽快送达', stable: '减少改线' }
function EIcon({ id }) {
  const Icon = icons[id] || TriangleAlert
  return (
    <span className="evticon" style={{ color: eventColor[id] }}>
      <Icon size={19} />
    </span>
  )
}
export function EventRow({ s, e, onClick, selected = false }) {
  return (
    <button className={'evtrow' + (selected ? ' evtSelected' : '')} onClick={onClick}>
      <EIcon id={e.type} />
      <span className="flex1">
        <b>
          {eventTarget(s, e)} · {evtTitle(s, e)}
        </b>
        <small>
          {e.status === 'scheduled' ? '预定 ' : ''}
          {sim(e.at)}　·　{e.affected.length} 单关联
        </small>
      </span>
      <ChevronRight size={15} />
    </button>
  )
}
export const scopeLabel = { order: '业务订单', location: '物流节点', resource: '班次与运输服务', mode: '运输方式' }
export function targets(s, scope, kind) {
  let pool = s.resources
  if (scope === 'order')
    return s.orders
      .filter((o) => !o.cancel && o.phase !== 'delivered')
      .map((o) => ({ id: o.id, name: routeLabel(o) }))
  if (scope === 'resource') {
    const preferred = { 道路封闭: '公路', 铁路中断: '铁路', 机场停航: '航空', 港口拥堵: '海运' }[kind]
    return [...pool]
      .sort(
        (a, b) =>
          Number(b.mode === preferred) - Number(a.mode === preferred) || (b.load || 0) - (a.load || 0),
      )
      .map((r) => ({
        id: r.id,
        name: r.id + ' · ' + r.name + '　' + r.a + ' → ' + r.b + '　' + r.mode + '　' + capacityText(r, true),
      }))
  }
  const names = [...new Set(pool.flatMap((r) => (scope === 'mode' ? [r.mode] : [r.a, r.b])))]
  return names.map((id) => ({ id, name: id }))
}
function Category({ s, onSelect, chosen }) {
  return (
    <div className="evTypes">
      {s.catalog.map((x) => (
        <button
          type="button"
          className={x.id === chosen ? 'on' : ''}
          key={x.id}
          onClick={() => onSelect(x.id)}
        >
          <EIcon id={x.id} />
          {x.name}
        </button>
      ))}
    </div>
  )
}
function capacityRatio(kind) {
  return ['抢舱', '冷库容量不足'].includes(kind)
}
export function eventField(field, kind, resource) {
  if (capacityRatio(kind, resource))
    return { ...field, label: kind === '抢舱' ? '占用比例（%）' : '短缺比例（%）', max: 100 }
  const label = {
    紧急插单: '插单箱数',
    温度超标: '超标温差（℃）',
  }[kind]
  return label ? { ...field, label } : field
}
export function changeValue(kind, n, resource) {
  if (kind === '在途延误') return '晚点 ' + n + ' 小时'
  if (capacityRatio(kind, resource)) return n + '%'
  if (['舱位缩减', '涨价', '运价调整', '燃油波动', '汇率波动'].includes(kind)) return n + '%'
  if (['超温', '温度超标'].includes(kind)) return n + '℃'
  if (['暴雪', '大雾', '暴雨', '高温', '台风', '港口拥堵', '查验', '清关延误', '单证查验'].includes(kind))
    return '延误 ' + n + ' 小时'
  if (['增量', '减量', '紧急插单'].includes(kind)) return n + ' 箱'
  if (kind === '加急') return 'D+' + n
  return ''
}
export function Inject({ s, close, act, open, context, toast, go, lab }) {
  const [type, choose] = useState(context.type || 'weather')
  const spec = get(s.catalog, type),
    [f1, f2] = spec.fields
  const [kind, setKind] = useState(context.kind || f1.default),
    [target, setTarget] = useState(context.target || '')
  const [val, setVal] = useState(context.value ?? f2.default),
    [duration, setDuration] = useState(lab ? spec.duration : 0),
    [wait, setWait] = useState(0),
    [solve, setSolve] = useState(true)
  const rows = targets(s, spec.scope, kind),
    obj = get(rows, target) || rows[0]
  const selected = obj?.id,
    field = eventField(f2, kind, get(s.resources, selected)),
    related = s.resources.filter((r) =>
      spec.scope === 'resource'
        ? type === 'supplier'
          ? r.name === get(s.resources, selected)?.name
          : r.id === selected
        : spec.scope === 'location'
          ? [r.a, r.b].includes(selected)
          : r.mode === selected,
    )
  const ids =
    spec.scope === 'order'
      ? [selected]
      : [
          ...new Set(
            (s.plan?.parts || [])
              .filter((p) =>
                p.legs.some(
                  (l, i) => related.some((r) => r.id === l) && p.times[i][1] > s.hour + Number(wait),
                ),
              )
              .map((x) => x.order),
          ),
        ]
  const dest = [...new Set(s.resources.map((r) => r.b))]
  function switchType(id) {
    const t = get(s.catalog, id)
    choose(id)
    setTarget('')
    setKind(t.fields[0].default)
    setVal(t.fields[1].default)
    setDuration(lab ? t.duration : 0)
  }
  async function submit(e) {
    e.preventDefault()
    const values = Object.fromEntries(new FormData(e.target))
    let p = {
      ...values,
      ...(kind === '紧急插单' && { kgPerBox: Number(values.kgPerBox), m3PerBox: Number(values.m3PerBox) }),
      type,
      target: selected,
      kind,
      value: Number(val),
      duration: Number(duration),
      solve: solve && !Number(wait),
    }
    if (Number(wait)) p.at = s.hour + Number(wait)
    const st = await act('event', p)
    if (p.solve) {
      toast('事件已生效，已生成重排提案')
      open('plans', { event: st.events[0].id })
    } else {
      toast(Number(wait) ? '已加入事件时间线' : '事件已生效')
      go('risks', { event: st.events[0].id })
    }
  }
  return (
    <Modal
      title={lab ? '注入模拟事件' : '登记运输异常'}
      sub={
        lab
          ? '选择发生位置、持续时间和业务影响，观察运输网络如何响应。'
          : '请按已收到的通知填写。登记后立即更新当前订单与运力，恢复时请手动解除。'
      }
      onClose={close}
      wide
    >
      <form onSubmit={submit} className="stack">
        <Category s={s} onSelect={switchType} chosen={type} />
        <div className="fields">
          <Field label="事件类型">
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value)
                setTarget('')
              }}
            >
              {f1.options.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </Field>
          <Field label={scopeLabel[spec.scope]}>
            <Picker rows={rows} value={selected} set={setTarget} />
          </Field>
          {!!changeValue(kind, 1) && (
            <Field label={field.label}>
              <input
                type="number"
                min={field.min}
                max={field.max}
                value={val}
                onChange={(e) => setVal(e.target.value)}
                required
              />
            </Field>
          )}
          {kind === '紧急插单' && (
            <>
              <Field label="每箱重量（kg）">
                <input name="kgPerBox" type="number" min="0.001" step="0.001" required />
              </Field>
              <Field label="每箱体积（m³）">
                <input name="m3PerBox" type="number" min="0.000001" step="0.000001" required />
              </Field>
            </>
          )}
          {kind === '改址' && (
            <Field label="变更后的目的地">
              <select name="destination">
                {dest.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
          )}
          {lab && (
            <>
              <Field label="距生效（小时，0 为立即）">
                <input
                  type="number"
                  min={0}
                  max={99999}
                  required
                  value={wait}
                  onChange={(e) => setWait(e.target.value)}
                />
              </Field>
              <Field label="持续时间（小时，0 为手动解除）">
                <input
                  type="number"
                  min={0}
                  max={99999}
                  required
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
              </Field>
            </>
          )}
          <Field label={lab ? '补充说明' : '通知来源与异常详情'} full={!lab}>
            <input
              required={!lab}
              pattern={lab ? undefined : '.*\\S.*'}
              name="note"
              maxLength="500"
              placeholder="例如，承运商已书面通知"
            />
          </Field>
        </div>
        <div className="hint">
          <b>
            {sim(s.hour + Number(wait))} 生效　·　预计直接关联 {ids.length} 单
            {related.length ? '，涉及 ' + related.length + ' 个班次' : ''}
          </b>
          <br />
          {spec.description}
          {ids.length > 0 && (
            <div>
              {ids.slice(0, 12).join(' / ')}
              {ids.length > 12 ? ' …' : ''}
            </div>
          )}
        </div>
        <div className="row between wrap">
          {Number(wait) === 0 ? (
            <label>
              <input type="checkbox" checked={solve} onChange={(e) => setSolve(e.target.checked)} />
              生效时自动生成全池重排提案
            </label>
          ) : (
            <small>运行仿真或手动推进时钟使事件生效</small>
          )}
          <button className="btn primary" disabled={!selected}>
            <Activity />
            {!lab
              ? solve
                ? '登记并生成提案'
                : '确认登记'
              : Number(wait)
                ? '加入时间线'
                : solve
                  ? '注入并重排'
                  : '确认注入'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function Proposals(props) {
  const { s, context } = props
  const [scope] = useState(() => {
    const selected = context.orderIds?.length ? context.orderIds : s.proposal?.orderIds || []
    const review =
      s.proposal?.orderIds?.length === 1 && s.proposal.orderIds[0] === selected[0] ? s.proposal.id : null
    return { selected, review: context.proposalId || review }
  })
  if (scope.selected.length === 1) {
    return <Replan {...props} context={{ order: scope.selected[0], review: scope.review }} />
  }
  return <BatchProposals {...props} initial={scope.selected} />
}

function BatchProposals({ s, close, act, isAdmin, canEdit, toast, initial }) {
  const a = s.plan
  const [objective, setObj] = useState('cost'),
    [avoid, exclude] = useState(''),
    [only, setOnly] = useState(true),
    [reason, setReason] = useState('')
  const [ids, pickIds] = useState(initial.length === s.orders.length ? [] : initial)
  const intended = ids.length ? ids : s.orders.map((o) => o.id)
  const scope = s.proposal?.orderIds || []
  const matches = intended.length === scope.length && intended.every((id) => scope.includes(id))
  const b = matches ? s.proposal : null
  const ps = b || a
  const opts = s.resources.map((r) => ({ id: r.id, name: r.id + ' · ' + r.a + ' → ' + r.b }))
  const completed = (p) =>
    Object.keys(p?.costs || {})
      .filter((id) => !p.unassigned.includes(id))
      .sort()
  const count = (p) => completed(p).length
  const same = a && b && count(a) > 0 && completed(a).join('|') === completed(b).join('|')
  const [budget, setBudget] = useState('')
  const rows = ps
    ? s.orders.filter((o) =>
        ids.length
          ? ids.includes(o.id) || !!b?.changed.includes(o.id)
          : !only || !b || b.changed.includes(o.id) || b.unassigned.includes(o.id),
      )
    : []
  function show(o, p) {
    const list = parts(s, o.id, p)
    if (!list.length) return <small>未安排</small>
    return (
      <div className="tight">
        {list.map((x, n) => (
          <div key={n} title={pathNames(s, x)}>
            {x.q} 箱 · {x.legs.join(' → ')} {x.waiting ? '待接续' : num(x.day) + ' 天'}
          </div>
        ))}
        <b>{money(p.costs[o.id])}</b>
      </div>
    )
  }
  async function decide(action) {
    await act(action, { id: b.id, reason })
    toast(action === 'approve' ? '已批准，运力分配已更新' : '提案已驳回，保留原调度')
    close()
  }
  async function calc() {
    if (s.proposal && !window.confirm('确认替换待审提案 ' + s.proposal.id + '？原已批准调度会保留。')) return
    await act('solve', {
      objective,
      orderIds: ids,
      avoid: avoid ? [avoid] : [],
      ...(budget === '' ? {} : { maxAdditional: Number(budget) }),
    })
    toast('已完成运力复核，提案等待审批')
  }
  return (
    <Modal
      wide
      title={(ids.length ? '选中 ' + ids.length + ' 单' : '全池调度') + (b ? ' · 对比与审批' : ' · 试算')}
      sub="优先按 A、B、N、C 级保障完整履约，在同等履约量下按所选目标优化。已启运区段保留。"
      onClose={close}
    >
      <div className="stack">
        <div className="row wrap">
          <select aria-label="调度目标" value={objective} onChange={(e) => setObj(e.target.value)}>
            {Object.entries(objectives).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <div style={{ maxWidth: 260 }}>
            <Picker rows={opts} value={avoid} set={exclude} none="无需避开班次" required={false} />
          </div>
          {a && (
            <input
              aria-label="追加预算上限"
              type="number"
              min="0"
              style={{ width: 155 }}
              placeholder="追加预算上限（元）"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          )}
          <button className="btn primary" disabled={!canEdit || budget < 0} onClick={calc}>
            <Network />
            {ids.length ? '重排选中 ' + ids.length + ' 单' : '全池重新计算'}
          </button>
          {ids.length > 0 && (
            <button className="link" onClick={() => pickIds([])}>
              改用全池
            </button>
          )}
        </div>
        {s.proposal && !b && (
          <div className="hint warn">
            已有其他范围的待审提案 {s.proposal.id}。当前仅显示已批准调度，请核对本次选单范围。
          </div>
        )}
        {b && (
          <div className={'hint ' + (b.stale ? 'warn' : '')}>
            {b.stale ? (
              '业务数据或时钟已改变，请重新计算。'
            ) : (
              <>
                <b>
                  {objectives[b.objective] || '人工指定'} ·{' '}
                  {b.objective === 'manual' ? '已复核' : b.optimal ? '当前约束下最优' : '限时可行'}　
                  {b.changed.length} 单变化，{b.unassigned.length} 单未完整安排
                </b>
                <br />
                {same
                  ? '同一组订单，运输费变化 ' + (b.delta > 0 ? '+' : '') + money(b.delta)
                  : '履约范围不同或缺少可比方案，不能用总价差衡量节省。'}
                　{b.maxAdditional != null ? '追加预算上限 ' + money(b.maxAdditional) + ' · ' : ''}提案 {b.id}
              </>
            )}
          </div>
        )}
        <div className="pair">
          {[a, b].map((p, i) => (
            <div key={i} className={'panel pad ' + (i ? 'newPlan' : '')}>
              <small>
                {i ? '待审批提案' : '当前调度'} · 全池合计 · {p ? count(p) + ' 单已安排' : '尚未生成'}
              </small>
              <h2>{p ? money(p.total) : '—'}</h2>
              {p && (
                <small>
                  {p.parts.length} 个运输批次 · {new Set(p.parts.flatMap((x) => x.legs)).size} 个班次
                </small>
              )}
            </div>
          ))}
        </div>
        {ps && (
          <>
            <div className="between row">
              <h3>订单分配明细</h3>
              {b && !ids.length && (
                <label>
                  <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
                  仅变化和未安排
                </label>
              )}
            </div>
            <div className="planRows">
              <Table
                heads={['订单', '原安排', '提案', '结果']}
                empty="当前没有变化或未安排的订单"
                rows={rows.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {o.id}
                      <br />
                      <small>{o.name}</small>
                    </td>
                    <td>{show(o, a)}</td>
                    <td>{show(o, b)}</td>
                    <td>
                      {b?.blocked.includes(o.id) ? (
                        <Badge tone="red">无可行路径</Badge>
                      ) : b?.unassigned.includes(o.id) ? (
                        <Badge tone="orange">运力竞争或待接续</Badge>
                      ) : b && b.costs[o.id] != null ? (
                        <Badge tone="green">提案已安排</Badge>
                      ) : (
                        <Badge v={o.status} />
                      )}
                    </td>
                  </tr>
                ))}
              />
            </div>
          </>
        )}
        {b && (
          <div className="actions">
            <input
              className="flex1"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="审批说明（可选）"
            />
            <button className="btn" disabled={!isAdmin} onClick={() => decide('reject')}>
              驳回
            </button>
            <button
              className="btn primary"
              disabled={!isAdmin || b.stale || (scope.length === 1 && b.unassigned.includes(scope[0]))}
              onClick={() => decide('approve')}
            >
              <Check />
              批准并更新运力
            </button>
          </div>
        )}
        {!isAdmin && <small>批准和驳回需要管理员权限</small>}
      </div>
    </Modal>
  )
}
function Replay({ snapshot: r, close }) {
  return (
    <Modal
      title={'历史快照 · V' + r.rev}
      sub={sim(r.hour) + '　只读回放，当前工作区不受影响'}
      wide
      onClose={close}
    >
      <div className="stack">
        <div className="row wrap">
          <Badge>{r.orders.length} 单</Badge>
          <Badge>已批准 {money(r.plan?.total)}</Badge>
          <Badge tone="orange">{r.events.filter((e) => e.status === 'active').length} 起活跃事件</Badge>
          {r.proposal && <Badge tone="blue">提案 {money(r.proposal.total)}</Badge>}
        </div>
        <div style={{ height: 315 }}>
          <Atlas state={r} compact />
        </div>
        <Table
          heads={['订单', '线路', '状态', '运费']}
          rows={r.orders.map((o) => (
            <tr key={o.id}>
              <td>{o.id}</td>
              <td>{od(o)}</td>
              <td>
                <Badge v={o.status} />
              </td>
              <td>{r.plan?.costs[o.id] != null ? money(r.plan.costs[o.id]) : '—'}</td>
            </tr>
          ))}
        />
      </div>
    </Modal>
  )
}
export function Sim({ s, open, act, canEdit, canMaintain, isAdmin, go, request, toast }) {
  const [hours, setHours] = useState(6),
    [rep, setRep] = useState(),
    [gen, showGen] = useState(false)
  const [tab, setTab] = useState('events'),
    [drill, showDrill] = useState(false)
  async function replay(h) {
    try {
      setRep(await request('/api/replay/' + h.rev))
    } catch (e) {
      toast(e.message)
    }
  }
  const descriptions = {
    world: '多式联运与突发事件',
    b02: '官方 80 箱鲜切花',
    fleet: '全池运力竞争',
    joint: '三单共享运力',
    network: '多路径与临时改线',
    corridor: '苏州经上海、嘉兴至杭州，拖动换线',
    mixed: '跨场景联合调度',
    custom: '自主导入数据',
    generated: '按参数构造新业务',
    acceptance: '独立空白场景 · 逐单验证工作台上传与调度',
  }
  return (
    <div className="stack">
      <div className="panel pad stack">
        <div className="row between wrap">
          <div>
            <small>场景工作区　·　模拟数据</small>
            <h2>{get(s.scenarios, s.scenario)?.name}</h2>
          </div>
          <div className="row wrap">
            <button className="btn" disabled={!isAdmin} onClick={() => open('import')}>
              导入业务数据
            </button>
            <button className="btn" onClick={() => showGen(true)} disabled={!canMaintain}>
              <Database />
              生成仿真数据
            </button>
            <button
              className="btn"
              disabled={!canMaintain || !canEdit}
              onClick={() =>
                confirm('恢复当前场景初始数据？现有订单、事件和配置将被替换。') && act('reset', {})
              }
            >
              <RotateCcw />
              重置场景
            </button>
          </div>
        </div>
        <div className="scenarios">
          {s.scenarios.map((x) => (
            <button
              key={x.id}
              disabled={!canEdit}
              className={s.scenario === x.id ? 'active' : ''}
              onClick={() => act('switch', { scenario: x.id })}
            >
              <b>{x.name}</b>
              <small>{descriptions[x.id]}</small>
            </button>
          ))}
        </div>
        <div className="row wrap">
          {s.generation && (
            <Badge tone="blue">
              种子 {s.generation.seed}　运价 ×{s.generation.priceFactor}　运力 ×{s.generation.capacityFactor}
            </Badge>
          )}
          <Badge>{s.orders.length} 笔订单</Badge>
          <Badge>{s.clients.length} 家客户</Badge>
          <Badge>{s.resources.length} 条服务</Badge>
          <Badge>{Object.keys(s.locations).length} 个地理节点</Badge>
          <Link onClick={() => go('routes')}>路线规划</Link>
        </div>
      </div>
      <div className="panel pad clockpanel">
        <div>
          <small>模拟时间　·　{s.speed ? '运行中' : '已暂停'}</small>
          <h2>{sim(s.hour)}</h2>
        </div>
        <div className="row wrap">
          <button
            className="btn primary"
            disabled={!canEdit}
            onClick={() => act('clock', { speed: s.speed ? 0 : 1 })}
          >
            {s.speed ? <Pause /> : <Play />}
            {s.speed ? '暂停' : '运行'}
          </button>
          <select
            value={s.speed}
            aria-label="仿真速度"
            disabled={!canEdit}
            onChange={(e) => act('clock', { speed: Number(e.target.value) })}
          >
            {[0, 0.25, 1, 3, 6, 12, 24].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' 小时 / 秒' : '暂停'}
              </option>
            ))}
          </select>
        </div>
        <div className="row wrap">
          <input
            style={{ width: 95 }}
            type="number"
            min="1"
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
          小时
          <button
            className="btn"
            disabled={!canEdit || +hours <= 0}
            onClick={() => act('advance', { hours: +hours })}
          >
            <FastForward />
            推进
          </button>
        </div>
      </div>
      {drill && <Drill s={s} act={act} toast={toast} close={() => showDrill(false)} />}
      <Section
        title="事件库"
        sub={
          '10 类 · ' +
          s.catalog.reduce((a, x) => a + x.fields[0].options.length, 0) +
          ' 种事件，可叠加并按时间解除。'
        }
        actions={
          <button
            className="btn small"
            disabled={!canEdit || !s.resources.length}
            onClick={() => showDrill(true)}
          >
            <ChartGantt />
            编排演练
          </button>
        }
      >
        <div className="evGallery">
          {s.catalog.map((x) => (
            <button key={x.id} onClick={() => open('inject', { type: x.id })}>
              <div className="row">
                <EIcon id={x.id} />
                <b>{x.name}</b>
              </div>
              <small>{x.fields[0].options.join('、')}</small>
            </button>
          ))}
        </div>
      </Section>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          ['events', '事件时间线', s.events.length],
          ['history', '历史回放', s.history.length],
          ['past', '历史运输样本', s.past?.length || 0],
        ]}
      />
      <div className="panel">
        {tab === 'history' ? (
          <Table
            heads={['快照版本', '模拟时间', '操作', '记录时间', '']}
            rows={s.history.map((h) => (
              <tr key={h.id}>
                <td>V{h.rev}</td>
                <td>{sim(h.hour)}</td>
                <td>{h.text}</td>
                <td>{new Date(h.at).toLocaleString()}</td>
                <td>
                  <button className="link" onClick={() => replay(h)}>
                    <History />
                    回放
                  </button>
                </td>
              </tr>
            ))}
          />
        ) : tab === 'past' ? (
          <Table
            heads={['编号 / 发运日', '承运商', '起讫点', '货品', '运输用时', '成本']}
            rows={(s.past || []).map((o, i) => (
              <tr key={i}>
                <td>
                  {o.id} · D{o.day}
                </td>
                <td>{o.carrier}</td>
                <td>{od(o)}</td>
                <td>
                  {o.goods} · {o.q} 箱
                </td>
                <td>
                  {o.actual} 天 · {o.delay ? '延误 ' + o.delay + ' 天' : '准点'}
                </td>
                <td>{money(o.cost)}</td>
              </tr>
            ))}
          />
        ) : (
          <Table
            heads={['生效时间', '事件', '影响对象', '持续时间', '状态', '']}
            rows={[...s.events]
              .sort((a, b) => a.at - b.at)
              .map((e) => (
                <tr key={e.id}>
                  <td>{sim(e.at)}</td>
                  <td>
                    {e.kind} {e.group && <small>{e.group}</small>}
                  </td>
                  <td>{eventTarget(s, e)}</td>
                  <td>{e.duration ? e.duration + ' 小时' : '手动结束'}</td>
                  <td>
                    <Badge v={e.status} />
                  </td>
                  <td>
                    <Link onClick={() => go('risks', { event: e.id })}>查看影响</Link>
                  </td>
                </tr>
              ))}
          />
        )}
      </div>
      {rep && <Replay snapshot={rep} close={() => setRep(null)} />}
      {gen && (
        <Modal
          title="生成业务仿真数据"
          sub="相同种子可复现。将替换参数生成场景内的数据，其他场景保留。"
          onClose={() => showGen(false)}
        >
          <form
            className="fields"
            onSubmit={async (e) => {
              e.preventDefault()
              let data = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, +v]))
              if (!confirm('确认生成并切换到新场景？')) return
              await act('generate', data)
              showGen(false)
            }}
          >
            {[
              ['seed', '随机种子', 20261229, 1, 999999999],
              ['count', '订单数', 60, 1, 200],
              ['priceFactor', '基准运价倍率', 1, 0.1, 4],
              ['capacityFactor', '基准运力倍率', 1, 0.1, 4],
            ].map(([k, n, v, min, max]) => (
              <Field label={n} key={k}>
                <input
                  required
                  name={k}
                  min={min}
                  max={max}
                  type="number"
                  step={min === 1 ? 1 : 0.1}
                  defaultValue={v}
                />
              </Field>
            ))}
            <button className="btn primary full">生成并载入</button>
          </form>
        </Modal>
      )}
    </div>
  )
}
export function Risks({ s, go, open, act, context, canEdit, canChat, lab }) {
  const events = lab ? s.events : s.events.filter((e) => e.status !== 'scheduled')
  const [filter, set] = useState(get(events, context.event)?.status || 'active'),
    [id, choose] = useState(context.event || events.find((e) => e.affected.includes(context.order))?.id)
  const rows = events.filter((e) => e.status === filter || filter === 'all'),
    e = get(rows, id) || rows[0]
  const impacted = e ? [...new Set([...e.affected, ...(e.impacted || [])])] : []
  const orders = s.orders.filter((o) => impacted.includes(o.id))
  const inTransit = s.orders.filter((o) => o.phase === 'transit' && !o.cancel && o.risk)
  const actionable = s.orders
    .filter((o) => e?.affected.includes(o.id) && !o.cancel && !o.lock && o.phase !== 'delivered')
    .filter((o) => {
      if (o.phase !== 'transit') return true
      const lines = parts(s, o.id)
      if (lines.length !== 1) return false
      const p = lines[0]
      const sent = p.tracking?.started ?? p.times.filter(([h]) => h < s.hour).length
      return p.waiting || sent < p.legs.length || get(s.resources, p.legs.at(-1))?.b !== o.b
    })
    .map((o) => o.id)
  async function recover() {
    await act('recover', { id: e.id })
    set('all')
  }
  return (
    <div className="stack">
      {!!inTransit.length && (
        <div className="hint warn row between wrap">
          <div>
            <b>{inTransit.length} 笔在途订单需要关注</b>
            <div>
              {inTransit[0].id} · {inTransit[0].issues.join('、') || '受运输事件影响'}
              {inTransit[0].missedConnection
                ? ' · 待安排接续'
                : inTransit[0].eta != null && ' · 预计到达 ' + sim(inTransit[0].eta)}
            </div>
          </div>
          <Link onClick={() => go('tracking', { order: inTransit[0].id })}>查看在途追踪</Link>
        </div>
      )}
      <Tabs
        value={filter}
        onChange={set}
        items={[
          ['active', '处置中'],
          ...(lab ? [['scheduled', '待发生']] : []),
          ['resolved', '已恢复'],
          ['all', '全部记录'],
        ].map(([k, v]) => [k, v, events.filter((e) => e.status === k || k === 'all').length])}
      />
      <div className="risk-grid">
        <div className="panel pad">
          {rows.length ? (
            rows.map((x) => (
              <EventRow key={x.id} s={s} e={x} selected={x.id === e.id} onClick={() => choose(x.id)} />
            ))
          ) : (
            <Empty>该分类暂无事件</Empty>
          )}
        </div>
        {e ? (
          <div className="panel pad stack">
            <div className="row wrap">
              <EIcon id={e.type} />
              <div className="flex1">
                <h2>
                  {eventTarget(s, e)} · {e.kind}
                </h2>
                <small>
                  {e.name}　{e.id} {e.group}
                </small>
              </div>
              <Badge tone={e.severity === '高' ? 'red' : e.severity === '中' ? 'orange' : 'blue'}>
                {e.severity}风险
              </Badge>
              <Badge v={e.status} />
            </div>
            <div className="hint">
              <b>
                {sim(e.at)} 至 {e.resolvedAt != null ? sim(e.resolvedAt) : e.end ? sim(e.end) : '手动解除'}　
                {changeValue(e.kind, e.value) &&
                  ' · ' + changeValue(e.kind, e.value, get(s.resources, e.target))}
                {e.destination}
              </b>
              <br />
              {e.note || get(s.catalog, e.type)?.description}
              <details className="severity-explanation">
                <summary>风险分级依据</summary>
                温度超标、制冷故障、口岸关闭、铁路中断、机场停航、班次取消、道路封闭或影响至少 5
                单列为高风险。其余事件如已影响订单，或涉及设备故障、缺件、单证到期，列为中风险，其他为低风险。
              </details>
            </div>
            <div className="row wrap">
              {e.status === 'active' && canEdit && actionable.length > 0 && (
                <button
                  className="btn primary"
                  onClick={() =>
                    actionable.length === 1
                      ? open('replan', { order: actionable[0], objective: 'fast' })
                      : open('plans', { orderIds: actionable })
                  }
                >
                  <Network />
                  重排受影响订单（{actionable.length}）
                </button>
              )}
              {canChat && (
                <button
                  className="btn"
                  onClick={() =>
                    go('ai', {
                      order: impacted[0],
                      role: 'risk',
                      prompt:
                        '请分析' +
                        e.target +
                        '的' +
                        e.kind +
                        '事件（' +
                        e.id +
                        '），受影响订单有哪些，如何调整班次和成本？',
                    })
                  }
                >
                  <BrainCircuit />
                  分析事件
                </button>
              )}
              {['active', 'scheduled'].includes(e.status) && (
                <button disabled={!canEdit} className="btn" onClick={recover}>
                  <Undo2 />
                  {e.status === 'active' ? '解除事件' : '撤销预定'}
                </button>
              )}
            </div>
            <h3>关联订单 · {orders.length}</h3>
            <Table
              heads={['订单', '线路', '当前状态', '']}
              rows={orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.id}</td>
                  <td>{od(o)}</td>
                  <td>
                    <Badge v={o.status} />
                  </td>
                  <td>
                    {parts(s, o.id).length ? (
                      <Link onClick={() => go('tracking', { order: o.id })}>追踪</Link>
                    ) : (
                      <Link onClick={() => open('info', { order: o.id })}>详情</Link>
                    )}
                  </td>
                </tr>
              ))}
            />
            <h3>关联班次 · {e.resources.length}</h3>
            <div className="wrap">
              {s.resources
                .filter((r) => e.resources.includes(r.id))
                .map((r) => (
                  <button className="pill" key={r.id} onClick={() => go('assets', { search: r.id })}>
                    {r.id} · {r.a} → {r.b}
                  </button>
                ))}
            </div>
          </div>
        ) : (
          <div className="panel pad stack">
            <Empty>有异常记录时，可在此查看受影响的订单与班次</Empty>
            {lab && (
              <button className="btn" onClick={() => go('sim')}>
                进入演练管理
              </button>
            )}
          </div>
        )}
      </div>
      <Section title="风险监测" sub="受事件影响的订单与时效、舱位、冷藏条件异常的订单">
        <Table
          heads={['订单', '节点', '问题', '预计到达', '期限', '']}
          empty="监测中，当前没有异常订单"
          rows={s.orders.filter(hasRisk).map((o) => (
            <tr key={o.id}>
              <td>
                {o.id} · {o.name}
              </td>
              <td>{o.location}</td>
              <td>{o.issues?.join('、') || o.affected.map((x) => get(s.events, x)?.kind).join('、')}</td>
              <td>{o.missedConnection ? '待接续' : o.eta ? sim(o.eta) : '—'}</td>
              <td>D+{o.t}</td>
              <td>
                <Link
                  onClick={() =>
                    parts(s, o.id).length ? go('tracking', { order: o.id }) : open('info', { order: o.id })
                  }
                >
                  处置
                </Link>
              </td>
            </tr>
          ))}
        />
      </Section>
    </div>
  )
}

function Drill({ s, act, toast, close }) {
  function make(i, type = 'weather', kind = '', target = '') {
    const spec = get(s.catalog, type),
      k = kind || spec.fields[0].default
    return {
      type,
      kind: k,
      target: target || targets(s, spec.scope, k)[0]?.id,
      value: spec.fields[1].default,
      delay: 2 + i * 4,
      duration: spec.duration || 12,
    }
  }
  const [items, update] = useState(() => [make(0), make(1, 'capacity'), make(2, 'market', '运价调整')])
  const [name, setName] = useState('联运压力测试')
  function change(i, obj) {
    update(items.map((it, j) => (i === j ? { ...it, ...obj } : it)))
  }
  async function schedule(e) {
    e.preventDefault()
    await act('drill', { events: items.map((x) => ({ ...x, note: name })) })
    toast('已加入事件时间线，启动仿真将依次触发')
    close()
  }
  return (
    <Modal
      title="编排演练"
      sub="设置连续冲击或同时发生的事件。运行时钟会在事件生效、到期时暂停并生成重排提案。"
      onClose={close}
      wide
    >
      <form className="stack" onSubmit={schedule}>
        <Field label="演练名称">
          <input value={name} required onChange={(e) => setName(e.target.value)} />
        </Field>
        {items.map((item, i) => {
          const cat = get(s.catalog, item.type),
            field = eventField(cat.fields[1], item.kind, get(s.resources, item.target))
          return (
            <div key={i} className="panel pad stack">
              <div className="row wrap">
                <EIcon id={item.type} />
                <select
                  aria-label="演练类别"
                  value={item.type}
                  onChange={(e) => change(i, make(i, e.target.value))}
                >
                  {s.catalog.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="具体事件"
                  value={item.kind}
                  onChange={(e) => change(i, { kind: e.target.value })}
                >
                  {cat.fields[0].options
                    .filter((x) => x !== '改址')
                    .map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                </select>
                <div className="flex1" style={{ minWidth: 140 }}>
                  <Picker
                    rows={targets(s, cat.scope, item.kind)}
                    value={item.target}
                    set={(target) => change(i, { target })}
                  />
                </div>
                <button
                  className="link danger"
                  type="button"
                  disabled={items.length === 1}
                  onClick={() => update(items.filter((x, j) => i !== j))}
                >
                  移除
                </button>
              </div>
              <div className="row wrap">
                {[
                  ['delay', '距触发（小时）', 1, 10000],
                  ['duration', '持续（小时）', 1, 10000],
                  ...(changeValue(item.kind, 1) ? [['value', field.label, field.min, field.max]] : []),
                ].map(([k, n, min, max]) => (
                  <Field key={k} label={n}>
                    <input
                      style={{ width: 115 }}
                      required
                      type="number"
                      min={min}
                      max={max}
                      value={item[k]}
                      onChange={(e) =>
                        change(i, { [k]: e.target.value === '' ? '' : Number(e.target.value) })
                      }
                    />
                  </Field>
                ))}
                <small>生效于 {sim(s.hour + Number(item.delay))}</small>
              </div>
            </div>
          )
        })}
        <div className="row between">
          <button
            disabled={items.length === 12}
            className="btn"
            type="button"
            onClick={() => update([...items, make(items.length)])}
          >
            <Plus />
            添加事件
          </button>
          <button className="btn primary">加入时间线 · {items.length} 起</button>
        </div>
      </form>
    </Modal>
  )
}
