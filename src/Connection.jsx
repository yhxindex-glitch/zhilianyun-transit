import React, { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  ShieldCheck,
  TriangleAlert,
  Unplug,
  ChevronDown,
} from 'lucide-react'
import './connection.css'

function connectionError(message) {
  const status = message.match(/模型服务 HTTP (\d{3})/)?.[1]
  return (
    {
      401: 'API Key 无效，请核对服务商并重新粘贴完整密钥。',
      402: '服务商账户余额不足，请充值后重试。',
      403: '该密钥没有使用当前模型的权限，请在服务商控制台检查授权。',
      429: '服务商暂时限制了请求，请检查账户额度或稍后重试。',
    }[status] || message
  )
}

const keyLinks = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  qwen: 'https://help.aliyun.com/zh/model-studio/get-api-key',
  openai: 'https://platform.openai.com/api-keys',
}

export default function Connection({ request, refresh, context, go, user }) {
  const [cfg, setCfg] = useState(null),
    [providers, setProviders] = useState([]),
    [choice, pick] = useState('deepseek'),
    [key, change] = useState(''),
    [reveal, toggle] = useState(false),
    [editing, edit] = useState(false),
    [base, endpoint] = useState(''),
    [model, selectModel] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const onReturn = () => go('ai', context.decision || {})
  const read = async () => {
    fail('')
    try {
      const [service, options] = await Promise.all([request('/api/ai/config'), request('/api/ai/providers')])
      setCfg(service)
      setProviders(options.providers)
      select(service.hasKey || service.configured ? service.provider : 'deepseek', service)
      edit(!service.configured && !service.hasKey)
    } catch (e) {
      fail(e.message)
    }
  }
  useEffect(() => {
    read()
  }, [])
  function select(id, c = cfg) {
    pick(id)
    change('')
    toggle(false)
    fail('')
    endpoint(id === 'custom' && c?.provider === 'custom' ? c.base : '')
    selectModel(id === 'custom' && c?.provider === 'custom' ? c.model : '')
  }
  const custom = choice === 'custom'
  const label = providers.find((p) => p.id === choice)?.name
  async function disconnect() {
    if (busy || !window.confirm('确认断开团队 AI 服务并移除已保存的密钥？业务数据与历史对话会保留。')) return
    wait(true)
    fail('')
    try {
      const next = await request('/api/ai/config', { ...cfg, enabled: false, allowNoKey: false, clear: true })
      setCfg(next)
      select(cfg.provider, next)
      edit(true)
      await refresh().catch(() => fail('服务状态已更新。工作台暂时无法同步，请刷新页面。'))
    } catch (e) {
      fail(connectionError(e.message))
    } finally {
      wait(false)
    }
  }
  async function connect(event) {
    event?.preventDefault()
    if (busy || !cfg) return
    const renew = !editing
    const recheck = renew && cfg.configured && cfg.version !== 'env'
    const body = { provider: renew ? cfg.provider : choice, version: cfg.version }
    if (!renew) {
      if (!key.trim()) return
      body.key = key.trim()
      if (custom) Object.assign(body, { base: base.trim(), model: model.trim() })
    }
    wait(true)
    fail('')
    toggle(false)
    try {
      const next = recheck ? await request('/api/ai/test', {}) : await request('/api/ai/connect', body)
      if (!next.verified) throw new Error('服务尚未通过验证，请检查设置。')
      setCfg(next)
      edit(false)
      select(next.provider, next)
      await refresh().catch(() => fail('服务状态已更新。工作台暂时无法同步，请刷新页面。'))
    } catch (e) {
      if (recheck) {
        await request('/api/ai/config')
          .then(setCfg)
          .catch(() => {})
        await refresh().catch(() => {})
      }
      fail(connectionError(e.message))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="connection-wrap">
      <section className="panel connect-box">
        {!cfg &&
          (error ? (
            <div className="stack">
              <p role="alert">{error}</p>
              <button className="btn" onClick={read}>
                重新加载
              </button>
            </div>
          ) : (
            <div className="row muted">
              <LoaderCircle size={16} className="spin" />
              正在读取服务状态…
            </div>
          ))}
        {cfg &&
          (!editing ? (
            <>
              <div className={'connected-emblem ' + (cfg.verified ? 'ok' : '')}>
                {cfg.verified ? <CheckCircle2 /> : <Unplug />}
              </div>
              <h2>
                {cfg.name} {cfg.verified ? '已连接' : !cfg.enabled ? '已停用' : '待验证'}
              </h2>
              <p>
                {cfg.verified
                  ? '团队成员可以直接使用 AI 工作台，无需单独配置密钥。'
                  : '请验证连接，或更换服务商和密钥。'}
              </p>
              <div className="connected-actions">
                {cfg.verified ? (
                  user.role === 'admin' && (
                    <button type="button" className="btn primary" disabled={busy} onClick={onReturn}>
                      进入 AI 工作台 <ArrowRight />
                    </button>
                  )
                ) : (
                  <button type="button" className="btn primary" disabled={busy} onClick={() => connect()}>
                    {busy ? (
                      <>
                        <LoaderCircle className="spin" />
                        正在验证…
                      </>
                    ) : (
                      '验证并启用'
                    )}
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    select(cfg.provider)
                    edit(true)
                  }}
                >
                  更换密钥或服务商
                </button>
              </div>
              <div className="row wrap" style={{ marginTop: 20 }}>
                {cfg.verified && (
                  <button className="link" type="button" disabled={busy} onClick={() => connect()}>
                    {busy ? '处理中…' : '重新验证'}
                  </button>
                )}
                <button className="link" type="button" disabled={busy} onClick={disconnect}>
                  {cfg.hasKey ? '断开并移除密钥' : '断开连接'}
                </button>
              </div>
            </>
          ) : (
            <>
              <h2>{cfg.configured ? '更换 AI 服务' : '连接 AI 助手'}</h2>
              <p>在这里配置一次，整个团队就能使用。</p>
              <form onSubmit={connect}>
                <fieldset disabled={busy}>
                  <div className="connect-entry">
                    <label htmlFor="provider-id">服务商</label>
                    <div className="connect-input">
                      <select
                        aria-label="服务商"
                        id="provider-id"
                        value={choice}
                        onChange={(e) => select(e.target.value)}
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="select-arrow" size={16} />
                    </div>
                    {choice === 'qwen' && (
                      <small>适用于阿里云百炼北京地域。如使用专属地址，请选择其他服务商。</small>
                    )}
                  </div>
                  {custom && (
                    <>
                      <label className="connect-entry">
                        服务地址
                        <input
                          type="url"
                          required
                          value={base}
                          onChange={(e) => endpoint(e.target.value)}
                          placeholder="https://…/v1"
                        />
                      </label>
                      <label className="connect-entry">
                        模型名称
                        <input
                          required
                          value={model}
                          onChange={(e) => selectModel(e.target.value)}
                          placeholder="填写服务商提供的模型 ID"
                        />
                      </label>
                    </>
                  )}
                  <div className="connect-entry">
                    <div className="row between">
                      <label htmlFor="service-key">API Key</label>
                      {keyLinks[choice] && (
                        <a href={keyLinks[choice]} target="_blank" rel="noopener noreferrer">
                          获取 API Key <ArrowUpRight size={14} />
                        </a>
                      )}
                    </div>
                    <div className="connect-input protected-key">
                      <KeyRound size={17} />
                      <input
                        id="service-key"
                        autoComplete="new-password"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        type={reveal ? 'text' : 'password'}
                        required
                        value={key}
                        onChange={(e) => {
                          change(e.target.value)
                          fail('')
                        }}
                        placeholder={custom ? '粘贴 API Key' : '粘贴 ' + label + ' 的 API Key'}
                      />
                      <button
                        type="button"
                        className="iconbtn"
                        aria-label={reveal ? '隐藏密钥' : '显示密钥'}
                        onClick={() => toggle(!reveal)}
                      >
                        {reveal ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                  </div>
                  <button className="btn primary connect-submit" disabled={!key.trim() || busy}>
                    {busy ? (
                      <>
                        <LoaderCircle className="spin" />
                        正在验证连接…
                      </>
                    ) : (
                      <>
                        <Check />
                        保存并连接
                      </>
                    )}
                  </button>
                  {(cfg.configured || cfg.hasKey) && (
                    <button
                      className="link"
                      type="button"
                      onClick={() => {
                        select(cfg.provider)
                        edit(false)
                      }}
                    >
                      取消更换
                    </button>
                  )}
                </fieldset>
              </form>
            </>
          ))}
        {error && cfg && (
          <div className="connect-problem" role="alert">
            <TriangleAlert size={16} />
            <span>
              {error}
              {editing && cfg.configured ? ' 当前服务保持不变。' : ''}
            </span>
          </div>
        )}
      </section>
      {cfg && (
        <div className="connect-disclosure">
          <ShieldCheck size={16} />
          <div>
            密钥由服务器加密保存。连接验证会使用少量额度，不发送订单。使用 AI
            时，问题和相关业务信息会发送给选定的服务商。
          </div>
        </div>
      )}
      {context.decision && editing && (
        <button type="button" className="link" onClick={onReturn} disabled={busy}>
          返回工作台
        </button>
      )}
    </div>
  )
}
