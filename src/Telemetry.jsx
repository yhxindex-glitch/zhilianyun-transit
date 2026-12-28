import React, { useEffect, useState } from 'react'
import { Mode, Table, Empty, Badge, money, num, sim } from './ui'
import { Thermometer, TriangleAlert } from 'lucide-react'
import { capacityText } from './Cargo'

const colors = ['#3376df', '#6c65ce', '#15a38a', '#dc953c', '#28a6c9', '#8093b0']

function Chart({ leg, limits }) {
  const [sample, setSample] = useState()
  const rows = leg.samples
  if (!limits) return <small>本单为常温运输，无冷藏温控要求。</small>
  if (!rows.length) return <small>本段暂无温度读数。</small>
  const [low, high] = limits,
    first = rows[0],
    last = rows.at(-1)
  const l = Math.min(low, ...rows.map((r) => r.value)) - 1,
    h = Math.max(high, ...rows.map((r) => r.value)) + 1
  const x = (t) => 38 + (674 * (t - first.hour)) / Math.max(0.001, last.hour - first.hour)
  const y = (c) => 10 + (100 * (h - c)) / (h - l)
  const at = sample == null ? last : rows[sample] || last
  function hover(e) {
    const b = e.currentTarget.getBoundingClientRect(),
      px = (720 * (e.clientX - b.left)) / b.width
    setSample(
      rows.reduce((a, r, i) => (Math.abs(x(rows[a].hour) - px) < Math.abs(x(r.hour) - px) ? a : i), 0),
    )
  }
  return (
    <div>
      <div className="row between wrap">
        <div className="row">
          <Thermometer size={17} />
          <b>
            {leg.current == null ? '末次估温' : '预计温度'} {last.value.toFixed(1)} ℃
          </b>
          <Badge tone={leg.activeAlarm ? 'red' : leg.alarm ? 'orange' : 'green'}>
            {leg.activeAlarm ? '预计超温' : leg.alarm ? '曾出现超温' : '温度在范围内'}
          </Badge>
        </div>
        <small>
          {sim(at.hour)}　<b style={{ color: at.alarm ? '#bf4636' : '#1667c5' }}>{at.value.toFixed(1)} ℃</b>
        </small>
      </div>
      <svg
        viewBox="0 0 720 120"
        style={{ display: 'block', width: '100%', marginTop: 8 }}
        onPointerMove={hover}
        onPointerLeave={() => setSample(null)}
        role="img"
        aria-label={'预计温度变化，目标范围为 ' + low + ' 至 ' + high + ' 摄氏度'}
      >
        <rect x="38" y={y(high)} width="674" height={y(low) - y(high)} fill="#e9f8f4" />
        {[low, high].map((c) => (
          <g key={c}>
            <path d={'M38 ' + y(c) + ' H712'} stroke="#73bdb1" strokeDasharray="4 4" />
            <text x="30" y={y(c) + 4} textAnchor="end" fontSize="12" fill="#4f7282">
              {c}°
            </text>
          </g>
        ))}
        <polyline
          points={rows.map((r) => x(r.hour) + ',' + y(r.value)).join(' ')}
          fill="none"
          stroke="#246dd1"
          strokeWidth="2.3"
          strokeLinejoin="round"
        />
        {rows
          .filter((r) => r.alarm)
          .map((r, i) => (
            <circle key={i} cx={x(r.hour)} cy={y(r.value)} r="3" fill="#da5744" />
          ))}
        <path d={'M' + x(at.hour) + ' 6 V114'} stroke="#93a6bf" strokeDasharray="3 4" />
        <circle
          cx={x(at.hour)}
          cy={y(at.value)}
          r="5"
          fill={at.alarm ? '#da5744' : '#246dd1'}
          stroke="white"
          strokeWidth="2"
        />
      </svg>
      <div className="row between wrap">
        <small>{sim(first.hour)}</small>
        <small>
          目标温度 {low} 至 {high} ℃
        </small>
        <small>{sim(last.hour)}</small>
      </div>
      {leg.alarm && (
        <div className="hint warn" style={{ marginTop: 10 }}>
          首次超温 {sim(rows.find((r) => r.alarm).hour)}　峰值{' '}
          {Math.max(...rows.map((r) => r.value)).toFixed(1)} ℃
        </div>
      )}
    </div>
  )
}

function CostBars({ data }) {
  const items = Object.entries(data.items),
    known = data.segments.every((r) => r.known)
  return (
    <div className="stack">
      <div className="row between wrap">
        <h3>已批准方案 · 本单运输成本</h3>
        <b>{money(data.cost)}</b>
      </div>
      {!known && <small>各段总额来自已批准的调度方案。分项金额按运输方式估算，供成本分析参考。</small>}
      <div style={{ display: 'flex', overflow: 'hidden', borderRadius: 5, height: 10 }}>
        {items.map(([key, v], i) => (
          <span
            key={key}
            style={{ background: colors[i % colors.length], width: (100 * v) / (data.cost || 1) + '%' }}
          />
        ))}
      </div>
      <div className="row wrap">
        {items.map(([key, v], i) => (
          <span key={key} className="row" style={{ gap: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: 3, background: colors[i % colors.length] }} />
            <small>{key}</small>
            <b>{money(v)}</b>
          </span>
        ))}
      </div>
      <Table
        heads={['运输区段', ...items.map(([k]) => k), '合计']}
        rows={data.segments.map((r, i) => (
          <tr key={i}>
            <td>
              {r.id} · {r.a} → {r.b}
              <br />
              <small>
                批次 {r.batch}　{r.q} 箱
              </small>
            </td>
            {items.map(([k]) => (
              <td key={k}>{r.costItems[k] != null ? money(r.costItems[k]) : '—'}</td>
            ))}
            <td>
              <b>{money(r.cost)}</b>
            </td>
          </tr>
        ))}
      />
      <small>
        按批准时的单价计费。整车合运以每单的载重占比和容积占比中较大的一项为权重分摊，按批计价的费用按箱数分摊。
      </small>
      {known ? (
        <small>仅列出报价中可核对的金额，未单列的费用不再拆分。</small>
      ) : (
        <details>
          <summary>查看分项估算依据</summary>
          <p>
            比例依次为运费、转运装卸、仓储、保险和冷链。常温货物的冷链占比并入运费，运费占比为零时并入仓储。各项合计与批准金额一致。
          </p>
          {[...new Set(data.segments.filter((r) => !r.known).map((r) => r.mode))].map((m) => (
            <div key={m}>
              {m}　{data.weights[m]?.map((n) => n + '%').join(' / ')}
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

export function Telemetry({ s, o }) {
  const [data, set] = useState(),
    [error, fail] = useState(''),
    [chosen, select] = useState(null)
  useEffect(() => {
    const ctl = new AbortController()
    fail('')
    fetch('/api/monitor/' + encodeURIComponent(o.id), { signal: ctl.signal, cache: 'no-store' })
      .then(async (r) => {
        const obj = await r.json()
        if (!r.ok) throw Error(obj.detail || '运输监测暂不可用')
        if (!ctl.signal.aborted && obj.scenario === s.scenario && obj.order === o.id) set(obj)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(e.message)
      })
    return () => ctl.abort()
  }, [s.scenario, s.rev, s.hour, o.id])
  if (error) return <div className="hint warn">{error}</div>
  if (!data || data.scenario !== s.scenario || data.order !== o.id) return <small>正在读取班次安排…</small>
  if (!data.segments.length) return <Empty>调度方案获批后，可查看班次、温度估算和分段成本。</Empty>
  const key = (r) => r.batch + '-' + r.id + '-' + r.leg
  const leg =
    data.segments.find((r) => key(r) === chosen) ||
    data.segments.find((r) => r.activeAlarm) ||
    data.segments.find((r) => r.tracking?.id === data.tracking?.id && r.tracking) ||
    data.segments.find((r) => r.start < data.hour && data.hour < r.end) ||
    data.segments[0]
  return (
    <div className="stack">
      <div className="row wrap between">
        <h3>班次与货况</h3>
        <small>
          {leg.tracking ? '来自运输上报' : leg.vehicle ? '样本设备 · 温度按运输条件估算' : '按班次计划推算'}
        </small>
      </div>
      <div className="row wrap">
        {data.segments.map((r) => (
          <button
            type="button"
            key={key(r)}
            className={'btn small ' + (r === leg ? 'soft' : '')}
            aria-pressed={r === leg}
            onClick={() => select(key(r))}
          >
            <Mode m={r.mode} />
            {r.batch}.{r.leg} · {r.id}
            {r.alarm && <TriangleAlert color="#cc533a" />}
          </button>
        ))}
      </div>
      <div className="panel pad stack">
        <div className="row wrap between">
          <div className="row">
            <Mode m={leg.mode} />
            <strong>{leg.vehicle?.replace(/^SIM-/, '') || leg.id}</strong>
            <Badge tone={leg.activeAlarm ? 'red' : 'blue'}>{leg.status}</Badge>
          </div>
          <span>
            {leg.carrier}　{leg.mode}
          </span>
        </div>
        <div className="row between wrap">
          <div>
            {leg.a} → {leg.b}
            <br />
            <small>
              {sim(leg.start)} → {sim(leg.end)}
            </small>
          </div>
          <div>
            本批 {num(leg.q)} 箱<br />
            <small>
              {leg.maxKg && leg.maxM3 ? '班次已配载 ' + capacityText(leg, true) : '班次载重与容积待维护'}
            </small>
          </div>
        </div>
        {leg.tracking && (
          <div className="hint">
            {sim(leg.tracking.at)} 上报在 {leg.tracking.position}
            {['departed', 'moving'].includes(leg.tracking.stage) &&
              ' · 预计本段 ' + sim(leg.tracking.eta) + ' 到站'}
          </div>
        )}
        <Chart key={key(leg)} leg={leg} limits={data.limits} />
        {leg.events.map((e) => (
          <div className="row wrap" key={e.id}>
            <Badge v={e.status} />
            <b>{e.name}</b>
            <small>
              {sim(e.at)} 起　{e.note || e.id}
            </small>
          </div>
        ))}
      </div>
      <CostBars data={data} />
    </div>
  )
}
