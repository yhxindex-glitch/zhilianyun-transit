import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  GitBranch,
  Quote,
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  Clipboard,
  PackageSearch,
  Search,
  X,
  Database,
  Gauge,
  Truck,
  LocateFixed,
  FilePlus2,
  Sparkles,
  CornerDownLeft,
  GitCompareArrows,
  KeyRound,
  ListFilter,
  LoaderCircle,
  PlugZap,
  ReceiptText,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Waypoints,
} from 'lucide-react'
import { Badge, Modal, Tabs, get, sim } from './ui'
import { pricingMode, rateUnit, billedDays, legCost, physical } from './engine'
import { capacityText, cargoSize } from './Cargo'
import DecisionContext, { OrderDirectory, searchOrders } from './DecisionContext'
import { progressPrompt } from './Tracking'
import BatchImport from './BatchImport'
import './ai.css'
import './agent.css'
import ConversationHistory, { ConversationMemory } from './ConversationHistory'
import ConversationTabs, { useConversations } from './ConversationTabs'

const roles = { decision: '调度决策', risk: '风险研判', quote: '客户报价', parse: '业务提取' }
const statuses = {
  pending: '待规划',
  planned: '已规划',
  transit: '运输中',
  delivered: '已送达',
  cancelled: '已取消',
  risk: '需关注',
}
const objectives = { cost: '运费优先', fast: '时效优先', stable: '稳定优先' }
const labels = {
  monitor: '设备与成本',
  inventory: '运力与订单查询',
  risk: '在途与事件',
  routes: '路线核对',
  approval: '审批与单证',
  simulate: '运筹试算',
  quote: '报价核算',
  impact: '跨单推演',
  fleet: '全池试算',
  unknown: '未授权工具',
}
const money = (value) =>
  value == null ? '—' : '¥' + Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const date = (v) =>
  new Date(v).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
const day = (n) => (n == null ? '—' : Number(n.toFixed(2)) + ' 天')
const Busy = () => <LoaderCircle className="ai-spin" size={16} />

function StateTag({ cfg }) {
  if (!cfg) return <span className="ai-state">读取配置中</span>
  return (
    <span className={'ai-state ' + (cfg.verified ? 'ready' : cfg.configured ? 'pending' : '')}>
      <i />
      {cfg.verified
        ? '连接已验证'
        : cfg.configured
          ? '已配置 · 待验证'
          : cfg.enabled === false
            ? '服务已停用'
            : '未配置'}
    </span>
  )
}
function Alert({ text }) {
  return text ? (
    <div className="ai-alert" role="alert">
      <CircleAlert size={16} />
      {text}
    </div>
  ) : null
}

function Logs({ logs, load }) {
  const [filter, setFilter] = useState('')
  const stats = logs?.stats || {}
  const rows = (logs?.items || []).filter(
    (r) => !filter || (filter === 'error' ? !r.ok : r.role.endsWith(filter)),
  )
  return (
    <section className="panel ai-logs">
      <div className="ai-between">
        <strong>模型调用记录</strong>
        <div className="ai-inline">
          <ListFilter size={15} />
          <select aria-label="筛选请求" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部请求</option>
            <option value="error">失败请求</option>
            {Object.entries(roles).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
          <button className="btn small" onClick={load}>
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
      </div>
      <div className="ai-totals">
        <span>
          累计请求 <b>{stats.n || 0}</b>
        </span>
        <span>
          成功 <b>{stats.ok || 0}</b>
        </span>
        <span>
          累计用量 <b>{((stats.input || 0) + (stats.output || 0)).toLocaleString()} Tokens</b>
        </span>
        <span>
          预估费用 <b>{stats.fee == null ? '未计价' : '¥' + stats.fee.toFixed(5)}</b>
        </span>
      </div>
      <div className="ai-table">
        <table>
          <thead>
            <tr>
              {['编号', '时间', '操作者', '任务', '模型', '耗时', '输入 / 输出', '预估费用', '结果'].map(
                (v) => (
                  <th key={v}>{v}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>#{r.id}</td>
                <td>{date(r.at)}</td>
                <td>{r.actor}</td>
                <td>{r.role.startsWith('test/') ? '连接验证' : roles[r.role]}</td>
                <td title={r.model}>{r.model}</td>
                <td>{r.ms} ms</td>
                <td>
                  {r.input ?? '—'} / {r.output ?? '—'}
                </td>
                <td>{r.fee == null ? '—' : '¥' + r.fee.toFixed(6)}</td>
                <td className={r.ok ? 'ai-success' : 'ai-fail'}>{r.ok ? '成功' : r.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div className="ai-empty">暂无匹配记录</div>}
      <p>
        展示最近 80
        次请求。累计费用按每次请求时设置的费率与服务返回的用量估算，未计价项不计入合计。调用记录不保存密钥、提示词或响应正文。
      </p>
    </section>
  )
}

function StorageInfo({ request, rev }) {
  const [info, show] = useState(),
    [error, fail] = useState('')
  useEffect(() => {
    request('/api/storage')
      .then(show)
      .catch((e) => fail(e.message))
  }, [rev])
  if (!info) return <Alert text={error || '正在读取业务库…'} />
  return (
    <section className="panel ai-section db-info">
      <h3>
        <Database />
        业务数据库
      </h3>
      <div className="ai-between">
        <b>{info.engine}</b>
        <span>当前工作区 · 版本 {info.rev}</span>
      </div>
      {Object.entries({
        orders: '订单',
        resources: '运输服务',
        clients: '客户',
        products: '货品档案',
        carriers: '承运商档案',
        documents: '单证',
        quotes: '报价记录',
        revisions: '业务快照',
      }).map(([k, title]) => (
        <div className="ai-between" key={k}>
          <span>{title}</span>
          <b>{info.counts[k].toLocaleString()}</b>
        </div>
      ))}
      <p>
        数据来自当前工作区的业务表。账号与操作审计、模型配置与会话分别保存在服务端独立的 SQLite 数据库中。
      </p>
    </section>
  )
}
export function Maintenance({ request, user, toast, refresh, go, context, s }) {
  const [tab, switchTab] = useState('logs')
  const [form, set] = useState(null),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(''),
    [logs, setLogs] = useState(null)
  const [dirty, setDirty] = useState(false)
  const admin = ['admin', 'maintainer'].includes(user?.role)
  const update = (key, value) => {
    set((f) => ({ ...f, [key]: value, ...(key === 'base' ? { allowNoKey: false } : {}) }))
    setDirty(true)
    fail('')
  }
  const loadLogs = () =>
    request('/api/ai/logs')
      .then(setLogs)
      .catch((e) => fail(e.message))
  useEffect(() => {
    if (!admin) return
    request('/api/ai/config')
      .then(set)
      .catch((e) => fail(e.message))
    loadLogs()
  }, [admin])
  async function persist(test = false) {
    if (busy) return
    if (form.hasKey && form.clear && !window.confirm('保存后将移除当前 API Key，确认继续？')) return
    setBusy(test ? 'test' : 'save')
    fail('')
    try {
      const saved =
        test && !dirty && form.version !== 'env'
          ? await request('/api/ai/test', {})
          : await request(test ? '/api/ai/config/verify' : '/api/ai/config', form)
      set(saved)
      setDirty(false)
      toast(test ? '工具调用、结果回传和业务提取均已验证' : '配置已保存')
    } catch (e) {
      fail(e.message)
      if (test && !dirty)
        await request('/api/ai/config')
          .then(set)
          .catch(() => {})
    } finally {
      setBusy('')
      loadLogs()
      refresh?.()
      window.dispatchEvent(new Event('transit-ai-config'))
    }
  }
  if (!admin) return <div className="panel ai-empty">模型配置和调用日志仅限管理员访问。</div>
  if (!form) return <Alert text={error || '正在读取配置…'} />
  const input = (key, title, opts = {}) => (
    <label key={key}>
      {title}
      <input value={form[key] ?? ''} onChange={(e) => update(key, e.target.value)} {...opts} />
    </label>
  )
  let loopback = false
  try {
    loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(form.base).hostname)
  } catch {}
  const keyed =
    form.enabled && ((!form.clear && (form.hasKey || form.key?.trim())) || (loopback && form.allowNoKey))
  return (
    <div className="ai-root ai-settings">
      <Tabs
        value={tab}
        onChange={switchTab}
        items={[
          ['logs', '调用记录'],
          ['advanced', '模型参数'],
          ['database', '数据存储'],
        ]}
      />
      {tab === 'database' && <StorageInfo request={request} rev={s.rev} />}
      {tab === 'advanced' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            persist(e.nativeEvent.submitter?.value === 'test')
          }}
        >
          <fieldset className="ai-fieldset" disabled={!!busy}>
            <section className="panel ai-section">
              <div className="ai-between">
                <h3>
                  <PlugZap />
                  模型服务
                </h3>
                {dirty ? <small>尚未保存</small> : <StateTag cfg={form} />}
              </div>
              <label className="ai-switch">
                <span>启用 OpenAI 兼容服务</span>
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => update('enabled', e.target.checked)}
                />
              </label>
              {input('base', 'Base URL', {
                type: 'url',
                required: true,
                placeholder: 'https://api.openai.com/v1',
              })}
              {input('model', '默认模型', { required: true, placeholder: '输入服务商提供的模型 ID' })}
              <label>
                <span className="ai-between">
                  <span>API Key</span>
                  {form.hasKey && !form.allowNoKey && (
                    <button
                      type="button"
                      className="ai-link"
                      onClick={() => {
                        update('clear', !form.clear)
                        update('key', '')
                      }}
                    >
                      {form.clear ? '保留原密钥' : '移除密钥'}
                    </button>
                  )}
                </span>
                <span className="ai-key">
                  <KeyRound size={16} />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={form.key || ''}
                    disabled={form.clear || form.allowNoKey}
                    placeholder={
                      form.allowNoKey && !form.hasKey
                        ? '本机免密已开启'
                        : form.clear
                          ? '保存后将移除密钥'
                          : form.hasKey
                            ? '已配置 · 留空保留当前密钥'
                            : '输入 API Key'
                    }
                    onChange={(e) => update('key', e.target.value)}
                  />
                </span>
              </label>
              {loopback && (
                <label className="ai-switch">
                  <span>此本机模型服务无需密钥</span>
                  <input
                    type="checkbox"
                    checked={!!form.allowNoKey}
                    onChange={(e) => {
                      update('allowNoKey', e.target.checked)
                      if (e.target.checked) {
                        update('clear', true)
                        update('key', '')
                      } else {
                        update('clear', false)
                      }
                    }}
                  />
                </label>
              )}
              <div className="ai-info">
                <ShieldCheck size={18} />
                <span>
                  密钥由后端加密保存。启用服务后，用户消息及必要的运单、路线、事件和费用数据会发送至指定服务。仅使用已获授权的数据。
                </span>
              </div>
              <p>
                Base URL 以服务版本路径结尾，由后端追加
                /chat/completions。决策模型需支持工具调用。使用本机服务时可填写回环地址。
              </p>
            </section>
            <section className="panel ai-section">
              <h3>
                <Waypoints />
                任务与模型
              </h3>
              <div className="ai-fields">
                {Object.entries(roles).map(([k, v]) => (
                  <label key={k}>
                    {v}
                    <input
                      value={form.bindings[k] || ''}
                      placeholder={'默认 · ' + form.model}
                      onChange={(e) => update('bindings', { ...form.bindings, [k]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <h3>
                <Settings2 />
                请求参数
              </h3>
              <div className="ai-fields">
                {input('temperature', '采样温度', {
                  type: 'number',
                  min: 0,
                  max: 2,
                  step: 0.1,
                  required: true,
                })}
                {input('tokens', '最大输出 Tokens', { type: 'number', min: 256, max: 8192, required: true })}
                {input('timeout', '单次超时（秒）', { type: 'number', min: 3, max: 120, required: true })}
                {input('rounds', '最多推理轮次', { type: 'number', min: 2, max: 6, required: true })}
                {input('inputRate', '输入单价（元 / 百万 Tokens）', {
                  type: 'number',
                  min: 0,
                  max: 100000,
                  step: 'any',
                  required: true,
                })}
                {input('outputRate', '输出单价（元 / 百万 Tokens）', {
                  type: 'number',
                  min: 0,
                  max: 100000,
                  step: 'any',
                  required: true,
                })}
              </div>
              <p>任务留空时使用默认模型。所有任务共用服务地址与费率，输入输出均填 0 表示不计价。</p>
              <p>
                验证时，每个不同的决策模型会收到两次请求，分别检查工具调用和结果回传。提取模型另收一次结构化请求，服务商可能计费。
              </p>
            </section>
          </fieldset>
          <div className="panel ai-save ai-between">
            <span>
              {dirty
                ? '有未保存的更改'
                : form.verified && form.verifiedAt
                  ? '工具调用和字段提取已通过 · ' + date(form.verifiedAt)
                  : '请确认服务地址、模型和密钥，再验证模型能力。'}
            </span>
            <div className="ai-inline">
              <button className="btn" disabled={!!busy || !keyed} value="test" type="submit">
                {busy === 'test' ? <Busy /> : <PlugZap size={16} />}
                {dirty ? '保存并验证' : '验证模型'}
              </button>
              {!dirty && form.verified ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={!!busy}
                  onClick={() => go('settings')}
                >
                  <ArrowRight size={16} />
                  查看 AI 服务
                </button>
              ) : (
                <button className="btn primary" disabled={!!busy} value="save" type="submit">
                  {busy === 'save' ? <Busy /> : <Check size={16} />}保存配置
                </button>
              )}
            </div>
          </div>
          <Alert text={error || (!dirty && form.failure)} />
        </form>
      )}
      {tab === 'logs' && <Logs logs={logs} load={loadLogs} />}
    </div>
  )
}

function Trace({ trace, item, s, submit, go, lab, open }) {
  const { name, data: d } = trace
  const current = !item.inherited && s.rev === item.rev && s.hour === item.hour
  const batchSize = (q) => (current && cargoSize(get(s.orders, item.order) || {}, q)) || '货物 ' + q + ' 箱'
  const action = (label, kind) =>
    current ? (
      <button className="btn small" onClick={() => submit(kind, d.params, item.rev)}>
        {label}
        <ArrowRight size={13} />
      </button>
    ) : (
      <span>快照已变化，请重新试算</span>
    )
  if (d.error)
    return (
      <div className="ai-proof ai-fail">
        {labels[name]} · {d.error}
      </div>
    )
  if (name === 'recall')
    return (
      <div className="ai-proof">历史对话 · {d.sources?.map((x) => x.title).join('、') || '无匹配记录'}</div>
    )
  if (name === 'workspace')
    return (
      <div className="ai-proof ai-trial">
        <div className="ai-between">
          <strong>在办订单 {d.orders} 笔</strong>
          <span>
            预计延误 {d.late} 笔 · 待调度 {d.pending} 笔
          </span>
        </div>
        {current ? (
          d.items.slice(0, 5).map((x) => (
            <button className="ai-link" key={x.id} onClick={() => go('ai', { order: x.id })}>
              {x.id} · {get(s.orders, x.id)?.goods} · {statuses[x.status] || '查看'}
              <ArrowRight size={14} />
            </button>
          ))
        ) : (
          <span>业务数据已更新，请重新分析</span>
        )}
        <button className="ai-link" onClick={() => go('orders')}>
          查看订单与调度 <ArrowRight size={13} />
        </button>
      </div>
    )
  if (name === 'impact' || name === 'fleet') {
    const p = d.params,
      future = name === 'impact',
      safe = d.budget == null || d.overBudget === false
    const payload = {
      ...(future ? { ...p, solve: true } : {}),
      objective: d.solve.objective,
      ...(d.budget != null ? { maxAdditional: d.budget } : {}),
    }
    return (
      <div className="ai-proof ai-trial">
        {future ? (
          <div className="ai-between">
            <strong>
              事件推演 · {p.target} / {p.kind} {p.destination}
            </strong>
            <span>{p.duration ? '持续 ' + p.duration + ' 小时' : '持续至手动解除'}</span>
          </div>
        ) : (
          <div className="ai-between">
            <strong>全池重排 · {objectives[p.objective]}</strong>
            <span>{p.eventId || '当前已生效事件'}</span>
          </div>
        )}
        {future &&
          ![
            '口岸关闭',
            '制冷故障',
            '班次取消',
            '设备故障',
            '机场停航',
            '道路封闭',
            '铁路中断',
            '缺件',
          ].includes(p.kind) && (
            <span>
              {d.field}　{p.value}
            </span>
          )}
        <div>
          涉及 {d.services} 项服务 · 直接影响 {d.affected} 单 · 重排变化 {d.changed} 单 · 未完整安排{' '}
          {d.unassigned} 单
        </div>
        <div className="ai-between">
          <span>
            全池运费 {money(d.original)} → {money(d.total)}
          </span>
          <b>{d.comparable ? (d.delta > 0 ? '+' : '') + money(d.delta) : '履约范围不可比'}</b>
        </div>
        {d.order?.parts?.map((p, i) => (
          <div key={i}>
            所选订单 · {batchSize(p.q)} · {p.legs.join(' → ')} ·{' '}
            {p.waiting ? '等待接续' : '第 ' + Number(p.day.toFixed(2)) + ' 天抵达'}
          </div>
        ))}
        {!!d.lost && <div className="ai-fail">原已安排订单有 {d.lost} 单无法完整履约</div>}
        {d.budget != null && (
          <div className={safe ? 'ai-success' : 'ai-fail'}>
            追加预算上限 {money(d.budget)} ·{' '}
            {d.overBudget == null ? '无法核对' : safe ? '预算内' : '超出上限'}
          </div>
        )}
        {d.rows.length > 0 && (
          <details>
            <summary>
              <ChevronDown size={14} />
              查看受影响订单和约束
            </summary>
            {d.rows.map((x) => (
              <div className="ai-proof-row" key={x.id}>
                {x.id}　{money(x.before)} → {money(x.after)}　{x.issues.join('、')}{' '}
                {x.unassigned ? '未完整安排' : ''}
              </div>
            ))}
            {d.rows.length === 24 && <span>最多显示 24 单</span>}
          </details>
        )}
        <div className="ai-between">
          <span>{d.optimal ? '约束下最优' : '限时可行解'} · 尚未执行</span>
          {safe &&
            (!future || lab) &&
            (current ? (
              <button
                className="btn small"
                onClick={() => submit(future ? 'event' : 'solve', payload, item.rev)}
              >
                {future ? '注入事件并生成待审草案' : '生成全池待审草案'}
                <ArrowRight size={13} />
              </button>
            ) : (
              <span>快照已变化，请重新试算</span>
            ))}
        </div>
      </div>
    )
  }
  if (name === 'simulate') {
    const r = d.result
    return (
      <div className="ai-proof ai-trial">
        <div className="ai-between">
          <strong>{objectives[d.params.objective]}试算</strong>
          <b>{money(r.orderCost)}</b>
        </div>
        {d.params.avoid?.length > 0 && <span>避开 {d.params.avoid.join('、')}</span>}
        {d.params.overrides &&
          Object.values(d.params.overrides).map((v, i) => (
            <span key={i}>
              假设 {v.t && v.t + ' 天内到达'} {v.q && v.q + ' 箱'}
            </span>
          ))}
        {r.parts.map((p, i) => (
          <div key={i}>
            {batchSize(p.q)} · 第 {p.day} 天 · {p.legs.join(' → ')}
          </div>
        ))}
        {!r.parts.length || r.unassigned ? (
          d.warning ? (
            item.warning === d.warning ? null : (
              <Alert text={d.warning} />
            )
          ) : (
            <span>本单未完整安排，请核对试算条件与接续运力</span>
          )
        ) : (
          <div className="ai-between">
            <span>{d.delta == null ? '无原方案成本' : '与原方案相差 ' + money(d.delta)}</span>
            {d.params.overrides ? (
              !current ? (
                <span>数据已更新，请重新试算</span>
              ) : (
                <button
                  className="ai-link"
                  onClick={() => {
                    const id = d.params.orderIds[0]
                    const order = get(s.orders, id)
                    if (order?.lock || order?.phase === 'transit') open('info', { order: id })
                    else open('edit', { type: 'order', id, fields: d.params.overrides[id] })
                  }}
                >
                  核对订单变更
                </button>
              )
            ) : (
              action('生成待审草案', 'solve')
            )}
          </div>
        )}
      </div>
    )
  }
  if (name === 'quote')
    return (
      <div className="ai-proof ai-trial">
        <div className="ai-between">
          <strong>客户报价试算</strong>
          <b>{money(d.total)}</b>
        </div>
        <div>
          运输 {money(d.price)} · 服务 {money(d.fee)} · 加价 {money(d.margin)}
        </div>

        <div className="ai-between">
          <span>{d.pending?.length ? '待确认运力' : '待人工复核'}</span>
          {action('保存报价草案', 'quote')}
        </div>
      </div>
    )
  return (
    <details className="ai-proof">
      <summary>
        <ChevronDown size={14} />
        {labels[name]}
        <span>
          {name === 'inventory'
            ? d.count + ' 条记录'
            : name === 'monitor'
              ? money(d.cost)
              : name === 'routes'
                ? d.count + ' 条路径'
                : name === 'risk'
                  ? d.events.length + ' 条关联事件'
                  : d.draft
                    ? '有待审草案'
                    : '无待审草案'}
        </span>
      </summary>
      {name === 'inventory' &&
        d.rows.map((r) => (
          <div className="ai-proof-row" key={r.id}>
            {r.id} · {r.name || r.goods}　{r.a} → {r.b}　
            {d.entity === 'orders' || r.goods
              ? [r.q != null && r.q + ' 箱', cargoSize(r)].filter(Boolean).join(' · ') ||
                '货物重量和体积待补充'
              : physical(r)
                ? capacityText(r, true)
                : '运力载重和容积待补充'}
          </div>
        ))}
      {name === 'monitor' && (
        <div className="ai-proof-row">
          <p>{lab ? '温度估算与已批费用 · 分项金额按比例分摊' : '已批准的分段费用 · 温度设备未接入'}</p>
          {d.segments.map((r, i) => (
            <div key={i}>
              {r.id}　{r.status} · {lab ? r.vehicle : r.carrier}　
              {lab && r.current != null ? r.current + ' ℃' : ''} {lab && r.activeAlarm ? '超温' : ''}　
              {money(r.cost)}
            </div>
          ))}
          <div>
            {Object.entries(d.items)
              .map(([k, v]) => k + ' ' + money(v))
              .join(' · ')}
          </div>
        </div>
      )}
      {name === 'routes' && (
        <>
          {d.originOnly && <p>以下路径按在起点重新发运估算。在途重排需保留已发运的区段。</p>}
          {d.options.map((p, i) => (
            <div className="ai-proof-row" key={i}>
              <strong>
                方案 {p.ordinal || i + 1} · {money(p.p)} · 第 {Number(p.t.toFixed(2))} 天抵达 ·{' '}
                {p.issues?.join('、') || (p.pending ? '待确认' : '满足约束')}
              </strong>
              {p.legs.map((rid, j) => {
                const r = d.services[rid]
                return (
                  <div key={j}>
                    {rid}　{r.name} · {r.a} → {r.b} · {day(r.t)}
                    {r.p != null && (
                      <>
                        {' · '}
                        {money(r.p)}/{rateUnit(r)}
                        {pricingMode(r) === 'vehicle_day' && (
                          <>
                            {' '}
                            × {billedDays(r)} 天 = {money(legCost(r, 1))}
                          </>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {!d.count && <p>未找到完整路径</p>}
        </>
      )}
      {name === 'risk' && (
        <div className="ai-proof-row">
          <div>
            所在节点 {d.position.location || '未定位'} · 风险分 {d.position.risk ?? '—'} · 全池风险订单{' '}
            {d.fleetAtRisk}
          </div>
          {d.events.map((e) => (
            <div key={e.id}>
              {e.id}　{e.name} · {e.target} · 影响 {e.impacted} 单 · {e.note}
            </div>
          ))}
          {lab &&
            d.scheduled.map((e) => (
              <div key={e.id}>
                计划事件 · {e.name} · 第 {e.at} 小时
              </div>
            ))}
        </div>
      )}
      {name === 'approval' && (
        <div className="ai-proof-row">
          <div>
            已批运费 {money(d.approved?.orderCost)}　草案运费 {money(d.draft?.orderCost)}
          </div>
          <div>{d.documents.map((x) => x.name + ' ' + x.status).join(' · ') || '暂无单证'}</div>
          {d.quotes.map((q) => (
            <div key={q.id}>
              {q.id} · {money(q.total)} · {day(q.day)}
            </div>
          ))}
        </div>
      )}
    </details>
  )
}

const availableOrder = (o) =>
  !!o && !o.cancel && o.phase !== 'delivered' && !['cancelled', 'delivered'].includes(o.status)
function OrderPicker({ s, choice, close, select }) {
  const [filter, change] = useState('')
  const match = searchOrders(s.orders.filter(availableOrder), filter)
  const selected = choice?.candidates || []
  const sorted = selected.length
    ? match.slice().sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)))
    : match
  return (
    <Modal title="确认关联订单" sub="无法唯一确定这批货。选中后将按该订单继续分析。" onClose={close}>
      <div className="stack ai-choose">
        <label>
          <Search size={16} />
          <input
            autoFocus
            id="order-filter"
            aria-label="搜索订单"
            placeholder="搜索订单号、客户、品类或城市"
            value={filter}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <div>
          {sorted.map((o) => (
            <button key={o.id} onClick={() => select(o.id)}>
              <span>
                <b>
                  {o.id}　{o.name}
                </b>
                <small>
                  {o.goods} · {cargoSize(o) || o.q + ' 箱'} · 期限 {o.t} 天
                </small>
              </span>
              <span>
                {o.a} → {o.b}
              </span>
              {selected.includes(o.id) && <Badge tone="blue">候选</Badge>}
              <ArrowRight size={14} />
            </button>
          ))}
          {!sorted.length && <p className="ai-empty">没有符合条件的在办订单</p>}
        </div>
      </div>
    </Modal>
  )
}

function AgentLookups({ lookups }) {
  if (!lookups?.length) return null
  return (
    <details className="agent-lookups">
      <summary>已查询 {lookups.map((item) => item.entity + ' ' + item.count + ' 条').join(' · ')}</summary>
      {lookups.map((item, i) => (
        <div key={i}>
          <b>{item.entity}</b>
          {item.ids?.length ? item.ids.join('、') : item.count ? '未列出编号' : '无匹配记录'}
        </div>
      ))}
    </details>
  )
}

function DecisionBasis({ basis, children }) {
  const groups = []
  if (Array.isArray(basis)) {
    for (const section of basis) {
      if (typeof section?.title !== 'string' || !section.title.trim() || !Array.isArray(section.facts))
        continue
      const facts = section.facts.filter((text) => typeof text === 'string' && text.trim())
      if (facts.length) groups.push({ title: section.title.trim(), facts: [...new Set(facts)] })
    }
  }
  // A lookup or a past tool result on its own is not a recommendation.
  if (!groups.length) return children
  return (
    <details className="ai-basis">
      <summary>
        <ChevronDown size={14} aria-hidden="true" />
        决策依据
        <span aria-hidden="true">{groups.map((item) => item.title).join(' · ')}</span>
      </summary>
      <dl>
        {groups.map(({ title, facts }, i) => (
          <div key={i}>
            <dt>{title}</dt>
            <dd>
              {facts.map((fact) => (
                <div key={fact}>{fact}</div>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </details>
  )
}

function RiskImpact({ impact, go, question, current }) {
  const { target, kind, rows, services } = impact
  const urgent = rows.filter((r) => r.missed || (r.eta != null && r.eta > r.deadline)).length
  return (
    <section className="agent-impact" aria-label="风险影响核对">
      <header>
        <b>
          {target} · {kind}
        </b>
        <span>
          {current ? '影响范围' : '当时影响范围'}　{services} 个班次 · {rows.length} 笔订单
        </span>
        {!!urgent && <strong>{urgent} 笔有超期或接续风险</strong>}
      </header>
      {!!rows.length && (
        <div className="impact-rows">
          {rows.map((r) => (
            <div key={r.id}>
              <button className="link" onClick={() => go('routes', { order: r.id })}>
                {r.id}
              </button>
              <span>
                {r.a} → {r.b}
              </span>
              <span>
                {r.missed ? '错过接续' : r.eta == null ? '到达待核实' : '预计 ' + sim(r.eta)}
                {r.eta != null && r.eta > r.deadline && (
                  <strong>超期 {+(r.eta - r.deadline).toFixed(2)} 小时</strong>
                )}
              </span>
              <span>{r.blocked || (r.transit ? '仅调整后段' : '可重排')}</span>
            </div>
          ))}
        </div>
      )}
      <p>
        {!rows.length
          ? '当前执行方案中没有受影响的订单。'
          : !current
            ? '业务数据已更新，请重新核对影响范围。'
            : question || '当前没有可重排的区段，请跟进上表所列情况。'}
      </p>
    </section>
  )
}

function RouteComparison({ comparison, current, available, go, warning }) {
  const { order, current: original, deadline, rows, issues } = comparison
  const events = new Map()
  for (const row of rows) {
    for (const event of row.exposure) {
      if (!events.has(event.id)) events.set(event.id, { ...event, legs: new Set() })
      for (const leg of event.legs) events.get(event.id).legs.add(leg)
    }
  }
  const originalShown = rows.some((r) => r.samePath && r.costDelta === 0 && r.arrivalDelta === 0)
  return (
    <section className="agent-routes" aria-label={order + ' 路线对比'}>
      <div className="ai-between">
        <div className="ai-inline">
          <strong>{order} · 路线对比</strong>
          {deadline != null && <small>交期 {sim(deadline)}</small>}
        </div>
        {available && (
          <button type="button" className="link" onClick={() => go('routes', { order })}>
            {current ? '打开路线规划' : '查看最新路线'} <ArrowRight size={14} />
          </button>
        )}
      </div>
      {original && !originalShown && (
        <div className="agent-baseline">
          原安排 · {money(original.cost)} ·{' '}
          {original.arrival == null ? '到达待核实' : sim(original.arrival) + ' 到达'}
        </div>
      )}
      {!!rows.length && (
        <ol>
          {rows.map((row) => {
            const { ordinal, costDelta, arrivalDelta } = row
            const affected = new Set(row.exposure.flatMap((e) => e.legs))
            return (
              <li key={ordinal}>
                <div className="agent-path">
                  <strong>
                    方案 {ordinal} · {row.label}
                  </strong>
                  {row.samePath && <small>原路线</small>}
                  {row.parts.map((part, i) => (
                    <div key={i}>
                      {row.parts.length > 1 && <span>{part.q} 箱 · </span>}
                      {part.legs.map((leg, j) => (
                        <React.Fragment key={j}>
                          {j > 0 && ' → '}
                          {affected.has(leg) ? <mark>{leg}</mark> : leg}
                        </React.Fragment>
                      ))}
                    </div>
                  ))}
                </div>
                <div>
                  <b>{money(row.p)}</b>
                  {comparison.joint && <small>整批 {money(row.fleetCost)}</small>}
                  {costDelta != null && (
                    <small className={costDelta < 0 ? 'good' : ''}>
                      {costDelta === 0
                        ? '运费不变'
                        : (costDelta < 0 ? '节省 ' : '多付 ') + money(Math.abs(costDelta))}
                    </small>
                  )}
                </div>
                <div>
                  <b>{sim(row.arrival)}</b>
                  {arrivalDelta != null && (
                    <small className={arrivalDelta < 0 ? 'good' : ''}>
                      {arrivalDelta === 0
                        ? '到达时间不变'
                        : (arrivalDelta < 0 ? '提前 ' : '晚到 ') + Math.abs(arrivalDelta) + ' 小时'}
                    </small>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {Array.from(events.values(), (event) => (
        <div className="agent-exposure" key={event.id}>
          <CircleAlert size={14} />
          <span>
            {[event.target, event.kind].filter(Boolean).join(' · ')}
            {!!event.legs.size && '影响 ' + Array.from(event.legs).join('、')}
            {event.effect && event.effect !== event.kind && '，' + event.effect}
          </span>
        </div>
      ))}
      {!!comparison.tradeoffs?.length && (
        <div className="agent-tradeoffs">
          <b>可与客户商量的方案</b>
          {comparison.tradeoffs.map((t) => (
            <p key={t.ordinal}>
              <strong>
                方案 {t.ordinal} 相比方案 {t.baseOrdinal}，
              </strong>
              {t.costDelta
                ? (t.costDelta < 0 ? '节省 ' : '多花 ') + money(Math.abs(t.costDelta))
                : '费用相同'}
              ，
              {t.arrivalDelta
                ? (t.arrivalDelta < 0 ? '提前 ' : '晚到 ') + Math.abs(t.arrivalDelta) + ' 小时'
                : '同时送达'}
              {t.slackHours > 0 ? '，距交期还有 ' + t.slackHours + ' 小时' : ''}。{t.advice}
            </p>
          ))}
          {comparison.joint && <small>多单联排，方案须按整批核对，不可单独拼用。</small>}
        </div>
      )}
      {issues
        .filter((issue) => issue !== warning)
        .map((issue) => (
          <div key={issue}>{issue}</div>
        ))}
    </section>
  )
}

const operationStates = {
  copied: '原对话待确认',
  pending: '待确认',
  applied: '已执行',
  cancelled: '已取消',
  expired: '已过期',
  stale: '需重新核对',
}
function AgentOperation({ h, s, lab, busy, canEdit, decision, decide, go }) {
  const op = h.operation
  const tracking = op.action === 'tracking'
  const details = (op.changes || []).filter((item) => item.detail)
  const comparisons = (op.changes || []).filter((item) => !item.detail)
  const [before, after] =
    op.action === 'solve'
      ? ['当前安排', '调度草案']
      : op.action === 'quote'
        ? ['上次报价', '本次报价']
        : ['变更前', '变更后']
  const expiry = Number(op.expires) * 1000
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (op.status !== 'pending' || !Number.isFinite(expiry) || now >= expiry) return
    const timeout = setTimeout(() => tick(Date.now()), Math.max(0, expiry - Date.now()) + 30)
    return () => clearTimeout(timeout)
  }, [expiry, now, op.status])
  const current =
    h.rev === s.rev && h.hour === s.hour && !!h.lab === !!lab && (!h.scenario || h.scenario === s.scenario)
  const state =
    op.status !== 'pending' ? op.status : !(expiry > now) ? 'expired' : current ? 'pending' : 'stale'
  const changing = !!decision && decision.ticket === op.ticket
  return (
    <section className="agent-operation" aria-label="业务变更核对">
      <div className="row between wrap">
        <b>{op.title}</b>
        <Badge tone={state === 'applied' ? 'green' : state === 'pending' ? 'blue' : 'orange'}>
          {operationStates[state] || '状态待核对'}
        </Badge>
      </div>
      {op.summary && <p>{op.summary}</p>}
      {!!details.length && (
        <dl className="agent-op-details">
          {details.map((item, index) => (
            <div key={index}>
              <dt>{item.label}</dt>
              <dd>{item.after}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!comparisons.length && (
        <div className="agent-table">
          <table>
            <thead>
              <tr>
                <th>字段</th>
                <th>{before}</th>
                <th>{after}</th>
              </tr>
            </thead>
            <tbody>
              {comparisons.map((change, i) => (
                <tr key={i}>
                  <td>{change.label}</td>
                  <td>{change.before ?? '—'}</td>
                  <td>{change.after ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {state === 'pending' && <small>尚未写入。请在 {date(expiry)} 前核对并确认。</small>}
      {state === 'stale' && <small>业务数据已更新，请重新发送请求，核对最新值后再确认。</small>}
      {state === 'expired' && <small>确认时间已过，请重新发送请求。</small>}
      {op.message && op.message !== op.summary && <small role="status">{op.message}</small>}
      {tracking && state === 'applied' && s.plan?.parts.some((p) => p.order === op.order) && (
        <div className="row">
          <button className="link" onClick={() => go('tracking', { order: op.order })}>
            查看在途追踪 <ArrowRight size={14} />
          </button>
        </div>
      )}
      {op.status === 'pending' && state !== 'expired' && canEdit && (
        <div className="row wrap">
          <button
            className="btn small primary"
            disabled={busy || state !== 'pending' || !op.ticket}
            onClick={() => decide(h, true)}
          >
            {changing && decision.confirm ? <Busy /> : <Check />}
            {tracking ? '确认上报' : op.action === 'event' ? '确认登记' : '确认执行'}
          </button>
          <button className="btn small" disabled={busy || !op.ticket} onClick={() => decide(h, false)}>
            {changing && !decision.confirm && <Busy />}取消变更
          </button>
        </div>
      )}
    </section>
  )
}

function pendingClarification({ items, thread, oid }, s, lab) {
  const last = items.at(-1)
  if (
    last?.kind !== 'agent' ||
    !last.clarification ||
    !Number.isSafeInteger(last.messageId) ||
    last.messageId < 1 ||
    last.inherited ||
    last.thread !== thread ||
    last.scenario !== s.scenario ||
    !!last.lab !== !!lab ||
    (last.riskImpact?.rev ?? last.rev) !== s.rev ||
    last.hour !== s.hour ||
    (last.selectedOrder || '') !== (oid || '')
  )
    return null
  return last
}

function Answer({ h, branch, s, go, open, submit, lab, toast, busy, decide, decision, canEdit, onChoice }) {
  const current = !h.inherited && s.rev === (h.riskImpact?.rev ?? h.rev) && s.hour === h.hour
  const planner = h.engine === 'planner'
  const tracking = h.engine === 'tracking'
  const risk = h.engine === 'risk'
  const author = h.kind === 'agent' ? '业务助手' : h.kind === 'overview' ? '运营分析' : roles[h.role]
  const traces = h.traces || []
  const trials = traces.filter(
    (t) => ['simulate', 'fleet', 'impact', 'quote'].includes(t.name) && !t.data?.error,
  )
  const expand = h.role !== 'quote' && trials.length === 1
  const details = expand ? traces.filter((x) => x !== trials[0]) : traces
  const evidence = (t, i) => <Trace key={i} trace={t} item={h} {...{ s, go, open, submit, lab }} />
  return (
    <article className="ai-exchange" data-mid={h.messageId}>
      <div className="ai-question">{h.question}</div>
      <div className="ai-author">
        {planner ? (
          <Waypoints size={17} />
        ) : tracking ? (
          <LocateFixed size={17} />
        ) : risk ? (
          <ShieldCheck size={17} />
        ) : (
          <Bot size={17} />
        )}
        {planner ? '调度规划' : tracking ? '在途追踪' : risk ? '风险核对' : author}
        <span>{date(h.at)}</span>
        {h.inherited ? <Badge>分支记录</Badge> : !current && <Badge tone="orange">数据已更新</Badge>}
      </div>
      {(h.cited || h.sources?.length > 0) && (
        <div className="turn-sources">
          <Quote size={13} />
          参考了{' '}
          {Array.from(new Set([h.cited, ...(h.sources || []).map((x) => x.title)].filter(Boolean))).join(
            '、',
          )}
        </div>
      )}
      {h.warning && <Alert text={h.warning} />}
      <div className="ai-answer">
        {h.formType ? (
          <div className="turn-extracted">
            <b>{h.formType === 'order' ? '订单' : '运力'}表单</b>
            <span>
              {[
                h.fields.name,
                h.fields.goods,
                h.fields.mode,
                h.fields.a && h.fields.b && h.fields.a + ' → ' + h.fields.b,
                h.formType === 'order' && h.fields.q && h.fields.q + ' 箱',
                h.formType === 'order' && h.fields.q && cargoSize(h.fields),
                h.formType === 'resource' && physical(h.fields) && capacityText(h.fields),
                h.formType === 'resource' && h.fields.vehicleCount && h.fields.vehicleCount + ' 辆',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {current && (
              <button
                className="link"
                disabled={busy}
                onClick={() => open('edit', { type: h.formType, fields: h.fields, fromIntake: true })}
              >
                核对提取结果
              </button>
            )}
          </div>
        ) : (
          (h.riskImpact && h.operation?.status === 'applied'
            ? '风险已登记，已按执行方案核对影响范围。'
            : h.answer
          )
            .split(/(\*\*[^*\n]+\*\*)/g)
            .map((part, i) => (i % 2 ? <strong key={i}>{part.slice(2, -2)}</strong> : part))
        )}
      </div>
      {h.riskImpact && (
        <RiskImpact impact={h.riskImpact} question={h.clarification?.question} {...{ go, current }} />
      )}
      {onChoice && !!h.clarification.options?.length && (
        <div className="agent-options" role="group" aria-label="选择回复">
          {h.clarification.options.map((option) => (
            <button
              key={option.value}
              type="button"
              className="btn"
              aria-label={option.label}
              aria-description={option.description}
              disabled={busy || !canEdit}
              onClick={() => onChoice(option)}
            >
              {option.label}
              {option.description && <span>{option.description}</span>}
            </button>
          ))}
          {h.clarification.field === 'risk' && h.clarification.data?.target && (
            <button className="btn" onClick={() => go('sandbox', h.clarification.data)} disabled={busy}>
              先去沙盘推演
            </button>
          )}
        </div>
      )}
      {h.comparisons?.map((comparison) => (
        <RouteComparison
          key={comparison.order}
          available={!!get(s.orders, comparison.order)}
          warning={h.warning}
          {...{ comparison, current, go }}
        />
      ))}
      <DecisionBasis basis={h.decisionBasis}>
        {h.kind === 'agent' && <AgentLookups lookups={h.lookups} />}
        {!!details.length && <div className="ai-evidence">{details.map(evidence)}</div>}
      </DecisionBasis>
      {h.kind === 'agent' &&
        h.operation &&
        (h.riskImpact ? (
          <details className="agent-lookups">
            <summary>查看登记记录 · {h.riskImpact.event}</summary>
            <AgentOperation {...{ h, s, lab, busy, canEdit, decision, decide, go }} />
          </details>
        ) : (
          <AgentOperation {...{ h, s, lab, busy, canEdit, decision, decide, go }} />
        ))}
      {expand && evidence(trials[0], -1)}
      {h.role === 'quote' && current && trials.length > 0 && (
        <button
          className="btn small"
          disabled={busy}
          onClick={() => open('quote', { order: trials.at(-1).data.params.id, ...trials.at(-1).data.params })}
        >
          复核报价单 <ArrowRight />
        </button>
      )}
      <div className="answer-actions">
        {h.messageId && (
          <button
            className="ai-link"
            title="从这条回复创建独立对话，保留之前的问答"
            disabled={busy}
            onClick={() => branch(h.messageId)}
          >
            <GitBranch size={13} />
            创建分支
          </button>
        )}
        <button
          className="ai-link"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(h.answer)
              toast('已复制正文')
            } catch {
              toast('无法访问剪贴板，请手动复制')
            }
          }}
        >
          <Clipboard size={13} />
          复制正文
        </button>
      </div>
    </article>
  )
}

const specific = [
  [
    GitCompareArrows,
    '比较路线和运费',
    '按当前期限比较最低运费和最快送达，说明班次、费用差额和待确认事项。',
    'decision',
  ],
  [ShieldCheck, '检查履约风险', '结合在途位置、异常事件、单证和时效余量，判断能否按期交货。', 'risk'],
  [
    ReceiptText,
    '起草客户报价',
    '核对可行路线与费用，拟一段给客户的报价回复，写明时效和待确认事项。',
    'quote',
  ],
]
const general = [
  [
    PackageSearch,
    '安排待调度的订单',
    '当前哪些订单还没有安排运输？请按交付紧迫程度列出优先处理的订单。',
    'decision',
  ],
  [ShieldCheck, '查询可能延误的订单', '哪些订单有延误风险？请说明风险来源和建议的处理顺序。', 'risk'],
  [ReceiptText, '跟进未报价的订单', '请列出尚未报价的在办订单，并指出哪些需要优先跟进。', 'quote'],
]
const closedOrder = [
  [PackageSearch, '核对订单记录', '请核对这笔订单的当前状态、发运条件和已有的调度记录。'],
  [ShieldCheck, '回顾异常处置', '请按时间梳理这笔订单遇到的异常、处理结果和待跟进事项。'],
  [ReceiptText, '核对报价记录', '请查询这笔订单已有的客户报价、运输成本及其差额。'],
]

function Welcome({ o, onSuggestion, report, draft }) {
  const closed = !!o && !availableOrder(o)
  return (
    <div key={o?.id || 'general'} className="desk-welcome">
      <div className="desk-art" aria-hidden="true">
        <svg
          viewBox="0 0 136 56"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d="M1 47h134M8 41V22l19-11 19 11v19M9 22h36M14 41V27h26v14M16 32h22M16 37h22"
            stroke="#adc6ef"
          />
          <path className="art-path" d="M55 17C70-4 82 4 102 11" strokeDasharray="2 5" stroke="#6092eb" />
          <path className="art-plane" d="M108 14l17-11 1 2-7 12-2 9-3 1-2-9-9-2 1-2z" fill="#dae9ff" />
          <g className="art-truck">
            <path d="M37 40V19h45v21z" fill="#f3f7ff" />
            <path d="M43 24v11m7-11v11m7-11v11m7-11v11m7-11v11m6-11v11" stroke="#91b3f5" />
            <path d="M82 25h13l10 11v5H82z" fill="#477ef1" />
            <path d="M88 28h6l5 6H88z" stroke="#fff" fill="#fff" />
            <path d="M35 41h71" />
            <g fill="#fff" strokeWidth="2.6">
              <circle cx="47" cy="42" r="4.5" />
              <circle cx="61" cy="42" r="4.5" />
              <circle cx="94" cy="42" r="4.5" />
            </g>
          </g>
          <path d="M111 41h19M115 36h11M119 31h7" stroke="#adc6ef" />
        </svg>
      </div>
      <h2>{o ? o.a + ' → ' + o.b : '今天要处理什么运输需求？'}</h2>
      <p>
        {o
          ? [
              o.id,
              o.name,
              o.goods + ' ' + o.q + ' 箱',
              cargoSize(o),
              closed ? statuses[o.status] : o.t + ' 天内送达',
            ]
              .filter(Boolean)
              .join(' · ')
          : '查订单和运力、比较路线，或告诉我想修改哪些资料。'}
      </p>
      <div className="desk-suggestions">
        {report && (
          <button onClick={() => onSuggestion(draft?.trim() ? draft : report)}>
            <LocateFixed size={17} />
            上报运输进度
            <ArrowRight size={15} />
          </button>
        )}
        {(closed ? closedOrder : o ? specific : general).map(([Icon, title, q, role]) => (
          <button key={title} onClick={() => onSuggestion(q, role)}>
            <Icon size={17} />
            {title}
            <ArrowRight size={15} />
          </button>
        ))}
      </div>
      {!closed && (
        <div className="agent-examples">
          <button
            onClick={() => onSuggestion('查一下哪些承运商提供冷藏服务，列出最大载重、容积和支持条件。')}
          >
            查承运能力
          </button>
          <button
            onClick={() =>
              onSuggestion(
                o
                  ? '请为订单 ' + o.id + ' 增加防震要求，先列出修改前后的差异。'
                  : '帮我给货品「货品名称」增加防潮要求，先核对货品和所属客户。',
              )
            }
          >
            修改发运条件
          </button>
        </div>
      )}
    </div>
  )
}

export function AI({
  s,
  act,
  go,
  request,
  sync,
  isAdmin,
  user,
  toast,
  context,
  open,
  lab,
  ai,
  canEdit,
  refresh,
  visible = true,
  navigation = 0,
}) {
  const desk = useConversations({ visible, context, navigation, request, lab, scenario: s.scenario, user })
  const { current, positions, foreground, setField, patch } = desk
  const {
    id,
    oid,
    text,
    intent,
    boundQuote,
    items,
    thread,
    reference,
    decision,
    busy,
    error,
    modal,
    review,
  } = current
  const edit = setField('text'),
    select = setField('oid'),
    mode = setField('intent'),
    bind = setField('boundQuote')
  const show = setField('items')
  const setDecision = setField('decision'),
    wait = setField('busy'),
    fail = setField('error'),
    dialog = setField('modal')
  const [picker, setPicker] = useState('')
  const cover = useRef('')
  useLayoutEffect(() => {
    cover.current = picker
    if (!visible && picker) setPicker('')
  }, [picker, visible])
  const display = (name, ctx = {}) => {
    if (foreground.current === id && !cover.current) open(name, ctx)
    else patch(id, { review: { name, ctx } })
  }
  const scroll = useRef(),
    input = useRef(),
    sending = useRef(new Set()),
    alive = useRef(true)
  const o = get(s.orders, oid),
    active = items.at(-1)
  const followUp = pendingClarification(current, s, lab)
  const admin = user.role === 'admin',
    online = !!ai.configured
  const provider = ai.name || 'AI'
  const routeToConnection = () =>
    go('settings', { decision: { order: oid, prompt: text, role: intent, quote: boundQuote, tabId: id } })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el || !visible) return
    const saved = positions.current.get(id)
    if (saved && saved.last === active && saved.busy === busy) {
      el.scrollTop = saved.top
      return
    }
    const last = el.querySelector('.ai-exchange:last-of-type')
    if (busy || !last) {
      el.scrollTop = busy ? el.scrollHeight : 0
      return
    }
    const frame = el.getBoundingClientRect()
    const start = last.getBoundingClientRect().top - frame.top - 12
    const card = last
      .querySelector('.agent-options, .agent-impact, .agent-operation')
      ?.getBoundingClientRect()
    // Read recommendations before the confirmation card on a replan.
    const offset =
      card && !active?.comparisons?.length
        ? Math.min(card.top - frame.top - 8, Math.max(start, card.bottom - frame.bottom + 12))
        : start
    el.scrollTop += offset
  }, [items, busy, visible, id])
  const [historyOpen, toggleHistory] = useState(false)
  const [memoryOpen, toggleMemory] = useState(false)
  const [revision, setRevision] = useState(0)
  const changed = () => setRevision((x) => x + 1)
  const [locate, setLocate] = useState(null)
  const prepend = useRef(null)
  useLayoutEffect(() => {
    if (!visible || !scroll.current) return
    const el = scroll.current
    const anchor = prepend.current
    if (anchor?.id === id && items[0]?.messageId === anchor.first) {
      el.scrollTop = anchor.top + el.scrollHeight - anchor.height
      prepend.current = null
    }
    if (locate?.id !== id) return
    const target = el.querySelector('[data-mid="' + locate.messageId + '"]')
    if (!target) return
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 16
    target.classList.remove('turn-highlight')
    void target.offsetWidth
    target.classList.add('turn-highlight')
    setLocate(null)
  }, [locate, id, items, visible])
  function fetchPage(thread, order, before) {
    return request('/api/ai/chats', {
      thread,
      order: order || '',
      lab,
      scenario: s.scenario,
      ...(before ? { before } : {}),
    })
  }
  async function earlier() {
    if (!current.hasMore || current.paging) return
    patch(id, { paging: true })
    try {
      const page = await fetchPage(thread, oid, items[0].messageId)
      const el = scroll.current
      if (el && foreground.current === id && page.items.length) {
        prepend.current = { id, top: el.scrollTop, height: el.scrollHeight, first: page.items[0].messageId }
      }
      patch(id, (t) => ({ items: [...page.items, ...t.items], hasMore: page.hasMore }))
    } catch (e) {
      fail(e.message)
    } finally {
      patch(id, { paging: false })
    }
  }
  async function history(entry) {
    const existing = desk.tabs.find((t) => t.thread === entry.thread)
    const destination = desk.restore(entry)
    const dest = destination || existing?.id
    if (!dest || existing?.busy || existing?.paging) return
    if (!destination && !entry.matchId) return
    if (existing?.items.some((x) => x.messageId === entry.matchId)) {
      setLocate({ id: dest, messageId: entry.matchId })
      return
    }
    try {
      if (existing) patch(dest, { paging: true })
      const r = existing
        ? { items: existing.items, hasMore: existing.hasMore }
        : await fetchPage(entry.thread, entry.order)
      if (!r.items.length || (!existing && r.thread !== entry.thread))
        throw Error('对话已不可用，请重新选择。')
      while (entry.matchId && r.hasMore && r.items[0].messageId > entry.matchId) {
        const page = await fetchPage(entry.thread, entry.order, r.items[0].messageId)
        r.items = [...page.items, ...r.items]
        r.hasMore = page.hasMore
      }
      if (existing) {
        const older = r.items.filter((item) => item.messageId < existing.items[0].messageId)
        patch(dest, (t) => ({ items: [...older, ...t.items], hasMore: r.hasMore, paging: false }))
      } else {
        const last = r.items.at(-1)
        patch(dest, {
          oid: r.order?.startsWith('@') ? '' : r.order || '',
          intent: last.quote ? 'quote' : '',
          boundQuote: last.quote || null,
          items: r.items,
          hasMore: r.hasMore,
          title: r.title,
          busy: '',
          loadingThread: null,
        })
      }
      if (entry.matchId) setLocate({ id: dest, messageId: entry.matchId })
    } catch (e) {
      if (destination) desk.discard(entry.thread)
      else patch(dest, { paging: false })
      toast(e.message)
    }
  }
  async function branch(messageId) {
    if (!messageId || busy || decision || current.forking) return
    patch(id, { forking: true })
    try {
      const result = await request('/api/ai/conversation', {
        scenario: s.scenario,
        lab,
        thread,
        messageId,
        action: 'branch',
      })
      changed()
      if (foreground.current === id) await history(result)
      else toast('已创建分支，可在历史对话中打开')
    } catch (e) {
      fail(e.message)
    } finally {
      patch(id, { forking: false })
    }
  }
  function rememberReply() {
    patch(id, { reference: null })
    changed()
  }
  function suggest(q, role) {
    mode(role || '')
    edit(q)
    fail('')
    input.current?.focus()
    const placeholder = q.indexOf('货品名称')
    if (placeholder >= 0)
      requestAnimationFrame(() => input.current?.setSelectionRange(placeholder, placeholder + 4))
  }
  async function send({ explicit, intake, option } = {}) {
    if (!desk.ready || foreground.current !== id || busy || decision || sending.current.has(id)) return
    if (option && (locked || !canEdit || !followUp?.clarification.options?.includes(option))) return
    const question = option ? option.label : text.trim()
    if (!question) return
    if (!online) {
      if (admin) routeToConnection()
      return
    }
    if (question.includes('「货品名称」')) {
      fail('请把示例中的货品名称换成要修改的货品或编号。')
      input.current?.focus()
      const index = text.indexOf('货品名称')
      input.current?.setSelectionRange(index, index + 4)
      return
    }
    if (oid && !o) {
      fail('这笔订单已不存在，请重新选择。')
      return
    }
    if (intake && (intake.rev !== s.rev || intake.scenario !== s.scenario)) {
      fail('业务资料已更新，请重新发送。')
      dialog(null)
      return
    }
    fail('')
    dialog(null)
    let target = explicit || oid,
      task = option ? '' : intake?.role || intent,
      receipts = intake?.requests || []
    const askAgent = !task && !explicit && !intake
    if (reference && task === 'quote') {
      fail('对客报价只使用当前订单的报价资料，请先移除内部对话引用。')
      return
    }
    const view = {
      scenario: s.scenario,
      rev: s.rev,
      lab,
      thread,
      ...(reference && !option ? { reference: reference.thread } : {}),
    }
    // A quick choice is a separate reply. Leave the composer's draft and reference in this tab.
    sending.current.add(id)
    patch(id, {
      busy: option
        ? followUp.clarification.field === 'tracking'
          ? '正在核对运输进度…'
          : followUp.clarification.field === 'risk' || option.value === 'skip'
            ? '正在核对风险…'
            : '正在计算调度方案…'
        : '正在核对运输需求…',
      sendingText: question,
    })
    try {
      if (askAgent) {
        const result = await request('/api/ai/agent', {
          ...view,
          text: question,
          order: target || '',
          ...(followUp ? { replyTo: followUp.messageId } : {}),
          ...(option ? { choice: option.value } : {}),
        })
        if (!alive.current) return
        if (result.kind === 'agent') {
          if (
            !['model', 'planner', 'tracking', 'risk'].includes(result.engine) ||
            !result.answer?.trim() ||
            result.thread !== thread
          )
            throw Error('未收到完整的业务回复，请检查连接后再试。')
          if (
            result.rev !== view.rev ||
            !!result.lab !== !!lab ||
            (result.scenario && result.scenario !== view.scenario)
          )
            throw Error('业务数据已更新，请重新发送。')
          const selected = result.selectedOrder ?? target
          select(selected || '')
          if (option) changed()
          else {
            rememberReply()
            bind(null)
            mode('')
            edit('')
          }
          show((prev) => [...prev, { ...result, order: selected || '', question }])
          return
        }
        if (option || result.kind !== 'transport') throw Error('业务助手未识别本次请求，请补充说明后重试。')
        receipts = [...receipts, ...(result.requests || [])]
      }
      if (!target || (!task && availableOrder(o))) {
        const result = await request('/api/ai/intake', {
          text: question,
          ...view,
          ...(target ? { order: target } : {}),
        })
        if (!alive.current) return
        if (result.engine !== 'model' || result.rev !== s.rev || result.scenario !== s.scenario)
          throw Error('无法确认业务归属，请重新提交。')
        receipts = [...receipts, ...(result.requests || [])]
        if (result.kind === 'overview') {
          if (!result.answer?.trim()) throw Error('服务没有返回完整的分析结果。')
          mode('')
          edit('')
          rememberReply()
          show((prev) => [...prev, { ...result, order: oid, question, requests: receipts }])
          return
        }
        if (result.kind === 'resource' || result.kind === 'order') {
          if (result.messageId) {
            rememberReply()
            edit('')
            show((prev) => [...prev, { ...result, kind: 'intake', order: oid, question, requests: receipts }])
          }
          display('edit', { type: result.kind, fields: result.fields, fromIntake: true })
          return
        }
        if (result.kind === 'choose') {
          dialog({ kind: 'choose', choice: { ...result, requests: receipts } })
          return
        }
        if (result.kind !== 'matched' || !get(s.orders, result.order)) throw Error('请先核对要分析的订单。')
        target = result.order
        task = result.role
      }
      const same = target === oid
      if (!same) {
        if (oid && items.length) throw Error('请在新标签中继续处理另一张订单。')
        patch(id, { review: null, selection: null })
        select(target)
        bind(null)
      }
      task = task || 'decision'
      wait('正在查询运单并核算方案…')
      const r = await request('/api/ai/chat', {
        text: question,
        role: task,
        order: target,
        ...view,
        ...(same && boundQuote && task === 'quote' ? { quote: boundQuote } : {}),
      })
      if (!alive.current) return
      if (r.engine !== 'model' || !r.answer?.trim()) throw Error('未收到完整的模型回复，请核对服务连接。')
      show((prev) => [...prev, { ...r, order: target, requests: [...receipts, ...(r.requests || [])] }])
      edit('')
      rememberReply()
      if (!boundQuote) mode('')
    } catch (e) {
      fail(e.message)
      refresh().catch(() => {})
      // Another window may already have answered. Read the latest turn without replaying the choice.
      if (askAgent && followUp) {
        const page = await fetchPage(thread, oid).catch(() => null)
        if (page?.thread === thread && page.items?.at(-1)?.messageId > followUp.messageId) {
          const index = page.items.findIndex((item) => item.messageId === followUp.messageId)
          patch(id, (t) => ({
            items: index < 0 ? page.items : [...t.items, ...page.items.slice(index + 1)],
            hasMore: index < 0 ? page.hasMore : t.hasMore,
            error: '',
          }))
          changed()
          if (foreground.current === id) toast('已同步这条对话的最新回复，请核对后再操作。')
        }
      }
    } finally {
      sending.current.delete(id)
      patch(id, { busy: '', sendingText: '' })
    }
  }
  async function decide(h, confirm) {
    const operation = h.operation
    if (busy || decision || !canEdit || operation.status !== 'pending' || !operation.ticket) return
    if (
      !!h.lab !== !!lab ||
      (h.scenario && h.scenario !== s.scenario) ||
      (confirm && (s.rev !== h.rev || s.hour !== h.hour || !(operation.expires * 1000 > Date.now())))
    ) {
      fail('业务数据已变化或确认已过期，请重新发送请求。')
      return
    }
    const ticket = operation.ticket
    function updateTicket(status, message, followUp) {
      show((prev) =>
        prev.map((x) =>
          x.operation?.ticket === ticket
            ? { ...x, ...followUp, operation: { ...x.operation, status, message } }
            : x,
        ),
      )
    }
    setDecision({ ticket, confirm })
    fail('')
    try {
      const result = await request('/api/ai/agent/confirm', { ticket, confirm, lab })
      if (!['applied', 'cancelled'].includes(result.status)) throw Error('操作结果待核对，请查看历史对话。')
      updateTicket(result.status, result.message, result.followUp)
      changed()
      toast(result.message || (result.status === 'applied' ? '业务资料已更新' : '已取消变更'))
      await refresh().catch(() => fail('已收到操作结果，但未能刷新资料，请重新加载页面。'))
    } catch (e) {
      fail(e.message)
      // A lost response or another open tab can leave the local ticket behind.
      // Read the recorded decision without replaying the mutation.
      const history = await request('/api/ai/chats', { order: '@agent', thread: h.thread, lab }).catch(
        () => null,
      )
      const turn = history?.items?.find((x) => x.operation?.ticket === ticket)
      const recorded = turn?.operation
      if (recorded && ['applied', 'cancelled'].includes(recorded.status)) {
        updateTicket(recorded.status, recorded.message, {
          riskImpact: turn.riskImpact,
          clarification: turn.clarification,
        })
        fail('')
        toast('已核对历史记录，操作' + operationStates[recorded.status])
      }
      await refresh().catch(() => {})
    } finally {
      setDecision(null)
    }
  }
  async function submit(kind, params, rev) {
    if (busy || decision || s.rev !== rev) return
    const confirmText =
      kind === 'event'
        ? '确认在演练中应用「' + params.target + ' · ' + params.kind + '」并生成调度提案？'
        : kind === 'solve'
          ? s.proposal
            ? '确认替换当前待审草案并重新计算？'
            : '按试算条件生成待审批调度草案？'
          : '将当前方案保存至客户报价记录？'
    if (!window.confirm(confirmText)) return
    wait('正在核对业务状态…')
    try {
      const next = await act(kind, { ...params, rev, snapshotHour: s.hour })
      if (kind === 'quote') {
        toast('已保存报价草案')
        display('customer', { quote: next.quotes[0] })
      } else display('plans')
    } catch (e) {
      fail(e.message)
    } finally {
      wait('')
    }
  }
  if (!visible) return null
  if (!desk.ready)
    return (
      <div className="panel desk-restore" role="status">
        {desk.saveError ? (
          <>
            {desk.saveError}
            <button className="link" onClick={desk.retrySave}>
              重新加载
            </button>
          </>
        ) : (
          <>
            <Busy />
            正在恢复工作台…
          </>
        )}
      </div>
    )
  const locked = !!busy || !!decision || !!modal || !!picker || !!current.forking
  const startOrder = (target) => {
    setPicker('')
    // Selecting an order always starts an independent thread, even for a repeat order.
    // Only a pristine general tab may be replaced. A typed draft stays with its own tab.
    if (!desk.add({ oid: target }, true)) return
    requestAnimationFrame(() => {
      if (window.matchMedia('(max-width: 920px)').matches)
        input.current?.closest('.ai-chat')?.scrollIntoView({ block: 'start' })
      else input.current?.focus({ preventScroll: true })
    })
  }
  const linkedGo = (page, ctx = {}) => {
    if (page === 'ai' && ctx.order) desk.route(ctx.order, ctx)
    else go(page, ctx)
  }
  return (
    <div className="ai-root ai-workspace decision-desk">
      <section className="panel ai-chat">
        <ConversationHistory
          {...{ request, lab, s, current, revision }}
          scenario={s.scenario}
          open={historyOpen}
          close={() => toggleHistory(false)}
          select={history}
          isBusy={(value) =>
            desk.tabs.some((t) => t.thread === value && (t.busy || t.decision || t.forking || t.paging))
          }
          onRename={(entry) => {
            for (const t of desk.tabs) {
              if (t.thread === entry.thread) patch(t.id, { title: entry.title })
              if (t.reference?.thread === entry.thread)
                patch(t.id, { reference: { thread: entry.thread, title: entry.title } })
            }
          }}
          onDelete={(entry) => desk.discard(entry.thread)}
          onReference={(entry) => {
            patch(id, { reference: { thread: entry.thread, title: entry.title }, error: '' })
            requestAnimationFrame(() => input.current?.focus())
          }}
        />
        <div className="desk-conversation">
          <ConversationTabs
            s={s}
            desk={desk}
            historyOpen={historyOpen}
            memoryOpen={memoryOpen}
            onHistory={() => toggleHistory((x) => !x)}
            onMemory={() => toggleMemory(true)}
          />
          <div
            key={'messages-' + id}
            className="ai-feed"
            id="active-conversation"
            role="tabpanel"
            aria-labelledby={id}
            ref={scroll}
            aria-live="polite"
            onScroll={(e) =>
              positions.current.set(id, { top: e.currentTarget.scrollTop, last: active, busy })
            }
          >
            {current.hasMore && (
              <div className="turn-page">
                <button className="link" onClick={earlier} disabled={current.paging}>
                  {current.paging ? '正在读取…' : '加载更早的消息'}
                </button>
              </div>
            )}
            {!items.length && !busy && (
              <Welcome o={o} onSuggestion={suggest} report={canEdit && progressPrompt(s, o)} draft={text} />
            )}
            {items.map((h) => (
              <Answer
                key={h.messageId || h.at + h.thread + h.question}
                branch={branch}
                {...{ h, s, open, submit, lab, toast, canEdit, decide, decision }}
                go={linkedGo}
                busy={locked}
                onChoice={h === followUp && online ? (option) => send({ option }) : null}
              />
            ))}
            {busy && (
              <div className="desk-loading">
                {current.sendingText && <div className="ai-question">{current.sendingText}</div>}
                <div className="ai-inline ai-wait">
                  <Busy />
                  {busy}
                </div>
              </div>
            )}
          </div>
          <div className="ai-bottom" key={'composer-' + id}>
            {review && (
              <div className="conversation-review">
                <button
                  className="link"
                  onClick={() => {
                    patch(id, { review: null })
                    open(review.name, review.ctx)
                  }}
                >
                  {review.name === 'edit'
                    ? '核对已提取的资料'
                    : review.name === 'customer'
                      ? '查看报价草案'
                      : '查看调度提案'}
                  <ArrowRight size={14} />
                </button>
                <button aria-label="收起提示" onClick={() => patch(id, { review: null })}>
                  <X size={15} />
                </button>
              </div>
            )}
            <Alert text={error} />
            {desk.saveError && (
              <div className="desk-save-error" role="alert">
                {desk.saveError}
                <button className="link" onClick={desk.retrySave}>
                  重试保存
                </button>
              </div>
            )}
            {reference && (
              <div className="turn-reference">
                <Quote size={14} />
                <span>本次参考 · {reference.title}</span>
                <button
                  aria-label="移除对话引用"
                  disabled={locked}
                  onClick={() => patch(id, { reference: null, error: '' })}
                >
                  <X size={14} />
                </button>
              </div>
            )}
            <div className="ai-compose">
              <textarea
                ref={input}
                aria-label="输入运输需求"
                maxLength={2400}
                rows={3}
                placeholder={
                  followUp && !intent
                    ? followUp.clarification.options?.length
                      ? '选择上方选项，或输入你的具体要求…'
                      : '输入补充信息，继续本次请求…'
                    : !o
                      ? '查货品、改班次、问报价，或粘贴客户消息…'
                      : availableOrder(o)
                        ? '查询或修改这笔订单，也可以粘贴客户原话…'
                        : '查询这笔订单的运输、报价或异常记录…'
                }
                value={text}
                disabled={locked}
                onChange={(e) => {
                  edit(e.target.value)
                  if (!oid && intent) mode('')
                  fail('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <div className="ai-between">
                {online ? (
                  <div className="desk-indicator">
                    <i className={ai.verified ? 'online' : ''} />
                    {provider}
                    {!ai.verified && ' · 待验证'}
                    {o && (
                      <select
                        aria-label="本单任务"
                        value={intent}
                        onChange={(e) => mode(e.target.value)}
                        disabled={locked}
                      >
                        <option value="">自动识别</option>
                        {['decision', 'risk', 'quote'].map((k) => (
                          <option key={k} value={k}>
                            {roles[k]}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                ) : (
                  <small>{admin ? '连接后即可发送' : '请联系管理员连接 AI 服务'}</small>
                )}
                {online ? (
                  <button className="btn primary" onClick={() => send()} disabled={!text.trim() || locked}>
                    <Send size={15} />
                    发送
                  </button>
                ) : (
                  admin && (
                    <button className="btn primary" onClick={routeToConnection} disabled={locked}>
                      <PlugZap size={16} />
                      连接 AI 服务
                    </button>
                  )
                )}
              </div>
            </div>
            <div className="desk-foot">
              {isAdmin && <BatchImport {...{ s, request, sync, toast, ai, go, open }} draft={text} />}
              {!o && (
                <button className="desk-find-order" onClick={() => setPicker('order')} disabled={locked}>
                  <Search size={14} />
                  搜索订单
                </button>
              )}
              <button onClick={() => open('edit', { type: 'order' })} disabled={locked}>
                <FilePlus2 size={14} />
                新建订单
              </button>
              {online && <span>发给 {provider} 分析，业务变更需确认</span>}
            </div>
          </div>
        </div>
      </section>
      <DecisionContext
        key={'context-' + id}
        selection={current.selection}
        onChoose={setField('selection')}
        start={startOrder}
        {...{ s, o, open, lab, canEdit }}
        go={linkedGo}
        item={active?.order === o?.id ? active : null}
      />
      {memoryOpen && (
        <ConversationMemory
          {...{ request, lab, current, revision }}
          order={o}
          scenario={s.scenario}
          close={() => toggleMemory(false)}
          onLocate={(matchId) => history({ thread, order: oid, matchId })}
        />
      )}
      {picker === 'order' && (
        <Modal title="选择订单开始新对话" onClose={() => setPicker('')}>
          <div className="decision-context dc-mobile">
            <OrderDirectory s={s} autoFocus start={startOrder} />
          </div>
        </Modal>
      )}
      {modal?.choice && (
        <OrderPicker
          s={s}
          choice={modal.choice}
          close={() => dialog(null)}
          select={(target) => send({ explicit: target, intake: modal.choice })}
        />
      )}
    </div>
  )
}
