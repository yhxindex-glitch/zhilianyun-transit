import React, { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope'
import {
  LayoutDashboard,
  Route,
  PackageOpen,
  Boxes,
  FlaskConical,
  Settings2,
  TriangleAlert,
  BrainCircuit,
  Bell,
  ChevronDown,
  Play,
  Pause,
  Plus,
  Network,
  PanelLeft,
  UsersRound,
  LogOut,
  FileUp,
  ArrowLeft,
  LoaderCircle,
  UserRound,
  Layers3,
  Wrench,
  LocateFixed,
  ChartGantt,
} from 'lucide-react'
import { get, sim, Table, Modal, Badge } from './ui'
import { CustomerQuote, provenance } from './CustomerQuote'
import Dashboard from './Dashboard'
import { AI, Maintenance } from './AI'
import Connection from './Connection'
import { Sim, Risks, Inject, Proposals } from './Events'
import RiskSandbox from './RiskSandbox'
import Routes from './Routes'
import Tracking from './Tracking'
import Replan from './Replan'
import { Orders, Assets, Editor, ImportDialog, OrderInfo, Quote } from './Operations'
import './style.css'

const nav = [
  ['ai', 'AI 工作台', BrainCircuit],
  ['home', '运营总览', LayoutDashboard],
  ['routes', '订单路线规划', Route],
  ['orders', '订单与调度', PackageOpen],
  ['sim', '演练管理', ChartGantt],
  ['tracking', '在途追踪', LocateFixed],
  ['risks', '风险与事件', TriangleAlert],
  ['sandbox', '业务仿真中心', FlaskConical],
  ['assets', '客户与资源', Boxes],
  ['settings', 'AI 服务', Settings2],
  ['maintenance', '系统维护', Wrench],
  ['accounts', '账号与权限', UsersRound],
]
const roleNames = { admin: '企业管理员', operator: '调度员', viewer: '观察员', maintainer: '系统维护员' }
export async function request(path, body) {
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  )
  if (response.status === 204) return null
  const json = await response.json().catch(() => ({}))
  if (!response.ok) {
    if (response.status === 401 && path != '/api/login') window.dispatchEvent(new Event('expired'))
    throw Error(
      typeof json.detail === 'string' ? json.detail : json.error || '请求失败，请检查数据和服务状态',
    )
  }
  return json
}
function Access({ signIn, err }) {
  const [message, set] = useState(err)
  async function login(e) {
    e.preventDefault()
    try {
      signIn(await request('/api/login', Object.fromEntries(new FormData(e.target))))
    } catch (error) {
      set(error.message)
    }
  }
  return (
    <div className="centerScreen">
      <form className="panel pad stack" style={{ width: 350 }} onSubmit={login}>
        <Brand />
        <h2>登录运输工作台</h2>
        <input placeholder="账号" name="name" required />
        <input placeholder="密码" name="password" type="password" required />
        {message && <span className="danger">{message}</span>}
        <button className="btn primary">登录</button>
      </form>
    </div>
  )
}
function Accounts({ user, toast, signIn }) {
  const [list, setList] = useState([]),
    [logs, setLogs] = useState([])
  function load() {
    request('/api/users').then(setList)
    request('/api/audit').then(setLogs)
  }
  useEffect(load, [])
  async function submit(e) {
    e.preventDefault()
    const form = e.target
    try {
      const u = await request('/api/users', Object.fromEntries(new FormData(form)))
      if (user.local) signIn(u)
      form.reset()
      load()
      toast('已创建账号')
    } catch (error) {
      toast(error.message)
    }
  }
  return (
    <div className="stack">
      <div className="panel pad stack">
        <h3>{user.local ? '启用账号登录' : '创建账号'}</h3>
        <p>
          {user.local
            ? '现在仅允许本机访问。创建首个管理员后，工作台将要求账号登录。请牢记密码。'
            : '企业管理员负责审批、账号和 AI 接入。调度员处理日常业务。系统维护员管理模型和演练，可查看业务数据。观察员仅可查看。'}
        </p>
        <form className="row wrap" onSubmit={submit}>
          <input placeholder="用户名" name="name" required />
          <input
            type="password"
            minLength={8}
            autoComplete="new-password"
            placeholder="至少 8 位密码"
            name="password"
            required
          />
          <select name="role">
            {Object.entries(roleNames).map(([k, v]) => (
              <option key={k} value={k} disabled={user.local && k !== 'admin'}>
                {v}
              </option>
            ))}
          </select>
          <button className="btn primary">
            <Plus />
            创建账号
          </button>
        </form>
        {list.map((u) => (
          <div className="row" key={u.name}>
            <UserRound size={16} />
            {u.name}
            <Badge>{roleNames[u.role]}</Badge>
            {user.name !== u.name && (
              <button
                className="link danger"
                onClick={async () => {
                  if (confirm('移除 ' + u.name + ' 的访问权限？')) {
                    await request('/api/users', { name: u.name, remove: true })
                    load()
                  }
                }}
              >
                移除
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="panel">
        <h3 className="pad">操作审计</h3>
        <Table
          heads={['时间（UTC）', '账号', '动作', '快照版本']}
          rows={logs.map((l, i) => (
            <tr key={i}>
              <td>{l.time}</td>
              <td>{l.name}</td>
              <td>{l.action}</td>
              <td>V{l.rev}</td>
            </tr>
          ))}
        />
      </div>
    </div>
  )
}
function Brand() {
  return (
    <div className="brand">
      <img src="/mark.svg" width="36" />
      <strong>智联运</strong>
      <span>Transit</span>
    </div>
  )
}
const pages = {
  home: Dashboard,
  sim: Sim,
  sandbox: RiskSandbox,
  risks: Risks,
  tracking: Tracking,
  routes: Routes,
  orders: Orders,
  assets: Assets,
  settings: Connection,
  maintenance: Maintenance,
  ai: AI,
  accounts: Accounts,
}
function Source({ s, close }) {
  return (
    <Modal title="数据来源" sub={get(s.scenarios, s.scenario)?.name} onClose={close}>
      <div className="stack">
        <p>{provenance(s).detail}</p>
        <div className="hint">
          在途追踪区分承运回报和班次预计。地图按城市坐标展示线路，未上报的位置不代表实时定位。演练温度曲线和设备编号来自仿真。D+0
          表示提货基准日。
        </div>
        <p>费用和时效由运筹引擎计算。风险评分使用业务规则，模型建议需人工复核后才能提交。</p>
      </div>
    </Modal>
  )
}
function readView() {
  const path = location.hash.slice(1)
  if (path === 'sim' || path === 'lab/sandbox') return { id: 'sandbox', lab: false }
  return { id: path.replace(/^lab\//, '') || 'ai', lab: path.startsWith('lab/') }
}
const dialogs = {
  source: Source,
  customer: CustomerQuote,
  inject: Inject,
  plans: Proposals,
  replan: Replan,
  edit: Editor,
  import: ImportDialog,
  info: OrderInfo,
  quote: Quote,
}
function App() {
  const [s, setS] = useState(),
    [user, signIn] = useState(),
    [ai, setAi] = useState({}),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(''),
    [fold, collapse] = useState(false),
    [menu, showMenu] = useState(false)
  const [view, setView] = useState({ ...readView(), ctx: {}, n: 0 }),
    [dialog, setDialog] = useState(null)
  const last = useRef({}),
    msg = useRef(0),
    top = useRef()
  function toast(message) {
    setNotice(String(message))
    clearTimeout(msg.current)
    msg.current = setTimeout(() => setNotice(''), 4200)
  }
  function sync(st) {
    if (
      st?.rev != null &&
      (last.current.rev == null ||
        last.current.rev < st.rev ||
        (last.current.rev === st.rev && last.current.hour <= st.hour))
    ) {
      last.current = st
      setS(st)
    }
  }
  async function refresh() {
    const st = await request('/api/state')
    sync(st)
    await request('/api/ai/status')
      .then(setAi)
      .catch(() => {})
    return st
  }
  useEffect(() => {
    window.addEventListener('expired', () => signIn(null))
    request('/api/me')
      .then(signIn)
      .catch(() => signIn(null))
    window.addEventListener('popstate', () => {
      setView((v) => ({ ...readView(), ctx: {}, n: v.n + 1 }))
      setDialog(null)
    })
  }, [])
  useEffect(() => {
    if (!user) return
    refresh().catch((e) => toast(e.message))
    let active = true,
      t
    function updateService() {
      if (active && !document.hidden)
        request('/api/ai/status')
          .then((v) => {
            if (active) setAi(v)
          })
          .catch(() => {})
    }
    window.addEventListener('focus', updateService)
    const serviceTimer = setInterval(updateService, 30000)
    async function poll() {
      if (active && !document.hidden)
        try {
          const st = await request(
            '/api/state?rev=' + (last.current.rev ?? -1) + '&hour=' + (last.current.hour ?? -1),
          )
          if (st && active) {
            if (st.scenario !== last.current.scenario) setDialog(null)
            if (st.history[0]?.action === 'tick' && last.current.rev !== st.rev && !st.speed)
              toast('事件状态已更新，请复核调度提案')
            if (st.scenario === last.current.scenario && st.rev > last.current.rev) {
              const currentRisk = st.orders.find(
                (o) =>
                  o.phase === 'transit' &&
                  o.missedConnection &&
                  !get(last.current.orders, o.id)?.missedConnection,
              )
              if (currentRisk) toast(currentRisk.id + ' 预计错过接续班次，请前往在途追踪重新规划')
            }
            sync(st)
          }
        } catch {}
      if (active) t = setTimeout(poll, last.current.speed ? 1000 : 3000)
    }
    t = setTimeout(poll, 1800)
    return () => {
      active = false
      window.removeEventListener('focus', updateService)
      clearInterval(serviceTimer)
      clearTimeout(t)
    }
  }, [user])
  function go(id, ctx = {}, inLab = lab) {
    const nextLab = id !== 'sandbox' && canMaintain && (inLab || id === 'sim')
    if (id !== view.id || nextLab !== lab) history.pushState(null, '', '#' + (nextLab ? 'lab/' : '') + id)
    setView((v) => ({ id, lab: nextLab, ctx, n: v.n + 1 }))
    setDialog(null)
    showMenu(false)
    top.current?.scrollTo(0, 0)
  }
  function open(id, ctx = {}) {
    setDialog({ id, ctx, rev: last.current.rev })
  }
  function close() {
    setDialog(null)
  }
  async function act(action, payload = {}) {
    setBusy(
      ['event', 'solve', 'recover', 'advance'].includes(action)
        ? '正在校验班次和运力，计算受影响的订单…'
        : '正在更新工作区…',
    )
    try {
      const next = await request('/api/action/' + action, {
        rev: dialog?.rev ?? last.current.rev,
        ...payload,
      })
      sync(next)
      setDialog((prev) => (prev ? { ...prev, rev: next.rev } : prev))
      return next
    } catch (e) {
      toast(e.message)
      if (e.message.includes('版本冲突')) close()
      refresh().catch(() => {})
      e.notified = true
      throw e
    } finally {
      setBusy('')
    }
  }
  if (user === null) return <Access signIn={signIn} />
  if (!s || !user)
    return (
      <div className="centerScreen">
        <div className="stack">
          <Brand />
          {notice || '正在载入运输网络…'}
          {notice && (
            <button className="btn" onClick={() => location.reload()}>
              重新连接
            </button>
          )}
        </div>
      </div>
    )
  const isAdmin = user.role === 'admin',
    isTech = user.role === 'maintainer',
    canMaintain = isAdmin || isTech,
    canSimulate = !isTech || s.scenario !== 'custom',
    canChat = isAdmin || user.role === 'operator',
    lab = canMaintain && view.lab,
    canEdit = canChat || (isTech && lab && s.scenario !== 'custom')
  const id =
    Object.hasOwn(pages, view.id) &&
    (view.id !== 'sim' || lab) &&
    (view.id !== 'sandbox' || canSimulate) &&
    (view.id !== 'ai' || canChat) &&
    (view.id !== 'accounts' || isAdmin) &&
    (!['settings', 'maintenance'].includes(view.id) || canMaintain)
      ? view.id
      : isTech
        ? 'maintenance'
        : 'home'
  const Page = pages[id],
    D = dialogs[dialog?.id],
    title = nav.find((n) => n[0] === id)[1]
  const count = s.events.filter((e) => e.status === 'active').length
  const missed = s.orders.filter((o) => o.phase === 'transit' && o.missedConnection).length
  const p = {
    s,
    go,
    toast,
    user,
    act,
    request,
    sync,
    refresh,
    context: view.ctx,
    open,
    close,
    canEdit,
    isAdmin,
    canMaintain,
    canSimulate,
    canChat,
    lab,
    ai,
    signIn,
  }
  return (
    <div className={'shell ' + (fold ? 'fold ' : '') + (menu ? 'menu' : '')}>
      {menu && <button className="scrim" onClick={() => showMenu(false)} />}
      <aside className="side">
        <Brand />
        <nav>
          {nav.map(([k, label, Icon]) =>
            k === 'maintenance' || k === 'accounts' || (k === 'settings' && !canMaintain) ||
            (k === 'ai' && !canChat) || (k === 'sim' && !lab) || (k === 'sandbox' && !canSimulate) ? null : (
              <React.Fragment key={k}>
                {[canChat ? 'ai' : 'home', lab ? 'sim' : 'tracking', 'assets'].includes(k) && (
                  <small className="navgroup">
                    {k === 'assets' ? '资源与服务' : k === 'sim' ? '仿真与预警' : k === 'tracking' ? '运输监控' : '日常业务'}
                  </small>
                )}
                <button
                  title={label}
                  className={'navitem ' + (id === k ? 'selected' : '')}
                  onClick={() => go(k)}
                >
                  <Icon />
                  <span>{label}</span>
                  {k === 'risks' && !!count && <b>{count}</b>}
                  {k === 'tracking' && !!missed && <b title="预计错过接续班次">{missed}</b>}
                </button>
              </React.Fragment>
            ),
          )}
        </nav>
        <div className="sidefoot">
          {lab && (
            <button
              className="modelState"
              onClick={() => go(id === 'sim' ? 'home' : id, view.ctx, false)}
              title="返回业务视图"
            >
              <ArrowLeft />
              <span>返回业务视图</span>
            </button>
          )}
          {canMaintain && !lab && (
            <button
              className={'navitem' + (id === 'maintenance' ? ' selected' : '')}
              onClick={() => go('maintenance')}
              title="系统维护"
            >
              <Wrench />
              <span>系统维护</span>
            </button>
          )}
          <div className="account">
            <button className="row" onClick={() => go(isAdmin ? 'accounts' : 'home')} title={user.name}>
              <b className="avatar">{user.name.slice(0, 1)}</b>
              <span>
                {user.name}
                <small>{roleNames[user.role]}</small>
              </span>
            </button>
            {!user.local && (
              <button
                className="iconbtn"
                title="退出登录"
                onClick={async () => {
                  await request('/api/logout', {})
                  signIn(null)
                }}
              >
                <LogOut />
              </button>
            )}
          </div>
        </div>
      </aside>
      <div className="content" ref={top}>
        <header className="topbar">
          <button className="iconbtn desktop" aria-label="折叠导航" onClick={() => collapse(!fold)}>
            <PanelLeft />
          </button>
          <button className="iconbtn mobile" aria-label="打开导航" onClick={() => showMenu(true)}>
            <PanelLeft />
          </button>
          <div className="crumb">
            <span>跨境物流</span>
            <i>/</i>
            {title}
          </div>
          <div className="flex1" />
          {!lab ? (
            <>
              <button
                className="source-indicator"
                onClick={() => open('source')}
                title="查看数据来源与时间基准"
              >
                <Layers3 size={15} />
                {provenance(s).label}
              </button>
              <span className="working-time" title="按提货基准日计算">
                {sim(s.hour)}
              </span>
            </>
          ) : (
            <>
              <div className="scenario">
                <Layers3 size={16} />
                <select
                  title="切换独立数据场景"
                  disabled={!canMaintain}
                  value={s.scenario}
                  onChange={async (e) => {
                    const scenario = e.target.value
                    await act('switch', { scenario })
                    go(
                      ['b02', 'corridor'].includes(scenario) ? 'routes' : id,
                      scenario === 'b02'
                        ? { order: 'B01' }
                        : scenario === 'corridor'
                          ? { order: 'SZ01' }
                          : {},
                    )
                  }}
                >
                  {s.scenarios.map((x) => (
                    <option value={x.id} key={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </div>
              <div className="topclock">
                <button onClick={() => go('sim')} title="仿真时间">
                  {sim(s.hour)}
                </button>
                <button
                  aria-label={s.speed ? '暂停仿真' : '启动仿真'}
                  disabled={!canEdit}
                  className="play"
                  onClick={() => act('clock', { speed: s.speed ? 0 : 1 })}
                >
                  {s.speed ? <Pause /> : <Play />}
                </button>
              </div>
              <button
                className="lab-exit"
                title="返回业务视图"
                onClick={() => go(id === 'sim' ? 'home' : id, view.ctx, false)}
              >
                <ArrowLeft size={15} />
                返回<span>业务视图</span>
              </button>
            </>
          )}
          <button className="iconbtn" aria-label="风险通知" onClick={() => go('risks')}>
            <Bell />
            {count > 0 && <i />}
          </button>
        </header>
        <main>
          {id !== 'routes' && (
            <div className="pagehead">
              <div className="row">
                <h1>{title}</h1>
              </div>
              <div className="row wrap">
                {id === 'home' && (
                  <>
                    {canEdit && (
                      <button
                        className="btn"
                        onClick={() => (lab ? open('inject') : open('edit', { type: 'order' }))}
                      >
                        <Plus />
                        {lab ? '注入事件' : '新建订单'}
                      </button>
                    )}
                    <button className="btn primary" onClick={() => open('plans')}>
                      <Network />
                      {s.proposal ? '查看调度提案' : '全池调度'}
                    </button>
                  </>
                )}
                {id === 'orders' && canChat && (
                  <>
                    <button className="btn" onClick={() => open('import')}>
                      <FileUp />
                      导入
                    </button>
                    <button className="btn primary" onClick={() => open('edit', { type: 'order' })}>
                      <Plus />
                      新建订单
                    </button>
                  </>
                )}
                {['sim', 'risks'].includes(id) && (
                  <>
                    {canSimulate && (
                      <button className="btn" onClick={() => go('sandbox')}>
                        <FlaskConical />
                        风险沙盘
                      </button>
                    )}
                    <button className="btn" onClick={() => open('plans')}>
                      调度提案
                    </button>
                    {canEdit && (
                      <button className="btn primary" onClick={() => open('inject')}>
                        <Plus />
                        {lab ? '注入事件' : '登记异常'}
                      </button>
                    )}
                  </>
                )}
                {!lab && canMaintain && id === 'maintenance' && (
                  <button className="btn" onClick={() => go('sim')}>
                    <FlaskConical />
                    演练管理
                  </button>
                )}
                {isAdmin && id === 'maintenance' && (
                  <button className="btn" onClick={() => go('accounts')}>
                    <UsersRound />
                    账号与权限
                  </button>
                )}
              </div>
            </div>
          )}
          {canChat && (
            <AI
              {...p}
              visible={id === 'ai'}
              navigation={view.n}
              key={JSON.stringify([user.name, user.role, s.scenario, !!lab])}
            />
          )}
          {id !== 'ai' && <Page {...p} key={view.n + '-' + s.scenario} />}
        </main>
      </div>
      {D && <D {...p} context={dialog.ctx} key={dialog.id} />}
      {busy && (
        <div className="processing">
          <span>
            <LoaderCircle size={20} className="spin" />
            {busy}
          </span>
        </div>
      )}
      {notice && (
        <div className="notice" role="status" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}
    </div>
  )
}
window.addEventListener('unhandledrejection', (event) => {
  if (event.reason?.notified) event.preventDefault()
})
createRoot(document.getElementById('root')).render(<App />)
