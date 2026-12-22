import { useEffect, useMemo, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"
import { getHistorialCaja } from "../api"
import { fmtMoney, todayISO } from "../utils"
import { SUCURSALES } from "../data"

const EASE_OUT = [0.22, 1, 0.36, 1]
const TZ = "America/Merida"
const DIAS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
const HORA_INI = 7, HORA_FIN = 22, ALTO_HORA = 52
const COLOR = { centro: "var(--wine-500)", repostero: "#c8961e", bodega: "#2f7f86" }

const momento = (n) => n.FechaPago || n.UpdatedAt || n.CreatedAt
const fechaDe = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso))
const minutosDe = (iso) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).split(":").map(Number)
  return h * 60 + m
}
const horaTexto = (iso) => new Date(iso).toLocaleTimeString("es-MX", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })
const sumarDias = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const diaSemana = (iso) => (new Date(iso + "T12:00:00Z").getUTCDay() + 6) % 7      // lunes = 0
const lunesDe = (iso) => sumarDias(iso, -diaSemana(iso))
const sucDe = (s) => String(s ?? "").toLowerCase().includes("repost") ? "repostero" : String(s ?? "").toLowerCase().includes("bodega") ? "bodega" : "centro"
const nombreSuc = (id) => SUCURSALES.find(x => x.id === id)?.short ?? id

// Calendario de ventas al estilo Google Calendar: el mes con lo vendido cada
// día (por sucursal) y la semana con cada nota en su hora. Al tocar una nota
// se abre su detalle a un lado (el mismo de la tabla, con reimprimir).
export default function CalendarioVentas({ sucursal, estado, sel, onSel, addToast }) {
  const hoy = todayISO()
  const [vista, setVista] = useState("mes")        // mes | semana
  const [ancla, setAncla] = useState(hoy)
  const [notas, setNotas] = useState([])
  const [cargando, setCargando] = useState(false)
  const [dir, setDir] = useState(0)

  const rango = useMemo(() => {
    if (vista === "semana") { const l = lunesDe(ancla); return { desde: l, hasta: sumarDias(l, 6), dias: Array.from({ length: 7 }, (_, i) => sumarDias(l, i)) } }
    const primero = ancla.slice(0, 8) + "01"
    const ini = lunesDe(primero)
    const dias = Array.from({ length: 42 }, (_, i) => sumarDias(ini, i))
    const ult = dias[35].slice(0, 7) === primero.slice(0, 7) ? dias[41] : dias[34]
    return { desde: ini, hasta: ult, dias: dias.filter(d => d <= ult) }
  }, [vista, ancla])

  useEffect(() => {
    let vivo = true
    setCargando(true)
    const hasta = rango.hasta > hoy ? hoy : rango.hasta
    getHistorialCaja({ desde: rango.desde, hasta, sucursal: sucursal === "todas" ? "" : sucursal, estado })
      .then(n => { if (vivo) setNotas(n) })
      .catch(e => addToast?.({ kind: "err", msg: e.message }))
      .finally(() => vivo && setCargando(false))
    return () => { vivo = false }
  }, [rango.desde, rango.hasta, sucursal, estado, hoy, addToast])

  const porDia = useMemo(() => {
    const m = new Map()
    for (const n of notas) {
      const f = fechaDe(momento(n))
      if (!m.has(f)) m.set(f, [])
      m.get(f).push(n)
    }
    return m
  }, [notas])

  const mover = (d) => {
    setDir(d)
    if (d === 0) return setAncla(hoy)
    if (vista === "semana") return setAncla(sumarDias(ancla, 7 * d))
    const [a, m] = ancla.split("-").map(Number)
    const nm = new Date(Date.UTC(a, m - 1 + d, 1)).toISOString().slice(0, 10)
    setAncla(nm)
  }
  const [a, m] = ancla.split("-").map(Number)
  const titulo = vista === "mes"
    ? `${MESES[m - 1]} ${a}`
    : (() => { const l = lunesDe(ancla), d = sumarDias(l, 6); const [, m1, d1] = l.split("-").map(Number); const [a2, m2, d2] = d.split("-").map(Number)
        return m1 === m2 ? `${d1} – ${d2} de ${MESES[m2 - 1]} ${a2}` : `${d1} ${MESES[m1 - 1].slice(0, 3)} – ${d2} ${MESES[m2 - 1].slice(0, 3)} ${a2}` })()
  const cobradas = notas.filter(n => n.EstadoNota !== "cancelada")
  const totalRango = cobradas.reduce((s, n) => s + (Number(n.Total) || 0), 0)

  return (
    <div className="card cal">
      <div className="cal-barra">
        <button className="btn btn-default btn-sm" onClick={() => mover(0)}>Hoy</button>
        <button className="btn btn-ghost btn-sm cal-flecha" onClick={() => mover(-1)} aria-label="Anterior"><Icon name="chevronLeft" size={16} /></button>
        <button className="btn btn-ghost btn-sm cal-flecha" onClick={() => mover(1)} aria-label="Siguiente"><Icon name="chevronRight" size={16} /></button>
        <h3 className="cal-titulo">{titulo}</h3>
        {cargando && <span className="cal-cargando" />}
        <span className="cal-total">{cobradas.length} notas · <strong>{fmtMoney(totalRango)}</strong></span>
        <div className="range-toggle">
          <button className={vista === "mes" ? "active" : ""} onClick={() => setVista("mes")}>Mes</button>
          <button className={vista === "semana" ? "active" : ""} onClick={() => setVista("semana")}>Semana</button>
        </div>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={vista + rango.desde} initial={{ opacity: 0, x: dir * 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: dir * -24 }} transition={{ duration: 0.22, ease: EASE_OUT }}>
          {vista === "mes"
            ? <Mes dias={rango.dias} mes={ancla.slice(0, 7)} hoy={hoy} porDia={porDia} onDia={(d) => { setDir(0); setAncla(d); setVista("semana") }} />
            : <Semana dias={rango.dias} hoy={hoy} porDia={porDia} sel={sel} onSel={onSel} />}
        </motion.div>
      </AnimatePresence>

      <div className="cal-leyenda">
        {Object.entries(COLOR).map(([k, c]) => <span key={k}><i style={{ background: c }} /> {nombreSuc(k)}</span>)}
      </div>
    </div>
  )
}

function Mes({ dias, mes, hoy, porDia, onDia }) {
  return (
    <div className="cal-mes">
      {DIAS.map(d => <div key={d} className="cal-dow">{d}</div>)}
      {dias.map(d => {
        const lista = (porDia.get(d) ?? []).filter(n => n.EstadoNota !== "cancelada")
        const total = lista.reduce((s, n) => s + (Number(n.Total) || 0), 0)
        const porSuc = {}
        for (const n of lista) { const k = sucDe(n.Sucursal); porSuc[k] = (porSuc[k] || 0) + (Number(n.Total) || 0) }
        const fuera = d.slice(0, 7) !== mes
        return (
          <button key={d} className={"cal-dia" + (fuera ? " fuera" : "") + (d === hoy ? " hoy" : "") + (d > hoy ? " futuro" : "")} onClick={() => onDia(d)} disabled={d > hoy}>
            <span className="cal-num">{Number(d.slice(8))}</span>
            {lista.length > 0 && <>
              <span className="cal-dia-total">{fmtMoney(total)}</span>
              {Object.entries(porSuc).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                <span key={k} className="cal-chip" style={{ "--c": COLOR[k] }}>{nombreSuc(k)} · {fmtMoney(v)}</span>
              ))}
              <span className="cal-dia-notas">{lista.length} nota{lista.length !== 1 ? "s" : ""}</span>
            </>}
          </button>
        )
      })}
    </div>
  )
}

// Cada nota ocupa media hora en pantalla; las que se enciman se reparten en
// carriles, como Google cuando hay dos eventos a la misma hora.
function carriles(lista) {
  const items = lista.map(n => ({ n, ini: minutosDe(momento(n)) })).sort((a, b) => a.ini - b.ini)
  const fin = []
  for (const it of items) {
    let c = fin.findIndex(f => f <= it.ini)
    if (c < 0) { c = fin.length; fin.push(0) }
    fin[c] = it.ini + 30
    it.carril = c
  }
  for (const it of items) it.de = Math.max(...items.filter(o => Math.abs(o.ini - it.ini) < 30).map(o => o.carril)) + 1
  return items
}

function Semana({ dias, hoy, porDia, sel, onSel }) {
  const horas = Array.from({ length: HORA_FIN - HORA_INI }, (_, i) => HORA_INI + i)
  const ahora = minutosDe(new Date().toISOString())
  return (
    <div className="cal-semana">
      <div className="cal-sem-cab">
        <span />
        {dias.map(d => {
          const lista = (porDia.get(d) ?? []).filter(n => n.EstadoNota !== "cancelada")
          return (
            <div key={d} className={"cal-sem-dia" + (d === hoy ? " hoy" : "")}>
              <span className="cal-dow">{DIAS[diaSemana(d)]}</span>
              <span className="cal-num">{Number(d.slice(8))}</span>
              <span className="cal-sem-total">{lista.length ? fmtMoney(lista.reduce((s, n) => s + (Number(n.Total) || 0), 0)) : "—"}</span>
            </div>
          )
        })}
      </div>
      <div className="cal-sem-cuerpo">
        <div className="cal-horas">
          {horas.map(h => <div key={h} style={{ height: ALTO_HORA }}><span>{h === 12 ? "12 p.m." : h > 12 ? `${h - 12} p.m.` : `${h} a.m.`}</span></div>)}
        </div>
        {dias.map(d => (
          <div key={d} className="cal-col" style={{ height: horas.length * ALTO_HORA }}>
            {horas.map(h => <div key={h} className="cal-linea" style={{ top: (h - HORA_INI) * ALTO_HORA }} />)}
            {d === hoy && ahora >= HORA_INI * 60 && ahora < HORA_FIN * 60 && <div className="cal-ahora" style={{ top: (ahora / 60 - HORA_INI) * ALTO_HORA }} />}
            {carriles(porDia.get(d) ?? []).map(({ n, ini, carril, de }) => {
              const top = Math.max(0, Math.min((ini / 60 - HORA_INI) * ALTO_HORA, horas.length * ALTO_HORA - 26))
              const k = sucDe(n.Sucursal)
              const cancelada = n.EstadoNota === "cancelada"
              return (
                <button key={n.Id} className={"cal-evento" + (sel?.Id === n.Id ? " sel" : "") + (cancelada ? " cancelada" : "")}
                  style={{ top, height: ALTO_HORA / 2 - 2, left: `calc(${(carril / de) * 100}% + 2px)`, width: `calc(${100 / de}% - 4px)`, "--c": COLOR[k] }}
                  onClick={() => onSel(sel?.Id === n.Id ? null : n)} title={`${n.Folio} · ${n.Cliente} · ${fmtMoney(n.Total)} · ${horaTexto(momento(n))}`}>
                  <strong>{fmtMoney(n.Total)}</strong> <span>{horaTexto(momento(n))} · {n.Folio}</span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
