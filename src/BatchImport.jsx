import React, { useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  FileUp,
  LoaderCircle,
  Paperclip,
  Plus,
  X,
  FileText,
  Search,
} from 'lucide-react'
import { Modal } from './ui'
import { orderPriorities } from './BusinessProfile'
import './batch-import.css'

const titles = { client: '客户', product: '货品', carrier: '承运商', resource: '班次', order: '订单' }
const fields = {
  id: '编号',
  name: '名称',
  clientId: '客户编号',
  goods: '货品',
  preference: '本单客户偏好',
  productId: '货品编号',
  carrierId: '承运商编号',
  a: '起点',
  b: '终点',
  t: '天数',
  q: '货物箱数',
  mode: '运输方式',
  pending: '运力待确认',
  cold: '冷藏',
  depart: '发车日 D+',
  leadDays: '提前下单天数',
  p: '单价（元）',
  dailyRate: '日单价（元）',
  billing: '计价',
  maxKg: '最大载重 kg',
  maxM3: '最大容积 m³',
  kgPerBox: '单箱 kg',
  m3PerBox: '单箱 m³',
  conditions: '发运条件',
  capabilities: '支持条件',
  vehicleCount: '车辆数',
  share: '共享班次',
  merge: '可合单',
  split: '可拆单',
  addr: '地址',
  limit: '信用额度',
  num: '历史单量',
  amount: '成交额',
  due: '应收',
  paid: '已收',
  date: '付款到期日',
  level: '客户等级',
  source: '原文',
  unit: '按箱计价',
  type: '来源',
}
const labels = { vehicle_day: '整车按天', batch: '按批', box: '按箱' }
function display(k, v) {
  if (typeof v === 'boolean') return v ? '是' : '否'
  if (Array.isArray(v)) return v.join('、') || '无'
  if (k === 'billing') return labels[v] || v
  if (k === 'preference') return orderPriorities[v] || '未指定'
  return String(v ?? '未指定')
}
function summary(d, k) {
  const v = []
  if (d.a || d.b) v.push((d.a || '—') + ' → ' + (d.b || '—'))
  if (k === 'order')
    v.push(
      ...[d.goods || d.productId, d.q != null && d.q + ' 箱', d.t != null && 'D+' + d.t + ' 前送达'].filter(
        Boolean,
      ),
    )
  if (k === 'resource')
    v.push(
      ...[
        d.mode,
        d.depart != null && 'D+' + d.depart + ' 发车',
        d.t != null && d.t + ' 天',
        d.vehicleCount > 1 && d.vehicleCount + ' 辆',
      ].filter(Boolean),
    )
  if (d.maxKg != null) v.push(d.maxKg + ' kg')
  if (d.maxM3 != null) v.push(d.maxM3 + ' m³')
  if (d.kgPerBox != null) v.push(d.kgPerBox + ' kg/箱')
  if (d.m3PerBox != null) v.push(d.m3PerBox + ' m³/箱')
  if (d.p != null) v.push('¥' + d.p + (d.billing === 'vehicle_day' ? '/车·天' : ''))
  if (d.dailyRate) v.push('¥' + d.dailyRate + '/车·天')
  if (d.cold) v.push('冷藏')
  if (d.preference) v.push(display('preference', d.preference))
  if (d.pending) v.push('待确认')
  return v.join(' · ') || d.addr || d.name || '查看字段'
}
function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error('无法读取 ' + file.name))
    reader.onload = () => resolve({ name: file.name, base64: reader.result.split(',')[1] })
    reader.readAsDataURL(file)
  })
}
function Review({ result }) {
  const [kind, choose] = useState(''),
    [limit, more] = useState(40),
    [q, search] = useState('')
  const rows = result.rows || []
  const types = Object.keys(titles).filter((k) => rows.some((r) => r.kind === k))
  const matches = rows.filter(
    (r) =>
      (!kind || (kind === 'errors' ? r.error : r.kind === kind)) &&
      (!q ||
        JSON.stringify([r.file, r.sheet, r.data, r.error]).toLowerCase().includes(q.trim().toLowerCase())),
  )
  const errors = rows.filter((r) => r.error).length
  function change(k) {
    choose(k)
    more(40)
  }
  return (
    <>
      {!!result.errors?.length && (
        <div role="alert" className="bi-errors">
          {result.errors.map((msg, i) => (
            <div key={i}>{msg}</div>
          ))}
        </div>
      )}
      {!!rows.length && (
        <>
          <div className="bi-tools">
            <div className="bi-filters">
              {['', ...types, ...(errors ? ['errors'] : [])].map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => change(k)}>
                  {k === 'errors' ? '异常' : titles[k] || '全部'}{' '}
                  <b>
                    {k === 'errors' ? errors : !k ? rows.length : rows.filter((r) => r.kind === k).length}
                  </b>
                </button>
              ))}
            </div>
            <label>
              <Search size={15} />
              <input
                value={q}
                placeholder="搜索记录"
                aria-label="搜索导入记录"
                onChange={(e) => {
                  search(e.target.value)
                  more(40)
                }}
              />
            </label>
          </div>
          <div className="bi-table">
            <div className="bi-row bi-head">
              <span>来源 / 行</span>
              <span>类型</span>
              <span>名称 / 编号</span>
              <span>核对内容</span>
            </div>
            {matches.slice(0, limit).map(({ kind: k, data: raw, file, sheet, line, error }, i) => {
              const d = raw || {}
              return (
                <details
                  className={error ? 'bi-invalid' : ''}
                  key={file + ':' + sheet + ':' + line + ':' + i}
                >
                  <summary className="bi-row">
                    <span title={file}>
                      {titles[k] && sheet === k + 's' ? file : sheet || file || '粘贴文本'} · {line}
                    </span>
                    <span>{titles[k] || '待识别'}</span>
                    <span>
                      {d.name || d.carrierId || '—'}
                      <small>{d.id || '自动编号'}</small>
                    </span>
                    <span>{error || summary(d, k)}</span>
                  </summary>
                  <dl>
                    {Object.entries(d).map(([field, val]) => (
                      <div key={field}>
                        <dt>{fields[field] || field}</dt>
                        <dd>{display(field, val)}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )
            })}
            {!matches.length && <p>没有匹配的记录</p>}
            {matches.length > limit && (
              <button className="link" onClick={() => more(limit + 60)}>
                继续查看剩余 {matches.length - limit} 行
              </button>
            )}
          </div>
        </>
      )}
    </>
  )
}
export default function BatchImport({ s, request, sync, ai, go, draft = '', compact = false }) {
  const [visible, show] = useState(false)
  const [files, select] = useState([]),
    [text, setText] = useState(''),
    [over, drag] = useState(false)
  const [result, review] = useState(null),
    [busy, wait] = useState(''),
    [error, fail] = useState(''),
    [done, finish] = useState(null)
  const picker = useRef()
  const [from, origin] = useState('')
  const scenario = s.scenarios.find((x) => x.id === s.scenario)?.name || s.scenario
  const stale = from !== s.scenario || (result && result.rev !== s.rev)
  const ready = result?.ready && result.ticket && !stale
  const reset = () => {
    select([])
    setText('')
    review(null)
    fail('')
    finish(null)
  }
  function close() {
    if (busy) return
    show(false)
    reset()
  }
  function pick(list) {
    const next = [...files, ...list]
    if (next.length > 8 || next.reduce((a, b) => a + b.size, 0) > 3000000)
      return fail('一次最多选择 8 份文件，总计不超过 3 MB。')
    if (next.some((f) => !/[.](xlsx|csv|tsv|json|txt)$/i.test(f.name)))
      return fail('请选择 Excel (.xlsx)、CSV、TSV、JSON 或 TXT 文件。')
    if (new Set(next.map((f) => f.name)).size !== next.length) return fail('有同名文件，请检查是否重复添加。')
    fail('')
    select(next)
  }
  async function preview(useAI = false) {
    if (busy || from !== s.scenario) return
    fail('')
    wait(useAI ? 'AI 正在识别' : '正在核对')
    try {
      const body = {
        scenario: s.scenario,
        rev: s.rev,
        files: await Promise.all(files.map(encode)),
        text: text.trim(),
        useAI,
      }
      if (new Blob([JSON.stringify(body)]).size > 4900000) throw Error('文件和粘贴内容过长，请分批提交。')
      const next = await request('/api/ai/import/preview', body)
      review(next)
    } catch (e) {
      fail(e.message)
    } finally {
      wait('')
    }
  }
  async function commit() {
    if (!ready || busy) return
    wait('正在写入')
    fail('')
    try {
      const updated = await request('/api/ai/import/confirm', {
        ticket: result.ticket,
        confirm: true,
        scenario: s.scenario,
        rev: result.rev,
      })
      sync(updated)
      finish(updated)
    } catch (e) {
      fail(e.message)
    } finally {
      wait('')
    }
  }
  const counts = Object.entries(titles)
    .filter(([k]) => result?.counts?.[k + 's'])
    .map(([k, label]) => label + ' ' + result.counts[k + 's'])
    .join(' · ')
  return (
    <>
      <button
        type="button"
        className={compact ? 'btn' : 'bi-entry'}
        onClick={() => {
          origin(s.scenario)
          show(true)
        }}
      >
        <Paperclip size={15} />
        上传文件
      </button>
      {visible && (
        <Modal
          title={done ? '导入完成' : result ? '核对导入明细' : '上传业务资料'}
          sub={'当前工作区 · ' + scenario}
          wide={!!result && !done}
          onClose={close}
        >
          <div className="bi">
            {done ? (
              <>
                <div className="bi-success">
                  <CheckCircle2 size={22} />
                  <div>
                    <b>已追加到当前工作区</b>
                    <p>{counts}</p>
                  </div>
                </div>
                <p>原有业务资料已保留。可以通过订单号搜索并发起对话。</p>
                <div className="bi-actions">
                  <button className="btn" onClick={reset}>
                    继续导入
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      close()
                      go(result.counts.orders ? 'orders' : 'assets')
                    }}
                  >
                    {result.counts.orders ? '查看订单' : '查看资源'}
                  </button>
                  <button className="btn primary" onClick={close}>
                    返回对话
                  </button>
                </div>
              </>
            ) : (
              <>
                {!result ? (
                  <>
                    <div
                      className={'bi-drop' + (over ? ' bi-over' : '')}
                      onDrop={(e) => {
                        e.preventDefault()
                        drag(false)
                        if (!busy) pick(e.dataTransfer.files)
                      }}
                      onDragOver={(e) => {
                        e.preventDefault()
                        drag(true)
                      }}
                      onDragLeave={() => drag(false)}
                    >
                      <input
                        ref={picker}
                        type="file"
                        multiple
                        hidden
                        accept=".csv,.tsv,.json,.txt,.xlsx"
                        onChange={(e) => {
                          pick(e.target.files)
                          e.target.value = ''
                        }}
                      />
                      <button type="button" disabled={!!busy} onClick={() => picker.current.click()}>
                        <FileUp />
                        <strong>选择文件或拖到这里</strong>
                        <small>Excel (.xlsx)、CSV、TSV、JSON、TXT · 最多 8 份，共 3 MB</small>
                      </button>
                    </div>
                    {!!files.length && (
                      <ul>
                        {files.map((f, i) => (
                          <li key={f.name}>
                            <FileText size={15} />
                            <b>{f.name}</b>
                            <small>{Math.ceil(f.size / 1024)} KB</small>
                            <button
                              disabled={!!busy}
                              aria-label={'移除 ' + f.name}
                              onClick={() => {
                                select(files.filter((_, j) => i !== j))
                                fail('')
                              }}
                            >
                              <X size={15} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="bi-label">
                      <label htmlFor="batch-input">或粘贴业务数据</label>
                      {draft?.trim() && (
                        <button disabled={!!busy} className="link" onClick={() => setText(draft)}>
                          <Plus size={14} />
                          从对话输入框带入
                        </button>
                      )}
                    </div>
                    <textarea
                      disabled={!!busy}
                      id="batch-input"
                      placeholder="可直接粘贴多行订单、承运商报价或表格内容"
                      rows={4}
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value)
                        fail('')
                      }}
                    />
                    <p>
                      支持客户、货品、承运商、班次和订单。先在本机核对，遇到非标准资料可选择 AI
                      识别。确认后仅追加新记录。
                    </p>
                  </>
                ) : (
                  <>
                    <div className="bi-label">
                      <b>{counts || '待核对的资料'}</b>
                      <small>{result.usedAI ? 'AI 识别 · 请逐行复核' : '本机识别'} · 点击行查看字段</small>
                    </div>
                    <Review result={result} key={String(result.usedAI)} />
                    {result.needsAI && (
                      <div className="bi-help">
                        {ai?.configured
                          ? '使用 AI 将把待识别资料发送至已接入的模型服务，可能产生费用。请确认有权发送。'
                          : '非标准资料需要接入 AI 服务，也可以改用标准字段后重新核对。'}
                      </div>
                    )}
                  </>
                )}
                {stale && (
                  <div role="alert" className="bi-errors">
                    工作区已更新，请{from !== s.scenario ? '关闭后重新打开' : '返回并重新核对'}。
                  </div>
                )}
                {error && (
                  <div role="alert" className="bi-errors">
                    {error}
                  </div>
                )}
                <div className="bi-actions">
                  {result ? (
                    <button
                      className="btn"
                      disabled={!!busy}
                      onClick={() => {
                        review(null)
                        fail('')
                      }}
                    >
                      <ArrowLeft size={15} />
                      返回修改
                    </button>
                  ) : (
                    <button className="btn" disabled={!!busy} onClick={close}>
                      取消
                    </button>
                  )}
                  {busy ? (
                    <span role="status">
                      <LoaderCircle className="spin" size={16} />
                      {busy}…
                    </span>
                  ) : !result ? (
                    <button
                      className="btn primary"
                      disabled={stale || (!files.length && !text.trim())}
                      onClick={() => preview(false)}
                    >
                      识别并预览
                    </button>
                  ) : ready ? (
                    <button className="btn primary" onClick={commit}>
                      <Check size={16} />
                      确认追加
                    </button>
                  ) : result.needsAI && ai?.configured && !stale ? (
                    <button className="btn primary" onClick={() => preview(true)}>
                      同意并用 AI 识别
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
