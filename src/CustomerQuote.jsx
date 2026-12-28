import React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Printer, X, ArrowRight, Snowflake, Package } from 'lucide-react'
import { Mode, num, sim } from './ui'
import './customer.css'

// A saved quote can contain parallel shipments. Keep each batch's stops in
// travel order; the sum of its segment quantities is not a shipment quantity.
export function quoteBatches(quote) {
  const batches = new Map()
  for (const leg of quote.legs) {
    const batch = leg.batch ?? 1
    if (!batches.has(batch)) batches.set(batch, { batch, q: leg.q ?? quote.q, legs: [] })
    batches.get(batch).legs.push(leg)
  }
  return [...batches.values()]
}

export function provenance(s) {
  if (s.scenario === 'acceptance')
    return {
      label: '业务验收',
      detail: '当前订单与班次保存在独立验收场景。重置本场景不会清除自主导入的业务资料。',
    }
  if (s.scenario === 'custom' && s.sampleData)
    return { label: '样例数据', detail: '当前资料来自内置 CSV 样例，后续变更由工作区记录。' }
  if (s.scenario === 'custom')
    return {
      label: '导入数据',
      detail:
        '订单、客户和班次由工作区导入或录入。历史运输统计和温度曲线如有生成，仅用于推算。请核实单证与运力，再对外确认。',
    }
  if (s.scenario === 'b02')
    return {
      label: '样例数据',
      detail: '询价、运价和客户变更来自主办方 B02 鲜花冷链样例。履约状态与事件由工作区记录或模拟。',
    }
  return {
    label: '样例数据',
    detail:
      '本工作区使用团队自建模拟数据，包含订单、客户、班次、历史样本及运输异常。混合场景还包含主办方 B02 鲜花冷链样例。',
  }
}

export function CustomerQuote({ s, context, close }) {
  const q = context.quote
  const batches = quoteBatches(q)
  const split = batches.length > 1
  const from = q.a || q.legs[0].a
  const pending = !!q.pending?.length
  const data = provenance(s)
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="customer-bg" />
        <Dialog.Content className="customer-page" aria-describedby={undefined}>
          <div className="customer-bar">
            <button className="btn" onClick={() => window.print()}>
              <Printer />
              打印 / 保存 PDF
            </button>
            <Dialog.Close className="iconbtn" aria-label="关闭客户预览">
              <X size={18} />
            </Dialog.Close>
          </div>
          <article className="customer-paper">
            <header>
              <div className="customer-brand">
                <img src="/mark.svg" width="34" height="34" alt="" />
                智联运
              </div>
              <div className="customer-number">
                <Dialog.Title>跨境运输报价单</Dialog.Title>
                <small>
                  {q.id}　·　{data.label}
                </small>
              </div>
            </header>
            {q.customer && <div className="customer-name">致　{q.customer}</div>}
            <div className="customer-route">
              {from} <ArrowRight aria-label="至" /> {q.b}
            </div>
            <div className="customer-goods">
              <Package size={16} />
              {q.goods}　{num(q.q)} 箱{' '}
              {q.kgPerBox != null && <span>{Number((q.kgPerBox * q.q).toFixed(3))} kg</span>}
              {q.m3PerBox != null && <span>{Number((q.m3PerBox * q.q).toFixed(6))} m³</span>}
              {q.conditions?.length > 0 && <span>{q.conditions.join('、')}</span>}
              {q.cold && (
                <>
                  <Snowflake size={16} />
                  全程冷藏
                </>
              )}
            </div>
            <div className="customer-bill">
              <div>
                <small>{pending ? '预估整批报价' : '整批报价'} · CNY</small>
                <strong>
                  ¥{q.total.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </div>
              <div>
                <small>{split ? '预计全部送达' : '预计送达'} · 自提货基准日起</small>
                <strong>{num(q.day)} 天</strong>
              </div>
            </div>
            <h3>运输安排{split && ' · 分 ' + batches.length + ' 批发运'}</h3>
            {batches.map(({ batch, q: boxes, legs }) => (
              <section key={batch}>
                {(split || q.planId) && (
                  <div className="row wrap between">
                    <b>
                      批次 {batch} · {num(boxes)} 箱
                    </b>
                    <small>预计送达 {sim(legs.at(-1).end)}</small>
                  </div>
                )}
                <ol>
                  {legs.map((r, i) => (
                    <li key={i}>
                      <b>
                        <Mode m={r.mode} />
                        {r.mode}
                      </b>
                      <span>
                        {r.a} → {r.b}
                      </span>
                      <small>
                        {sim(r.start)} – {sim(r.end)}
                      </small>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
            <footer>
              <p>
                {pending
                  ? '部分班次运力尚待确认，以上金额和到达时间均为预估，暂不能承诺交期。'
                  : '报价和运输安排以最终订舱及承运方确认为准。'}
              </p>
              <small>时间按提货基准日 D+0 起算，已计入中途等待及转运时间。</small>
            </footer>
          </article>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
