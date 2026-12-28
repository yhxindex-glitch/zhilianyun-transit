import React from 'react'
import { Mode } from './ui'

// Side elevations share a baseline with the corresponding service line.
const Wheel = ({ x }) => (
  <g transform={'translate(' + x + ' 34)'}>
    <circle r="4.1" fill="#fff" />
    <circle r="3.6" fill="#35445b" />
    <circle r="1.6" fill="#dae2ed" />
  </g>
)
function Container({ x, y, width, height }) {
  return (
    <g transform={'translate(' + x + ' ' + y + ')'}>
      <rect width={width} height={height} rx="1" fill="currentColor" />
      <path d={'M1 1H' + (width - 1)} stroke="#fff" opacity=".5" />
      <rect y={height - 3} width={width} height="3" fill="#142646" opacity=".18" />
      {Array.from({ length: Math.floor((width - 4) / 4) }, (_, j) => (
        <path
          key={j}
          d={'M' + (j * 4 + 4) + ' 3v' + (height - 6)}
          stroke="#fff"
          strokeWidth="1.4"
          opacity=".32"
        />
      ))}
    </g>
  )
}

function Truck() {
  return (
    <>
      <path fill="#344257" d="M10 28h75v5H10zM83 25h21v8H83z" />
      <Container x={10} y={6} width={63} height={23} />
      <path fill="currentColor" d="M77 4h10q5 0 7 4l7 11 2 1v10H77Z" />
      <path fill="#203858" d="M88 10h5l6 9H88Z" />
      <path d="M81 10v16m7-4h4" stroke="white" strokeWidth="1.5" opacity=".75" />
      <path d="M98 26h5" stroke="#fff" strokeWidth="2" />
      <rect fill="#bbc8dc" x="37" y="32" width="18" height="3" rx="1" />
      {[18, 27, 66, 94].map((x) => (
        <Wheel key={x} x={x} />
      ))}
    </>
  )
}

function Train() {
  return (
    <>
      <path fill="#22262a" d="M1 27h110v5H1z" />
      <g color="#72787e">
        <Container x={2} y={12} width={27} height={15} />
      </g>
      <g color="#535960">
        <Container x={31} y={12} width={26} height={15} />
      </g>
      <path d="M61 28V10h29V6h9l5 8 2 8h4l2 6Z" fill="currentColor" />
      <path d="M90 6h9l5 8v1H90z" fill="#171b1e" />
      <path d="M95 7v7M68 14v6m3-6v6m3-6v6m3-6v6m3-6v6" stroke="#fff" opacity=".75" />
      <path d="M87 6h13M64 9h19" stroke="#171b1e" strokeWidth="1.5" />
      <path d="M62 24h33l10-5" fill="none" stroke="#fff" strokeWidth="2.4" />
      <path d="M85 22h10l10-5" fill="none" stroke="#fff" strokeWidth="1.1" />
      {[9, 20, 37, 48, 67, 76, 94, 103].map((x) => (
        <Wheel key={x} x={x} />
      ))}
    </>
  )
}

function Ship() {
  return (
    <>
      <path fill="#33445a" d="M13 6h3v8h-3zM9 13h20v4H9zM6 23h99l-8 13H15z" />
      <path fill="currentColor" d="M7 26h72l6-5h21l-8 11H11zM12 17h14v8H12z" />
      {[31, 48, 65].map((x) => (
        <g key={x}>
          <Container x={x} y={15} width={16} height={8} />
          <Container x={x} y={6} width={16} height={8} />
        </g>
      ))}
      <path d="M15 19h7M2 37h108" stroke="currentColor" strokeWidth="2" />
    </>
  )
}

function Aircraft() {
  return (
    <>
      <path
        fill="currentColor"
        d="m6 8 6 1 14 11 57-2q10-1 18 4l6 4q2 4-11 5l-60-1q-13 0-21-5Zm47 12L35 1h9l32 18"
      />
      <path d="m65 25-25 11h-9l15-11" fill="#304167" />
      <path d="M90 20h5l6 4H90Z" fill="#304167" />
      <path d="M31 23h53" stroke="#fff" strokeWidth="2" strokeDasharray="2.5 3" />
    </>
  )
}

const drawings = { 公路: Truck, 铁路: Train, 海运: Ship, 航空: Aircraft }
export default function Freight({ mode }) {
  const Drawing = drawings[mode]
  return (
    <span aria-hidden className="freight-vehicle">
      {Drawing ? (
        <svg viewBox="0 0 114 38" focusable="false">
          <Drawing />
        </svg>
      ) : (
        <Mode m={mode} size={28} />
      )}
    </span>
  )
}
