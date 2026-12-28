import React, { useEffect, useState } from 'react'
import {
  Plus,
  CloudUpload,
  ClipboardCopy,
  Download,
  LockKeyhole,
  Trash2,
  BrainCircuit,
  Network,
  Route,
  Snowflake,
  Search,
  ChevronRight,
  FlaskConical,
  Building2,
} from 'lucide-react'
import { BusinessProfile, ProfileLink, orderPriorities } from './BusinessProfile'
import {
  money,
  num,
  sim,
  Mode,
  parts,
  get,
  Badge,
  Table,
  Empty,
  hasRisk,
  od,
  modes,
  Modal,
  Field,
  Tabs,
  pathNames,
  ListPager,
} from './ui'
import {
  corridorPlan,
  allocate,
  cargoIssues,
  physical,
  fixedBatch,
  capacityLimit,
  NO_CAPACITY,
  previewPool,
  pricingMode,
  billedDays,
  legCost,
  rateUnit,
} from './engine'
import {
  CargoFields,
  CargoLink,
  CargoDisplay,
  Capacity,
  CargoFilter,
  cargoSize,
  matchesCargo,
  extractedSpecs,
  updateSpecs,
  cargoPayload,
  TripDuration,
  VehiclePricing,
  durationLabel,
} from './Cargo'
import './operations.css'
import { Telemetry } from './Telemetry'
import { ReplanButton } from './Replan'
import { quoteBatches } from './CustomerQuote'

function SourceNote({ source, lab = false }) {
  if (!source) return null
  const [prefix, ...body] = source.split(' · ')
  const fromCatalog = ['团队仿真', '自建批测', '参数生成', '多路径仿真', '自建模拟'].includes(prefix)
  const fromBatch = ['自建合单模拟订单', '自建整车包价，同规格鲜切花允许合运'].includes(source)
  const fromRush = source.startsWith('模拟竞争插单 ')
  const sample = fromCatalog || fromBatch || fromRush
  let note = fromCatalog ? body.join(' · ').replace(' 模拟报价', ' 报价') : source
  if (prefix === '多路径仿真') note = '鲜切花跨境运输委托'
  if (fromRush) note = '加急委托'
  if (fromBatch)
    note = source.startsWith('自建整车包价') ? '整车包价，同规格鲜切花允许合运' : '鲜切花合运委托'
  return (
    <div className="ops-source">
      <p>{lab || !sample ? source : note}</p>
      {sample && !lab && <small>资料来自内置样本，实际履约条件需与委托方和承运商核实。</small>}
    </div>
  )
}

// Legacy templates included an internal cost comparison after the customer copy.
const customerCopy = (q) => q.reply.replace(/原方案比新期限晚 [\d.]+ 天，运输成本变化 ¥[+\-,.\d]+。$/, '')
function QuoteLinks({ quote, open, go, canChat }) {
  const draft = () =>
    go('ai', {
      role: 'quote',
      order: quote.order,
      quote: quote.id,
      prompt: [
        '请为订单 ' + quote.order + ' 撰写简洁的客户报价回复，依据以下已保存的报价单 ' + quote.id + '。',
        '客户总价 ' +
          money(quote.total) +
          '。运输安排为 ' +
          quoteBatches(quote)
            .map(
              ({ batch, q, legs }) =>
                (quote.planId ? '批次 ' + batch + ' 共 ' + q + ' 箱，' : '') +
                legs.map((r) => r.a + '至' + r.b + '（' + r.mode + '）').join('、'),
            )
            .join('。') +
          '。',
        '预计从提货基准日起 ' + num(quote.day) + ' 天送达。',
        quote.pending?.length ? '运力尚待确认，仅作预估，请勿承诺交期。' : '请说明实际安排以最终订舱为准。',
        '请核对最新订单与报价记录是否一致，若有变化先提醒我。保留报价总额，不披露采购成本、加价和内部备注。',
      ].join('\n'),
    })
  return (
    <>
      <button type="button" className="btn small soft" onClick={() => open('customer', { quote })}>
        客户预览
      </button>
      {canChat && (
        <button type="button" className="btn small" onClick={draft}>
          <BrainCircuit /> AI 撰写客户回复
        </button>
      )}
    </>
  )
}

function ApprovedCosts({ s, o }) {
  const [data, update] = useState()
  const [error, fail] = useState('')
  const assigned = s.plan?.costs?.[o.id] != null
  useEffect(() => {
    if (!assigned) return
    const controller = new AbortController()
    fail('')
    fetch('/api/monitor/' + encodeURIComponent(o.id), { signal: controller.signal, cache: 'no-store' })
      .then(async (r) => {
        const value = await r.json()
        if (!r.ok) throw Error(value.detail || '读取分段成本失败')
        if (value.scenario !== s.scenario || value.order !== o.id || value.plan !== s.plan.id)
          throw Error('调度版本已变化，请刷新后查看。')
        if (!controller.signal.aborted) update(value)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [assigned, s.scenario, s.plan?.id, o.id])
  if (!assigned) return <Empty>批准调度后可查看分段运输成本</Empty>
  if (error)
    return (
      <div role="alert" className="hint warn">
        {error}
      </div>
    )
  if (!data || data.order !== o.id || data.plan !== s.plan.id) return <small>正在核对运输成本…</small>
  return (
    <div className="stack">
      <div className="row between">
        <b>已批准的运输成本</b>
        <b>{money(data.cost)}</b>
      </div>
      <Table
        heads={['批次', '承运商 / 班次', '运输区段', '箱数', '分摊金额']}
        rows={data.segments.map((r) => (
          <tr key={r.batch + '-' + r.leg}>
            <td>{r.batch}</td>
            <td>
              {r.carrier} · {r.id}
              {r.billing === 'vehicle_day' && (
                <div className="cargo-display">
                  整车 {money(r.rate)}/天 × {r.billableDays} 天 = {money(r.charge)}
                </div>
              )}
            </td>
            <td>{od(r)}</td>
            <td>{r.q}</td>
            <td>{money(r.cost)}</td>
          </tr>
        ))}
      />
      <small>
        费用取自已批准的调度方案。按箱计费按实装箱数核算，按批计费按箱数分摊。
        {data.segments.some((r) => r.billing === 'vehicle_day') &&
          '整车按天计费时，拼车费用按各单重量占比和容积占比中的较大值作为分摊权重，均未填写时按箱数分摊。'}
      </small>
    </div>
  )
}
function download(filename, body, type = 'application/json') {
  const link = document.createElement('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([body], { type }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}
function Lookup({ value, set, placeholder }) {
  return (
    <div className="lookup">
      <Search size={16} />
      <input placeholder={placeholder} value={value} onChange={(e) => set(e.target.value)} />
    </div>
  )
}
const cut = (rows, page) => {
  const start = Math.min(page - 1, Math.max(0, Math.ceil(rows.length / 12) - 1)) * 12
  return rows.slice(start, start + 12)
}
const search = (r, q) =>
  [
    r.id,
    r.name,
    r.goods,
    r.a,
    r.b,
    r.addr,
    r.mode,
    r.productId,
    r.carrierId,
    r.clientId,
    r.owner,
    ...(r.conditions || []),
    ...(r.capabilities || []),
  ]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase())
const labels = { order: '订单', resource: '运输服务', client: '客户', product: '货品', carrier: '承运商' }
const transport = [...modes, '装卸', '仓储', '等待']
const fields = {
  product: [['name', '货品名称']],
  carrier: [['name', '承运商名称']],
  order: [
    ['name', '客户名称', 'clients'],
    ['goods', '品类'],
    ['a', '提货节点', 'nodes'],
    ['b', '交付节点', 'nodes'],
    ['q', '箱数', 'number'],
    ['t', '送达期限（D+天）', 'number'],
    ['receiver', '收货人', 'optional'],
    ['preference', '本单客户偏好（选填）', 'preference'],
    ['split', '允许拆单', 'bool'],
    ['merge', '允许合单', 'bool'],
  ],
  resource: [
    ['name', '承运商'],
    ['mode', '运输方式', transport],
    ['a', '起始节点', 'nodes'],
    ['b', '终到节点', 'nodes'],
    ['t', '运输天数', 'number'],
    ['depart', '发车日 D+（空为随到随发）', 'number'],
    ['type', '来源', ['临时采购', '自有', '长期协议']],
    ['pending', '运力待确认', 'bool'],
    ['share', '允许共享班次', 'bool'],
  ],
  client: [
    ['name', '客户名称'],
    ['addr', '常用地址', 'optional'],
    ['level', '客户等级', ['自动', 'A', 'B', 'N', 'C']],
    ['limit', '信用额度（元）', 'number'],
    ['num', '历史单量', 'number'],
    ['amount', '累计成交额', 'number'],
    ['due', '应收款', 'number'],
    ['paid', '已收款', 'number'],
    ['date', '付款到期日', 'date'],
  ],
}
export function Editor({
  s,
  context,
  close,
  toast,
  request,
  act,
  go,
  canEdit,
  canChat,
  isAdmin,
  ai,
  lab = false,
}) {
  const { type, id } = context,
    orig = get(s[type + 's'], id)
  function forCustomer(current, next, changes) {
    if (
      type === 'order' &&
      current.name &&
      current.name.trim() !== next.name?.trim() &&
      changes?.preference == null
    )
      return { ...next, preference: '' }
    return next
  }
  const [form, setForm] = useState(() => {
    const initial =
      {
        order: { merge: true },
        resource: {
          mode: '公路',
          type: '临时采购',
          pending: true,
          billing: 'vehicle_day',
          vehicleCount: 1,
        },
        client: { level: '自动', limit: 100000, amount: 0, num: 0, due: 0, paid: 0 },
      }[type] || {}
    if (orig) {
      const base =
        type === 'resource'
          ? {
              p: orig.baseP ?? orig.p,
              t: orig.baseT ?? orig.t,
              billing: pricingMode(orig),
            }
          : {}
      return forCustomer(orig, { ...initial, ...orig, ...base, ...context.fields }, context.fields)
    }
    const patch = { ...context.fields }
    if (type === 'resource' && context.fromIntake && patch.p != null && !patch.billing)
      patch.billing = patch.unit ? 'box' : 'batch'
    return updateSpecs(s, type, initial, patch)
  })
  const [text, write] = useState(context.fromIntake ? context.fields?.source || '' : ''),
    [note, show] = useState(context.fromIntake ? '已从原文提取，请核对并补充缺失项目后保存。' : ''),
    [error, fail] = useState(''),
    [parsing, working] = useState(false)
  const nodes = [...new Set(s.resources.flatMap((r) => [r.a, r.b]))]
  function patchForm(changes, refresh = false) {
    setForm((f) => forCustomer(f, updateSpecs(s, type, f, changes, refresh), changes))
  }
  function set(key, v) {
    patchForm({ [key]: v })
  }
  const exclusive = type === 'order' && form.conditions?.includes('专车')
  const daily = type === 'resource' && form.billing === 'vehicle_day'
  const inputs = fields[type]
  const requireCapacity = type === 'resource'
  const booked = type === 'resource' && id && s.plan?.parts?.some((part) => part.legs.includes(id))
  async function parse() {
    if (!ai?.configured || !text.trim() || !canEdit || parsing) return
    working(true)
    fail('')
    show('')
    try {
      const p = await request('/api/ai/parse', { text: text.trim(), hour: s.hour })
      if (p.engine !== 'model') throw Error('模型未返回有效结果，已保留原表单。请检查模型设置或手动填写。')
      if (p.kind === 'unknown' || (p.kind !== type && !(p.kind === 'update' && orig && type === 'order')))
        throw Error('消息内容与当前表单不符。改量或改期请在原订单中提取。')
      if (p.deltaQ != null || p.deltaT != null) {
        if (!orig || type !== 'order') throw Error('请先选择需变更的订单。')
        if (p.deltaQ != null) p.q = orig.q + p.deltaQ
        if (p.deltaT != null) p.t = orig.t + p.deltaT
      }
      if (type === 'resource' && p.p != null && !p.billing) p.billing = p.unit ? 'box' : 'batch'
      if (booked && ((p.billing && p.billing !== pricingMode(orig)) || (p.mode && p.mode !== orig.mode)))
        throw Error('本班次已有调度安排，不能直接更改运输方式或计费方式。请新建班次。')
      if (type === 'resource' && id && p.vehicleCount > 1) throw Error('这条报价含多辆车，请用新建班次录入。')
      const changes = [...fields[type], ...extractedSpecs(type)].filter(
        ([k]) => (p[k] != null || (k === 'depart' && p[k] === null)) && !(k === 'vehicleCount' && id),
      )
      if (!changes.length) throw Error('模型未提取到可填写的字段，请核对消息内容。')
      patchForm({ ...Object.fromEntries(changes.map(([k]) => [k, p[k]])), source: text })
      show(
        '已提取' +
          changes
            .map(([k, label]) =>
              k !== 'depart' ? label : p.depart == null ? '随到随发' : '发车日 D+' + p.depart,
            )
            .join('、') +
          '。请核对后保存。',
      )
    } catch (e) {
      fail(e.message || '提取失败，请稍后重试或手动填写。')
    } finally {
      working(false)
    }
  }
  async function submit(e) {
    e.preventDefault()
    const p = { id, source: form.source || '', ...cargoPayload(type, form) }
    for (const [k, n, t] of inputs)
      p[k] =
        t === 'bool'
          ? !!form[k]
          : t === 'number'
            ? form[k] === '' || form[k] == null
              ? null
              : Number(form[k])
            : (form[k] ?? '')
    if (exclusive) p.merge = false
    if (daily && !id) p.vehicleCount = Number(form.vehicleCount)
    const next = await act(type, p)
    close()
    toast(p.vehicleCount > 1 ? '已新增 ' + p.vehicleCount + ' 辆车的独立班次' : '已保存' + labels[type])
    if (type === 'order') go('routes', { order: id || next.orders.at(-1).id })
    if (type === 'resource' && context.forOrder) go('routes', { order: context.forOrder })
  }
  async function remove() {
    if (confirm('确认删除此' + labels[type] + '？')) {
      await act('delete', { kind: type, id })
      close()
    }
  }
  return (
    <Modal title={(id ? '编辑' : '新建') + labels[type]} sub={id} onClose={close}>
      <form className="stack" onSubmit={submit}>
        {['order', 'resource'].includes(type) &&
          canChat &&
          (ai?.configured ? (
            <div className="ops-extract">
              <textarea
                rows={2}
                maxLength={4000}
                disabled={parsing}
                value={text}
                onChange={(e) => {
                  write(e.target.value)
                  show('')
                  fail('')
                }}
                placeholder={type === 'order' ? '粘贴客户询价或订单变更消息' : '粘贴承运商的运输报价'}
              />
              <div className="row wrap">
                <button
                  type="button"
                  className="btn small soft"
                  disabled={!text.trim() || parsing}
                  onClick={parse}
                >
                  <BrainCircuit />
                  {parsing ? '模型提取中…' : '用 AI 提取字段'}
                </button>
                <small className="flex1" role="status">
                  {note || '点击提取后，消息将发送至已配置的模型。'}
                </small>
              </div>
              {error && (
                <div className="hint warn" role="alert">
                  {error}
                </div>
              )}
            </div>
          ) : (
            <div className="ops-manual">
              <small>请手动填写。配置模型后可从业务消息提取字段。</small>
              {isAdmin && (
                <button type="button" className="link" onClick={() => go('settings')}>
                  连接 AI 服务
                </button>
              )}
            </div>
          ))}
        <CargoLink {...{ s, type, form, set }} refresh={() => patchForm({}, true)} />
        <div className="fields">
          {inputs.map(([k, label, t]) =>
            k === 't' && type === 'resource' ? (
              <TripDuration key={k} {...{ form, set }} />
            ) : t === 'bool' ? (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={k === 'merge' && exclusive}
                  checked={k === 'merge' && exclusive ? false : !!form[k]}
                  onChange={(e) => set(k, e.target.checked)}
                />
                {k === 'merge' && exclusive ? '专车不可合运' : label}
              </label>
            ) : (
              <Field label={k === 'depart' && form.share ? '发车日 D+（拼车必填）' : label} key={k}>
                {t === 'preference' ? (
                  <select value={form[k] || ''} onChange={(e) => set(k, e.target.value)}>
                    <option value="">客户未明确</option>
                    {Object.entries(orderPriorities).map(([key, text]) => (
                      <option key={key} value={key}>
                        {text}
                      </option>
                    ))}
                  </select>
                ) : Array.isArray(t) ? (
                  <select
                    value={form[k]}
                    disabled={k === 'mode' && booked}
                    onChange={(e) => set(k, e.target.value)}
                  >
                    {t.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={form[k] ?? ''}
                    list={t === 'clients' || t === 'nodes' ? t : undefined}
                    onChange={(e) => set(k, e.target.value)}
                    type={t === 'number' || t === 'date' ? t : 'text'}
                    min={k === 'q' || (k === 't' && type === 'order') ? 1 : 0}
                    step={type === 'client' && k !== 'num' ? 0.01 : 1}
                    required={t !== 'optional' && t !== 'date' && (k !== 'depart' || form.share)}
                  />
                )}
              </Field>
            ),
          )}
          {type === 'carrier' && (
            <Field label="默认日单价（元/车·天）">
              <input
                type="number"
                min={1}
                step={1}
                max={10000000}
                placeholder="可在班次中另行报价"
                value={form.dailyRate ?? ''}
                onChange={(e) => set('dailyRate', e.target.value)}
              />
            </Field>
          )}
        </div>
        <CargoFields {...{ type, form, set, requireCapacity }} />
        {type === 'resource' && (
          <VehiclePricing
            {...{ form, set }}
            newService={!id}
            available={1200 - s.resources.length}
            locked={booked}
          />
        )}
        <datalist id="clients">
          {s.clients.map((c) => (
            <option key={c.name} value={c.name} />
          ))}
        </datalist>
        <datalist id="nodes">
          {nodes.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <SourceNote source={form.source} lab={lab} />
        <div className="actions">
          {id && isAdmin && (
            <button type="button" onClick={remove} className="link danger" style={{ marginRight: 'auto' }}>
              <Trash2 />
              删除
            </button>
          )}
          <button className="btn" type="button" onClick={close}>
            取消
          </button>
          <button disabled={!canEdit || parsing} className="btn primary">
            {type === 'order' ? '保存并规划' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function ImportDialog({ s, close, act, isAdmin, toast, go }) {
  const [file, load] = useState()
  const [error, fail] = useState('')
  const [saving, setSaving] = useState(false)
  function selectFile(next) {
    fail('')
    load(next)
  }
  async function submit() {
    if (!file || !isAdmin || saving) return
    if (!confirm('将替换导入工作区的订单、客户、货品、承运商、运力及已有调度记录。确定导入？')) return
    setSaving(true)
    fail('')
    try {
      const result = await act('import', { text: await file.text() })
      const pending = result.resources.filter((r) => r.pending).length
      toast(
        '已导入 ' +
          result.orders.length +
          ' 笔订单和 ' +
          result.resources.length +
          ' 条运输报价，' +
          pending +
          ' 条运力待确认',
      )
      go('orders')
    } catch (e) {
      fail(e.message || '导入失败，请核对文件格式和编码。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title="导入与导出" onClose={close}>
      <div className="stack">
        <p>支持 UTF-8 编码的询价与运输报价 CSV，或智联运导出的 JSON 业务资料。</p>
        <div className="hint">
          <b>整车按天计费请下载 21 列模板。</b>{' '}
          客户询价需填写货品，运输报价需填写运输方式。舱位状态仅「已确认」可用于正式调度，留空按待确认处理。
          <details>
            <summary>查看填写说明</summary>
            <p>
              每行填写一笔客户询价或一段运输报价。业务消息仅作原文留存，请将品类、价格、时效和运输条件填入对应列。
            </p>
            <p>
              19 列和 21
              列模板中，询价填每箱重量、每箱体积及特殊发运条件，报价填最大载重、最大容积及支持条件。重量单位为
              kg，体积为 m³。填写载重和容积后，运输报价的箱数留空。多项条件用 | 分隔，如“防潮|易碎”。
            </p>
            <p>
              询价的运输要求填「全程冷藏」或「常温」，报价的运输承诺填「提供冷藏」「不提供冷藏」或「常温」。
            </p>
            <p>
              运输方式可选公路、铁路、航空、海运、装卸、仓储或等待。舱位状态可填已确认、待确认或未确认。13
              列和 19 列模板按本段整批运费填写。
            </p>
            <p>
              21
              列模板中，计费方式可填「整车按天」「按批」「按箱」。公路整车按天时，填写车辆数和每车日单价，载重与容积均按每车填写。计费单价以整数元填写。
            </p>
          </details>
        </div>
        <label
          className="uploadZone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            if (!saving) selectFile(e.dataTransfer.files[0])
          }}
        >
          <CloudUpload />
          {file ? file.name : '点击或拖放 CSV / JSON 文件'}
          <input
            type="file"
            accept=".csv,.json"
            disabled={saving}
            onChange={(e) => selectFile(e.target.files[0])}
            hidden
          />
        </label>
        {error && (
          <div role="alert" className="hint warn">
            {error}
          </div>
        )}
        <div className="row wrap">
          <a className="btn" href="/api/sample-vehicles" download="询价与运输报价-含车辆计费.csv">
            <Download />
            车辆计费模板 · 21 列
          </a>
          <a className="btn" href="/api/sample" download="询价与运输报价模板.csv">
            <Download />
            基础模板 · 13 列
          </a>
          <a className="btn" href="/api/sample-cargo" download="询价与运输报价-含货品规格.csv">
            <Download />
            含货品规格模板 · 19 列
          </a>
          <button
            className="btn"
            onClick={() =>
              download(
                '智联运-业务资料-' + s.rev + '.json',
                JSON.stringify(
                  {
                    snapshotExport: true,
                    companyManual: s.companyManual,
                    orders: s.orders,
                    resources: s.resources,
                    clients: s.clients,
                    products: s.products || [],
                    carriers: s.carriers || [],
                    locations: s.locations,
                    sampleData: s.scenario !== 'custom' || !!s.sampleData,
                  },
                  null,
                  2,
                ),
              )
            }
          >
            <Download />
            导出当前业务数据
          </button>
          <button disabled={!isAdmin || !file || saving} className="btn primary" onClick={submit}>
            {saving ? '正在核对资料…' : '导入业务资料'}
          </button>
        </div>
        <small>
          导出内容包含当前订单、运力、客户、货品、承运商、节点及各类画像的人工设置和内部备注。请妥善保管文件。重新导入时按当前有效值建档，历史调度、报价记录和单证需另行保留。
        </small>
      </div>
    </Modal>
  )
}

function Batch({ s, ids, open, close, act, toast }) {
  const jobs = s.orders
    .filter((o) => ids.includes(o.id))
    .map((o) => ({
      ...o,
      earliest: Math.ceil(Math.max(s.hour, o.readyAt || 0)) / 24,
    }))
  const unavailable = jobs.find((o) => o.lock || o.cancel || ['transit', 'delivered'].includes(o.phase))
  const pool = previewPool(s, ids).filter((r) => !r.closed && !r.pending)
  const [kind, set] = useState(ids.length === 1 ? 'direct' : 'corridor')
  const available = pool.filter((r) => !fixedBatch(r) && jobs.every((o) => o.a === r.a && o.b === r.b))
  const [services, choose] = useState(available.slice(0, 2).map((r) => r.id))
  const rs = available.filter((r) => services.includes(r.id))
  const corridor = kind === 'corridor' && !unavailable ? corridorPlan(jobs, pool) : null
  const split =
    !unavailable && kind === 'direct' && rs.length && jobs.length <= 10 ? allocate(jobs, rs) : null
  const manual =
    corridor?.batch?.map(({ o, x }) => ({ order: o.id, q: o.q, legs: x.legs.map((r) => r.id) })) ||
    split?.list?.flatMap((col, i) =>
      col.flatMap((q, j) => (q ? [{ order: jobs[i].id, q, legs: [rs[j].id] }] : [])),
    )
  async function tryPlan() {
    if (s.proposal && !window.confirm('确认用本次联合配载方案替换待审提案 ' + s.proposal.id + '？')) return
    await act('solve', { orderIds: ids, manual })
    open('plans', { orderIds: ids })
  }
  return (
    <Modal
      title="联合配载试算"
      sub="按所选订单新增的运费估算，已占用的共享班次不重复收取整车或整批费用。提交时将重新校验班期与运力。"
      onClose={close}
    >
      <div className="stack">
        <Tabs
          items={[
            ['corridor', '跨线路整单合运'],
            ['direct', '同线路拆单合运'],
          ]}
          value={kind}
          onChange={set}
        />
        <div className="ops-jobs">
          {jobs.map((o) => (
            <div key={o.id}>
              <b>
                {o.id} · {o.goods} · {o.q} 箱
              </b>
              <CargoDisplay row={o} />
            </div>
          ))}
        </div>
        {kind === 'direct' && (
          <div className="stack">
            <small>
              选择 1–2 个直达服务，最多 10 单。拼车需同温区、支持各单发运条件且有足够的载重与容积。
            </small>
            {available.map((r) => {
              const issues = [...new Set(jobs.flatMap((o) => cargoIssues(o, r, 1)))]
              return (
                <label key={r.id}>
                  <input
                    type="checkbox"
                    checked={services.includes(r.id)}
                    onChange={(e) =>
                      choose(
                        e.target.checked ? [...services, r.id].slice(-2) : services.filter((x) => x !== r.id),
                      )
                    }
                  />
                  {r.name} · {r.id}　{money(r.p)} / {rateUnit(r)}
                  {pricingMode(r) === 'vehicle_day' && (
                    <small>
                      {' '}
                      × {billedDays(r)} 天 · {r.prepaid ? '整车费已计' : '每车 ' + money(legCost(r, 1))}
                    </small>
                  )}
                  {(!r.share || r.depart == null) && <small> · 独立班次</small>}
                  <Capacity row={r} detail />
                  {issues.length > 0 && <small className="danger">部分订单受限 · {issues.join('、')}</small>}
                </label>
              )
            })}
          </div>
        )}
        {manual ? (
          <>
            <h2>
              {money(corridor?.p ?? split.p)} {corridor?.limited && <Badge tone="orange">搜索已达上限</Badge>}
            </h2>
            {manual.map((p, i) => (
              <div key={i} className="hint">
                {p.order} · {p.q} 箱<br />
                {cargoSize(get(jobs, p.order), p.q)} {pathNames(s, p)}
              </div>
            ))}
            <button className="btn primary" onClick={tryPlan}>
              提交复核并生成提案
            </button>
          </>
        ) : (
          <div className="hint warn" role="alert">
            {unavailable
              ? unavailable.id + ' 已锁定、取消或启运，无法参与整单配载试算。'
              : corridor?.error ||
                split?.error ||
                (!available.length
                  ? NO_CAPACITY
                  : jobs.length > 10
                    ? '单次试算最多选择 10 笔订单。'
                    : '当前组合不能全部安排，请核对班期、拆单与合单许可、载重、容积及发运条件。')}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function Orders({ s, open, context, go, act, isAdmin, canEdit, toast }) {
  const [q, searchFor] = useState(context.order || context.search || ''),
    [filter, set] = useState(context.filter || 'all'),
    [page, setPage] = useState(1),
    [ids, select] = useState([]),
    [batch, toggle] = useState(false),
    [spec, changeSpec] = useState('')
  const items = [
    ['all', '全部订单'],
    ['pending', '待调度'],
    ['planned', '已调度'],
    ['transit', '在途'],
    ['risk', '异常'],
    ['delivered', '已送达'],
    ['cancelled', '已取消'],
  ]
  const match = (o, k) =>
    k === 'all' || o.status === k || (k === 'transit' && o.phase === 'transit' && !o.cancel)
  const rows = s.orders.filter((o) => search(o, q) && match(o, filter) && matchesCargo(o, spec)),
    shown = cut(rows, page)
  const detail = (order) => open('info', { order })
  return (
    <div className="stack">
      <Tabs
        value={filter}
        items={items.map(([k, n]) => [k, n, s.orders.filter((o) => match(o, k)).length])}
        onChange={(k) => {
          set(k)
          setPage(1)
        }}
      />
      <section className="panel ops-order-list">
        <div className="row wrap pad between">
          <div className="row wrap">
            <Lookup
              value={q}
              set={(v) => {
                searchFor(v)
                setPage(1)
              }}
              placeholder="订单号、客户、货物或城市"
            />
            <CargoFilter
              rows={s.orders}
              value={spec}
              set={(v) => {
                changeSpec(v)
                setPage(1)
              }}
            />
          </div>
          <div className="row wrap">
            {ids.length > 0 && (
              <>
                <button className="link" onClick={() => select([])}>
                  清空已选 {ids.length} 单
                </button>
                <button className="btn" disabled={!canEdit} onClick={() => toggle(true)}>
                  {ids.length === 1 ? '拆单试算' : '联合配载'}
                </button>
              </>
            )}
            <button
              className="btn primary"
              disabled={ids.length === 1 && !canEdit}
              onClick={() =>
                ids.length === 1 ? open('replan', { order: ids[0] }) : open('plans', { orderIds: ids })
              }
            >
              <Network />
              {ids.length === 1
                ? '重新规划此单'
                : ids.length
                  ? '选单调度'
                  : s.proposal
                    ? '查看提案'
                    : '全池调度'}
            </button>
          </div>
        </div>
        <Table
          heads={[
            <input
              aria-label="选择本页订单"
              type="checkbox"
              checked={!!shown.length && shown.every((o) => ids.includes(o.id))}
              onChange={(e) =>
                select(
                  e.target.checked
                    ? [...new Set([...ids, ...shown.map((x) => x.id)])]
                    : ids.filter((x) => !shown.some((o) => o.id === x)),
                )
              }
            />,
            '订单号',
            '客户 / 货物',
            '起讫节点',
            '时限',
            '计划成本',
            '状态',
            '操作',
          ]}
          rows={shown.map((o) => (
            <tr key={o.id}>
              <td>
                <input
                  type="checkbox"
                  aria-label={'选择' + o.id}
                  checked={ids.includes(o.id)}
                  onChange={(e) => select(e.target.checked ? [...ids, o.id] : ids.filter((i) => i !== o.id))}
                />
              </td>
              <td>
                <button className="link" onClick={() => detail(o.id)}>
                  {o.id}
                  {o.lock && <LockKeyhole size={13} />}
                </button>
              </td>
              <td>
                {o.name} <small>{o.level} 级</small>
                <br />
                <small>
                  {o.goods} · {o.q} 箱 {o.cold && <Snowflake size={12} />}
                </small>
                <CargoDisplay row={o} />
              </td>
              <td>{od(o)}</td>
              <td>D+{o.t}</td>
              <td>{s.plan?.costs[o.id] != null ? money(s.plan.costs[o.id]) : '—'}</td>
              <td>
                <Badge v={o.status} />
              </td>
              <td>
                <div className="row">
                  <button className="link" onClick={() => detail(o.id)}>
                    详情
                  </button>
                  <button className="link" onClick={() => go('routes', { order: o.id })}>
                    路线
                  </button>
                  {parts(s, o.id).length > 0 && (
                    <button className="link" onClick={() => go('tracking', { order: o.id })}>
                      追踪
                    </button>
                  )}
                  <ReplanButton {...{ o, open, canEdit }} compact />
                </div>
              </td>
            </tr>
          ))}
        />
        <ListPager rows={rows} page={page} setPage={setPage} />
      </section>
      {batch && <Batch {...{ s, ids, act, open, toast }} close={() => toggle(false)} />}
    </div>
  )
}
export function quotablePlan(s, o, list) {
  if (
    !s.plan?.id ||
    o.cancel ||
    o.phase !== 'planned' ||
    o.issues?.length ||
    s.plan.costs?.[o.id] == null ||
    !list.length ||
    list.reduce((total, p) => total + p.q, 0) !== o.q
  )
    return false
  return list.every(
    (p) =>
      !p.waiting &&
      p.legs.length &&
      p.legs.every((rid, i) => {
        const r = get(s.resources, rid)
        const [start, end] = p.times[i]
        return (
          r &&
          !r.pending &&
          !r.closed &&
          start >= s.hour &&
          start >= (o.readyAt || 0) &&
          end - start === Math.round(r.t * 24)
        )
      }),
  )
}

export function OrderInfo({
  s,
  context,
  go,
  open,
  act,
  close,
  toast,
  canEdit,
  canChat,
  canSimulate,
  lab = false,
}) {
  const o = get(s.orders, context.order),
    [tab, set] = useState(context.tab || 'tracking')
  if (!o)
    return (
      <Modal title="订单记录" onClose={close}>
        <Empty>订单已移除</Empty>
      </Modal>
    )
  const list = parts(s, o.id),
    quotes = s.quotes?.filter((x) => x.order === o.id) || []
  const docs = s.documents?.filter((x) => x.order === o.id) || []
  const addPaper = async (e) => {
    e.preventDefault()
    await act('paper', { ...Object.fromEntries(new FormData(e.target)), id: o.id })
    toast('已记录单证状态')
  }
  return (
    <Modal
      wide
      title={o.id + '　' + o.a + ' → ' + o.b}
      sub={
        o.name +
        ' · ' +
        o.level +
        ' 级 · ' +
        o.goods +
        '　' +
        o.q +
        ' 箱 · ' +
        (o.cold ? '全程冷藏' : '常温') +
        ' · D+' +
        o.t +
        ' 内送达'
      }
      onClose={close}
    >
      <div className="stack">
        <div className="row wrap">
          <Badge v={o.status} />
          {orderPriorities[o.preference] && (
            <span>
              本单客户偏好　<b>{orderPriorities[o.preference]}</b>
            </span>
          )}
          <span>
            当前位置　<b>{o.location}</b>
          </span>
          <small>
            {o.missedConnection
              ? '已错过接续班次'
              : o.phase === 'delivered' && o.tracking
                ? '已确认签收'
                : '预计到达 ' + (o.eta != null ? sim(o.eta) : '待安排')}
          </small>
          <div className="flex1" />
          <h3>{list.length ? money(s.plan.costs[o.id]) : '待核价'}</h3>
          {canSimulate && !o.cancel && o.phase !== 'delivered' && (
            <button className="btn small" onClick={() => go('sandbox', { order: o.id })}>
              <FlaskConical />
              模拟风险
            </button>
          )}
          {!!list.length && (
            <button className="btn small" onClick={() => go('tracking', { order: o.id })}>
              在途追踪
            </button>
          )}
          {canEdit && quotablePlan(s, o, list) && (
            <button
              type="button"
              className="btn small soft"
              onClick={() => open('quote', { order: o.id, planId: s.plan.id })}
            >
              按已批方案报价
            </button>
          )}
        </div>
        <CargoDisplay row={o} detail />
        {hasRisk(o) && (
          <div className="hint warn">
            {o.issues?.length ? o.issues.join(' · ') + '　' : null}
            {o.affected.map((id) => (
              <button key={id} className="link" onClick={() => go('risks', { event: id })}>
                {get(s.events, id)?.kind} <ChevronRight />
              </button>
            ))}
          </div>
        )}
        <Tabs
          value={tab}
          onChange={set}
          items={[
            ['tracking', '运输跟踪'],
            ['telemetry', lab ? '温控与成本' : '运输成本'],
            ['papers', '单证', docs.length],
            ['quotes', '报价记录', quotes.length],
            ['origin', '业务原文'],
          ]}
        />
        {tab === 'tracking' &&
          (list.length ? (
            list.map((p, i) => (
              <div key={i} className="stack">
                <b>
                  批次 {i + 1} · {p.q} 箱　{p.waiting ? '待安排接续运输' : num(p.day) + ' 天'}
                </b>
                {p.legs.map((rid, j) => {
                  const r = get(s.resources, rid),
                    [a, b] = p.times[j],
                    reported = p.tracking,
                    label = !reported
                      ? null
                      : j < reported.started - 1
                        ? '已到站'
                        : j === reported.started - 1
                          ? reported.label
                          : '待发运',
                    value = reported
                      ? j < reported.started - 1 || ['已到站', '已签收'].includes(label)
                        ? 100
                        : 0
                      : Math.min(100, Math.max(0, Math.floor(((s.hour - a) / Math.max(b - a, 1)) * 100)))
                  return (
                    <div className="track" key={rid}>
                      <div className="row">
                        <Mode m={r.mode} />
                        {r.name} · {r.id}
                      </div>
                      <div>
                        {od(r)}
                        <br />
                        <small>
                          {sim(a)} → {sim(b)}
                        </small>
                      </div>
                      <div>
                        <small>
                          {label ||
                            (s.hour >= b ? '预计已到站' : s.hour > a ? '预计在途 ' + value + '%' : '待发运')}
                        </small>
                        {!reported && <progress value={value} max="100" />}
                      </div>
                      {lab && canEdit && (
                        <button
                          className="link"
                          onClick={() => open('inject', { type: 'capacity', target: rid })}
                        >
                          模拟异常
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ))
          ) : (
            <Empty>尚未分配运输服务</Empty>
          ))}
        {tab === 'telemetry' && (lab ? <Telemetry s={s} o={o} /> : <ApprovedCosts s={s} o={o} />)}
        {tab === 'papers' && (
          <>
            <Table
              heads={['单证', '核对状态', '备注']}
              rows={docs.map((x) => (
                <tr key={x.name}>
                  <td>{x.name}</td>
                  <td>
                    <Badge tone={x.status === '已核验' ? 'green' : 'orange'}>{x.status}</Badge>
                  </td>
                  <td>{!lab && x.note === '场景初始化 · 模拟记录' ? '内置样本，待业务核实' : x.note}</td>
                </tr>
              ))}
            />
            <form onSubmit={addPaper} className="row wrap">
              <select name="name">
                {['装箱单', '商业发票', '报关资料', '检疫证明', '保险凭证', '运输合同'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <select name="status">
                {['待提交', '已提交', '已核验', '异常', '过期'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <input name="note" placeholder="单号或核对记录" />
              <button disabled={!canEdit} className="btn">
                更新单证
              </button>
              {lab && canEdit && (
                <button
                  className="link"
                  type="button"
                  onClick={() => open('inject', { type: 'document', target: o.id })}
                >
                  模拟缺件
                </button>
              )}
            </form>
          </>
        )}
        {tab === 'quotes' &&
          (quotes.length ? (
            quotes.map((x) => (
              <div className="panel pad stack" key={x.id}>
                <div className="row between">
                  <b>
                    {x.id} · {money(x.total)}
                  </b>
                  <small>
                    成本 {money(x.price)} · 服务费 {money(x.fee)} · 加价 {money(x.margin)}
                  </small>
                </div>
                <div className="ops-quote">
                  <small>
                    {x.planId
                      ? '已批方案 · ' + x.planId + ' · ' + quoteBatches(x).length + ' 批'
                      : '报价单 · 固定格式'}
                  </small>
                  <p>{customerCopy(x)}</p>
                </div>
                <div className="row wrap">
                  <QuoteLinks quote={x} open={open} go={go} canChat={canChat} />
                  <button
                    className="link"
                    onClick={() => download(x.id + '.txt', customerCopy(x), 'text/plain')}
                  >
                    下载报价文本
                  </button>
                </div>
              </div>
            ))
          ) : (
            <Empty>暂无已保存报价</Empty>
          ))}
        {tab === 'origin' && (
          <div className="stack">
            <SourceNote source={o.source || '手动录入订单'} lab={lab} />
            <span>收货人　{o.receiver || '待补充'}</span>
          </div>
        )}
        <div className="actions">
          {canEdit && !o.cancel && o.phase !== 'delivered' && (
            <>
              {!o.lock && o.phase !== 'transit' && (
                <>
                  <button
                    className="btn"
                    disabled={!!o.affected.length}
                    onClick={() => open('edit', { type: 'order', id: o.id })}
                  >
                    编辑
                  </button>
                  <button
                    className="link danger"
                    onClick={async () => {
                      if (confirm('取消订单 ' + o.id + '？')) {
                        await act('cancel', { id: o.id })
                        close()
                      }
                    }}
                  >
                    取消订单
                  </button>
                </>
              )}
              {lab && (
                <button className="btn" onClick={() => open('inject', { type: 'demand', target: o.id })}>
                  模拟变更
                </button>
              )}
            </>
          )}
          {canChat && (
            <button
              className="btn"
              onClick={() => go('ai', { order: o.id, prompt: '请复核该订单的报价、异常和可替代路线' })}
            >
              <BrainCircuit />
              决策分析
            </button>
          )}
          <ReplanButton {...{ o, open, canEdit }} />
          <button className="btn primary" onClick={() => go('routes', { order: o.id })}>
            <Route />
            查看路线
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function Assets({ s, open, go, act, context, canEdit, canChat, isAdmin, toast, lab = false }) {
  const [kind, change] = useState(context.type || 'resource'),
    [q, searchFor] = useState(context.search || ''),
    [mode, setMode] = useState(context.mode || ''),
    [page, setPage] = useState(1),
    [pay, choose] = useState(''),
    [service, setService] = useState(''),
    [profile, showProfile] = useState(null),
    [spec, changeSpec] = useState('')
  const rs = s.resources,
    cs = s.clients
  const products = (s.products || []).map((p) => ({ ...p, owner: get(cs, p.clientId)?.name }))
  const groups = (s.carriers || []).map((g) => ({ ...g, items: [] }))
  const byId = new Map(groups.map((g) => [g.id, g]))
  const byName = new Map(groups.map((g) => [g.name, g]))
  for (const r of rs) {
    const g = byId.get(r.carrierId) || byName.get(r.name)
    if (g) g.items.push(r)
    else {
      const unlinked = { name: r.name, items: [r] }
      groups.push(unlinked)
      byName.set(r.name, unlinked)
    }
  }
  const items = { resource: rs, client: cs, carrier: groups, product: products, receipt: s.receipts || [] }[
    kind
  ]
  const rows = items.filter((r) => search(r, q) && (!mode || r.mode === mode) && matchesCargo(r, spec))
  const edit = (id) => open('edit', { type: kind, id })
  function viewProfile(kind, id = '') {
    const company = kind === 'company'
    const data = company ? s.profiles?.company : s.profiles?.[kind]?.[id]
    if (!data) {
      showProfile(null)
      toast('找不到对应画像，请刷新后核对档案。')
      return
    }
    const name = company ? '' : get(s[kind + 's'], id)?.name
    showProfile({ kind, id, name, data, rev: s.rev })
  }
  function tab(k) {
    change(k)
    searchFor('')
    setPage(1)
    setMode('')
    changeSpec('')
  }
  const client = get(cs, pay),
    r0 = get(rs, service)
  async function collect(e) {
    e.preventDefault()
    const p = Object.fromEntries(new FormData(e.target))
    await act('receipt', { id: pay, ...p })
    choose('')
    toast('已记录收款')
  }
  return (
    <div className="stack">
      <div className="row wrap between">
        <Tabs
          items={[
            ['resource', '班次与运力', rs.length],
            ['carrier', '承运商', groups.length],
            ['client', '客户', cs.length],
            ['product', '货品', products.length],
            ['receipt', '收款流水'],
          ]}
          value={kind}
          onChange={tab}
        />
        <div className="row wrap">
          <button className="btn" onClick={() => viewProfile('company')}>
            <Building2 />
            本公司画像
          </button>
          {labels[kind] && (
            <button disabled={!canEdit} className="btn primary" onClick={() => edit()}>
              <Plus />
              新建{labels[kind]}
            </button>
          )}
        </div>
      </div>
      <div className="panel">
        {kind !== 'receipt' && (
          <div className="row pad wrap">
            <Lookup
              value={q}
              set={(v) => {
                searchFor(v)
                setPage(1)
              }}
              placeholder={kind === 'product' ? '搜索货品、客户或编号' : '搜索名称、编号、地点'}
            />
            <CargoFilter
              rows={items}
              value={spec}
              resource={kind === 'resource'}
              set={(v) => {
                changeSpec(v)
                setPage(1)
              }}
            />
            {kind === 'resource' && (
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value)
                  setPage(1)
                }}
              >
                <option value="">全部运输方式</option>
                {transport.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            )}
            {kind === 'client' && (
              <small>
                自动评级按付款期限和交易记录计算。逾期未结清为 C，否则满 30 单或累计 50 万元为 A，有历史订单为
                B，新客为 N。支持手动指定。
              </small>
            )}
            {kind === 'carrier' && !!s.past?.length && (
              <small>准点率按内置历史样本中按期到达的区段占比计算，实际履约情况需向承运商核实。</small>
            )}
            {kind === 'product' && (
              <small>同名货品可按客户分别建档。下单时优先使用货品规格，发运条件与客户要求合并。</small>
            )}
          </div>
        )}
        {kind === 'resource' && (
          <Table
            heads={[
              '承运商 / 服务',
              '运输区段',
              '班期 / 用时',
              '运费',
              '载重、容积（已占 / 可用上限）',
              '可用状态',
              '操作',
            ]}
            rows={cut(rows, page).map((r) => (
              <tr key={r.id}>
                <td>
                  <div className="row">
                    <Mode m={r.mode} />
                    {r.name}
                  </div>
                  <small>
                    {r.id} · {r.mode}
                    {r.cold ? ' · 冷藏' : ''}
                  </small>
                  {!!r.capabilities?.length && (
                    <div className="cargo-display">{r.capabilities.join(' · ')}</div>
                  )}
                </td>
                <td>
                  {od(r)}
                  <br />
                  <small>
                    {r.type}
                    {r.share ? ' · 可共享' : ''}
                    {fixedBatch(r) ? ' · 限定批量' : ''}
                  </small>
                </td>
                <td>
                  {r.depart != null ? 'D+' + r.depart : '随到随发'}
                  <br />
                  <small>{durationLabel(r.t)}</small>
                </td>
                <td>
                  {money(r.p)} / {rateUnit(r)}
                  {pricingMode(r) === 'vehicle_day' && (
                    <div className="cargo-display">
                      计 {billedDays(r)} 天 · 每车 {money(legCost(r, 1))}
                    </div>
                  )}
                  {r.baseP !== r.p && (
                    <>
                      <br />
                      <small>原价 {money(r.baseP)}</small>
                    </>
                  )}
                </td>
                <td>
                  <Capacity row={r} bars />
                </td>
                <td>
                  {r.needsSpecs ? (
                    <Badge tone="orange">待补规格</Badge>
                  ) : r.dispatched ? (
                    <Badge>已发车</Badge>
                  ) : r.closed ? (
                    <Badge tone="red">已停用</Badge>
                  ) : r.pending ? (
                    <button
                      className="link"
                      disabled={!canEdit}
                      onClick={() =>
                        confirm('确认承运商已为 ' + r.id + ' 提供舱位？') && act('confirm', { id: r.id })
                      }
                    >
                      核实舱位
                    </button>
                  ) : r.affected.length || r.cargoIssues?.length ? (
                    <Badge v="risk" />
                  ) : r.depart != null && r.depart * 24 < s.hour ? (
                    <Badge>已发车</Badge>
                  ) : (
                    <Badge tone="green">已确认</Badge>
                  )}
                </td>
                <td>
                  <div className="row">
                    <button className="link" onClick={() => setService(r.id)}>
                      查看 / 编辑
                    </button>
                    {lab && canEdit && (
                      <button
                        className="link"
                        onClick={() => open('inject', { type: 'capacity', target: r.id })}
                      >
                        模拟异常
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          />
        )}
        {kind === 'product' && (
          <Table
            heads={['货品 / 编号', '所属客户', '每箱重量 / 体积', '特殊发运条件', '操作']}
            rows={cut(rows, page).map((p) => (
              <tr key={p.id}>
                <td>
                  <b>{p.name}</b>
                  <br />
                  <small>{p.id}</small>
                </td>
                <td>{p.owner || '通用'}</td>
                <td>{cargoSize(p, 1) || '未录入'}</td>
                <td>
                  <div className="cargo-display">
                    {[p.cold && '全程冷藏', ...(p.conditions || [])].filter(Boolean).join(' · ') || '—'}
                  </div>
                </td>
                <td>
                  <div className="row">
                    <button className="link" onClick={() => edit(p.id)}>
                      档案
                    </button>
                    <button className="link" onClick={() => go('orders', { search: p.id })}>
                      订单
                    </button>
                    <button
                      className="link"
                      disabled={!canEdit}
                      onClick={() => open('edit', { type: 'order', fields: { productId: p.id } })}
                    >
                      下单
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          />
        )}
        {kind === 'client' && (
          <Table
            heads={['客户', '客户画像', '等级', '历史成交', '信用额度', '未收款', '操作']}
            rows={cut(rows, page).map((c) => (
              <tr key={c.id}>
                <td>
                  {c.name}
                  <br />
                  <small>{c.addr}</small>
                  <CargoDisplay row={c} type="client" />
                </td>
                <td>
                  <ProfileLink kind="client" row={c} data={s.profiles?.client?.[c.id]} onOpen={viewProfile} />
                </td>
                <td>
                  {c.level === '自动' ? s.orders.find((o) => o.name === c.name)?.level || '自动' : c.level}
                </td>
                <td>
                  {money(c.amount)} · {c.num} 单
                </td>
                <td>{money(c.limit)}</td>
                <td>
                  <span className={c.due - c.paid > c.limit ? 'danger' : ''}>{money(c.due - c.paid)}</span>
                  <br />
                  <small>{c.date ? '到期 ' + c.date : ''}</small>
                </td>
                <td>
                  <div className="row">
                    <button className="link" onClick={() => edit(c.id)}>
                      档案
                    </button>
                    <button className="link" onClick={() => go('orders', { search: c.name })}>
                      订单
                    </button>
                    <button
                      className="link"
                      disabled={!canEdit}
                      onClick={() => open('edit', { type: 'product', fields: { clientId: c.id } })}
                    >
                      新增货品
                    </button>
                    <button
                      className="link"
                      disabled={!canEdit}
                      onClick={() => open('edit', { type: 'order', fields: { name: c.name, b: c.addr } })}
                    >
                      下单
                    </button>
                    <button
                      disabled={c.due <= c.paid || !canEdit}
                      className="btn small"
                      onClick={() => choose(c.id)}
                    >
                      回款
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          />
        )}
        {kind === 'carrier' && (
          <Table
            heads={[
              '承运商',
              '承运商画像',
              '默认承运能力',
              '日单价 / 车',
              '业务范围',
              '服务数',
              '样本数',
              '样本准点率',
              '操作',
            ]}
            rows={cut(rows, page).map((g) => {
              const past = (s.past || []).filter((p) => p.legs.some((l) => g.items.some((r) => r.id === l)))
              return (
                <tr key={g.id || 'manual-' + g.name}>
                  <td>
                    {g.name}
                    <br />
                    <small>{g.id || '尚未建档'}</small>
                  </td>
                  <td>
                    {g.id ? (
                      <ProfileLink
                        kind="carrier"
                        row={g}
                        data={s.profiles?.carrier?.[g.id]}
                        onOpen={viewProfile}
                      />
                    ) : (
                      <small>建档后可维护画像</small>
                    )}
                  </td>
                  <td>
                    <CargoDisplay row={g} type="carrier" />
                  </td>
                  <td>{g.dailyRate == null ? '—' : money(g.dailyRate)}</td>
                  <td>{[...new Set(g.items.map((r) => r.mode))].join('、')}</td>
                  <td>{g.items.length}</td>
                  <td>{past.length}</td>
                  <td>
                    {past.length
                      ? Math.round((100 * past.filter((p) => !p.delay).length) / past.length) + '%'
                      : '无样本'}
                  </td>
                  <td>
                    <div className="row">
                      <button
                        type="button"
                        className="link"
                        disabled={!g.id && !canEdit}
                        onClick={() =>
                          g.id ? edit(g.id) : open('edit', { type: 'carrier', fields: { name: g.name } })
                        }
                      >
                        {g.id ? '档案' : '建档'}
                      </button>
                      <button
                        type="button"
                        className="link"
                        disabled={!canEdit}
                        onClick={() =>
                          open('edit', {
                            type: 'resource',
                            fields: g.id ? { carrierId: g.id } : { name: g.name },
                          })
                        }
                      >
                        新建班次
                      </button>
                      <button
                        className="link"
                        onClick={() => {
                          tab('resource')
                          searchFor(g.items.some((item) => !item.carrierId) ? g.name : g.id || g.name)
                        }}
                      >
                        查班次
                      </button>
                      {lab && canEdit && !!g.items.length && (
                        <button
                          className="link"
                          onClick={() => open('inject', { type: 'supplier', target: g.items[0].id })}
                        >
                          模拟异常
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          />
        )}
        {kind === 'receipt' && (
          <Table
            heads={['时间', '客户', '金额', '说明']}
            rows={cut(rows, page).map((r, i) => (
              <tr key={i}>
                <td>{sim(r.hour)}</td>
                <td>{get(cs, r.client)?.name || r.client}</td>
                <td>{money(r.value)}</td>
                <td>{r.note}</td>
              </tr>
            ))}
          />
        )}
        <ListPager rows={rows} page={page} setPage={setPage} />
      </div>
      {profile && (
        <BusinessProfile
          key={profile.rev}
          {...profile}
          editable={profile.kind === 'company' ? isAdmin : canEdit && canChat}
          stale={profile.rev !== s.rev}
          reload={() => viewProfile(profile.kind, profile.id)}
          close={() => showProfile(null)}
          {...{ act, toast }}
        />
      )}
      {r0 && (
        <Modal title={r0.id + ' · ' + r0.name} sub={r0.a + ' → ' + r0.b} onClose={() => setService('')}>
          <div className="stack">
            <div className="row wrap">
              <Badge>{r0.mode}</Badge>
              <Badge>{r0.cold ? '冷藏' : '常温'}</Badge>
              <Badge>{r0.depart != null ? 'D+' + r0.depart + ' 发运' : '随到随发'}</Badge>
              <Badge>{r0.share ? '可合运' : '独立班次'}</Badge>
            </div>
            <Table
              heads={['项目', '基准', '当前']}
              rows={[
                [
                  pricingMode(r0) === 'vehicle_day' ? '每车日单价' : r0.unit ? '箱价' : '整批运费',
                  money(r0.baseP),
                  money(r0.p),
                ],
                ...(physical(r0)
                  ? [
                      ['maxKg', '载重上限', ' kg'],
                      ['maxM3', '容积上限', ' m³'],
                    ]
                      .filter(([k]) => r0[k] != null)
                      .map(([k, label, unit]) => [label, r0[k] + unit, capacityLimit(r0, k) + unit])
                  : []),
                ['预计用时', durationLabel(r0.baseT), durationLabel(r0.t)],
                ...(pricingMode(r0) === 'vehicle_day'
                  ? [
                      ['计费天数', billedDays({ ...r0, t: r0.baseT }) + ' 天', billedDays(r0) + ' 天'],
                      [
                        '每车全程',
                        money(legCost({ ...r0, p: r0.baseP, t: r0.baseT }, 1)),
                        money(legCost(r0, 1)),
                      ],
                    ]
                  : []),
              ].map((row) => (
                <tr key={row[0]}>
                  {row.map((x, i) => (
                    <td key={i}>{x}</td>
                  ))}
                </tr>
              ))}
            />
            <div>
              <CargoDisplay row={r0} type="resource" detail />
              <Capacity row={r0} detail />
              {r0.historyCount > 0 && (
                <p>
                  内置历史样本 {r0.historyCount} 条，样本准点率 {r0.onTime}%
                </p>
              )}
            </div>
            <div className="row wrap">
              {[
                ...new Set((s.plan?.parts || []).filter((p) => p.legs.includes(r0.id)).map((p) => p.order)),
              ].map((oid) => (
                <button
                  key={oid}
                  className="btn small"
                  onClick={() => {
                    setService('')
                    open('info', { order: oid })
                  }}
                >
                  {oid} · {get(s.orders, oid)?.name}
                </button>
              ))}
            </div>
            <SourceNote source={r0.source} lab={lab} />
            {r0.affected.length > 0 ? (
              <div className="hint warn">
                当前参数受事件影响，解除后可编辑基准值。
                {r0.affected.map((id) => (
                  <button className="link" key={id} onClick={() => go('risks', { event: id })}>
                    {get(s.events, id)?.kind} ›
                  </button>
                ))}
              </div>
            ) : (
              canEdit && (
                <button
                  className="btn primary"
                  onClick={() => {
                    setService('')
                    edit(r0.id)
                  }}
                >
                  编辑班次
                </button>
              )
            )}
          </div>
        </Modal>
      )}
      {client && (
        <Modal
          title={client.name + ' · 登记回款'}
          sub={'未收余额 ' + money(client.due - client.paid)}
          onClose={() => choose('')}
        >
          <form className="stack" onSubmit={collect}>
            <Field label="回款金额（元）">
              <input
                type="number"
                name="value"
                required
                min=".01"
                step=".01"
                max={client.due - client.paid}
              />
            </Field>
            <Field label="备注">
              <input name="note" />
            </Field>
            <button className="btn primary">确认入账</button>
          </form>
        </Modal>
      )}
    </div>
  )
}
function ApprovedQuoteDetails({ s, order, list, result }) {
  const batches = result
    ? quoteBatches(result)
    : list.map((p, i) => ({
        batch: i + 1,
        q: p.q,
        legs: p.legs.map((rid, j) => ({
          ...get(s.resources, rid),
          start: p.times[j][0],
          end: p.times[j][1],
          rate: s.plan.rates?.[rid],
          billableDays: s.plan.billableDays?.[rid],
        })),
      }))
  // Shared segments may occur in several batches. Their ledger share is for
  // the order as a whole and must only appear once in the breakdown.
  const services = new Map()
  for (const { legs } of batches) {
    for (const r of legs) {
      if (!services.has(r.id))
        services.set(r.id, { r, cents: result ? 0 : s.plan.sharesCents?.[r.id]?.[order] })
      if (result) services.get(r.id).cents += Math.round(r.price * 100)
    }
  }
  const charges = [...services.values()]
  return (
    <>
      {batches.map(({ batch, q, legs }) => (
        <div className="stack" key={batch}>
          <div className="row wrap between">
            <b>
              批次 {batch} · {num(q)} 箱
            </b>
            <small>预计送达 {sim(legs.at(-1).end)}</small>
          </div>
          {legs.map((r) => (
            <div key={r.id} className="row">
              <Mode m={r.mode} />
              <div className="flex1">
                {od(r)}
                <div>
                  <small>
                    {r.name} · {r.id}
                  </small>
                </div>
              </div>
              <small>
                {sim(r.start)} – {sim(r.end)}
              </small>
            </div>
          ))}
        </div>
      ))}
      {charges.length > 0 && charges.every((c) => Number.isFinite(c.cents)) && (
        <Table
          heads={['班次', '计费依据', '本单分摊']}
          rows={charges.map(({ r, cents }) => (
            <tr key={r.id}>
              <td>{r.id}</td>
              <td>
                {pricingMode(r) === 'vehicle_day'
                  ? money(r.rate) + '/天 × ' + r.billableDays + ' 天'
                  : money(r.rate) + '/' + rateUnit(r)}
              </td>
              <td>{money(cents / 100)}</td>
            </tr>
          ))}
        />
      )}
    </>
  )
}

export function Quote({ s, context, act, close, toast, canEdit, canChat, open, go }) {
  const { order, legs = [], planId } = context,
    o = get(s.orders, order),
    rs = legs.map((id) => get(s.resources, id)),
    list = planId ? parts(s, order) : []
  const [fee, setFee] = useState(context.fee ?? 0),
    [margin, setMargin] = useState(context.margin ?? 0),
    [result, save] = useState()
  if (
    !o ||
    (!result &&
      (planId ? s.plan?.id !== planId || !quotablePlan(s, o, list) : !rs.length || rs.some((r) => !r)))
  )
    return (
      <Modal title="客户报价单" onClose={close}>
        <Empty>运输安排已变化，请重新核对订单和班次。</Empty>
      </Modal>
    )
  const price = (r) => legCost(r, o.q),
    cost = result?.price ?? (planId ? s.plan.costs[order] : rs.reduce((sum, r) => sum + price(r), 0))
  async function submit(e) {
    e.preventDefault()
    const st = await act('quote', { id: order, ...(planId ? { planId } : { legs }), fee, margin })
    save(st.quotes[0])
    toast('已保存至订单报价记录')
  }
  return (
    <Modal title={'客户报价单 · ' + order} sub={o.name + ' · ' + o.q + ' 箱' + o.goods} onClose={close}>
      <form className="stack" onSubmit={submit}>
        {planId ? (
          <ApprovedQuoteDetails {...{ s, order, list, result }} />
        ) : (
          rs.map((r) => (
            <div className="row between" key={r.id}>
              <Mode m={r.mode} />
              <div className="flex1">
                {od(r)}
                <br />
                <small>
                  {r.name} · {durationLabel(r.t)}
                  {pricingMode(r) === 'vehicle_day' &&
                    ' · 整车 ' + money(r.p) + '/天 × ' + billedDays(r) + ' 天'}
                </small>
              </div>
              <b>{money(price(r))}</b>
            </div>
          ))
        )}
        <div className="row between divide">
          <b>{planId ? '已批方案 · 本单运输成本' : '整批运输成本'}</b>
          <b>{money(cost)}</b>
        </div>
        {rs.some((r) => r.pending) && (
          <div className="hint warn">存在待确认班次，可提供预估报价，不能承诺交付时间。</div>
        )}
        <div className="pair">
          <Field label="服务费（元）">
            <input
              value={fee}
              type="number"
              min="0"
              step=".01"
              required
              disabled={!!result}
              onChange={(e) => setFee(e.target.value)}
            />
          </Field>
          <Field label="利润加价（元）">
            <input
              value={margin}
              type="number"
              min="0"
              step=".01"
              disabled={!!result}
              required
              onChange={(e) => setMargin(e.target.value)}
            />
          </Field>
        </div>
        <div className="row between">
          <span>对客总价</span>
          <h2>{money(result?.total ?? cost + Number(fee) + Number(margin))}</h2>
        </div>
        {!result ? (
          <button className="btn primary" disabled={!canEdit}>
            核价并保存报价草案
          </button>
        ) : (
          <>
            <div className="ops-quote">
              <small>{result.id}　报价单 · 固定格式</small>
              <p>{customerCopy(result)}</p>
            </div>
            <div className="row wrap">
              <QuoteLinks quote={result} open={open} go={go} canChat={canChat} />
              <button
                className="btn"
                type="button"
                onClick={() => download(result.id + '.txt', customerCopy(result), 'text/plain')}
              >
                <Download />
                下载
              </button>
              <button
                className="btn small"
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(customerCopy(result))
                    toast('报价已复制')
                  } catch {
                    toast('请选中报价文字复制')
                  }
                }}
              >
                <ClipboardCopy />
                复制报价
              </button>
            </div>
          </>
        )}
      </form>
    </Modal>
  )
}
