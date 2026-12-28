import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Globe2,
  Map as FoldMap,
  Maximize2,
  Minimize2,
  Minus,
  Plane,
  Plus,
  Ship,
  TrainFront,
  Truck,
  LocateFixed,
  X,
  AlertTriangle,
} from 'lucide-react'
import { geoMercator, geoOrthographic, geoGraticule10, geoDistance, geoInterpolate, geoPath } from 'd3-geo'
import { Vector3 } from 'three'
import { feature, mesh } from 'topojson-client'
import low from 'world-atlas/countries-110m.json'
import worldUrl from 'world-atlas/countries-50m.json?url'
import { physical } from './engine'
import { capacityText } from './Cargo'
import { sim } from './ui'
import './atlas.css'

export const railInk = '#393e44'

const styles = {
  公路: { color: '#2662df', Icon: Truck },
  铁路: { color: railInk, Icon: TrainFront },
  航空: { color: '#009d85', Icon: Plane },
  海运: { color: '#ee8a18', Icon: Ship },
}
const regions = [
  ['俄罗斯', 87, 63],
  ['印度', 78, 20],
  ['蒙古', 102, 46],
  ['中国', 102, 35],
  ['伊朗', 54, 31],
  ['土耳其', 34, 39],
  ['哈萨克斯坦', 65, 48],
  ['沙特阿拉伯', 45, 24],
  ['越南', 108, 16],
  ['埃及', 30, 26],
  ['日本', 138, 36],
  ['尼泊尔', 84, 28],
  ['缅甸', 96, 21],
  ['澳大利亚', 134, -25],
  ['巴基斯坦', 69, 29],
  ['乌克兰', 32, 49],
  ['德国', 10, 51],
  ['波兰', 19, 52],
  ['西班牙', -4, 40],
  ['法国', 2, 46],
  ['意大利', 12, 43],
  ['瑞典', 15, 61],
  ['印度尼西亚', 114, -5],
  ['苏丹', 30, 15],
  ['阿尔及利亚', 2, 27],
  ['巴西', -52, -12],
  ['加拿大', -107, 58],
  ['美国', -102, 38],
  ['墨西哥', -104, 23],
  ['阿根廷', -64, -36],
  ['南非', 24, -30],
  ['格陵兰岛', -42, 73],
  ['印度洋', 75, 4, 1],
  ['阿拉伯海', 63, 15, 1],
  ['孟加拉湾', 88, 12, 1],
  ['太平洋', 152, 24, 1],
  ['南海', 114, 14, 1],
  ['北冰洋', 68, 79, 1],
  ['黑海', 34, 43, 1],
  ['大西洋', -34, 30, 1],
]
const grid = geoGraticule10()
const geography = (data) => ({
  countries: feature(data, data.objects.countries),
  land: feature(data, data.objects.land),
  borders: mesh(data, data.objects.countries, (a, b) => a !== b),
})
const general = geography(low)
let fetchWorld
function detailed() {
  return (fetchWorld ??= fetch(worldUrl)
    .then((r) => r.json())
    .then(geography)
    .catch(() => general))
}
const clamp = (v, a, b) => Math.max(a, Math.min(v, b))
const rad = Math.PI / 180
const mercY = (lat) => Math.asinh(Math.tan(lat * rad))
const invY = (y) => Math.atan(Math.sinh(y)) / rad
const placeName = (s) =>
  String(s).replace(
    /(仓配中心|仓储中心|中转站|中心|国际仓|空港|出口仓|冷链仓|集运仓|收货仓|分拨中心|国际机场|花仓|枢纽|货站|口岸|待装区|已装车|机场|中心仓|北仓|港口|货场|火车站|物流园|集散中心|(?<!塞得|巴生)港|仓|站)+$/,
    '',
  ) || s
const nice = (n) => Math.round(n * 10) / 10
const emptyCamera = { zoom: 1, x: 0, y: 0 }

/* Ground network. Different handling statuses at one location keep their service IDs.
 * One painted line may represent several confirmed loads on the same corridor. */
function network(s, parts, mode, focus) {
  const locations = s.locations || {},
    byId = new Map(s.resources.map((r) => [r.id, r])),
    orders = new Map(s.orders.map((o) => [o.id, o]))
  const points = new Map(),
    lines = new Map(),
    fixes = new Map(),
    missing = new Set()
  function point(name) {
    const coord = locations[name]
    if (!coord || !coord.every(Number.isFinite)) {
      missing.add(name)
      return
    }
    const key = coord.join(',')
    if (!points.has(key))
      points.set(key, { coord, key, name: placeName(name), orders: new Set(), modes: new Set(), links: 0 })
    return points.get(key)
  }
  for (const p of parts) {
    let start = 0
    p.legs.forEach((id, j) => {
      const r = typeof id === 'object' ? id : byId.get(id)
      if (!r) return
      start = Math.max(start, (r.depart || 0) * 24)
      let [from, to] = p.times?.[j] ?? [start, start + 24 * r.t]
      start = to
      if ((styles[mode] && r.mode !== mode) || !styles[r.mode]) return
      // A real position is available only when the carrier supplied a coordinate pair.
      const t = p.tracking?.leg === r.id ? p.tracking : null
      const order = orders.get(p.order)
      const observed = t
        ? {
            ...t,
            handoffEta: order?.tracking?.id === t.id ? order.tracking.handoffEta : t.eta,
          }
        : null
      const fixed = t && Number.isFinite(t.lon) && Number.isFinite(t.lat)
      if (fixed)
        fixes.set(t.id, {
          key: 'report-' + t.id,
          name: r.a + ' → ' + r.b,
          coord: [t.lon, t.lat],
          mode: r.mode,
          risk: !!order?.risk,
          orders: new Set([p.order]),
          reports: [observed],
          fix: true,
        })
      const a = point(r.a),
        b = point(r.b)
      if (!a || !b || a === b) return
      const key = [a.key, b.key, r.mode].join(':')
      if (!lines.has(key))
        lines.set(key, {
          key,
          a,
          b,
          mode: r.mode,
          orders: new Set(),
          kg: 0,
          m3: 0,
          resources: new Set(),
          vehicles: new Map(),
          reports: [],
          ...styles[r.mode],
        })
      const line = lines.get(key)
      line.resources.add(r.name)
      if (physical(r)) line.vehicles.set(r.id, r)
      line.orders.add(p.order)
      if (p.q && order) {
        if (order.kgPerBox == null || order.m3PerBox == null) line.unmeasured = true
        else {
          line.kg += p.q * order.kgPerBox
          line.m3 += p.q * order.m3PerBox
        }
      }
      if (observed) {
        line.reports.push(observed)
        line.fixed ||= fixed
        line.risk ||= !!order?.risk
      }
      if (!p.tracking && p.order && from < s.hour && s.hour < to) {
        line.position = (s.hour - from) / (to - from)
        line.eta = to - s.hour
      }
      line.risk ||= r.closed || r.affected?.length > 0
      for (const n of [a, b]) {
        n.orders.add(p.order)
        n.modes.add(r.mode)
        n.links++
        n.risk ||= line.risk
      }
    })
  }
  const rank = (item) => Number(item.orders.has(focus)) * 1000 + Number(!!item.risk) * 100 + item.orders.size
  return {
    lines: [...lines.values()].sort((a, b) => rank(a) - rank(b)),
    fixes: [...fixes.values()].sort((a, b) => rank(a) - rank(b)),
    points: [...points.values()].filter((p) => p.links).sort((a, b) => rank(b) - rank(a)),
    missing: [...missing],
  }
}

function cameraFor(w, h, points, view, globe) {
  let places = points.length
    ? points.map((p) => p.coord)
    : [
        [5, 53],
        [120, 10],
      ]
  const lons = places.map((p) => p[0]),
    lats = places.map((p) => mercY(clamp(p[1], -85, 85)))
  const west = Math.min(...lons),
    east = Math.max(...lons),
    south = Math.min(...lats),
    north = Math.max(...lats)
  const center = [(east + west) / 2, invY((north + south) / 2)]
  const padX = w < 550 ? 68 : 112,
    padY = h < 300 ? 82 : 117
  const scale = Math.max(
    64,
    Math.min((w - padX) / Math.max(0.045, (east - west) * rad), (h - padY) / Math.max(0.032, north - south)),
  )
  if (globe) {
    const pivot = [center[0] + view.x, clamp(center[1] + view.y, -85, 85)]
    const r = Math.min(w, h) * 0.457 * view.zoom
    return {
      pivot,
      r,
      proj: geoOrthographic()
        .translate([w / 2, h / 2])
        .rotate([-pivot[0], -pivot[1]])
        .scale(r),
    }
  }
  const pivot = [
    clamp(center[0] + view.x, -179.99, 179.99),
    clamp(invY(mercY(center[1]) + view.y * rad), -78, 78),
  ]
  const r = scale * view.zoom
  const proj = geoMercator()
    .translate([w / 2, h / 2])
    .center(pivot)
    .scale(r)
    .clipExtent([
      [0, 0],
      [w, h],
    ])
  return { pivot, r, proj, zoom: Math.log2((2 * Math.PI * r) / 512) }
}

// WebGL map and software renderer use the same Mercator camera, coordinates and local vector data.
function Ground({ camera, w, h, globe }) {
  const canvas = useRef(),
    el = useRef(),
    map = useRef(),
    latest = useRef(camera)
  const [ready, setReady] = useState(false),
    [geo, setGeo] = useState(general)
  latest.current = camera
  useEffect(() => {
    let alive = true
    detailed().then((x) => {
      if (alive) setGeo(x)
    })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (globe || !window.WebGL2RenderingContext) return
    let disposed = false
    Promise.all([import('maplibre-gl'), detailed()])
      .then(([lib, world]) => {
        if (disposed) return
        const cam = latest.current
        const engine = new lib.Map({
          container: el.current,
          interactive: false,
          attributionControl: false,
          renderWorldCopies: false,
          center: cam.pivot,
          zoom: cam.zoom,
          minZoom: -2,
          fadeDuration: 0,
          style: {
            version: 8,
            sources: {
              land: { type: 'geojson', data: world.countries },
              grid: { type: 'geojson', data: { type: 'Feature', geometry: grid, properties: {} } },
            },
            layers: [
              { id: 'water', type: 'background', paint: { 'background-color': '#c9e4f7' } },
              { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#f7f9f8' } },
              {
                id: 'boundary',
                type: 'line',
                source: 'land',
                paint: { 'line-color': '#b5c9d8', 'line-width': 0.8, 'line-opacity': 0.65 },
              },
              {
                id: 'graticule',
                type: 'line',
                source: 'grid',
                paint: { 'line-color': '#9bb7cc', 'line-opacity': 0.25, 'line-width': 0.7 },
              },
            ],
          },
        })
        map.current = engine
        engine.on('load', () => {
          if (!disposed) setReady(true)
        })
        engine.on('webglcontextlost', () => {
          if (!disposed) setReady(false)
        })
        engine.on('webglcontextrestored', () => {
          if (!disposed) setReady(true)
        })
      })
      .catch(() => {
        if (!disposed) setReady(false)
      })
    return () => {
      disposed = true
      map.current?.remove()
      map.current = null
      setReady(false)
    }
  }, [globe])
  useLayoutEffect(() => {
    if (map.current && !globe) {
      map.current.resize().jumpTo({ center: camera.pivot, zoom: camera.zoom })
      if (ready) return
    }
    const ctx = canvas.current.getContext('2d')
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.current.width = w * dpr
    canvas.current.height = h * dpr
    ctx.scale(dpr, dpr)
    const { proj, r } = camera,
      path = geoPath(proj, ctx)
    const draw = (what, fill, stroke, width) => {
      ctx.beginPath()
      path(what)
      if (fill) {
        ctx.fillStyle = fill
        ctx.fill()
      }
      if (stroke) {
        ctx.lineWidth = width
        ctx.strokeStyle = stroke
        ctx.stroke()
      }
    }
    if (globe) {
      const halo = ctx.createRadialGradient(w / 2, h / 2, r * 0.93, w / 2, h / 2, r * 1.1)
      halo.addColorStop(0, '#78bffc')
      halo.addColorStop(1, '#7dbfff00')
      ctx.fillStyle = halo
      ctx.fillRect(0, 0, w, h)
      draw({ type: 'Sphere' }, '#b6d9f5')
    } else {
      ctx.fillStyle = '#c9e4f7'
      ctx.fillRect(0, 0, w, h)
    }
    const base = globe || r < 250 ? general : geo
    draw(base.land, '#f7f9f8', '#b4cbd9', 0.9)
    draw(base.borders, null, '#b7cbd9', 0.85)
    draw(grid, null, '#98b2c447', 0.65)
    if (globe) {
      const shade = ctx.createRadialGradient(w / 2 - r * 0.1, h / 2 - r * 0.12, r * 0.47, w / 2, h / 2, r)
      shade.addColorStop(0, '#497b9900')
      shade.addColorStop(0.8, '#4881b532')
      shade.addColorStop(1, '#4579ab9e')
      draw({ type: 'Sphere' }, shade, '#fff', 1.4)
    }
  }, [camera, w, h, ready, globe, geo])
  return (
    <div className="at-base" aria-hidden="true">
      <canvas ref={canvas} style={{ visibility: ready && !globe ? 'hidden' : 'visible' }} />
      <div className="at-webgl" ref={el} style={{ opacity: ready && !globe ? 1 : 0 }} />
    </div>
  )
}

// Use an Earth-centred 3D frame. Rotate the sphere into camera space, lift
// each geodesic above the surface and occlude the far side at the horizon.
function worldPoint([lon, lat]) {
  return new Vector3(
    Math.sin(lon * rad) * Math.cos(lat * rad),
    Math.sin(lat * rad),
    Math.cos(lon * rad) * Math.cos(lat * rad),
  )
}
// Schematic waypoints keep the demonstration's shipping lanes in the straits,
// particularly Suez – Gibraltar – the English Channel. No routing costs use them.
const strait = [
  [104.3, 1.17],
  [103.5, 1.15],
  [101.4, 2.75],
  [99, 4.3],
  [96, 6.5],
]
const suez = [
  [32.36, 31.8],
  [28, 34.3],
  [16.5, 35.6],
  [11, 37.7],
  [5, 38],
  [-5.7, 35.99],
  [-9.95, 36.5],
  [-10, 43.5],
  [-5.5, 49.65],
  [1.4, 50.9],
  [3.9, 52],
]
function waterRoute(a, b) {
  let via = []
  if (b.name === '新加坡')
    via = [
      ...(a.name === '重庆'
        ? [
            [112, 30],
            [117, 30.4],
            [122.9, 31.5],
          ]
        : []),
      ...(a.coord[1] > 28
        ? [
            [122.9, 28.8],
            [119.6, 24.5],
          ]
        : []),
      [115.5, 18],
      [111, 9],
      [104.6, 1.4],
    ]
  if (b.name === '科伦坡') via = [...strait, [81.1, 5.3], [79.6, 5.5]]
  if (b.name === '迪拜') via = [...strait.slice(3), [78.4, 5.8], [73, 11], [60, 23], [56.7, 26.5]]
  if (b.name === '塞得港')
    via = [
      [43.3, 12.6],
      [39, 20],
      [33, 28],
      [32.5, 30],
    ]
  if (a.name === '塞得港')
    via = [
      ...suez,
      ...(b.name === '汉堡'
        ? [
            [4, 53.7],
            [8.5, 54],
          ]
        : []),
    ]
  if (b.name === '胡志明市')
    via = [
      [122.2, 29.5],
      [118, 22],
      [108, 10],
    ]
  if (b.name === '鹿特丹' && a.name !== '塞得港')
    via = [[113, 14], [105, 3], ...strait, [80, 5.5], [51.5, 12], [43.3, 12.6], [39, 20], [33, 28], ...suez]
  if (!via.length) return null
  const pts = [a.coord, ...via, b.coord],
    legs = pts.slice(1).map((p, i) => geoInterpolate(pts[i], p))
  const len = legs.reduce((n, l) => n + l.distance, 0)
  return (t) => {
    let dist = t * len
    for (const l of legs) {
      if (dist <= l.distance) return l(dist / l.distance)
      dist -= l.distance
    }
    return b.coord
  }
}
function flight(line, cam, globe, w, h) {
  const { a, b, mode } = line,
    p = cam.proj(a.coord),
    q = cam.proj(b.coord)
  const dist = Math.max(1, Math.hypot(q[0] - p[0], q[1] - p[1]))
  const leg = geoInterpolate(a.coord, b.coord)
  const sea = mode === '海运' && waterRoute(a, b)
  const lift = { 公路: 0.025, 铁路: 0.075, 海运: 0.012, 航空: 0.23 }[mode]
  const bend = { 公路: -0.08, 铁路: 0.12, 海运: -0.24, 航空: 0.28 }[mode]
  const ax = q[0] - p[0],
    ay = q[1] - p[1]
  const sign = ax < 0 ? -1 : 1
  const at = (t) => {
    if (!globe) {
      if (sea) return cam.proj(sea(t))
      const delta = 4 * t * (1 - t) * bend * sign * Math.min(1, 405 / dist)
      return [p[0] + ax * t + ay * delta, p[1] + ay * t - ax * delta]
    }
    const v = worldPoint(sea ? sea(t) : leg(t))
      .applyAxisAngle(new Vector3(0, 1, 0), -cam.pivot[0] * rad)
      .applyAxisAngle(new Vector3(1, 0, 0), cam.pivot[1] * rad)
      .multiplyScalar(1 + Math.sin(t * Math.PI) * lift * Math.min(1, leg.distance))
    if (v.z < 0 && v.x * v.x + v.y * v.y <= 1) return null
    return [w / 2 + v.x * cam.r, h / 2 - v.y * cam.r]
  }
  let d = '',
    pen = false
  if (!globe && !sea) {
    const c = at(0.5)
    d = 'M' + p + 'Q' + [2 * c[0] - (p[0] + q[0]) / 2, 2 * c[1] - (p[1] + q[1]) / 2] + ' ' + q
  } else
    for (let i = 0, N = sea ? 130 : 48; i <= N; i++) {
      const pt = at(i / N)
      if (pt) d += (pen ? 'L' : 'M') + pt.map(nice)
      pen = !!pt
    }
  return { ...line, d, dist, at }
}

function layout(net, cam, w, h, globe, focus, compact) {
  const visible = (p) => !globe || geoDistance(p, cam.pivot) < Math.PI / 2
  const fixes = net.fixes
    .filter((f) => visible(f.coord))
    .map((f) => {
      const [x, y] = cam.proj(f.coord)
      return { ...f, x, y }
    })
    .filter((f) => Number.isFinite(f.x) && Number.isFinite(f.y))
  const lines = net.lines.map((l) => flight(l, cam, globe, w, h)).filter((l) => l.d)
  const nodes = net.points
    .filter((n) => visible(n.coord))
    .map((n) => {
      const [x, y] = cam.proj(n.coord)
      return { ...n, x, y, major: n.orders.has(focus) || n.links >= 4 || net.points.length <= 5 }
    })
  const boxes = [
    [10, 10, 136, 48],
    [w - 52, 8, w, h < 240 ? 82 : 168],
    [3, h - 53, w < 490 ? w - 8 : 297, h - 3],
    [w - 165, h - 21, w, h],
  ]
  const reserve = (x, y, r, s) => {
    if (x < r + 6 || x > w - r - 6 || y < s + 6 || y > h - s - 6) return false
    if (boxes.some(([a, b, c, d]) => x + r > a && x - r < c && y + s > b && y - s < d)) return false
    boxes.push([x - r, y - s, x + r, y + s])
    return true
  }
  for (const n of nodes) boxes.push([n.x - 7, n.y - 7, n.x + 7, n.y + 7])
  for (const f of fixes) boxes.push([f.x - 15, f.y - 15, f.x + 15, f.y + 15])
  const reps = [],
    byMode = new Map()
  const ranked = lines
    .slice()
    .sort(
      (a, b) =>
        Number(b.orders.has(focus)) - Number(a.orders.has(focus)) ||
        Number(b.position != null) - Number(a.position != null) ||
        b.dist - a.dist,
    )
  function addVehicle(l) {
    if (l.fixed || l.dist < 65 || reps.some((m) => m.l === l)) return
    const planned = l.position == null || !!l.reports.length
    const candidates = planned ? [0.48, 0.62, 0.35, 0.75] : [l.position]
    for (const f of candidates) {
      const p = l.at(f)
      if (!p || !reserve(...p, 17, 17)) continue
      boxes.push([p[0] - 27, p[1] - 24, p[0] + 27, p[1] + 24])
      reps.push({ x: p[0], y: p[1], l, planned })
      byMode.set(l.mode, (byMode.get(l.mode) || 0) + 1)
      break
    }
  }
  for (const l of ranked) if (!byMode.has(l.mode)) addVehicle(l)
  for (const l of ranked)
    if (reps.length < Math.min(11, Math.round((w * h) / 48000)) && byMode.get(l.mode) < 3) addVehicle(l)
  const cities = [],
    countries = []
  for (let n of nodes) {
    const weight = n.major && !compact ? 13 : 11
    const r = (n.name.length * weight) / 2 + 3
    const offsets = [
      [0, -18],
      [r + 8, 0],
      [-r - 8, 0],
      [0, 18],
      [r + 5, -12],
      [-r - 5, -12],
      [r + 5, 12],
      [-r - 5, 12],
    ]
    for (let [dx, dy] of offsets) {
      if (!reserve(n.x + dx, n.y + dy, r, 9)) continue
      cities.push({ ...n, x: n.x + dx, y: n.y + dy, weight })
      break
    }
  }
  for (let [name, lon, lat, sea] of regions) {
    if (!visible([lon, lat]) || (globe && geoDistance([lon, lat], cam.pivot) > 1.22)) continue
    const [x, y] = cam.proj([lon, lat])
    if (reserve(x, y, 8 * name.length, 10)) countries.push({ name, x, y, sea })
  }
  return { lines, nodes, cities, countries, reps, fixes }
}

function MapButton({ label, children, onClick, active }) {
  return (
    <button
      type="button"
      className={active ? 'at-on' : ''}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
export default function Atlas({ state, parts, onSelect, focus, mode, compact = false }) {
  const root = useRef(),
    drag = useRef(null),
    cameraRef = useRef(),
    previous = useRef()
  const [size, setSize] = useState([800, 450]),
    [w, h] = size
  const [globe, setGlobe] = useState(false),
    [view, setView] = useState(emptyCamera)
  const [filter, setFilter] = useState(''),
    [full, setFull] = useState(false)
  const [hover, setHover] = useState(null),
    [picked, pick] = useState(null)
  const [cursor, setCursor] = useState([0, 0])
  const raw = parts || state.plan?.parts || [],
    selectedMode = mode || filter
  const net = useMemo(() => network(state, raw, selectedMode, focus), [state, parts, selectedMode, focus])
  const narrow = w < 545 || (compact && !full)
  const layoutKey = String(state.scenario) + ':' + selectedMode + ':' + (focus || '') + ':' + globe
  const camera = useMemo(
    () => cameraFor(w, h, [...net.points, ...net.fixes], view, globe),
    [w, h, net, view, globe],
  )
  cameraRef.current = camera
  const drawing = useMemo(
    () => layout(net, camera, w, h, globe, focus, narrow),
    [net, camera, w, h, globe, focus, narrow],
  )
  const objects = [...drawing.lines, ...drawing.nodes, ...drawing.fixes]
  const item = objects.find((x) => x.key === (picked || hover))
  const target = focus || (!item ? null : [...item.orders][0])
  const inactive = (x) => !!target && !x.orders.has(target)
  const faded = state.routeOptions ? 0.46 : 0.14
  const emphasis = (x) => target && x.orders.has(target)
  const zoom = (factor) => setView((v) => ({ ...v, zoom: clamp(v.zoom * factor, 0.55, globe ? 6 : 14) }))
  useEffect(() => {
    if (previous.current !== layoutKey) {
      previous.current = layoutKey
      setView(emptyCamera)
      pick(null)
      setHover(null)
    }
  }, [layoutKey])
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') {
        pick(null)
        setFull(false)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  useLayoutEffect(() => {
    const node = root.current
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setSize([Math.round(width), Math.round(height)])
    })
    observer.observe(node)
    const wheel = (e) => {
      e.preventDefault()
      const cam = cameraRef.current
      const { left, top, width, height } = node.getBoundingClientRect()
      const x = (e.clientX - left - width / 2) / cam.r / rad,
        y = (e.clientY - top - height / 2) / cam.r / rad
      setView((v) => {
        const z = clamp(v.zoom * Math.exp(-e.deltaY * 0.0015), 0.55, globe ? 6 : 14)
        const a = globe ? 0 : 1 - v.zoom / z
        return { zoom: z, x: v.x + x * a, y: v.y - y * a }
      })
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      node.removeEventListener('wheel', wheel)
    }
  }, [full, globe])
  const pointer = (e) => {
    const { left, top } = root.current.getBoundingClientRect()
    return [e.clientX - left, e.clientY - top]
  }
  function down(e) {
    if (e.button !== 0) return
    const [x, y] = pointer(e)
    const key = e.target.closest('[data-atlas]')?.dataset.atlas
    drag.current = { x, y, key, view, id: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e) {
    const [x, y] = pointer(e),
      p = drag.current
    if (p) {
      const dx = x - p.x,
        dy = y - p.y
      if (p.id !== e.pointerId || Math.abs(dx) + Math.abs(dy) < 4) return
      p.moved = true
      setHover(null)
      pick(null)
      const multiplier = 1 / (camera.r * rad)
      setView({ ...p.view, x: p.view.x - dx * multiplier, y: p.view.y + dy * multiplier })
    } else if (!picked) {
      const key = e.target.closest('[data-atlas]')?.dataset.atlas
      setHover(key)
      if (key) setCursor([x, y])
    }
  }
  function up(e) {
    const p = drag.current
    drag.current = null
    if (!p || p.moved) return
    const obj = objects.find((x) => x.key === p.key)
    if (obj && !obj.fix && onSelect && obj.orders.size === 1) {
      onSelect([...obj.orders][0])
      setHover(null)
      pick(null)
      return
    }
    setCursor(pointer(e))
    setHover(null)
    pick(p.key || null)
  }
  const popupWidth = Math.min(240, w - 24)
  const selectedOrders = item ? [...item.orders] : []
  const popupHeight = Math.min(
    h - 24,
    (picked ? 114 + 33 * selectedOrders.length + 42 * (item?.vehicles?.size || 0) : 90) +
      (item?.reports?.length ? 74 : 0),
  )
  const map = (
    <div
      className={['atlas-map', full && 'at-full', globe && 'at-globe', narrow && 'at-small']
        .filter(Boolean)
        .join(' ')}
      ref={root}
    >
      <Ground camera={camera} w={w} h={h} globe={globe} />
      <svg
        className="at-overlay"
        viewBox={'0 0 ' + w + ' ' + h}
        role="img"
        tabIndex={0}
        aria-label={'运输路线地图，共 ' + net.lines.length + ' 个运输区段。可拖动或用方向键平移，滚轮缩放。'}
        onKeyDown={(e) => {
          const ds = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]
          if (ds) {
            e.preventDefault()
            const step = 40 / camera.r / rad
            setView((v) => ({ ...v, x: v.x + ds[0] * step, y: v.y + ds[1] * step }))
          }
          if (e.key === '+' || e.key === '=') zoom(1.3)
          if (e.key === '-') zoom(0.77)
        }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          drag.current = null
        }}
        onPointerLeave={() => setHover(null)}
      >
        <g textAnchor="middle" dominantBaseline="central" pointerEvents="none">
          {drawing.countries.map((n) => (
            <text
              key={n.name}
              x={n.x}
              y={n.y}
              fill={n.sea ? '#699abc' : '#91a5b2'}
              letterSpacing={n.sea ? 4 : 2}
              fontSize={n.sea ? 11 : 10.5}
            >
              {n.name}
            </text>
          ))}
        </g>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {drawing.lines
            .slice()
            .sort((a, b) => Number(emphasis(a)) - Number(emphasis(b)))
            .map((l) => {
              const color = l.risk ? '#e0463c' : l.color
              const hot = emphasis(l),
                lineWidth = hot ? 3.35 : l.risk ? 2.8 : l.orders.size > 2 ? 2.45 : 1.85
              return (
                <g
                  key={l.key}
                  data-atlas={l.key}
                  opacity={inactive(l) ? faded : hot || l.risk ? 1 : net.lines.length > 30 ? 0.76 : 0.93}
                >
                  <path d={l.d} stroke="white" opacity=".78" strokeWidth={lineWidth + 1.8} />
                  <path
                    d={l.d}
                    stroke={color}
                    strokeWidth={lineWidth}
                    strokeDasharray={l.risk ? '3 4' : l.mode === '航空' ? '6 5' : undefined}
                  />
                  {l.dist > 50 && !l.reports.length && (l.position != null || hot) && (
                    <circle className="at-flow" r="2.45" fill="white" stroke={color} strokeWidth="1.2">
                      <animateMotion
                        path={l.d}
                        dur={Math.max(3, Math.min(9, l.dist / 76)) + 's'}
                        repeatCount="indefinite"
                      />
                    </circle>
                  )}
                  <path d={l.d} stroke="transparent" strokeWidth="12" />
                </g>
              )
            })}
        </g>
        {drawing.nodes.map((n) => {
          const col = n.risk ? '#dd453e' : n.modes.size === 1 ? styles[[...n.modes][0]].color : '#1a4382'
          return (
            <g
              key={n.key}
              data-atlas={n.key}
              transform={'translate(' + n.x + ',' + n.y + ')'}
              opacity={inactive(n) ? 0.32 : 1}
            >
              {n.major && <circle r="11" fill={col} opacity=".14" />}
              <circle r={n.major ? 5.8 : 4.2} fill={col} stroke="#fff" strokeWidth="1.8" />
              {n.major && <circle r="1.85" fill="#fff" />}
              <circle r="8" fill="transparent" />
            </g>
          )
        })}
        {drawing.reps.map(({ x, y, l, planned }) => {
          const Icon = l.risk ? AlertTriangle : l.Icon,
            color = l.risk ? '#e0463c' : l.color
          return (
            <g
              data-atlas={l.key}
              transform={'translate(' + x + ',' + y + ')'}
              key={l.key}
              opacity={inactive(l) ? faded : 1}
            >
              <circle
                className="at-service-halo"
                pointerEvents="none"
                fill={color}
                r="17"
                opacity={item?.key === l.key ? 0.2 : 0}
              />
              <circle r="12.8" cy="1" fill="#1f4773" opacity=".12" />
              <circle
                r="11.4"
                fill={planned ? 'white' : color}
                stroke={planned ? color : 'white'}
                strokeWidth="1.6"
              />
              <Icon
                x={-6.6}
                y={-6.6}
                width="13.2"
                height="13.2"
                strokeWidth={2.4}
                color={planned ? color : 'white'}
              />
            </g>
          )
        })}
        {drawing.fixes.map((f) => (
          <g
            key={f.key}
            data-atlas={f.key}
            transform={'translate(' + f.x + ',' + f.y + ')'}
            opacity={inactive(f) ? faded : 1}
          >
            <title>{f.reports[0].order + ' · 上报定位 ' + sim(f.reports[0].at)}</title>
            <circle r="15" opacity=".2" fill={f.risk ? '#b63424' : '#00846c'} />
            <circle r="10" fill={f.risk ? '#b63424' : '#00846c'} stroke="white" strokeWidth="1.8" />
            <LocateFixed x="-7" y="-7" width="14" height="14" color="white" strokeWidth={2.8} />
          </g>
        ))}
        <g textAnchor="middle" dominantBaseline="central" className="at-city">
          {drawing.cities.map((n) => (
            <text
              key={n.key}
              data-atlas={n.key}
              x={n.x}
              y={n.y}
              fontWeight={n.major ? 700 : 550}
              fontSize={n.weight}
              fill={n.risk ? '#bc3628' : '#243e5d'}
              opacity={inactive(n) ? 0.35 : 1}
            >
              {n.name}
            </text>
          ))}
        </g>
      </svg>
      <div className="at-switch at-ui">
        <MapButton label="平面地图" active={!globe} onClick={() => setGlobe(false)}>
          <FoldMap size={14} />
          2D
        </MapButton>
        <MapButton label="三维地球" active={globe} onClick={() => setGlobe(true)}>
          <Globe2 size={14} />
          3D
        </MapButton>
      </div>
      <div className="at-tools">
        <div className="at-ui">
          <MapButton label={full ? '退出全屏' : '全屏地图'} onClick={() => setFull(!full)}>
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </MapButton>
        </div>
        <div className="at-ui at-zoom">
          <MapButton label="放大地图" onClick={() => zoom(1.35)}>
            <Plus size={16} />
          </MapButton>
          <MapButton label="缩小地图" onClick={() => zoom(0.74)}>
            <Minus size={16} />
          </MapButton>
          <MapButton
            label="复位视角"
            onClick={() => {
              setView(emptyCamera)
              pick(null)
            }}
          >
            <LocateFixed size={16} />
          </MapButton>
        </div>
      </div>
      {!styles[mode] && (
        <div className="at-ui at-legend">
          {Object.entries(styles).map(([key, { color, Icon }]) => (
            <MapButton
              key={key}
              label={'筛选' + key}
              active={filter === key}
              onClick={() => setFilter(filter === key ? '' : key)}
            >
              <Icon size={14} color={color} strokeWidth={2.5} />
              {key}
            </MapButton>
          ))}
        </div>
      )}
      <span
        className="at-caption"
        title="准星为上报坐标，实心运输工具为班次估算位置，空心运输工具仅表示运输方式。路线为城市间示意。"
      >
        {net.fixes.length > 0 && '准星为上报位置 · '}路线示意 · Natural Earth
      </span>
      {!net.fixes.length && (!net.lines.length || net.missing.length > 0) && (
        <div className="at-empty">
          {net.missing.length
            ? net.missing.slice(0, 3).join('、') + ' 尚未设置坐标'
            : '暂无' + (styles[selectedMode] ? selectedMode : '') + '线路'}
        </div>
      )}
      {item && (
        <div
          className={'at-pop' + (picked ? ' at-picked' : '')}
          style={{
            left: clamp(cursor[0] + 12, 12, w - popupWidth - 12),
            width: popupWidth,
            top: clamp(cursor[1] + 12, 12, h - popupHeight - 12),
            maxHeight: h - 24,
          }}
        >
          {picked && (
            <button type="button" className="at-close" aria-label="关闭线路详情" onClick={() => pick(null)}>
              <X size={14} />
            </button>
          )}
          <strong>{item.a ? item.a.name + ' → ' + item.b.name : item.name}</strong>
          <span>
            {item.mode ? item.mode + ' · ' : ''}
            {state.routeOptions
              ? selectedOrders.length + ' 种方案'
              : selectedOrders.filter(Boolean).length + ' 笔订单'}
            {item.risk ? ' · 存在异常' : ''}
          </span>
          {item.unmeasured ? (
            <span>货物重量或体积待维护</span>
          ) : (
            item.kg > 0 && (
              <span>
                货物 {Number(item.kg.toFixed(3))} kg · {Number(item.m3.toFixed(6))} m³
              </span>
            )
          )}
          {item.reports?.slice(0, picked ? item.reports.length : 1).map((t) => (
            <span key={t.id} className="at-report">
              {t.order} · {sim(t.at)} 上报
              <br />
              {t.label} · {t.position}
              {item.fix && (
                <>
                  <br />
                  {t.lat.toFixed(5)}, {t.lon.toFixed(5)}
                </>
              )}
              {['moving', 'departed'].includes(t.stage) && (
                <>
                  <br />
                  预计到站 {sim(t.handoffEta ?? t.eta)}
                </>
              )}
            </span>
          ))}
          {!item.reports?.length && item.eta != null && (
            <span>
              按班次推算 {Math.round(item.position * 100)}% · 约 {Math.ceil(item.eta)} 小时后到站
            </span>
          )}
          {picked && item.resources && <span>{[...item.resources].join(' / ')}</span>}
          {picked &&
            item.vehicles &&
            [...item.vehicles.values()].map((r) => (
              <span key={r.id}>
                {r.id} · 已配 / 上限
                <br />
                {capacityText(r, true)}
              </span>
            ))}
          {picked &&
            selectedOrders.map((id) => (
              <button
                type="button"
                key={id}
                className="at-order"
                disabled={!onSelect}
                onClick={() => {
                  pick(null)
                  onSelect(id)
                }}
              >
                {id ? id + ' · ' + state.orders.find((o) => o.id === id)?.name : '查看未分配的运输服务'}
                {onSelect ? ' ›' : ''}
              </button>
            ))}
        </div>
      )}
    </div>
  )
  return full ? createPortal(map, document.body) : map
}
