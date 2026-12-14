import { useId } from 'react'
import type { DeviceIconName } from '../flow/DeviceNode'

interface HardwareSvgProps {
  kind: DeviceIconName | 'vpn' | 'cloud' | 'devIspCloud'
  className?: string
  width?: number | string
  height?: number | string
}

/**
 * Realistic metallic 3D vector hardware illustrations inspired by
 * MonitorLoom-Mock, with unique SVG gradient IDs per instance so multiple
 * nodes, hover cards, the inspector hero, and the icon picker render cleanly
 * side by side without gradient ID collisions.
 */
export function HardwareSvg({ kind, className, width, height }: HardwareSvgProps) {
  const uid = useId().replace(/:/g, '')
  const metalId = `ml-metal-${uid}`
  const darkMetalId = `ml-dmetal-${uid}`

  const ports = Array.from({ length: 12 }, (_, i) => (
    <g key={i}>
      <rect x={12 + i * 6.3} y={24} width={4.6} height={7} rx={0.6} fill="#162434" />
      <rect x={13 + i * 6.3} y={25} width={2.5} height={1.3} fill={i % 3 ? '#678297' : '#46cfa4'} />
    </g>
  ))

  const renderShape = () => {
    switch (kind) {
      case 'devMikrotik':
        return (
          <>
            <rect x={7} y={16} width={86} height={21} rx={3} fill={`url(#${darkMetalId})`} stroke="#718499" />
            <path d="M9 16 L16 10 H85 L93 16" fill="#8797a9" stroke="#5b6d81" strokeWidth={0.7} />
            {ports}
            {/* Mini LCD screen + SFP+ cage accent */}
            <rect x={11} y={18.5} width={24} height={3.4} rx={1} fill="#49d4c3" opacity={0.85} />
            <rect x={75} y={18.5} width={9} height={3.2} rx={0.8} fill="#162434" stroke="#63aff7" strokeWidth={0.7} />
            <circle cx={88} cy={20.5} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devRouter':
        return (
          <>
            <rect x={7} y={16} width={86} height={20} rx={3} fill={`url(#${darkMetalId})`} stroke="#718499" />
            <path d="M9 16 L16 10 H85 L93 16" fill="#8797a9" />
            {ports}
            <rect x={11} y={19} width={24} height={3} rx={1} fill="#b1c4d0" />
            <circle cx={88} cy={21} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devSwitch':
        return (
          <>
            <rect x={5} y={18} width={90} height={17} rx={3} fill={`url(#${metalId})`} stroke="#516276" />
            <path d="M7 18 L16 12 H88 L95 18" fill="#98aabd" stroke="#65778a" />
            {ports}
            <circle cx={89} cy={21.5} r={1.4} fill="#44cfa4" />
          </>
        )

      case 'devFirewall':
        return (
          <>
            <rect x={7} y={16} width={86} height={20} rx={3} fill={`url(#${darkMetalId})`} stroke="#e07a5f" strokeWidth={1.1} />
            <path d="M9 16 L16 10 H85 L93 16" fill="#5e6d7e" />
            <rect x={12} y={24} width={44} height={7} rx={1} fill="#162434" />
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <rect key={i} x={15 + i * 6.5} y={25.5} width={4.2} height={4} rx={0.5} fill={i < 3 ? '#46cfa4' : '#f2ba61'} />
            ))}
            <path d="M74 13 L83 16.5 V23.5 C83 28.5 79 31.8 74 33.5 C69 31.8 65 28.5 65 23.5 V16.5 Z" fill="#fa788a" stroke="#ffd1d8" strokeWidth={1} />
            <path d="M74 18 V27 M70.5 22.5 H77.5" stroke="#fff" strokeWidth={1.6} strokeLinecap="round" />
          </>
        )

      case 'devAp':
        return (
          <>
            <ellipse cx={50} cy={30} rx={24} ry={15} fill="#8097a9" />
            <ellipse cx={50} cy={25} rx={24} ry={15} fill="#e2e9ee" stroke="#a9bdca" />
            <ellipse cx={50} cy={25} rx={10} ry={6.5} fill="none" stroke="#41b8f0" strokeWidth={2} />
            <circle cx={50} cy={25} r={2} fill="#85adcb" />
          </>
        )

      case 'devAntenna':
        return (
          <>
            <path d="M50 44 V26" stroke="#8799a9" strokeWidth={3.2} strokeLinecap="round" />
            <path d="M40 44 H60" stroke="#708197" strokeWidth={2.5} strokeLinecap="round" />
            <ellipse cx={50} cy={21} rx={17} ry={12} fill={`url(#${metalId})`} stroke="#63778c" />
            <ellipse cx={50} cy={21} rx={8} ry={5.5} fill="#e2e9ee" stroke="#49d4c3" strokeWidth={1.4} />
            <path d="M31 11 C25 16 25 26 31 31 M69 11 C75 16 75 26 69 31" fill="none" stroke="#41b8f0" strokeWidth={1.8} strokeLinecap="round" />
            <circle cx={50} cy={21} r={2.2} fill="#46cfa4" />
          </>
        )

      case 'devPrinter':
        return (
          <>
            <rect x={23} y={8} width={54} height={8} rx={2} fill="#aab9c8" />
            <rect x={28} y={5} width={38} height={13} fill="#e1e9ef" />
            <rect x={18} y={15} width={64} height={25} rx={4} fill="#c1ced9" stroke="#71879a" />
            <rect x={25} y={19} width={50} height={6} rx={1} fill="#485e73" />
            <rect x={32} y={30} width={36} height={13} rx={1} fill="#e2e9ee" />
            <path d="M37 34 H63 M37 38 H58" stroke="#8699aa" />
            <circle cx={75} cy={28} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devServer':
        return (
          <>
            {[0, 1].map((i) => (
              <g key={i}>
                <rect x={14} y={8 + i * 18} width={72} height={15} rx={2} fill={`url(#${darkMetalId})`} stroke="#899aad" />
                <rect x={19} y={12 + i * 18} width={42} height={7} rx={1} fill="#202f3f" />
                {[0, 1, 2, 3, 4].map((j) => (
                  <rect key={j} x={22 + j * 8} y={13 + i * 18} width={5} height={5} fill="#52687d" />
                ))}
                <circle cx={78} cy={15 + i * 18} r={2} fill="#46cfa4" />
              </g>
            ))}
          </>
        )

      case 'devDatabase':
        return (
          <>
            <path d="M28 13 V37 C28 41.5 38 45 50 45 C62 45 72 41.5 72 37 V13" fill={`url(#${darkMetalId})`} stroke="#899aad" strokeWidth={1.2} />
            <ellipse cx={50} cy={13} rx={22} ry={6.5} fill={`url(#${metalId})`} stroke="#899aad" />
            <path d="M28 22 C28 26 38 29 50 29 C62 29 72 26 72 22" fill="none" stroke="#49d4c3" strokeWidth={1.3} opacity={0.85} />
            <path d="M28 31 C28 35 38 38 50 38 C62 38 72 35 72 31" fill="none" stroke="#63aff7" strokeWidth={1.2} opacity={0.75} />
            <circle cx={64} cy={19} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devNas':
        return (
          <>
            <rect x={24} y={5} width={52} height={40} rx={4} fill={`url(#${darkMetalId})`} stroke="#8799a9" />
            {[0, 1, 2, 3].map((i) => (
              <g key={i}>
                <rect x={29 + i * 11} y={10} width={8} height={29} rx={1.4} fill="#213142" />
                <circle cx={33 + i * 11} cy={34} r={1.4} fill="#46cfa4" />
              </g>
            ))}
          </>
        )

      case 'devProxmox':
        return (
          <>
            {[0, 1].map((i) => (
              <g key={i}>
                <rect x={11} y={7 + i * 19} width={78} height={16} rx={2.5} fill={`url(#${darkMetalId})`} stroke="#e57000" strokeWidth={0.9} />
                <rect x={32} y={11 + i * 19} width={38} height={8} rx={1} fill="#182433" />
                {[0, 1, 2, 3].map((j) => (
                  <rect key={j} x={35 + j * 8.5} y={12.5 + i * 19} width={6} height={5} rx={0.6} fill="#3f556b" />
                ))}
                <circle cx={77} cy={15 + i * 19} r={1.8} fill="#46cfa4" />
                <circle cx={83} cy={15 + i * 19} r={1.5} fill="#e57000" />
              </g>
            ))}
            {/* Proxmox VE orange >< chevron emblem */}
            <path d="M16 11 L21 15 L16 19 M27 11 L22 15 L27 19" fill="none" stroke="#ff881a" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
            <path d="M16 30 L21 34 L16 38 M27 30 L22 34 L27 38" fill="none" stroke="#ff881a" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          </>
        )

      case 'devVm':
        return (
          <>
            {/* Isometric 3D virtual machine cube over hypervisor base */}
            <ellipse cx={50} cy={43} rx={24} ry={4.2} fill="#162434" opacity={0.75} />
            <polygon points="50,6 76,17 50,28 24,17" fill={`url(#${metalId})`} stroke="#89b8d8" strokeWidth={1} />
            <polygon points="24,17 50,28 50,43 24,32" fill={`url(#${darkMetalId})`} stroke="#5a7691" strokeWidth={0.9} />
            <polygon points="76,17 50,28 50,43 76,32" fill="#23374c" stroke="#5a7691" strokeWidth={0.9} />
            <path d="M35 17 L50 11 L65 17 L50 23 Z" fill="none" stroke="#49d4c3" strokeWidth={1.3} />
            <circle cx={66} cy={31} r={2} fill="#46cfa4" />
            <circle cx={59} cy={34} r={1.5} fill="#63aff7" />
          </>
        )

      case 'devLxc':
        return (
          <>
            {/* Modular Linux Container block with metallic ribs and cyan band */}
            <rect x={18} y={10} width={64} height={30} rx={3.5} fill={`url(#${darkMetalId})`} stroke="#49d4c3" strokeWidth={1.2} />
            <rect x={18} y={10} width={64} height={7} rx={3} fill={`url(#${metalId})`} />
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <rect key={i} x={24 + i * 9} y={20} width={5.5} height={16} rx={1.2} fill="#192a3b" stroke="#456178" strokeWidth={0.7} />
            ))}
            <rect x={23} y={12} width={18} height={3} rx={1} fill="#1b3244" />
            <circle cx={75} cy={13.5} r={1.8} fill="#46cfa4" />
          </>
        )

      case 'devPc':
        return (
          <>
            <rect x={22} y={6} width={56} height={32} rx={3} fill="#90a5b7" />
            <rect x={26} y={10} width={48} height={24} rx={1} fill="#26485e" />
            <path d="M42 38 V43 H58 V38 M33 44 H67" stroke="#9aafbf" strokeWidth={3} />
            <path d="M29 12 H70 L45 30 H29 Z" fill="#496c83" opacity={0.6} />
          </>
        )

      case 'devPcWindows':
        return (
          <>
            <rect x={21} y={5} width={58} height={33} rx={3} fill={`url(#${metalId})`} stroke="#587088" />
            <rect x={25} y={9} width={50} height={25} rx={1.2} fill="#152b42" />
            {/* 4-pane Windows emblem */}
            <rect x={41} y={14} width={8} height={6.8} rx={0.6} fill="#38bdf8" />
            <rect x={51} y={14} width={8} height={6.8} rx={0.6} fill="#38bdf8" />
            <rect x={41} y={22.2} width={8} height={6.8} rx={0.6} fill="#0ea5e9" />
            <rect x={51} y={22.2} width={8} height={6.8} rx={0.6} fill="#0ea5e9" />
            <path d="M44 38 V43 H56 V38 M34 44 H66" stroke="#9aafbf" strokeWidth={2.8} strokeLinecap="round" />
            <circle cx={72} cy={35.5} r={1.1} fill="#46cfa4" />
          </>
        )

      case 'devPcLinux':
        return (
          <>
            <rect x={21} y={5} width={58} height={33} rx={3} fill={`url(#${darkMetalId})`} stroke="#7a90a6" />
            <rect x={25} y={9} width={50} height={25} rx={1.2} fill="#111b27" />
            {/* Linux terminal prompt + amber Tux badge */}
            <path d="M31 16 L36 19.5 L31 23" fill="none" stroke="#46cfa4" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            <line x1={39} y1={23} x2={49} y2={23} stroke="#49d4c3" strokeWidth={2} strokeLinecap="round" />
            <line x1={31} y1={28} x2={52} y2={28} stroke="#466076" strokeWidth={1.6} strokeLinecap="round" />
            {/* Stylized mini penguin crest */}
            <ellipse cx={64} cy={22} rx={5.5} ry={7} fill="#e2e9ee" />
            <ellipse cx={64} cy={23.5} rx={3.4} ry={4.8} fill="#1c2a3a" />
            <polygon points="62,19 66,19 64,21.5" fill="#f59e0b" />
            <path d="M44 38 V43 H56 V38 M34 44 H66" stroke="#7f95aa" strokeWidth={2.8} strokeLinecap="round" />
          </>
        )

      case 'devPcMac':
        return (
          <>
            {/* Silver aluminum iMac body + dark display + iconic bottom chin */}
            <rect x={20} y={5} width={60} height={34} rx={3.5} fill={`url(#${metalId})`} stroke="#9eb1c4" />
            <rect x={23} y={8} width={54} height={24} rx={1.4} fill="#18283a" />
            <path d="M23 8 H68 L41 32 H23 Z" fill="#325572" opacity={0.45} />
            {/* Minimal emblem on chin */}
            <circle cx={50} cy={35.5} r={1.8} fill="#4b6075" />
            <path d="M50 33.4 Q51.8 32 51.4 33.8" fill="none" stroke="#4b6075" strokeWidth={0.9} />
            {/* Tapered aluminum stand */}
            <polygon points="44,39 56,39 59,45 41,45" fill={`url(#${metalId})`} stroke="#7a8fa4" strokeWidth={0.8} />
            <line x1={36} y1={45} x2={64} y2={45} stroke="#b6c6d6" strokeWidth={2} strokeLinecap="round" />
          </>
        )

      case 'devCamera':
        return (
          <>
            <rect x={19} y={14} width={46} height={22} rx={4} fill={`url(#${metalId})`} stroke="#63778c" />
            <path d="M65 18 L81 12 V38 L65 32 Z" fill={`url(#${darkMetalId})`} stroke="#63778c" />
            <circle cx={42} cy={25} r={7.5} fill="#162434" stroke="#63aff7" strokeWidth={1.6} />
            <circle cx={42} cy={25} r={3.2} fill="#49d4c3" />
            <circle cx={25} cy={19} r={1.5} fill="#fa788a" />
          </>
        )

      case 'devPhone':
        return (
          <>
            <rect x={24} y={11} width={52} height={31} rx={4} fill={`url(#${darkMetalId})`} stroke="#7a8fa4" />
            <rect x={29} y={15} width={12} height={23} rx={3} fill={`url(#${metalId})`} />
            <rect x={45} y={15} width={26} height={11} rx={1.5} fill="#1f3b52" stroke="#49d4c3" strokeWidth={0.8} />
            {[0, 1, 2].map((r) =>
              [0, 1, 2].map((c) => (
                <rect key={`${r}-${c}`} x={47 + c * 8} y={29 + r * 3.5} width={5.5} height={2.3} rx={0.6} fill="#9bb0c4" />
              )),
            )}
          </>
        )

      case 'devUps':
        return (
          <>
            <rect x={29} y={5} width={42} height={41} rx={4} fill={`url(#${darkMetalId})`} stroke="#7b8fa3" />
            <rect x={35} y={10} width={30} height={11} rx={2} fill="#152636" stroke="#49d4c3" strokeWidth={0.9} />
            <path d="M51 12 L47 16 H50.5 L49.2 20 L53.5 15.5 H50 Z" fill="#46cfa4" />
            {[0, 1, 2].map((i) => (
              <rect key={i} x={36} y={26 + i * 5.5} width={28} height={3} rx={1} fill="#26394d" />
            ))}
          </>
        )

      case 'devVpnNetbird':
        return (
          <>
            {/* Metallic VPN gateway chassis with NetBird orange mesh shield & tunnel arcs */}
            <rect x={10} y={17} width={80} height={21} rx={3.5} fill={`url(#${darkMetalId})`} stroke="#f97316" strokeWidth={1.1} />
            <path d="M13 17 L20 11 H80 L87 17" fill="#6b7e92" stroke="#4d6073" strokeWidth={0.7} />
            {/* Tunnel wave lines left & right */}
            <path d="M18 27 Q25 22 32 27 T46 27" fill="none" stroke="#49d4c3" strokeWidth={1.6} strokeLinecap="round" />
            <circle cx={19} cy={27} r={2} fill="#46cfa4" />
            <circle cx={33} cy={27} r={1.8} fill="#f97316" />
            {/* Orange VPN shield padlock badge */}
            <path d="M68 12 L79 16 V24 C79 30 74.2 33.8 68 35.8 C61.8 33.8 57 30 57 24 V16 Z" fill="#f97316" stroke="#fed7aa" strokeWidth={1} />
            <rect x={63.5} y={22.5} width={9} height={7} rx={1.5} fill="#182433" />
            <path d="M65.5 22.5 V20 A2.5 2.5 0 0 1 70.5 20 V22.5" fill="none" stroke="#182433" strokeWidth={1.7} />
            <circle cx={83} cy={22} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devVpnWireguard':
        return (
          <>
            {/* Metallic VPN gateway chassis with WireGuard crimson shield & encrypted tunnel */}
            <rect x={10} y={17} width={80} height={21} rx={3.5} fill={`url(#${darkMetalId})`} stroke="#ef4444" strokeWidth={1.1} />
            <path d="M13 17 L20 11 H80 L87 17" fill="#6b7e92" stroke="#4d6073" strokeWidth={0.7} />
            {/* Encrypted dual-path tunnel bars */}
            <rect x={16} y={22} width={32} height={4} rx={2} fill="#182433" stroke="#63aff7" strokeWidth={0.8} />
            <rect x={16} y={29} width={26} height={4} rx={2} fill="#182433" stroke="#49d4c3" strokeWidth={0.8} />
            <circle cx={20} cy={24} r={1.4} fill="#46cfa4" />
            <circle cx={20} cy={31} r={1.4} fill="#63aff7" />
            {/* Crimson WireGuard shield + keyhole */}
            <path d="M68 12 L79 16 V24 C79 30 74.2 33.8 68 35.8 C61.8 33.8 57 30 57 24 V16 Z" fill="#dc2626" stroke="#fecaca" strokeWidth={1} />
            <circle cx={68} cy={22.5} r={2.4} fill="#fff" />
            <path d="M68 24.5 V29.5" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" />
            <circle cx={83} cy={22} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'devVpnNetloom':
        return (
          <>
            {/* Metallic VPN gateway chassis with NetLoom teal woven mesh shield */}
            <rect x={10} y={17} width={80} height={21} rx={3.5} fill={`url(#${darkMetalId})`} stroke="#14b8a6" strokeWidth={1.1} />
            <path d="M13 17 L20 11 H80 L87 17" fill="#6b7e92" stroke="#4d6073" strokeWidth={0.7} />
            {/* Woven loom mesh lines */}
            <path d="M17 23 H47 M17 28 H47 M17 33 H41" stroke="#2dd4bf" strokeWidth={1.3} strokeLinecap="round" />
            <path d="M24 20 V35 M34 20 V35 M44 20 V33" stroke="#38bdf8" strokeWidth={1.1} strokeOpacity={0.75} strokeLinecap="round" />
            <circle cx={24} cy={23} r={1.7} fill="#5eead4" />
            <circle cx={34} cy={28} r={1.7} fill="#38bdf8" />
            {/* Teal NetLoom shield badge */}
            <path d="M68 12 L79 16 V24 C79 30 74.2 33.8 68 35.8 C61.8 33.8 57 30 57 24 V16 Z" fill="#0d9488" stroke="#99f6e4" strokeWidth={1} />
            <path d="M62.5 21.5 L68 18 L73.5 21.5 V26.5 L68 30 L62.5 26.5 Z" fill="none" stroke="#ecfeff" strokeWidth={1.5} />
            <circle cx={68} cy={24} r={2} fill="#ecfeff" />
            <circle cx={83} cy={22} r={1.6} fill="#46cfa4" />
          </>
        )

      case 'vpn':
        return (
          <>
            <rect x={33} y={22} width={34} height={22} rx={5} fill="#8e78d0" />
            <path d="M40 22 V15 A10 10 0 0 1 60 15 V22" stroke="#bba8f7" strokeWidth={5} fill="none" />
            <circle cx={50} cy={31} r={3} fill="#35264f" />
            <path d="M50 32 V38" stroke="#35264f" strokeWidth={3} />
          </>
        )

      case 'devIspCloud':
        return (
          <>
            {/* Modern ISP / Internet Provider cloud with globe meridian and active fiber uplinks */}
            <path
              d="M25 35 C10 34 11 16 27 17 C29 4 53 2 63 14 C81 11 91 34 73 35 Z"
              fill="#153247"
              stroke="#38bdf8"
              strokeWidth={1.6}
            />
            {/* Globe inside cloud */}
            <circle cx={49} cy={22} r={9.5} fill="#0e2233" stroke="#60d5fa" strokeWidth={1.2} />
            <ellipse cx={49} cy={22} rx={4.5} ry={9.5} fill="none" stroke="#60d5fa" strokeWidth={0.9} opacity={0.85} />
            <path d="M40 22 H58 M41.5 17.5 H56.5 M41.5 26.5 H56.5" stroke="#60d5fa" strokeWidth={0.85} opacity={0.75} />
            {/* Fiber uplink indicators */}
            <path d="M27 35 V42 M49 35 V43 M71 35 V42" stroke="#46cfa4" strokeWidth={1.5} strokeLinecap="round" opacity={0.85} />
            <circle cx={27} cy={42} r={2} fill="#46cfa4" />
            <circle cx={49} cy={43} r={2.2} fill="#38bdf8" />
            <circle cx={71} cy={42} r={2} fill="#46cfa4" />
          </>
        )

      case 'devCloud':
      case 'cloud':
        return (
          <>
            <path
              d="M28 36 C12 35 14 16 30 17 C31 3 55 1 64 14 C82 11 91 36 72 36 Z"
              fill="#477c9b"
              stroke="#8ac6e4"
              strokeWidth={2}
            />
            <path d="M36 26 H64 M43 19 V32 M57 19 V32" stroke="#cae8f3" strokeWidth={1.5} />
          </>
        )

      default:
        return (
          <>
            <rect x={16} y={14} width={68} height={22} rx={4} fill={`url(#${darkMetalId})`} stroke="#7a8fa4" />
            <rect x={23} y={20} width={34} height={10} rx={1.5} fill="#1a2c3e" />
            <circle cx={68} cy={25} r={2.5} fill="#46cfa4" />
            <circle cx={76} cy={25} r={2} fill="#63aff7" />
          </>
        )
    }
  }

  return (
    <svg
      viewBox="0 0 100 50"
      width={width}
      height={height}
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={metalId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#c7d3df" />
          <stop offset="100%" stopColor="#8496aa" />
        </linearGradient>
        <linearGradient id={darkMetalId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#708197" />
          <stop offset="100%" stopColor="#324153" />
        </linearGradient>
      </defs>
      {renderShape()}
    </svg>
  )
}
