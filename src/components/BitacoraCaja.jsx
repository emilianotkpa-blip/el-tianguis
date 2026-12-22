import { useEffect, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import Modal from "./Modal"
import Icon from "./Icon"
import TicketCaja, { imprimirTicketCaja } from "./TicketCaja"
import { armarTicket, aLocal } from "./CortePanel"
import { fmtMoney } from "../utils"
import { SUCURSALES, sucursalPorId } from "../data"
import { getBitacoraCaja } from "../api"

// Bitácora de la caja: quién abrió, quién hizo cada corte y a quién entregó,
// quién cerró. Caja ve el día de hoy de su sucursal; gerencia y dirección
// cualquier fecha y sucursal (y la diferencia de cada corte).

const TZ = "America/Merida"
const EASE_OUT = [0.22, 1, 0.36, 1]
const hora = (iso) => { try { return new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: TZ }) } catch { return "" } }
const diaLargo = (f) => new Date(`${f}T12:00:00`).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
const mover = (f, dias) => { const d = new Date(`${f}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10) }
const nombre1 = (n) => String(n || "").split(" ")[0]

// Turnos → eventos en orden: apertura, corte/cierre, y lo que sigue en curso
function eventosDe(turnos) {
  const ev = []
  for (const t of turnos) {
    const vieneDeCorte = /^Recibió de /.test(t.notas || "")
    if (!vieneDeCorte) ev.push({ tipo: "apertura", hora: t.abrioHora, t })
    if (t.estado === "en_corte") ev.push({ tipo: "en_corte", hora: t.corte?.desde, t })
    else if (t.estado === "abierto") ev.push({ tipo: "abierta", hora: null, t })
    else if (t.tipoCierre === "corte") ev.push({ tipo: "corte", hora: t.cerroHora, t })
    else if (t.tipoCierre === "cierre") ev.push({ tipo: "cierre", hora: t.cerroHora, t })
    else ev.push({ tipo: "sin_cierre", hora: t.cerroHora, t })
  }
  return ev
}

function Diferencia({ valor }) {
  if (valor == null) return null
  const cuadra = Math.abs(valor) < 0.5
  return (
    <span className={"bt-dif " + (cuadra ? "ok" : valor > 0 ? "sobra" : "falta")}>
      {cuadra ? "Cuadró" : `${valor > 0 ? "Sobró" : "Faltó"} ${fmtMoney(Math.abs(valor))}`}
    </span>
  )
}

function Gastos({ gastos }) {
  const [abierto, setAbierto] = useState(false)
  const vivos = (gastos ?? []).filter(g => !g.anulado)
  if (!gastos?.length) return null
  const total = vivos.reduce((s, g) => s + g.monto, 0)
  return (
    <div className="bt-gastos">
      <button type="button" className="bt-link" onClick={() => setAbierto(a => !a)} aria-expanded={abierto}>
        <Icon name={abierto ? "chevronDown" : "chevronRight"} size={12} /> {vivos.length} gasto{vivos.length === 1 ? "" : "s"} · {fmtMoney(total)}
      </button>
      <AnimatePresence initial={false}>
        {abierto && (
          <motion.ul initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE_OUT }}>
            {gastos.map(g => (
              <li key={g.id} className={g.anulado ? "anulado" : ""}>
                <span>{hora(g.hora)}</span><span>{g.concepto}{g.detalle ? ` · ${g.detalle}` : ""} <em>{g.por}</em></span><strong>{fmtMoney(g.monto)}</strong>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  )
}

function Evento({ e, veEsperado, onReimprimir }) {
  const t = e.t
  const icono = { apertura: "sun", corte: "refresh", cierre: "moon", sin_cierre: "alert", en_corte: "refresh", abierta: "lockOpen" }[e.tipo]
  let titulo, detalle
  if (e.tipo === "apertura") {
    titulo = <>Abrió <strong>{t.abrioPor || "—"}</strong></>
    detalle = <>Empezó con {fmtMoney(t.fondoInicial)}</>
  } else if (e.tipo === "corte") {
    titulo = <>Corte · <strong>{t.cerroPor}</strong> <Icon name="chevronRight" size={12} /> <strong>{t.recibioPor}</strong></>
    detalle = <>Se llevó {fmtMoney(t.retirado)} · dejó {fmtMoney(t.totalDejado)}{t.entroDespues > 0 ? ` · entró después ${fmtMoney(t.entroDespues)}` : ""}</>
  } else if (e.tipo === "cierre") {
    titulo = <>Cerró <strong>{t.cerroPor}</strong></>
    detalle = <>Se llevó {fmtMoney(t.retirado)} · quedaron {fmtMoney(t.totalDejado)} para el día siguiente</>
  } else if (e.tipo === "sin_cierre") {
    titulo = <>No se cerró</>
    detalle = <>{t.notas || `Lo cerró ${t.cerroPor} sin contar el efectivo.`}</>
  } else if (e.tipo === "en_corte") {
    titulo = <>Corte en curso · <strong>{t.corte?.quien || t.abrioPor}</strong></>
    detalle = <>Contando desde {hora(t.corte?.desde)}</>
  } else {
    titulo = <>Caja abierta · <strong>{t.abrioPor}</strong></>
    detalle = <>Todavía no hay corte</>
  }
  const cerradoConConteo = e.tipo === "corte" || e.tipo === "cierre"
  return (
    <motion.li className={"bt-ev bt-" + e.tipo} variants={{ h: { opacity: 0, y: 6 }, v: { opacity: 1, y: 0, transition: { duration: 0.3, ease: EASE_OUT } } }}>
      <span className="bt-punto"><Icon name={icono} size={14} /></span>
      <div className="bt-cuerpo">
        <div className="bt-linea">
          <span className="bt-titulo">{titulo}</span>
          {e.hora && <span className="bt-hora">{hora(e.hora)}</span>}
        </div>
        <div className="bt-detalle">{detalle}</div>
        {(cerradoConConteo || e.tipo === "abierta" || e.tipo === "en_corte") && <Gastos gastos={t.gastos} />}
        {cerradoConConteo && (
          <div className="bt-acciones">
            {veEsperado && <Diferencia valor={t.diferencia} />}
            <button type="button" className="bt-link" onClick={() => onReimprimir(t)}><Icon name="print" size={12} /> Reimprimir ticket</button>
          </div>
        )}
      </div>
    </motion.li>
  )
}

export default function BitacoraCaja({ open, onClose, sucursal, puedeTodo, addToast }) {
  const [fecha, setFecha] = useState(null)
  const [suc, setSuc] = useState(sucursal || "todas")
  const [datos, setDatos] = useState(null)
  const [cargando, setCargando] = useState(false)
  const [ticket, setTicket] = useState(null)
  const [imprimir, setImprimir] = useState(0)

  useEffect(() => { if (open) { setSuc(sucursal || (puedeTodo ? "todas" : null)); setFecha(null) } }, [open, sucursal, puedeTodo])
  useEffect(() => {
    if (!open || !suc) return
    let vivo = true
    setCargando(true)
    getBitacoraCaja(suc, fecha)
      .then(d => { if (vivo) { setDatos(d); if (!fecha) setFecha(d.fecha) } })
      .catch(e => addToast?.({ kind: "err", msg: e.message }))
      .finally(() => vivo && setCargando(false))
    return () => { vivo = false }
  }, [open, suc, fecha])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (imprimir) { const t = setTimeout(imprimirTicketCaja, 80); return () => clearTimeout(t) } }, [imprimir])

  const reimprimir = (t) => {
    if (!t.corte) return
    setTicket(armarTicket({
      sucursal: t.sucursal, c: aLocal(t.corte), gastos: t.gastos, entro: t.entroDespues,
      recibe: t.recibioPor, esperado: t.efectivoEsperado, diferencia: t.diferencia, momento: t.cerroHora,
    }))
    setImprimir(n => n + 1)
  }

  const hoy = datos?.hoy
  const grupos = SUCURSALES.map(s => ({ s, turnos: (datos?.turnos ?? []).filter(t => t.sucursal === s.id) }))
    .filter(g => suc === "todas" ? g.turnos.length : g.s.id === suc)

  return (
    <Modal open={open} onClose={onClose} title="Bitácora de caja" large>
      <TicketCaja ticket={ticket} />
      <div className="bt-barra">
        <div className="bt-fecha">
          {puedeTodo && <button type="button" className="header-icon-btn" onClick={() => setFecha(f => mover(f, -1))} aria-label="Día anterior" disabled={!fecha}><Icon name="chevronLeft" size={16} /></button>}
          <div className="bt-fecha-txt">
            <strong>{fecha ? (fecha === hoy ? "Hoy" : diaLargo(fecha).split(",")[0]) : "…"}</strong>
            <small>{fecha ? diaLargo(fecha) : ""}</small>
          </div>
          {puedeTodo && <button type="button" className="header-icon-btn" onClick={() => setFecha(f => mover(f, 1))} aria-label="Día siguiente" disabled={!fecha || fecha >= hoy}><Icon name="chevronRight" size={16} /></button>}
          {puedeTodo && <input type="date" className="input bt-calendario" value={fecha ?? ""} max={hoy} onChange={e => e.target.value && setFecha(e.target.value)} aria-label="Elegir fecha" />}
        </div>
        {puedeTodo && (
          <div className="ct-tipo bt-sucs" role="tablist">
            {[{ id: "todas", short: "Todas" }, ...SUCURSALES].map(s => (
              <button key={s.id} type="button" role="tab" aria-selected={suc === s.id} className={suc === s.id ? "sel" : ""} onClick={() => setSuc(s.id)}>{s.short ?? s.name}</button>
            ))}
          </div>
        )}
      </div>

      <div className={"bt-contenido" + (cargando ? " cargando" : "")}>
        {datos && grupos.length === 0 && <div className="bt-vacio"><Icon name="calendar" size={18} /> No hubo caja abierta este día.</div>}
        {grupos.map(({ s, turnos }) => {
          const ev = eventosDe(turnos)
          return (
            <section key={s.id} className="bt-suc">
              {suc === "todas" && <h4>{s.name}</h4>}
              {ev.length === 0
                ? <div className="bt-vacio"><Icon name="calendar" size={18} /> No hubo caja abierta en {s.short ?? s.name} este día.</div>
                : <motion.ol className="bt-linea-tiempo" initial="h" animate="v" variants={{ v: { transition: { staggerChildren: 0.05 } } }}>
                    {ev.map((e, i) => <Evento key={i} e={e} veEsperado={datos?.veEsperado} onReimprimir={reimprimir} />)}
                  </motion.ol>}
            </section>
          )
        })}
        {datos?.gastosSinTurno?.length > 0 && (
          <section className="bt-suc">
            <h4>Gastos sin caja abierta</h4>
            <Gastos gastos={datos.gastosSinTurno} />
          </section>
        )}
      </div>
    </Modal>
  )
}
