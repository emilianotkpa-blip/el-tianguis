import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import Icon from "./Icon"
import CampoFirma from "./CampoFirma"
import TicketCaja, { imprimirTicketCaja, filasBilletes } from "./TicketCaja"
import { fmtMoney } from "../utils"
import { sucursalPorId } from "../data"
import { nivelDe, NIVEL_ROL } from "../../shared/roles"
import { getTurnoCaja, abrirTurnoCaja, cerrarCajaPendiente, getEquipoLista } from "../api"

// Bienvenida del día: la primera persona con acceso a caja que entra a una
// sucursal sin caja abierta dice con cuánto empieza. Se ve lo que dejó el
// último cierre, se puede contar billete por billete, y al abrir sale el
// ticket de apertura (que abre el cajón por el controlador de la impresora).
//
// Si la caja de un día anterior quedó abierta, primero gerencia o dirección
// la cierra con su contraseña.

const EASE_OUT = [0.22, 1, 0.36, 1]
const EASE_IN_OUT = [0.65, 0, 0.35, 1]
const BILLETES = [1000, 500, 200, 100, 50, 20]
const TZ = "America/Merida"

const saludo = () => {
  const h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: TZ }))
  return h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches"
}
const diaLargo = (fecha) => {
  const d = fecha ? new Date(`${fecha}T12:00:00`) : new Date()
  return d.toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: fecha ? undefined : TZ })
}
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : 0 }

export default function AperturaCaja({ user, sucursal, addToast, onListo, onDespues }) {
  const reduce = useReducedMotion()
  const [estado, setEstado] = useState(null)
  const [error, setError] = useState("")
  const [fase, setFase] = useState("form")        // form · amanecer · cajon · listo
  const [monto, setMonto] = useState("")
  const [contar, setContar] = useState(false)
  const [billetes, setBilletes] = useState({})
  const [monedas, setMonedas] = useState("")
  const [guardando, setGuardando] = useState(false)
  const [turno, setTurno] = useState(null)
  const [ticket, setTicket] = useState(null)
  const montoRef = useRef(null)

  const suc = sucursalPorId(sucursal)
  const nombre = (user?.name ?? "").split(" ")[0]

  const cargar = async () => {
    try {
      const e = await getTurnoCaja(sucursal)
      setEstado(e)
      const u = e.ultimoCierre
      if (u && u.tipo !== "sin_cierre" && u.totalDejado > 0) setMonto(String(u.totalDejado))
    } catch (e) { setError(e.message) }
  }
  useEffect(() => { cargar() }, [sucursal])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (estado && !estado.pendiente && fase === "form") setTimeout(() => { montoRef.current?.focus(); montoRef.current?.select() }, 250)
  }, [estado, fase])

  const totalConteo = useMemo(
    () => BILLETES.reduce((s, d) => s + d * (parseInt(billetes[d], 10) || 0), 0) + num(monedas),
    [billetes, monedas],
  )
  const fondo = contar ? totalConteo : num(monto)
  const dejado = estado?.ultimoCierre?.tipo !== "sin_cierre" ? estado?.ultimoCierre?.totalDejado ?? null : null

  const abrir = async () => {
    if (guardando) return
    if (!contar && String(monto).trim() === "") { setError("Escribe con cuánto empiezas (puede ser 0)"); return }
    setError(""); setGuardando(true)
    try {
      const detalle = contar
        ? { billetes: Object.fromEntries(BILLETES.map(d => [d, parseInt(billetes[d], 10) || 0])), monedas: num(monedas) }
        : undefined
      const r = await abrirTurnoCaja({ sucursal, fondoInicial: fondo, detalle, por: user?.name })
      const t = r.turno
      setTurno(t)
      setTicket({
        titulo: "APERTURA DE CAJA",
        sucursal, momento: t.abrioHora,
        filas: [
          { l: "Abrió", v: t.abrioPor || user?.name || "" },
          { sep: true },
          ...(t.fondoDetalle?.billetes && Object.keys(t.fondoDetalle.billetes).length
            ? [{ titulo: "Billetes" }, ...filasBilletes(t.fondoDetalle.billetes)]
            : []),
          ...(t.fondoDetalle?.monedas ? [{ l: "Monedas", v: t.fondoDetalle.monedas }] : []),
          { l: "FONDO INICIAL", v: t.fondoInicial, fuerte: true },
        ],
        firmas: [t.abrioPor || user?.name || "Firma"],
      })
      setFase(reduce ? "listo" : "amanecer")
      if (reduce) setTimeout(imprimirTicketCaja, 120)
    } catch (e) {
      setError(e.message)
      if (/no se cerró/.test(e.message)) cargar()
    } finally { setGuardando(false) }
  }

  // Secuencia: amanecer → cajón (aquí sale el ticket y se abre el cajón) → listo
  useEffect(() => {
    if (fase === "amanecer") { const t = setTimeout(() => setFase("cajon"), 2100); return () => clearTimeout(t) }
    if (fase === "cajon") {
      const p = setTimeout(imprimirTicketCaja, 450)
      const t = setTimeout(() => setFase("listo"), 2000)
      return () => { clearTimeout(p); clearTimeout(t) }
    }
  }, [fase])

  const terminar = () => onListo?.(turno)

  return (
    <div className="ap-telon" role="dialog" aria-modal="true" aria-label="Abrir caja">
      <TicketCaja ticket={ticket} />
      <motion.div
        className="ap-tarjeta"
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.45, ease: EASE_OUT }}
      >
        <AnimatePresence mode="wait" initial={false}>
          {fase === "form" && (
            <motion.div key="form" exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.25 }}>
              <header className="ap-cabeza">
                <span className="ap-sol-chico" aria-hidden="true" />
                <div>
                  <h2>{saludo()}{nombre ? `, ${nombre}` : ""}</h2>
                  <p>Abrir caja · <strong>{suc?.short ?? sucursal}</strong> · {diaLargo()}</p>
                </div>
              </header>

              {!estado && !error && <div className="ap-cargando">Revisando la caja…</div>}

              {estado?.pendiente && (
                <CerrarPendiente
                  sucursal={sucursal} turno={estado.turno}
                  onCerrado={(r) => { addToast?.({ kind: "ok", msg: `Se cerró el día ${diaLargo(r.cerrado)}` }); setEstado(null); cargar() }}
                />
              )}

              {estado && !estado.pendiente && (
                <>
                  <div className="ap-anterior">
                    <Icon name="calendar" size={15} />
                    {estado.ultimoCierre
                      ? estado.ultimoCierre.tipo === "sin_cierre"
                        ? <span>El {diaLargo(estado.ultimoCierre.fecha)} la caja no se contó al cerrar.</span>
                        : <span>Al cerrar el {diaLargo(estado.ultimoCierre.fecha)} se dejaron <strong>{fmtMoney(estado.ultimoCierre.totalDejado)}</strong>{estado.ultimoCierre.por ? <> · cerró {estado.ultimoCierre.por}</> : null}.</span>
                      : <span>Es la primera vez que se abre la caja en esta sucursal.</span>}
                  </div>

                  <label className="ap-campo">
                    <span>¿Con cuánto empiezas?</span>
                    <div className={"ap-monto" + (contar ? " ap-monto-auto" : "")}>
                      <span className="ap-signo">$</span>
                      <input
                        ref={montoRef}
                        inputMode="decimal"
                        value={contar ? totalConteo.toFixed(2) : monto}
                        readOnly={contar}
                        onChange={e => setMonto(e.target.value.replace(/[^0-9.]/g, ""))}
                        onKeyDown={e => e.key === "Enter" && (e.preventDefault(), abrir())}
                        placeholder="0.00"
                        aria-label="Con cuánto empiezas"
                      />
                    </div>
                  </label>
                  {dejado != null && fondo !== dejado && (String(monto).trim() !== "" || contar) && (
                    <div className="ap-nota">
                      {fondo > dejado ? `${fmtMoney(fondo - dejado)} más` : `${fmtMoney(dejado - fondo)} menos`} de lo que se dejó al cerrar.
                    </div>
                  )}

                  <button type="button" className="ap-contar-toggle" onClick={() => setContar(c => !c)} aria-expanded={contar}>
                    <Icon name={contar ? "chevronDown" : "chevronRight"} size={14} />
                    {contar ? "Escribir solo el total" : "Contar billetes y monedas"}
                  </button>

                  <AnimatePresence initial={false}>
                    {contar && (
                      <motion.div
                        className="ap-conteo"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.3, ease: EASE_OUT }}
                      >
                        <div className="ap-conteo-grid">
                          {BILLETES.map(d => (
                            <Contador key={d} denominacion={d} valor={billetes[d] ?? ""} onCambio={v => setBilletes(b => ({ ...b, [d]: v }))} />
                          ))}
                          <label className="ap-cont ap-cont-monedas">
                            <span className="ap-cont-den">Monedas</span>
                            <div className="ap-cont-input">
                              <span>$</span>
                              <input inputMode="decimal" value={monedas} placeholder="0" onChange={e => setMonedas(e.target.value.replace(/[^0-9.]/g, ""))} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), abrir())} />
                            </div>
                            <span className="ap-cont-sub">en total</span>
                          </label>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              )}

              {error && <div className="ap-error"><Icon name="alert" size={14} /> {error}</div>}

              <footer className="ap-pie">
                <button type="button" className="btn btn-ghost" onClick={onDespues}>Ahora no</button>
                {estado && !estado.pendiente && (
                  <button type="button" className="btn btn-wine ap-abrir" onClick={abrir} disabled={guardando}>
                    <Icon name="lockOpen" size={16} /> {guardando ? "Abriendo…" : `Abrir caja con ${fmtMoney(fondo)}`}
                  </button>
                )}
              </footer>
            </motion.div>
          )}

          {fase === "amanecer" && (
            <motion.div key="amanecer" className="ap-escena" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
              <Amanecer />
              <motion.h2 className="ap-escena-txt" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9, duration: 0.5, ease: EASE_OUT }}>
                {saludo()}{nombre ? `, ${nombre}` : ""}
              </motion.h2>
            </motion.div>
          )}

          {fase === "cajon" && (
            <motion.div key="cajon" className="ap-escena" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
              <Cajon monto={turno?.fondoInicial ?? fondo} />
              <motion.p className="ap-escena-sub" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.5, duration: 0.4 }}>
                Imprimiendo ticket de apertura…
              </motion.p>
            </motion.div>
          )}

          {fase === "listo" && (
            <motion.div key="listo" className="ap-listo" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.4, ease: EASE_OUT }}>
              <svg viewBox="0 0 80 80" className="ap-check" aria-hidden="true">
                <motion.circle cx="40" cy="40" r="34" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ duration: 0.45, ease: EASE_OUT }} style={{ originX: "40px", originY: "40px" }} />
                <motion.path d="M25 41 l10 10 l20 -22" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} transition={{ delay: 0.3, duration: 0.4, ease: EASE_OUT }} />
              </svg>
              <h2>Caja abierta</h2>
              <p>{suc?.short ?? sucursal} empieza con <strong>{fmtMoney(turno?.fondoInicial ?? fondo)}</strong></p>
              <div className="ap-listo-botones">
                <button type="button" className="btn btn-ghost" onClick={imprimirTicketCaja}>
                  <Icon name="print" size={15} /> Reimprimir ticket
                </button>
                <button type="button" className="btn btn-wine" onClick={terminar} autoFocus>Empezar</button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  )
}

function Contador({ denominacion, valor, onCambio }) {
  const n = parseInt(valor, 10) || 0
  return (
    <div className="ap-cont">
      <span className="ap-cont-den">${denominacion.toLocaleString("es-MX")}</span>
      <div className="ap-cont-stepper">
        <button type="button" onClick={() => onCambio(String(Math.max(0, n - 1)))} disabled={n <= 0} aria-label={`Quitar un billete de ${denominacion}`}>−</button>
        <input inputMode="numeric" value={valor} placeholder="0" onChange={e => onCambio(e.target.value.replace(/\D/g, ""))} aria-label={`Billetes de ${denominacion}`} />
        <button type="button" onClick={() => onCambio(String(n + 1))} aria-label={`Agregar un billete de ${denominacion}`}>+</button>
      </div>
      <span className="ap-cont-sub">{n > 0 ? fmtMoney(n * denominacion) : "—"}</span>
    </div>
  )
}

// Día anterior abierto: gerencia o dirección lo cierra con su contraseña
function CerrarPendiente({ sucursal, turno, onCerrado }) {
  const [equipo, setEquipo] = useState([])
  const [quien, setQuien] = useState("")
  const [pass, setPass] = useState("")
  const [err, setErr] = useState("")
  const [enviando, setEnviando] = useState(false)
  useEffect(() => {
    getEquipoLista().then(l => setEquipo((l ?? []).filter(u => nivelDe(u.rol) >= NIVEL_ROL.gerente))).catch(() => {})
  }, [])
  const cerrar = async () => {
    if (!quien) { setErr("Elige quién autoriza"); return }
    if (!pass) { setErr("Escribe la contraseña"); return }
    setErr(""); setEnviando(true)
    try { onCerrado(await cerrarCajaPendiente({ sucursal, nombre: quien, contrasena: pass })) }
    catch (e) { setErr(e.message); setEnviando(false) }
  }
  return (
    <div className="ap-pendiente">
      <div className="ap-pendiente-titulo">
        <Icon name="alert" size={16} />
        <span>La caja del <strong>{diaLargo(turno?.fecha)}</strong> no se cerró{turno?.abrioPor ? <> (la abrió {turno.abrioPor})</> : null}.</span>
      </div>
      <p>Para abrir hoy, alguien de gerencia o dirección la cierra con su contraseña. Quedará anotado que ese día no se contó el efectivo.</p>
      <div className="ap-quien">
        {equipo.map(u => (
          <button key={u.nombre} type="button" className={"ap-quien-btn" + (quien === u.nombre ? " sel" : "")} onClick={() => setQuien(u.nombre)}>
            <span className="ap-quien-av">{(u.nombre || "?")[0].toUpperCase()}</span>{u.nombre}
          </button>
        ))}
        {!equipo.length && <input className="input" placeholder="Nombre de quien autoriza" value={quien} onChange={e => setQuien(e.target.value)} />}
      </div>
      <div className="ap-pendiente-fila">
        <CampoFirma quien={quien} placeholder="Contraseña" value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), cerrar())} aria-label="Contraseña de quien autoriza" />
        <button type="button" className="btn btn-wine" onClick={cerrar} disabled={enviando}>{enviando ? "Cerrando…" : "Cerrar ese día"}</button>
      </div>
      {err && <div className="ap-error"><Icon name="alert" size={14} /> {err}</div>}
    </div>
  )
}

// Escena 1: el sol sale detrás de las lomas y el cielo pasa de noche a mañana.
// Con atardecer, al revés: es la escena del cierre del día.
export function Amanecer({ atardecer = false }) {
  const ida = (a, b) => atardecer ? { initial: b, animate: a } : { initial: a, animate: b }
  const estrellas = [[40, 28], [92, 16], [140, 34], [210, 20], [262, 38], [290, 14], [70, 52], [238, 58]]
  return (
    <svg viewBox="0 0 320 170" className="ap-svg" aria-hidden="true">
      <defs>
        <linearGradient id="ap-noche" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#141a36" /><stop offset="1" stopColor="#3b3566" />
        </linearGradient>
        <linearGradient id="ap-dia" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8fc4ef" /><stop offset="0.65" stopColor="#ffd9a8" /><stop offset="1" stopColor="#ffb27a" />
        </linearGradient>
        <radialGradient id="ap-brillo"><stop offset="0" stopColor="#fff3c4" stopOpacity="0.9" /><stop offset="1" stopColor="#ffd36b" stopOpacity="0" /></radialGradient>
        <clipPath id="ap-marco"><rect width="320" height="170" rx="18" /></clipPath>
      </defs>
      <g clipPath="url(#ap-marco)">
        <rect width="320" height="170" fill="url(#ap-noche)" />
        <motion.rect width="320" height="170" fill="url(#ap-dia)" {...ida({ opacity: 0 }, { opacity: 1 })} transition={{ duration: atardecer ? 2 : 1.6, delay: atardecer ? 0.5 : 0, ease: EASE_IN_OUT }} />
        {estrellas.map(([x, y], i) => (
          <motion.circle key={i} cx={x} cy={y} r={1.4} fill="#fff" {...ida({ opacity: 0.9 }, { opacity: 0 })} transition={{ duration: 0.9, delay: (atardecer ? 1.6 : 0.1) + i * 0.05 }} />
        ))}
        <motion.g {...ida({ y: 70 }, { y: 0 })} transition={{ duration: atardecer ? 2 : 1.7, delay: atardecer ? 0.3 : 0, ease: atardecer ? EASE_IN_OUT : EASE_OUT }}>
          <circle cx="160" cy="96" r="58" fill="url(#ap-brillo)" />
          <motion.g style={{ originX: "160px", originY: "96px" }} {...ida({ opacity: 0, rotate: -20 }, { opacity: 1, rotate: 0 })} transition={{ delay: atardecer ? 0 : 0.9, duration: atardecer ? 0.7 : 1.1, ease: EASE_OUT }}>
            {Array.from({ length: 12 }).map((_, i) => {
              const a = (i * Math.PI * 2) / 12
              return <line key={i} x1={160 + Math.cos(a) * 36} y1={96 + Math.sin(a) * 36} x2={160 + Math.cos(a) * 48} y2={96 + Math.sin(a) * 48} stroke="#ffc94d" strokeWidth="3" strokeLinecap="round" />
            })}
          </motion.g>
          <circle cx="160" cy="96" r="27" fill="#ffc53d" />
        </motion.g>
        <path d="M0 128 C 50 110, 95 116, 140 126 S 230 108, 320 122 L320 170 L0 170 Z" fill="#7a1d2c" />
        <path d="M0 146 C 70 132, 140 150, 200 140 S 290 136, 320 144 L320 170 L0 170 Z" fill="#5a1220" />
      </g>
    </svg>
  )
}

// Escena 2: la caja registradora abre el cajón y va saliendo el ticket
function Cajon({ monto }) {
  return (
    <svg viewBox="0 0 320 190" className="ap-svg" aria-hidden="true">
      {/* ticket que sale por arriba */}
      <motion.g initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.45, duration: 1.1, ease: EASE_OUT }}>
        <path d="M184 18 h40 v44 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 l-5 -4 l-5 4 Z" fill="#fff" stroke="#d9d4cf" />
        <rect x="190" y="26" width="28" height="3" rx="1.5" fill="#c9c2bb" />
        <rect x="190" y="34" width="20" height="3" rx="1.5" fill="#c9c2bb" />
        <rect x="190" y="42" width="24" height="3" rx="1.5" fill="#c9c2bb" />
      </motion.g>
      {/* cajón: sale hacia abajo y deja ver billetes y monedas */}
      <motion.g initial={{ y: 0 }} animate={{ y: 22 }} transition={{ delay: 0.15, duration: 0.55, ease: [0.34, 1.56, 0.64, 1] }}>
        <rect x="66" y="128" width="188" height="20" rx="3" fill="#3c0c16" />
        <motion.g initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.45, duration: 0.3 }}>
          {[0, 1, 2, 3].map(i => <rect key={i} x={74 + i * 30} y="131" width="26" height="13" rx="2" fill={["#5fb27a", "#4f9fd6", "#e48b6a", "#b48cd8"][i]} />)}
          {[0, 1, 2].map(i => <circle key={i} cx={204 + i * 15} cy="138" r="5.5" fill="#e8c35a" stroke="#c9a23c" />)}
        </motion.g>
        <rect x="62" y="146" width="196" height="16" rx="4" fill="#8f2535" />
        <rect x="146" y="151" width="28" height="5" rx="2.5" fill="#f3e6d8" />
      </motion.g>
      {/* cuerpo (encima del cajón y del ticket, que salen de él) */}
      <rect x="62" y="130" width="196" height="14" rx="4" fill="#5a1220" />
      <rect x="70" y="52" width="180" height="78" rx="14" fill="#7a1d2c" />
      <rect x="84" y="64" width="92" height="30" rx="7" fill="#1e2235" />
      <text x="130" y="84.5" textAnchor="middle" fontSize="13" fontWeight="700" fill="#7dffa8" fontFamily="ui-monospace, monospace">{fmtMoney(monto)}</text>
      <rect x="182" y="60" width="54" height="10" rx="3" fill="#5a1220" />
      {[0, 1, 2].map(f => [0, 1, 2].map(c => (
        <rect key={`${f}${c}`} x={190 + c * 15} y={78 + f * 13} width="11" height="9" rx="2.5" fill="#f3e6d8" opacity="0.9" />
      )))}
    </svg>
  )
}
