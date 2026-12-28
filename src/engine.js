// One service row represents one departure. Convert to whole hours before
// comparing times or rounding vehicle days, including delays such as 1/24 day.
const hours = (days) => Math.round(days * 24)
function pricingMode(r) {
  return r.billing || (r.unit ? 'box' : 'batch')
}
function rateUnit(r) {
  return { vehicle_day: '车·天', box: '箱', batch: '批' }[pricingMode(r)]
}
function billedDays(r) {
  return Math.max(1, Math.ceil(hours(r.t) / 24))
}
function legCost(r, q) {
  if (q === 0) return 0
  const mode = pricingMode(r)
  return r.p * (mode === 'box' ? q : mode === 'vehicle_day' ? billedDays(r) : 1)
}
function incrementalCost(r, q, alreadyUsed = false) {
  if ((alreadyUsed || r.prepaid) && pricingMode(r) !== 'box') return 0
  return legCost(r, q)
}

function timetable(legs, earliest = 0) {
  let t = hours(earliest),
    missed = false
  const waits = legs.map((r) => {
    const departure = r.depart == null ? t : hours(r.depart)
    if (departure < t) missed = true
    const wait = Math.max(0, departure - t)
    t += wait + hours(r.t)
    return wait / 24
  })
  return { t: t / 24, missed, waits }
}
// Compute with integer grams and cubic centimetres, even for partial loads.
const dimensions = [
  ['kgPerBox', 'maxKg', 'loadKg', 1000, '每箱重量', '载重'],
  ['m3PerBox', 'maxM3', 'loadM3', 1000000, '每箱体积', '容积'],
]
const NO_CAPACITY = '无运力，无法进行规划。请维护运力后继续。'
const physical = (r) => r?.maxKg != null || r?.maxM3 != null
const capacityLimit = (r, key) => (key === 'maxKg' ? r.availableKg : r.availableM3) ?? r[key]
// The number of boxes is the integer flow unit, not a vehicle limit.
const boxLimit = (r) => (physical(r) ? Infinity : r.q - (r.used || 0))
const fixedBatch = (r) => !physical(r) && r.exact
const cargoGroup = (o, r) => (physical(r) ? !!o.cold : o.goods)
const units = (value, scale) => Math.round((value || 0) * scale)
const exclusive = (o) => !!o?.conditions?.includes('专车')
const measures = (o) => dimensions.map(([key, , , scale]) => units(o[key], scale))
const remaining = (r) =>
  dimensions.map(([, limit, load, scale]) =>
    r[limit] == null ? Infinity : units(capacityLimit(r, limit), scale) - units(r[load], scale),
  )

// Reclaim only the selected assignments. Recompute the other orders' load
// from their snapshots, so unknown measurements cannot be mistaken for zero.
function previewPool(s, ids, { independent = false } = {}) {
  const frozen = new Map()
  const selected = new Set(ids)
  const orders = new Map(s.orders.map((o) => [o.id, o]))
  for (const part of s.plan?.parts || []) {
    if (selected.has(part.order)) continue
    for (const [i, id] of part.legs.entries()) {
      if (!frozen.has(id)) frozen.set(id, [])
      frozen.get(id).push({ o: orders.get(part.order), q: part.q, times: part.times?.[i] })
    }
  }
  return s.resources.map((r) => {
    const bookings = frozen.get(r.id) || []
    const load = bookings.reduce((n, p) => n + p.q, 0)
    const next = {
      ...r,
      load,
      external: physical(r) ? 0 : r.used || 0,
      used: physical(r) ? 0 : (r.used || 0) + load,
      prepaid: !!bookings.length,
      cargoIssues: [],
      // Independent quotations use the current rate. A retained allocation
      // binds an actual shared dispatch to the price on its approved plan.
      p: bookings.length && !independent ? (s.plan?.rates?.[r.id] ?? r.p) : r.p,
      frozen: bookings.map((p) => p.o),
      // A newly arriving shipment cannot silently change the vehicle days
      // (and hence the invoice) of the orders left outside this replan.
      scheduleChanged:
        pricingMode(r) === 'vehicle_day' &&
        r.depart != null &&
        bookings.some(
          ({ times }) => times && (times[0] !== hours(r.depart) || times[1] - times[0] !== hours(r.t)),
        ),
    }
    for (const [key, limit, field, scale] of dimensions) {
      next[field] =
        (!load && r[limit] == null) || bookings.some(({ o }) => o?.[key] == null)
          ? null
          : bookings.reduce((total, { o, q }) => total + units(o[key], scale) * q, 0) / scale
    }
    return next
  })
}

function cargoIssues(o, r, q = o.q) {
  const issues = []
  if (r.dispatched) issues.push('班次已发车')
  if (r.needsSpecs) issues.push('请补齐运力的最大载重和最大容积')
  if (r.closed) issues.push('服务停用')
  if (!physical(r) && r.external) issues.push('已有外部占用')
  if (r.scheduleChanged) issues.push('班次时间变化，需整车重排')
  if (o.cold && !r.cold) issues.push('冷链不完整')
  if (o.hold) issues.push(o.hold)
  if (o.cancel) issues.push('已取消')
  if (r.frozen?.length && (exclusive(o) || r.frozen.some(exclusive))) issues.push('专车不可合运')
  else if (
    r.frozen?.length &&
    (!r.share ||
      fixedBatch(r) ||
      r.depart == null ||
      !o.merge ||
      r.frozen.some((z) => !z?.merge || cargoGroup(z, r) !== cargoGroup(o, r)))
  )
    issues.push('不可共用班次')
  const missing = (o.conditions || []).filter((tag) => !r.capabilities?.includes(tag))
  if (missing.length) issues.push('不支持' + missing.join('、'))
  for (const [key, limit, load, scale, name, label] of dimensions) {
    if (o[key] == null && r[limit] == null) continue
    if (o[key] == null) issues.push('未填' + name)
    else if (r[limit] == null) issues.push('未填最大' + label)
    else if (r.load && r[load] == null) issues.push('已占' + label + '未知')
    else if (units(o[key], scale) * q > units(capacityLimit(r, limit), scale) - units(r[load], scale))
      issues.push(label + '不足')
  }
  return issues
}

function routes(o, resources) {
  const paths = [],
    out = new Map(),
    incoming = new Map()
  function add(m, k, x) {
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(x)
  }
  for (const r of resources) {
    add(out, r.a, r)
    add(incoming, r.b, r.a)
  }
  // Eliminate branches that cannot possibly reach the destination.
  const reachable = new Set([o.b])
  for (const v of reachable) for (const u of incoming.get(v) || []) reachable.add(u)
  let expanded = 0
  function walk(node, seen, legs, p) {
    if (++expanded > 50000 || paths.length >= 500) {
      paths.truncated = true
      return
    }
    if (node === o.b) {
      const { t, missed, waits } = timetable(legs, o.earliest)
      const issues = []
      if (missed) issues.push('错过班次')
      issues.push(...new Set(legs.flatMap((r) => cargoIssues(o, r))))
      if (legs.some((l) => boxLimit(l) < o.q)) issues.push('运力不足')
      if (legs.some((l) => fixedBatch(l) && l.q !== o.q)) issues.push('需重新询价')
      if (t > o.t) issues.push('超期 ' + (t - o.t) + ' 天')
      const modes = [
        ...new Set(legs.map((l) => l.mode).filter((m) => ['航空', '铁路', '海运', '公路'].includes(m))),
      ]
      const title =
        legs.length === 1
          ? legs[0].mode + '直送'
          : modes.length > 1
            ? ['公路', '铁路', '海运', '航空']
                .filter((m) => modes.includes(m))
                .map((m) => (m === '航空' ? '空' : m[0]))
                .join('') + '联运'
            : (modes[0] || '组合') + '分段运输'
      paths.push({ legs, t, p, waits, issues, pending: legs.some((l) => l.pending), title })
      return
    }
    for (const l of out.get(node) || []) {
      if (paths.truncated) break
      if (reachable.has(l.b) && !seen.has(l.b)) {
        seen.add(l.b)
        walk(l.b, seen, [...legs, l], p + legCost(l, o.q))
        seen.delete(l.b)
      }
    }
  }
  if (o.a !== o.b) walk(o.a, new Set([o.a]), [], 0)
  return paths.sort((x, y) => !!x.issues.length - !!y.issues.length || x.p - y.p || x.t - y.t)
}

// Whole-order branch and bound across multiple origins and destinations.
// Sharing requires the very same scheduled service and compatible cargo.
function corridorPlan(orders, resources, budget = 150000) {
  if (!orders.length || orders.length > 6) return { error: '请选择 1 至 6 笔订单' }
  const groups = orders.map((o) => ({ o, paths: routes(o, resources) }))
  let limited = groups.some((g) => g.paths.truncated),
    visits = 0,
    best = null
  for (const g of groups) {
    const options = g.paths
    g.paths = g.paths.filter((x) => !x.pending && !x.issues.length)
    if (!g.paths.length) {
      if (!options.length && !limited) return { error: NO_CAPACITY, limited }
      const reasons = [...new Set(options.flatMap((x) => x.issues))]
      return { error: g.o.id + ' 无可确认整单路线。' + reasons.slice(0, 4).join('、'), limited }
    }
  }
  groups.sort((a, b) => a.paths.length - b.paths.length)
  const used = new Map(),
    batch = []
  function search(i, total) {
    if (++visits > budget) {
      limited = true
      return
    }
    if (best && total >= best.p) return
    if (i === groups.length) {
      best = { p: total, batch: [...batch], loads: [...used].map(([r, v]) => [r, v.q, v.n]) }
      return
    }
    const { o, paths } = groups[i]
    const demand = measures(o).map((v) => v * o.q)
    for (const x of paths) {
      if (visits > budget) return
      if (
        x.legs.some((r) => {
          const prev = used.get(r)
          if (!prev) return false
          return (
            !o.merge ||
            exclusive(o) ||
            !prev.merge ||
            cargoGroup(o, r) !== prev.group ||
            !r.share ||
            fixedBatch(r) ||
            r.depart == null ||
            prev.q + o.q > boxLimit(r) ||
            remaining(r).some((room, k) => demand[k] + prev.amounts[k] > room)
          )
        })
      )
        continue
      const saves = x.legs.map((r) => used.get(r))
      let cost = total
      for (const r of x.legs) {
        const prev = used.get(r)
        cost += incrementalCost(r, o.q, !!prev)
        used.set(r, {
          q: (prev?.q || 0) + o.q,
          n: (prev?.n || 0) + 1,
          group: cargoGroup(o, r),
          merge: o.merge && !exclusive(o),
          amounts: demand.map((v, k) => v + (prev?.amounts[k] || 0)),
        })
      }
      batch.push({ o, x })
      search(i + 1, cost)
      batch.pop()
      x.legs.forEach((r, j) => (saves[j] ? used.set(r, saves[j]) : used.delete(r)))
    }
  }
  search(0, 0)
  return best
    ? { ...best, limited, visits }
    : {
        error: limited
          ? '已达搜索上限，未找到可行组合'
          : '合运后超出班次可用运力，或不符合混装条件，无法全部安排。',
        limited,
      }
}
// Exact allocation across two shared, direct services for a small batch.
function allocate(orders, rs) {
  if (rs.length === 1) rs = [rs[0], { ...rs[0], closed: true }]
  if (
    !orders.length ||
    rs.length !== 2 ||
    orders.some(
      (o) =>
        !Number.isInteger(o.q) ||
        o.q <= 0 ||
        rs.some((r) => fixedBatch(r) || r.pending || r.a !== o.a || r.b !== o.b),
    )
  )
    return
  // Equal counts with different weights or volumes must remain distinct.
  // The second service's load is determined by the processed orders' totals.
  const spaces = rs.map((r) => [boxLimit(r), ...remaining(r).map((v) => Math.max(0, v))])
  const groups = rs.map((r) => [...new Set(orders.map((o) => cargoGroup(o, r)))])
  // With identical boxes on shared services, a count determines both loads.
  // Visit each reachable count once even when many splits cover the same range.
  const unit = measures(orders[0])
  const uniform =
    groups.every((k) => k.length === 1) &&
    rs.every((r) => r.share && r.depart != null) &&
    orders.every((o) => o.merge && !exclusive(o) && measures(o).every((v, k) => v === unit[k]))
  let states = new Map([['0', { first: [0, 0, 0], sharing: [0, 0], list: [] }]])
  let total = [0, 0, 0],
    visits = 0
  for (const o of orders) {
    const each = [1, ...measures(o)]
    const next = new Map()
    const fits = rs.map((r) => {
      const { t, missed } = timetable([r], o.earliest)
      return !missed && t <= o.t && !cargoIssues(o, r, 1).length
    })
    const group = rs.map((r, i) =>
      r.share && r.depart != null && o.merge && !exclusive(o) ? groups[i].indexOf(cargoGroup(o, r)) + 1 : -1,
    )
    const ordered =
      uniform && o.split ? [...states.values()].sort((a, b) => a.first[0] - b.first[0]) : states.values()
    let frontier = -1
    for (const { first, list, sharing } of ordered) {
      const compatible = (j) => fits[j] && (!sharing[j] || (group[j] > 0 && sharing[j] === group[j]))
      let min = compatible(1) ? 0 : o.q,
        max = compatible(0) ? o.q : 0
      for (let k = 0; k < each.length; k++) {
        if (!each[k]) continue
        min = Math.max(min, o.q - Math.floor((spaces[1][k] - (total[k] - first[k])) / each[k]))
        max = Math.min(max, Math.floor((spaces[0][k] - first[k]) / each[k]))
      }
      if (uniform && o.split) min = Math.max(min, frontier + 1 - first[0])
      for (let x = o.split ? min : min > 0 ? o.q : 0; x <= max; x += o.split ? 1 : o.q) {
        if (++visits > 2000000 || next.size > 150000)
          return { error: '拆单组合超出页面试算范围，请使用选单调度计算。' }
        const load = first.map((v, k) => v + x * each[k])
        const labels = [x ? group[0] : sharing[0], x < o.q ? group[1] : sharing[1]]
        const key = load.join('/') + ':' + labels.join('/')
        if (!next.has(key)) next.set(key, { first: load, sharing: labels, list: [...list, [x, o.q - x]] })
        frontier = load[0]
      }
    }
    total = total.map((v, k) => v + o.q * each[k])
    states = next
  }
  let best
  for (const { first, list } of states.values()) {
    let counts = [first[0], total[0] - first[0]],
      fees = counts.map((v, i) => incrementalCost(rs[i], v)),
      p = fees[0] + fees[1]
    if (!best || p < best.p) best = { counts, fees, p, list }
  }
  return best
}
export {
  physical,
  boxLimit,
  fixedBatch,
  capacityLimit,
  NO_CAPACITY,
  routes,
  allocate,
  corridorPlan,
  timetable,
  cargoIssues,
  previewPool,
  pricingMode,
  rateUnit,
  billedDays,
  legCost,
}
