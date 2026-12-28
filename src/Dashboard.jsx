import React, { useState } from 'react'
import { Package, Truck, TriangleAlert, Wallet, ChevronRight } from 'lucide-react'
import { money, num, parts, Section, Badge, Table, Link, Empty, hasRisk, od, modes } from './ui'
import Atlas, { railInk } from './Atlas'
import { EventRow } from './Events'

function Kpi({ title, Icon, value, sub, color, onClick, data, tip }) {
  const max = Math.max(...data, 1)
  return (
    <button className="panel kpi" onClick={onClick} style={{ '--accent': color }}>
      <div className="row">
        <span className="metric-icon">
          <Icon size={17} />
        </span>
        {title}
      </div>
      <strong>{value}</strong>
      <small>{sub}</small>
      <div className="bars" title={tip}>
        {data.map((x, i) => (
          <i key={i} style={{ height: Math.max(4, (100 * x) / max) + '%' }} />
        ))}
      </div>
    </button>
  )
}
const modeColors = ['#3772ee', railInk, '#11aa93', '#f29c38']
function Mix({ s, go }) {
  const loaded = s.resources.filter((r) => r.load > 0)
  const byWeight = loaded.length > 0 && loaded.every((r) => r.loadKg != null)
  const mix = modes.map((m) =>
    loaded.filter((r) => r.mode === m).reduce((sum, r) => sum + (byWeight ? r.loadKg : r.load), 0),
  )
  const total = mix.reduce((a, b) => a + b, 0)
  return (
    <Section title="运量分布" actions={<small>{byWeight ? '分段重量' : '分段箱数'}</small>} className="mix">
      <div className="mixbar">
        {mix.map(
          (n, i) =>
            !!n && <div key={i} style={{ background: modeColors[i], width: (n * 100) / total + '%' }} />,
        )}
      </div>
      <div className="mixgrid">
        {modes.map((m, i) => (
          <button key={m} onClick={() => go('assets', { mode: m })}>
            <i style={{ background: modeColors[i] }} />
            {m}
            <b>{Math.round(((mix[i] || 0) * 100) / (total || 1))}%</b>
          </button>
        ))}
      </div>
    </Section>
  )
}
export default function Dashboard({ s, open, go, lab }) {
  const [layer, setLayer] = useState('active')
  const orders = s.orders.filter((x) => x.status !== 'cancelled'),
    plan = s.plan,
    ps = plan?.parts || []
  const current = orders.filter((o) => o.status !== 'delivered')
  const active = s.events.filter((e) => e.status === 'active').sort((a, b) => b.at - a.at)
  const alerts = orders.filter(hasRisk)
  const transit = current.filter((o) => o.phase === 'transit')
  const assigned = new Set(ps.filter((p) => !p.waiting).map((p) => p.order)),
    used = new Set(ps.flatMap((p) => p.legs))
  const end = Math.max(1, ...orders.map((o) => o.t)),
    bucket = (i) => Math.min(11, Math.floor((i * 12) / end))
  function byDay(rows, value = () => 1) {
    let arr = Array(12).fill(0)
    rows.forEach((o) => {
      arr[bucket(o.t)] += value(o) || 0
    })
    return arr
  }
  const homeParts =
    layer === 'network'
      ? s.resources
          .filter((r) => !r.closed)
          .map((r) => ({
            order: ps.find((x) => x.legs.includes(r.id))?.order || '',
            q: r.load,
            legs: [r.id],
          }))
      : layer === 'risk'
        ? ps.filter((p) => alerts.some((o) => o.id === p.order))
        : ps
  const list = [...current].sort((a, b) => Number(hasRisk(b)) - Number(hasRisk(a)) || a.t - b.t)
  return (
    <div className="stack dashboard">
      <div className="kpis">
        <Kpi
          title="订单总量"
          Icon={Package}
          color="#2563eb"
          value={num(orders.length)}
          sub={'已安排 ' + assigned.size + ' 单'}
          data={byDay(orders)}
          tip="按交付期限统计订单数"
          onClick={() => go('orders')}
        />
        <Kpi
          title="在途订单"
          Icon={Truck}
          color="#099c81"
          value={transit.length}
          sub={used.size + ' 个运输班次'}
          data={byDay(transit)}
          tip="按交付期限统计在途订单"
          onClick={() => go('orders', { filter: 'transit' })}
        />
        <Kpi
          title="风险订单"
          Icon={TriangleAlert}
          color="#e67832"
          value={alerts.length}
          sub={active.length + ' 起事件处置中'}
          data={byDay(alerts)}
          tip="按交付期限统计风险订单"
          onClick={() => go('risks')}
        />
        <Kpi
          title="计划运输成本"
          Icon={Wallet}
          color="#8061d2"
          value={money(plan?.total)}
          sub={'共 ' + num(ps.reduce((a, p) => a + p.q, 0)) + ' 箱'}
          data={byDay(orders, (o) => plan?.costs?.[o.id])}
          tip="按交付期限统计费用"
          onClick={() => open('plans')}
        />
      </div>
      <div className="overview">
        <Section
          className="mapPanel"
          title={
            <span className="row">
              <span className="signal" />
              全球运输网络
            </span>
          }
          actions={
            <select
              aria-label="地图图层"
              className="miniSelect"
              value={layer}
              onChange={(e) => setLayer(e.target.value)}
            >
              <option value="active">已调度路线</option>
              <option value="network">全部运输服务</option>
              <option value="risk">风险订单路线</option>
            </select>
          }
        >
          <div className="mapbox">
            {homeParts.length ? (
              <Atlas
                state={s}
                parts={homeParts}
                onSelect={(order) => (order ? open('info', { order }) : go('assets'))}
              />
            ) : (
              <div className="centerScreen" style={{ minHeight: 290 }}>
                <div className="stack">
                  <Empty>{layer === 'risk' ? '暂无受影响的运输线路' : '还没有已调度的路线'}</Empty>
                  <button className="btn" onClick={() => setLayer('network')}>
                    查看运输网络
                  </button>
                </div>
              </div>
            )}
          </div>
        </Section>
        <div className="rail">
          <Section
            className="eventPanel"
            title={
              <span className="row">
                事件动态{!!active.length && <b className="numeral">{active.length}</b>}
              </span>
            }
            actions={<Link onClick={() => go('risks')}>全部</Link>}
          >
            <div>
              {active
                .concat(lab ? s.events.filter((e) => e.status === 'scheduled') : [])
                .slice(0, 3)
                .map((e) => (
                  <EventRow key={e.id} s={s} e={e} onClick={() => go('risks', { event: e.id })} />
                ))}
              {!active.length && !(lab && s.events.some((e) => e.status === 'scheduled')) && (
                <Empty>当前没有待处置事件</Empty>
              )}
            </div>
          </Section>
          <Mix {...{ s, go }} />
        </div>
      </div>
      <Section title="重点跟踪订单" actions={<Link onClick={() => go('orders')}>查看全部</Link>}>
        <Table
          heads={['订单号', '货物 · 客户', '运输路线', '箱数', '送达期限', '计划运费', '状态', '']}
          rows={list.slice(0, 7).map((o) => (
            <tr key={o.id} onClick={() => open('info', { order: o.id })}>
              <td>
                <b className="accent">{o.id}</b>
              </td>
              <td>
                {o.goods} <small>· {o.name}</small>
              </td>
              <td>{od(o)}</td>
              <td>{o.q}</td>
              <td>D+{o.t}</td>
              <td>{assigned.has(o.id) ? money(plan.costs[o.id]) : '—'}</td>
              <td>
                <Badge v={o.status} />
              </td>
              <td>
                <ChevronRight size={15} />
              </td>
            </tr>
          ))}
        />
      </Section>
    </div>
  )
}
