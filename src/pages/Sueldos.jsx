import { useState, useEffect, useMemo, useCallback } from "react"
import { createPortal } from "react-dom"
import Icon from "../components/Icon"
import Modal from "../components/Modal"
import Select from "../components/Select"
import { TableSkeleton } from "../components/Skeleton"
import {
  getSueldos, postEmpleadoSueldo, patchEmpleadoSueldo, postMovSueldo, anularMovSueldo,
  postPagoSueldo, anularPagoSueldo, getBitacoraSueldos, getEquipo,
} from "../api"
import { SUCURSALES } from "../data"
import { fmtMoney, fmtFecha, hoyLocal, exportCSV } from "../utils"
import { coincide } from "../buscar"

// Sueldos: quién gana cuánto, qué se le paga cada periodo (con bonos,
// descuentos y adelantos) y la bitácora de todo lo que se movió. Solo dirección.
// Nada se borra: los empleados se dan de baja y los pagos y movimientos se
// anulan con motivo, para que la historia quede completa.

const PERIODICIDADES = [
  { value: "semanal",   label: "Semanal" },
  { value: "quincenal", label: "Quincenal" },
  { value: "mensual",   label: "Mensual" },
]
const TIPOS = {
  bono:      { label: "Bono",      signo: "+", badge: "badge-ok" },
  descuento: { label: "Descuento", signo: "−", badge: "badge-err" },
  adelanto:  { label: "Adelanto",  signo: "−", badge: "badge-warn" },
}
const ACCIONES = {
  alta: "Alta", edicion: "Cambio de ficha", baja: "Baja", reactivacion: "Reactivación",
  movimiento: "Bono / descuento", movimiento_anulado: "Movimiento anulado",
  pago: "Pago", pago_anulado: "Pago anulado",
}
const BADGE_ACCION = { alta: "badge-ok", edicion: "badge-info", baja: "badge-err", reactivacion: "badge-ok",
  movimiento: "badge-gold", movimiento_anulado: "badge-neutral", pago: "badge-wine", pago_anulado: "badge-err" }
const nombreSuc = (id) => SUCURSALES.find(s => s.id === id)?.short ?? (id || "—")

// ── Fechas como "AAAA-MM-DD", siempre en hora local ──
const aISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const deISO = (s) => { const [a, m, d] = s.split("-").map(Number); return new Date(a, m - 1, d) }
const masDias = (s, n) => { const d = deISO(s); d.setDate(d.getDate() + n); return aISO(d) }
// La semana va de lunes a domingo; la quincena, del 1 al 15 y del 16 al fin de mes
function periodoDe(tipo, ref) {
  const d = deISO(ref)
  if (tipo === "semanal") {
    const lunes = new Date(d); lunes.setDate(d.getDate() - ((d.getDay() + 6) % 7))
    const desde = aISO(lunes)
    return { desde, hasta: masDias(desde, 6) }
  }
  const fin = aISO(new Date(d.getFullYear(), d.getMonth() + 1, 0))
  const ini = aISO(new Date(d.getFullYear(), d.getMonth(), 1))
  if (tipo === "quincenal") return d.getDate() <= 15 ? { desde: ini, hasta: masDias(ini, 14) } : { desde: masDias(ini, 15), hasta: fin }
  return { desde: ini, hasta: fin }
}
const corta = (s) => deISO(s).toLocaleDateString("es-MX", { day: "numeric", month: "short" })
const etiquetaPeriodo = (p) => `${corta(p.desde)} – ${corta(p.hasta)} ${p.hasta.slice(0, 4)}`
const momento = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
}

const pendientesDe = (movs, empleadoId, hasta) => movs.filter(m =>
  m.empleadoId === empleadoId && !m.anulado && !m.pagoId && (!hasta || m.fecha <= hasta))
const sumaTipo = (movs, t) => movs.filter(m => m.tipo === t).reduce((s, m) => s + m.monto, 0)

export default function SueldosPage({ addToast, user }) {
  const [datos, setDatos] = useState(null)
  const [tab, setTab] = useState(() => sessionStorage.getItem("elt_sueldos_tab") || "nomina")
  const irA = (t) => { setTab(t); sessionStorage.setItem("elt_sueldos_tab", t) }
  const [recibo, setRecibo] = useState(null)
  const por = user?.name ?? ""

  const cargar = useCallback(async () => {
    try { setDatos(await getSueldos()) }
    catch (err) { addToast({ kind: "err", msg: err.message }); setDatos(d => d ?? { empleados: [], movimientos: [], pagos: [], hoy: hoyLocal() }) }
  }, [addToast])
  useEffect(() => { cargar() }, [cargar])

  const hoy = datos?.hoy ?? hoyLocal()
  const empleados = datos?.empleados ?? []
  const movimientos = datos?.movimientos ?? []
  const pagos = datos?.pagos ?? []
  const activos = empleados.filter(e => e.activo)

  const kpis = useMemo(() => {
    const mes = hoy.slice(0, 7)
    const pend = movimientos.filter(m => !m.anulado && !m.pagoId)
    return {
      activos: activos.length,
      pagadoMes: pagos.filter(p => p.estado !== "anulado" && p.fechaPago.startsWith(mes)).reduce((s, p) => s + p.total, 0),
      adelantos: sumaTipo(pend.filter(m => m.tipo === "adelanto"), "adelanto"),
      pendientes: pend.length,
    }
  }, [movimientos, pagos, activos.length, hoy])

  const TABS = [
    { id: "nomina", label: "Nómina", icon: "money" },
    { id: "empleados", label: "Empleados", icon: "users" },
    { id: "movimientos", label: "Bonos y descuentos", icon: "sparkle" },
    { id: "pagos", label: "Pagos", icon: "receipt" },
    { id: "bitacora", label: "Bitácora", icon: "eye" },
  ]

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Sueldos</h1>
          <p className="page-subtitle">Quién gana cuánto, qué se le pagó y todo lo que se movió · solo dirección</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={cargar}><Icon name="refresh" size={13} /> Actualizar</button>
        </div>
      </div>

      <div className="kpi-grid" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        {[
          { label: "Empleados activos", value: kpis.activos, accent: "var(--wine-700)", ir: "empleados" },
          { label: "Pagado este mes", value: fmtMoney(kpis.pagadoMes), accent: "var(--ok)", ir: "pagos" },
          { label: "Adelantos por descontar", value: fmtMoney(kpis.adelantos), accent: "var(--warn)", ir: "movimientos" },
          { label: "Movimientos pendientes", value: kpis.pendientes, accent: "", ir: "movimientos" },
        ].map(k => (
          <button key={k.label} type="button" className="kpi su-kpi" onClick={() => irA(k.ir)}>
            <div className="kpi-accent" style={k.accent ? { background: k.accent } : {}}></div>
            <div className="kpi-label">{k.label}</div>
            <div className="kpi-value">{datos ? k.value : "—"}</div>
          </button>
        ))}
      </div>

      <div className="tabs su-tabs" role="tablist">
        {TABS.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={"tab" + (tab === t.id ? " active" : "")} onClick={() => irA(t.id)}>
            <Icon name={t.icon} size={13} /> {t.label}
          </button>
        ))}
      </div>

      {!datos ? <div className="card"><div className="card-body flush"><TableSkeleton rows={6} cols={6} /></div></div> : <>
        {tab === "nomina" && <Nomina {...{ empleados, movimientos, pagos, hoy, por, addToast, cargar, setRecibo, irA }} />}
        {tab === "empleados" && <Empleados {...{ empleados, movimientos, pagos, hoy, por, addToast, cargar }} />}
        {tab === "movimientos" && <Movimientos {...{ empleados, movimientos, pagos, hoy, por, addToast, cargar }} />}
        {tab === "pagos" && <Pagos {...{ empleados, pagos, hoy, por, addToast, cargar, setRecibo }} />}
        {tab === "bitacora" && <Bitacora {...{ empleados, addToast }} />}
      </>}

      <ReciboModal pago={recibo} empleados={empleados} onClose={() => setRecibo(null)} />
    </div>
  )
}

// ─────────────────────────── Nómina del periodo ───────────────────────────
function Nomina({ empleados, movimientos, pagos, hoy, por, addToast, cargar, setRecibo, irA }) {
  const [tipo, setTipo] = useState(() => sessionStorage.getItem("elt_sueldos_tipo") || "semanal")
  const elegirTipo = (t) => { setTipo(t); sessionStorage.setItem("elt_sueldos_tipo", t); setRef(hoy) }
  const [ref, setRef] = useState(hoy)
  const periodo = periodoDe(tipo, ref)
  const [pagando, setPagando] = useState(null)

  const cuantosPorTipo = (t) => empleados.filter(e => e.activo && e.periodicidad === t).length
  const filas = useMemo(() => {
    const delPeriodo = (e) => pagos.find(p => p.empleadoId === e.id && p.estado !== "anulado" && p.desde <= periodo.hasta && p.hasta >= periodo.desde)
    return empleados
      .filter(e => e.periodicidad === tipo && (e.activo || delPeriodo(e)))
      .filter(e => !e.fechaIngreso || e.fechaIngreso <= periodo.hasta)
      .map(e => {
        const pago = delPeriodo(e)
        if (pago) return { e, pago, sueldo: pago.sueldo, bonos: pago.bonos, descuentos: pago.descuentos, adelantos: pago.adelantos, total: pago.total }
        const pend = pendientesDe(movimientos, e.id, periodo.hasta)
        const bonos = sumaTipo(pend, "bono"), descuentos = sumaTipo(pend, "descuento"), adelantos = sumaTipo(pend, "adelanto")
        return { e, pago: null, pend, sueldo: e.sueldo, bonos, descuentos, adelantos, total: e.sueldo + bonos - descuentos - adelantos }
      })
  }, [empleados, movimientos, pagos, tipo, periodo.desde, periodo.hasta])
  const porPagar = filas.filter(f => !f.pago).reduce((s, f) => s + f.total, 0)
  const pagado = filas.filter(f => f.pago).reduce((s, f) => s + f.total, 0)
  const actual = periodoDe(tipo, hoy).desde === periodo.desde

  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-bar su-nomina-bar">
          <div className="unidad-seg" role="radiogroup" aria-label="Cada cuándo se paga">
            {PERIODICIDADES.map(p => (
              <button key={p.value} type="button" role="radio" aria-checked={tipo === p.value}
                className={"unidad-op" + (tipo === p.value ? " activa" : "")} onClick={() => elegirTipo(p.value)}>
                {p.label}{cuantosPorTipo(p.value) ? ` · ${cuantosPorTipo(p.value)}` : ""}
              </button>
            ))}
          </div>
          <div className="su-periodo">
            <button className="btn btn-ghost btn-sm" aria-label="Periodo anterior" onClick={() => setRef(masDias(periodo.desde, -1))}><Icon name="chevronLeft" size={14} /></button>
            <span className="su-periodo-txt">{etiquetaPeriodo(periodo)}</span>
            <button className="btn btn-ghost btn-sm" aria-label="Periodo siguiente" onClick={() => setRef(masDias(periodo.hasta, 1))}><Icon name="chevronRight" size={14} /></button>
            {!actual && <button className="btn btn-default btn-sm" onClick={() => setRef(hoy)}>Ir al actual</button>}
          </div>
          <span className="muted su-totales">
            Por pagar <strong>{fmtMoney(porPagar)}</strong> · Pagado <strong>{fmtMoney(pagado)}</strong>
          </span>
        </div>
      </div>
      <div className="card-body flush">
        <table className="table tarjetas-movil">
          <thead><tr>
            <th>Empleado</th><th className="num">Sueldo</th><th className="num">Bonos</th><th className="num">Descuentos</th>
            <th className="num">Adelantos</th><th className="num">A pagar</th><th>Estado</th><th></th>
          </tr></thead>
          <tbody>
            {filas.map(f => (
              <tr key={f.e.id} className={f.pago ? "su-pagado" : ""}>
                <td className="td-titulo" data-label="Empleado">
                  <strong>{f.e.nombre}</strong>
                  <div className="muted su-sub">{[f.e.puesto, nombreSuc(f.e.sucursal)].filter(x => x && x !== "—").join(" · ")}{!f.e.activo ? " · dado de baja" : ""}</div>
                </td>
                <td className="num" data-label="Sueldo">{fmtMoney(f.sueldo)}</td>
                <td className="num su-mas" data-label="Bonos">{f.bonos ? `+${fmtMoney(f.bonos)}` : "—"}</td>
                <td className="num su-menos" data-label="Descuentos">{f.descuentos ? `−${fmtMoney(f.descuentos)}` : "—"}</td>
                <td className="num su-menos" data-label="Adelantos">{f.adelantos ? `−${fmtMoney(f.adelantos)}` : "—"}</td>
                <td className="num td-importe" data-label="A pagar"><strong>{fmtMoney(f.total)}</strong></td>
                <td data-label="Estado">
                  {f.pago
                    ? <span className="badge badge-ok">Pagado · {f.pago.folio}</span>
                    : <span className="badge badge-neutral">Pendiente</span>}
                  {f.pago && <div className="muted su-sub">{fmtFecha(f.pago.fechaPago)} · {f.pago.metodo.toLowerCase()}</div>}
                </td>
                <td className="actions-cell">
                  {f.pago
                    ? <button className="btn btn-default btn-sm" onClick={() => setRecibo(f.pago)}><Icon name="print" size={12} /> Recibo</button>
                    : <button className="btn btn-wine btn-sm" disabled={!f.e.activo} onClick={() => setPagando(f)}><Icon name="money" size={12} /> Pagar</button>}
                </td>
              </tr>
            ))}
            {filas.length === 0 && (
              <tr><td colSpan={8} className="su-vacio">
                {cuantosPorTipo(tipo) === 0
                  ? <>No hay empleados con pago {tipo}. <button className="btn btn-default btn-sm" onClick={() => irA("empleados")}>Dar de alta</button></>
                  : "Nadie con pago en este periodo"}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <PagarModal fila={pagando} periodo={periodo} por={por} addToast={addToast}
        onClose={() => setPagando(null)}
        onPagado={(p) => { setPagando(null); cargar(); setRecibo(p) }} />
    </div>
  )
}

function PagarModal({ fila, periodo, por, addToast, onClose, onPagado }) {
  const [sueldo, setSueldo] = useState("")
  const [metodo, setMetodo] = useState("Efectivo")
  const [incluir, setIncluir] = useState({})
  const [deCaja, setDeCaja] = useState(false)
  const [cajaSuc, setCajaSuc] = useState("centro")
  const [referencia, setReferencia] = useState("")
  const [notas, setNotas] = useState("")
  const [guardando, setGuardando] = useState(false)
  useEffect(() => {
    if (!fila) return
    setSueldo(String(fila.e.sueldo)); setMetodo(fila.e.metodoPago || "Efectivo")
    setIncluir(Object.fromEntries((fila.pend ?? []).map(m => [m.id, true])))
    setDeCaja(false); setCajaSuc(fila.e.sucursal || "centro"); setReferencia(""); setNotas("")
  }, [fila])
  if (!fila) return null
  const movs = (fila.pend ?? []).filter(m => incluir[m.id])
  const base = parseFloat(sueldo) || 0
  const bonos = sumaTipo(movs, "bono"), descuentos = sumaTipo(movs, "descuento"), adelantos = sumaTipo(movs, "adelanto")
  const total = Math.round((base + bonos - descuentos - adelantos) * 100) / 100

  const pagar = async () => {
    if (total < 0) return addToast({ kind: "err", msg: "Lo que se descuenta pasa lo que se paga: deja algún movimiento para el siguiente periodo" })
    setGuardando(true)
    try {
      const r = await postPagoSueldo({
        empleadoId: fila.e.id, desde: periodo.desde, hasta: periodo.hasta, sueldo: base, metodo,
        movimientoIds: movs.map(m => m.id), referencia, notas, por,
        cajaSucursal: metodo === "Efectivo" && deCaja ? cajaSuc : undefined,
      })
      addToast({ kind: "ok", msg: `Pagado ${fmtMoney(total)} a ${fila.e.nombre} · ${r.pago.folio}` })
      onPagado(r.pago)
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setGuardando(false) }
  }

  return (
    <Modal open onClose={onClose} title={`Pagar a ${fila.e.nombre}`}
      footer={<>
        <button className="btn btn-default" onClick={onClose} disabled={guardando}>Cancelar</button>
        <button className="btn btn-wine" onClick={pagar} disabled={guardando || total < 0}>
          <Icon name="check" size={13} /> {guardando ? "Pagando…" : `Pagar ${fmtMoney(total)}`}
        </button>
      </>}>
      <div className="su-pagar">
        <div className="muted su-sub">Periodo {etiquetaPeriodo(periodo)} · pago {fila.e.periodicidad}</div>
        <div className="form-grid cols-2">
          <div className="form-row">
            <label>Sueldo del periodo</label>
            <input type="number" min="0" step="0.01" inputMode="decimal" value={sueldo} onChange={e => setSueldo(e.target.value)} style={{ fontFamily: "var(--font-mono)" }} />
            {base !== fila.e.sueldo && <small className="muted">Su sueldo es {fmtMoney(fila.e.sueldo)}; anota en notas por qué cambia</small>}
          </div>
          <div className="form-row">
            <label>Forma de pago</label>
            <div className="unidad-seg" role="radiogroup" aria-label="Forma de pago">
              {["Efectivo", "Transferencia"].map(m => (
                <button key={m} type="button" role="radio" aria-checked={metodo === m} className={"unidad-op" + (metodo === m ? " activa" : "")} onClick={() => setMetodo(m)}>{m}</button>
              ))}
            </div>
          </div>
        </div>

        {(fila.pend ?? []).length > 0 && (
          <div className="su-movs">
            <div className="su-movs-tit">Bonos, descuentos y adelantos pendientes</div>
            {fila.pend.map(m => (
              <label key={m.id} className="su-mov">
                <input type="checkbox" checked={!!incluir[m.id]} onChange={e => setIncluir(x => ({ ...x, [m.id]: e.target.checked }))} />
                <span className={"badge " + TIPOS[m.tipo].badge}>{TIPOS[m.tipo].label}</span>
                <span className="su-mov-txt">{m.concepto}<small className="muted"> · {fmtFecha(m.fecha)}</small></span>
                <span className={"num " + (m.tipo === "bono" ? "su-mas" : "su-menos")}>{TIPOS[m.tipo].signo}{fmtMoney(m.monto)}</span>
              </label>
            ))}
            <small className="muted">Lo que desmarques se queda pendiente para el siguiente pago.</small>
          </div>
        )}

        <div className="su-desglose">
          <div><span>Sueldo</span><span className="num">{fmtMoney(base)}</span></div>
          {bonos > 0 && <div className="su-mas"><span>Bonos</span><span className="num">+{fmtMoney(bonos)}</span></div>}
          {descuentos > 0 && <div className="su-menos"><span>Descuentos</span><span className="num">−{fmtMoney(descuentos)}</span></div>}
          {adelantos > 0 && <div className="su-menos"><span>Adelantos</span><span className="num">−{fmtMoney(adelantos)}</span></div>}
          <div className="su-desglose-total"><span>Total a pagar</span><span className="num">{fmtMoney(total)}</span></div>
        </div>

        {metodo === "Efectivo" ? (
          <label className="su-caja">
            <input type="checkbox" checked={deCaja} onChange={e => setDeCaja(e.target.checked)} />
            <span>Sale del efectivo de la caja de</span>
            <Select value={cajaSuc} onChange={e => setCajaSuc(e.target.value)} ariaLabel="Caja" disabled={!deCaja}
              options={SUCURSALES.map(s => ({ value: s.id, label: s.short }))} />
            <small className="muted">Queda como gasto de esa caja y el corte lo descuenta.</small>
          </label>
        ) : (
          <div className="form-row">
            <label>Referencia de la transferencia</label>
            <input value={referencia} onChange={e => setReferencia(e.target.value)} placeholder="Número de operación" style={{ fontFamily: "var(--font-mono)" }} />
          </div>
        )}
        <div className="form-row">
          <label>Notas</label>
          <input value={notas} onChange={e => setNotas(e.target.value)} placeholder="Opcional (p. ej. «trabajó 5 de 6 días»)" />
        </div>
      </div>
    </Modal>
  )
}

// ─────────────────────────── Empleados ───────────────────────────
const fichaVacia = () => ({ equipoId: "", nombre: "", puesto: "", sucursal: "centro", periodicidad: "semanal", sueldo: "", metodoPago: "Efectivo", fechaIngreso: "", notas: "" })

function Empleados({ empleados, movimientos, pagos, hoy, por, addToast, cargar }) {
  const [verBajas, setVerBajas] = useState(false)
  const [search, setSearch] = useState("")
  const [editando, setEditando] = useState(null)   // null | "nuevo" | empleado
  const [form, setForm] = useState(fichaVacia)
  const [guardando, setGuardando] = useState(false)
  const [baja, setBaja] = useState(null)
  const [equipo, setEquipo] = useState([])
  useEffect(() => { getEquipo().then(setEquipo).catch(() => {}) }, [])

  const lista = empleados
    .filter(e => verBajas || e.activo)
    .filter(e => coincide(search.trim().toLowerCase(), e.nombre, e.puesto, nombreSuc(e.sucursal)))
  const setF = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
  const abrir = (e) => {
    setEditando(e ?? "nuevo")
    setForm(e ? { equipoId: e.equipoId ? String(e.equipoId) : "", nombre: e.nombre, puesto: e.puesto, sucursal: e.sucursal || "centro",
      periodicidad: e.periodicidad, sueldo: String(e.sueldo), metodoPago: e.metodoPago, fechaIngreso: e.fechaIngreso, notas: e.notas } : fichaVacia())
  }
  // Elegir la cuenta de Equipo llena nombre, puesto y sucursal
  const elegirCuenta = (ev) => {
    const id = ev.target.value
    const u = equipo.find(x => String(x.id) === id)
    setForm(f => ({ ...f, equipoId: id, ...(u ? { nombre: u.nombre || f.nombre, puesto: f.puesto || u.puesto || u.rol || "", sucursal: (u.sucursal || "").toLowerCase().includes("bodega") ? "bodega" : (u.sucursal || "").toLowerCase().includes("repostero") ? "repostero" : f.sucursal } : {}) }))
  }
  const ocupadas = new Set(empleados.filter(e => e.activo && e.equipoId && e !== editando).map(e => e.equipoId))

  const guardar = async () => {
    if (form.nombre.trim().length < 2) return addToast({ kind: "err", msg: "Escribe el nombre" })
    if (!(parseFloat(form.sueldo) >= 0)) return addToast({ kind: "err", msg: "Escribe el sueldo por periodo" })
    setGuardando(true)
    try {
      const datos = { ...form, sueldo: parseFloat(form.sueldo), equipoId: form.equipoId ? Number(form.equipoId) : null, por }
      if (editando === "nuevo") await postEmpleadoSueldo(datos)
      else await patchEmpleadoSueldo(editando.id, datos)
      addToast({ kind: "ok", msg: editando === "nuevo" ? `${form.nombre} dado de alta` : "Ficha actualizada" })
      setEditando(null); cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setGuardando(false) }
  }
  const cambiarActivo = async (e, activo, motivo) => {
    try {
      await patchEmpleadoSueldo(e.id, { activo, motivo, por })
      addToast({ kind: "ok", msg: activo ? `${e.nombre} reactivado` : `${e.nombre} dado de baja` })
      setBaja(null); setEditando(null); cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  const ed = editando && editando !== "nuevo" ? editando : null
  const pendEd = ed ? pendientesDe(movimientos, ed.id) : []
  const pagosEd = ed ? pagos.filter(p => p.empleadoId === ed.id).slice(0, 4) : []

  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-bar">
          <div className="search-input">
            <Icon name="search" size={14} className="icon" />
            <input placeholder="Buscar por nombre, puesto o sucursal…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <label className="su-check"><input type="checkbox" checked={verBajas} onChange={e => setVerBajas(e.target.checked)} /> Ver dados de baja</label>
          <button data-atajo="nuevo" className="btn btn-wine btn-sm" style={{ marginLeft: "auto" }} onClick={() => abrir(null)}>
            <Icon name="plus" size={13} /> Nuevo empleado <kbd className="kbd kbd-atajo">N</kbd>
          </button>
        </div>
      </div>
      <div className="card-body flush">
        <table className="table tarjetas-movil">
          <thead><tr>
            <th>Empleado</th><th>Sucursal</th><th>Cada cuándo</th><th className="num">Sueldo</th><th>Forma de pago</th><th>Ingreso</th><th className="num">Pendiente</th><th></th>
          </tr></thead>
          <tbody>
            {lista.map(e => {
              const pend = pendientesDe(movimientos, e.id)
              const neto = sumaTipo(pend, "bono") - sumaTipo(pend, "descuento") - sumaTipo(pend, "adelanto")
              return (
                <tr key={e.id} onClick={() => abrir(e)} style={{ cursor: "pointer" }} className={e.activo ? "" : "su-baja"}>
                  <td className="td-titulo" data-label="Empleado"><strong>{e.nombre}</strong><div className="muted su-sub">{e.puesto || "—"}{e.equipoId ? " · con cuenta" : ""}</div></td>
                  <td data-label="Sucursal">{nombreSuc(e.sucursal)}</td>
                  <td data-label="Cada cuándo" style={{ textTransform: "capitalize" }}>{e.periodicidad}</td>
                  <td className="num td-importe" data-label="Sueldo"><strong>{fmtMoney(e.sueldo)}</strong></td>
                  <td data-label="Forma de pago">{e.metodoPago}</td>
                  <td className="muted" data-label="Ingreso">{e.fechaIngreso ? fmtFecha(e.fechaIngreso) : "—"}</td>
                  <td className={"num " + (neto > 0 ? "su-mas" : neto < 0 ? "su-menos" : "muted")} data-label="Pendiente">
                    {pend.length ? `${neto >= 0 ? "+" : "−"}${fmtMoney(Math.abs(neto))}` : "—"}
                  </td>
                  <td className="actions-cell">{e.activo ? <span className="badge badge-ok">Activo</span> : <span className="badge badge-neutral">Baja</span>}</td>
                </tr>
              )
            })}
            {lista.length === 0 && <tr><td colSpan={8} className="su-vacio">{empleados.length ? "Nadie con ese filtro" : "Aún no hay fichas de sueldo. Da de alta al primero con «Nuevo empleado»."}</td></tr>}
          </tbody>
        </table>
      </div>

      <Modal open={!!editando} onClose={() => setEditando(null)} title={ed ? `Ficha de ${ed.nombre}` : "Nuevo empleado"}
        footer={<>
          {ed && (ed.activo
            ? <button className="btn btn-default" style={{ marginRight: "auto", color: "var(--err)" }} onClick={() => setBaja(ed)}>Dar de baja</button>
            : <button className="btn btn-default" style={{ marginRight: "auto" }} onClick={() => cambiarActivo(ed, true)}>Reactivar</button>)}
          <button className="btn btn-default" onClick={() => setEditando(null)} disabled={guardando}>Cancelar</button>
          <button className="btn btn-wine" onClick={guardar} disabled={guardando}><Icon name="check" size={13} /> {guardando ? "Guardando…" : "Guardar"}</button>
        </>}>
        <div className="form-grid cols-2">
          <div className="form-row" style={{ gridColumn: "1/-1" }}>
            <label>Cuenta en Equipo</label>
            <Select value={form.equipoId} onChange={elegirCuenta} ariaLabel="Cuenta en Equipo"
              options={[{ value: "", label: "— Sin cuenta (p. ej. repartidor o ayudante) —" },
                ...equipo.filter(u => u.activo && (!ocupadas.has(u.id) || String(u.id) === form.equipoId)).map(u => ({ value: String(u.id), label: u.nombre, hint: u.rol }))]} />
          </div>
          <div className="form-row"><label>Nombre *</label><input value={form.nombre} onChange={setF("nombre")} placeholder="Nombre completo" /></div>
          <div className="form-row"><label>Puesto</label><input value={form.puesto} onChange={setF("puesto")} placeholder="Cajero, repartidor…" /></div>
          <div className="form-row">
            <label>Sucursal</label>
            <Select value={form.sucursal} onChange={setF("sucursal")} ariaLabel="Sucursal" options={SUCURSALES.map(s => ({ value: s.id, label: s.short }))} />
          </div>
          <div className="form-row">
            <label>Cada cuándo se le paga</label>
            <Select value={form.periodicidad} onChange={setF("periodicidad")} ariaLabel="Cada cuándo" options={PERIODICIDADES} />
          </div>
          <div className="form-row">
            <label>Sueldo por periodo *</label>
            <input type="number" min="0" step="0.01" inputMode="decimal" value={form.sueldo} onChange={setF("sueldo")} placeholder="0.00" style={{ fontFamily: "var(--font-mono)" }} />
          </div>
          <div className="form-row">
            <label>Forma de pago</label>
            <Select value={form.metodoPago} onChange={setF("metodoPago")} ariaLabel="Forma de pago" options={[{ value: "Efectivo", label: "Efectivo" }, { value: "Transferencia", label: "Transferencia" }]} />
          </div>
          <div className="form-row"><label>Fecha de ingreso</label><input type="date" value={form.fechaIngreso} max={hoy} onChange={setF("fechaIngreso")} /></div>
          <div className="form-row"><label>Notas</label><input value={form.notas} onChange={setF("notas")} placeholder="Opcional" /></div>
        </div>
        {ed && (
          <div className="su-expediente">
            {!ed.activo && <div className="su-sub" style={{ color: "var(--err)" }}>Baja el {fmtFecha(ed.fechaBaja)}: {ed.motivoBaja}</div>}
            <div className="su-movs-tit">Pendiente para su próximo pago</div>
            {pendEd.length ? pendEd.map(m => (
              <div key={m.id} className="su-exp-fila"><span>{TIPOS[m.tipo].label} · {m.concepto}</span><span className={"num " + (m.tipo === "bono" ? "su-mas" : "su-menos")}>{TIPOS[m.tipo].signo}{fmtMoney(m.monto)}</span></div>
            )) : <div className="muted su-sub">Nada pendiente</div>}
            <div className="su-movs-tit">Últimos pagos</div>
            {pagosEd.length ? pagosEd.map(p => (
              <div key={p.id} className="su-exp-fila"><span>{p.folio} · {etiquetaPeriodo(p)}{p.estado === "anulado" ? " · anulado" : ""}</span><span className="num">{fmtMoney(p.total)}</span></div>
            )) : <div className="muted su-sub">Todavía no se le ha pagado</div>}
          </div>
        )}
      </Modal>

      <MotivoModal open={!!baja} titulo={baja ? `¿Dar de baja a ${baja.nombre}?` : ""}
        texto="La ficha no se borra: queda con su historial y se puede reactivar. Ya no aparece en la nómina."
        boton="Dar de baja" placeholder="Motivo (renuncia, despido, fin de temporada…)"
        onClose={() => setBaja(null)} onConfirm={(m) => cambiarActivo(baja, false, m)} />
    </div>
  )
}

// ─────────────────────────── Bonos, descuentos y adelantos ───────────────────────────
function Movimientos({ empleados, movimientos, pagos, hoy, por, addToast, cargar }) {
  const [estado, setEstado] = useState("pendientes")
  const [empF, setEmpF] = useState("todos")
  const [nuevo, setNuevo] = useState(false)
  const [form, setForm] = useState({ empleadoId: "", tipo: "bono", monto: "", concepto: "", fecha: hoy })
  const [guardando, setGuardando] = useState(false)
  const [anular, setAnular] = useState(null)
  const folioDe = (id) => pagos.find(p => p.id === id)?.folio ?? `#${id}`

  const lista = movimientos.filter(m => {
    if (empF !== "todos" && String(m.empleadoId) !== empF) return false
    if (estado === "pendientes") return !m.anulado && !m.pagoId
    if (estado === "pagados") return !m.anulado && m.pagoId
    if (estado === "anulados") return m.anulado
    return true
  })
  const abrir = () => { setForm({ empleadoId: empF !== "todos" ? empF : "", tipo: "bono", monto: "", concepto: "", fecha: hoy }); setNuevo(true) }
  const guardar = async () => {
    if (!form.empleadoId) return addToast({ kind: "err", msg: "Elige al empleado" })
    if (!(parseFloat(form.monto) > 0)) return addToast({ kind: "err", msg: "Escribe el monto" })
    if (form.concepto.trim().length < 2) return addToast({ kind: "err", msg: "Escribe el concepto" })
    setGuardando(true)
    try {
      await postMovSueldo({ ...form, empleadoId: Number(form.empleadoId), monto: parseFloat(form.monto), por })
      addToast({ kind: "ok", msg: `${TIPOS[form.tipo].label} registrado: entra en su próximo pago` })
      setNuevo(false); cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setGuardando(false) }
  }
  const hacerAnular = async (motivo) => {
    try { await anularMovSueldo(anular.id, { motivo, por }); addToast({ kind: "ok", msg: "Movimiento anulado" }); setAnular(null); cargar() }
    catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-bar">
          <Select value={estado} onChange={e => setEstado(e.target.value)} className="select-filtro" ariaLabel="Estado"
            options={[{ value: "pendientes", label: "Pendientes de pagar" }, { value: "pagados", label: "Ya pagados" }, { value: "anulados", label: "Anulados" }, { value: "todos", label: "Todos" }]} />
          <Select value={empF} onChange={e => setEmpF(e.target.value)} className="select-filtro" ariaLabel="Empleado"
            options={[{ value: "todos", label: "Todos los empleados" }, ...empleados.map(e => ({ value: String(e.id), label: e.nombre }))]} />
          <button data-atajo="nuevo" className="btn btn-wine btn-sm" style={{ marginLeft: "auto" }} onClick={abrir} disabled={!empleados.some(e => e.activo)}>
            <Icon name="plus" size={13} /> Registrar <kbd className="kbd kbd-atajo">N</kbd>
          </button>
        </div>
      </div>
      <div className="card-body flush">
        <table className="table tarjetas-movil">
          <thead><tr><th>Fecha</th><th>Empleado</th><th>Tipo</th><th>Concepto</th><th className="num">Monto</th><th>Estado</th><th>Registró</th><th></th></tr></thead>
          <tbody>
            {lista.map(m => (
              <tr key={m.id} className={m.anulado ? "su-baja" : ""}>
                <td data-label="Fecha" style={{ whiteSpace: "nowrap" }}>{fmtFecha(m.fecha)}</td>
                <td className="td-titulo" data-label="Empleado"><strong>{m.empleado}</strong></td>
                <td data-label="Tipo"><span className={"badge " + TIPOS[m.tipo]?.badge}>{TIPOS[m.tipo]?.label ?? m.tipo}</span></td>
                <td data-label="Concepto">{m.concepto}{m.anulado && <div className="muted su-sub">Anulado por {m.anuladoPor}: {m.motivoAnulado}</div>}</td>
                <td className={"num td-importe " + (m.tipo === "bono" ? "su-mas" : "su-menos")} data-label="Monto"><strong>{TIPOS[m.tipo]?.signo}{fmtMoney(m.monto)}</strong></td>
                <td data-label="Estado">{m.anulado ? <span className="badge badge-neutral">Anulado</span> : m.pagoId ? <span className="badge badge-ok">En {folioDe(m.pagoId)}</span> : <span className="badge badge-warn">Pendiente</span>}</td>
                <td className="muted" data-label="Registró" style={{ fontSize: "var(--fs-xs)" }}>{m.por || "—"}</td>
                <td className="actions-cell">{!m.anulado && !m.pagoId && <button className="btn btn-ghost btn-sm" title="Anular" style={{ color: "var(--err)" }} onClick={() => setAnular(m)}><Icon name="x" size={12} /></button>}</td>
              </tr>
            ))}
            {lista.length === 0 && <tr><td colSpan={8} className="su-vacio">{estado === "pendientes" ? "No hay bonos, descuentos ni adelantos por aplicar" : "Nada con ese filtro"}</td></tr>}
          </tbody>
        </table>
      </div>

      <Modal open={nuevo} onClose={() => setNuevo(false)} title="Registrar bono, descuento o adelanto"
        footer={<>
          <button className="btn btn-default" onClick={() => setNuevo(false)} disabled={guardando}>Cancelar</button>
          <button className="btn btn-wine" onClick={guardar} disabled={guardando}><Icon name="check" size={13} /> {guardando ? "Guardando…" : "Registrar"}</button>
        </>}>
        <div className="form-grid cols-2">
          <div className="form-row" style={{ gridColumn: "1/-1" }}>
            <label>Empleado *</label>
            <Select value={form.empleadoId} onChange={e => setForm(f => ({ ...f, empleadoId: e.target.value }))} placeholder="— ¿A quién? —" ariaLabel="Empleado"
              options={empleados.filter(e => e.activo).map(e => ({ value: String(e.id), label: e.nombre, hint: e.periodicidad }))} />
          </div>
          <div className="form-row" style={{ gridColumn: "1/-1" }}>
            <label>Tipo</label>
            <div className="unidad-seg" role="radiogroup" aria-label="Tipo">
              {Object.entries(TIPOS).map(([k, t]) => (
                <button key={k} type="button" role="radio" aria-checked={form.tipo === k} className={"unidad-op" + (form.tipo === k ? " activa" : "")} onClick={() => setForm(f => ({ ...f, tipo: k }))}>{t.label}</button>
              ))}
            </div>
            <small className="muted">
              {form.tipo === "bono" ? "Se suma en su próximo pago." : form.tipo === "descuento" ? "Se resta en su próximo pago (faltas, faltantes, daños…)." : "Dinero que se le da antes: se le descuenta en su próximo pago."}
            </small>
          </div>
          <div className="form-row"><label>Monto *</label><input type="number" min="0" step="0.01" inputMode="decimal" value={form.monto} onChange={e => setForm(f => ({ ...f, monto: e.target.value }))} placeholder="0.00" style={{ fontFamily: "var(--font-mono)" }} /></div>
          <div className="form-row"><label>Fecha</label><input type="date" value={form.fecha} onChange={e => setForm(f => ({ ...f, fecha: e.target.value }))} /></div>
          <div className="form-row" style={{ gridColumn: "1/-1" }}><label>Concepto *</label><input value={form.concepto} onChange={e => setForm(f => ({ ...f, concepto: e.target.value }))} placeholder={form.tipo === "bono" ? "Bono de puntualidad" : form.tipo === "descuento" ? "Falta del lunes" : "Adelanto para medicina"} /></div>
        </div>
      </Modal>

      <MotivoModal open={!!anular} titulo="¿Anular el movimiento?" boton="Anular"
        texto={anular ? `${TIPOS[anular.tipo]?.label} de ${fmtMoney(anular.monto)} a ${anular.empleado} (${anular.concepto}). Queda en la bitácora.` : ""}
        onClose={() => setAnular(null)} onConfirm={hacerAnular} />
    </div>
  )
}

// ─────────────────────────── Historial de pagos ───────────────────────────
function Pagos({ empleados, pagos, hoy, por, addToast, cargar, setRecibo }) {
  const [periodo, setPeriodo] = useState("mes")
  const [empF, setEmpF] = useState("todos")
  const [anular, setAnular] = useState(null)
  const mes = hoy.slice(0, 7)
  const ant = (() => { const [a, m] = mes.split("-").map(Number); return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}` })()
  const lista = pagos.filter(p => {
    if (empF !== "todos" && String(p.empleadoId) !== empF) return false
    if (periodo === "mes") return p.fechaPago.startsWith(mes)
    if (periodo === "anterior") return p.fechaPago.startsWith(ant)
    if (periodo === "anio") return p.fechaPago.startsWith(hoy.slice(0, 4))
    return true
  })
  const total = lista.filter(p => p.estado !== "anulado").reduce((s, p) => s + p.total, 0)
  const hacerAnular = async (motivo) => {
    try { await anularPagoSueldo(anular.id, { motivo, por }); addToast({ kind: "ok", msg: `${anular.folio} anulado` }); setAnular(null); cargar() }
    catch (err) { addToast({ kind: "err", msg: err.message }) }
  }
  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-bar">
          <Select value={periodo} onChange={e => setPeriodo(e.target.value)} className="select-filtro" ariaLabel="Periodo"
            options={[{ value: "mes", label: "Pagados este mes" }, { value: "anterior", label: "Mes anterior" }, { value: "anio", label: "Este año" }, { value: "todo", label: "Todo" }]} />
          <Select value={empF} onChange={e => setEmpF(e.target.value)} className="select-filtro" ariaLabel="Empleado"
            options={[{ value: "todos", label: "Todos los empleados" }, ...empleados.map(e => ({ value: String(e.id), label: e.nombre }))]} />
          <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>{lista.length} pago{lista.length !== 1 ? "s" : ""} · <strong style={{ color: "var(--text)" }}>{fmtMoney(total)}</strong></span>
          <button className="btn btn-default btn-sm" onClick={() => exportCSV(lista.map(p => ({
            Folio: p.folio, FechaPago: p.fechaPago, Empleado: p.empleado, Desde: p.desde, Hasta: p.hasta, Sueldo: p.sueldo.toFixed(2),
            Bonos: p.bonos.toFixed(2), Descuentos: p.descuentos.toFixed(2), Adelantos: p.adelantos.toFixed(2), Total: p.total.toFixed(2),
            Metodo: p.metodo, Referencia: p.referencia, Pago: p.por, Estado: p.estado, Motivo: p.motivoAnulado,
          })), "pagos-sueldo.csv")}><Icon name="download" size={13} /> CSV</button>
        </div>
      </div>
      <div className="card-body flush">
        <table className="table tarjetas-movil">
          <thead><tr><th>Folio</th><th>Pagado</th><th>Empleado</th><th>Periodo</th><th className="num">Sueldo</th><th className="num">+/−</th><th className="num">Total</th><th>Forma</th><th>Pagó</th><th></th></tr></thead>
          <tbody>
            {lista.map(p => {
              const ajuste = p.bonos - p.descuentos - p.adelantos
              return (
                <tr key={p.id} className={p.estado === "anulado" ? "su-baja" : ""}>
                  <td className="tnum" data-label="Folio"><strong>{p.folio}</strong>{p.estado === "anulado" && <div><span className="badge badge-err">Anulado</span></div>}</td>
                  <td data-label="Pagado" style={{ whiteSpace: "nowrap" }}>{fmtFecha(p.fechaPago)} <span className="muted">{p.hora}</span></td>
                  <td className="td-titulo" data-label="Empleado"><strong>{p.empleado}</strong>{p.estado === "anulado" && <div className="muted su-sub">{p.anuladoPor}: {p.motivoAnulado}</div>}</td>
                  <td data-label="Periodo" style={{ whiteSpace: "nowrap" }}>{etiquetaPeriodo(p)}</td>
                  <td className="num" data-label="Sueldo">{fmtMoney(p.sueldo)}</td>
                  <td className={"num " + (ajuste > 0 ? "su-mas" : ajuste < 0 ? "su-menos" : "muted")} data-label="+/−">{ajuste ? `${ajuste > 0 ? "+" : "−"}${fmtMoney(Math.abs(ajuste))}` : "—"}</td>
                  <td className="num td-importe" data-label="Total"><strong>{fmtMoney(p.total)}</strong></td>
                  <td data-label="Forma">{p.metodo}{p.cajaSucursal ? <div className="muted su-sub">caja {nombreSuc(p.cajaSucursal)}</div> : p.referencia ? <div className="muted su-sub tnum">{p.referencia}</div> : null}</td>
                  <td className="muted" data-label="Pagó" style={{ fontSize: "var(--fs-xs)" }}>{p.por}</td>
                  <td className="actions-cell">
                    <button className="btn btn-ghost btn-sm" title="Recibo" onClick={() => setRecibo(p)}><Icon name="print" size={12} /></button>
                    {p.estado !== "anulado" && <button className="btn btn-ghost btn-sm" title="Anular pago" style={{ color: "var(--err)" }} onClick={() => setAnular(p)}><Icon name="x" size={12} /></button>}
                  </td>
                </tr>
              )
            })}
            {lista.length === 0 && <tr><td colSpan={10} className="su-vacio">No hay pagos en ese periodo</td></tr>}
          </tbody>
        </table>
      </div>
      <MotivoModal open={!!anular} titulo={anular ? `¿Anular el pago ${anular.folio}?` : ""} boton="Anular pago"
        texto={anular ? `${fmtMoney(anular.total)} a ${anular.empleado}. Sus bonos, descuentos y adelantos vuelven a quedar pendientes${anular.cajaSucursal ? " y se anula el gasto en la caja" : ""}. El periodo queda otra vez por pagar.` : ""}
        onClose={() => setAnular(null)} onConfirm={hacerAnular} />
    </div>
  )
}

// ─────────────────────────── Bitácora ───────────────────────────
const CAMPO_BONITO = { nombre: "Nombre", puesto: "Puesto", sucursal: "Sucursal", periodicidad: "Cada cuándo", sueldo: "Sueldo",
  metodoPago: "Forma de pago", fechaIngreso: "Ingreso", notas: "Notas", activo: "Activo", equipoId: "Cuenta en Equipo",
  motivoBaja: "Motivo", tipo: "Tipo", monto: "Monto", concepto: "Concepto", fecha: "Fecha", folio: "Folio", desde: "Desde", hasta: "Hasta",
  bonos: "Bonos", descuentos: "Descuentos", adelantos: "Adelantos", total: "Total", metodo: "Forma de pago", estado: "Estado",
  motivo: "Motivo", movimientos: "Movimientos", cajaSucursal: "Caja", id: "Id", anulado: "Anulado", empleadoId: "Empleado",
  pagoId: "Pago", empleado: "Empleado", por: "Registró", creado: "Creado", anuladoPor: "Anuló", motivoAnulado: "Motivo" }
const valorBonito = (k, v) => {
  if (v === true) return "Sí"
  if (v === false) return "No"
  if (v === null || v === undefined || v === "") return "—"
  if (["sueldo", "monto", "bonos", "descuentos", "adelantos", "total"].includes(k)) return fmtMoney(Number(v))
  if (k === "sucursal" || k === "cajaSucursal") return nombreSuc(v)
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—"
  return String(v)
}

function Bitacora({ empleados, addToast }) {
  const [filas, setFilas] = useState(null)
  const [empF, setEmpF] = useState("todos")
  const [accion, setAccion] = useState("todas")
  const [desde, setDesde] = useState("")
  const [hasta, setHasta] = useState("")
  const [abierta, setAbierta] = useState(null)
  useEffect(() => {
    let vivo = true
    setFilas(null)
    getBitacoraSueldos({ empleadoId: empF !== "todos" ? empF : "", accion: accion !== "todas" ? accion : "", desde, hasta })
      .then(f => { if (vivo) setFilas(f) })
      .catch(err => { if (vivo) { setFilas([]); addToast({ kind: "err", msg: err.message }) } })
    return () => { vivo = false }
  }, [empF, accion, desde, hasta, addToast])

  return (
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-bar">
          <Select value={empF} onChange={e => setEmpF(e.target.value)} className="select-filtro" ariaLabel="Empleado"
            options={[{ value: "todos", label: "Todos los empleados" }, ...empleados.map(e => ({ value: String(e.id), label: e.nombre }))]} />
          <Select value={accion} onChange={e => setAccion(e.target.value)} className="select-filtro" ariaLabel="Acción"
            options={[{ value: "todas", label: "Todas las acciones" }, ...Object.entries(ACCIONES).map(([value, label]) => ({ value, label }))]} />
          <label className="su-fecha">Desde <input type="date" value={desde} onChange={e => setDesde(e.target.value)} /></label>
          <label className="su-fecha">Hasta <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} /></label>
          <button className="btn btn-default btn-sm" style={{ marginLeft: "auto" }} disabled={!filas?.length} onClick={() => exportCSV((filas ?? []).map(b => ({
            Momento: b.momento, Accion: ACCIONES[b.accion] ?? b.accion, Empleado: b.empleado, Resumen: b.resumen, Por: b.por,
            Antes: b.antes ? JSON.stringify(b.antes) : "", Despues: b.despues ? JSON.stringify(b.despues) : "",
          })), "bitacora-sueldos.csv")}><Icon name="download" size={13} /> CSV</button>
        </div>
      </div>
      <div className="card-body flush">
        {filas == null ? <TableSkeleton rows={6} cols={4} /> : (
          <div className="su-bitacora">
            {filas.map(b => {
              const abierto = abierta === b.id
              const claves = [...new Set([...Object.keys(b.antes ?? {}), ...Object.keys(b.despues ?? {})])]
              return (
                <div key={b.id} className={"su-bit" + (abierto ? " abierta" : "")}>
                  <button type="button" className="su-bit-fila" onClick={() => setAbierta(abierto ? null : b.id)} aria-expanded={abierto} disabled={!claves.length}>
                    <span className="su-bit-hora">{momento(b.momento)}</span>
                    <span className={"badge " + (BADGE_ACCION[b.accion] ?? "badge-neutral")}>{ACCIONES[b.accion] ?? b.accion}</span>
                    <span className="su-bit-main"><strong>{b.empleado || "—"}</strong> <span className="muted">· {b.resumen}</span></span>
                    <span className="su-bit-por">{b.por}</span>
                    {claves.length > 0 && <Icon name="chevronDown" size={12} className={"ne-flecha" + (abierto ? " abierta" : "")} />}
                  </button>
                  {abierto && (
                    <table className="su-bit-detalle">
                      <thead><tr><th>Campo</th>{b.antes && <th>Antes</th>}<th>{b.antes ? "Después" : "Valor"}</th></tr></thead>
                      <tbody>
                        {claves.map(k => (
                          <tr key={k}>
                            <td>{CAMPO_BONITO[k] ?? k}</td>
                            {b.antes && <td className="su-antes">{valorBonito(k, b.antes?.[k])}</td>}
                            <td className="su-despues">{valorBonito(k, b.despues?.[k])}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )
            })}
            {filas.length === 0 && <div className="su-vacio">Sin movimientos en la bitácora con ese filtro</div>}
          </div>
        )}
      </div>
    </div>
  )
}

// ─────────────────────────── Piezas compartidas ───────────────────────────
function MotivoModal({ open, titulo, texto, boton, placeholder = "Motivo", onClose, onConfirm }) {
  const [motivo, setMotivo] = useState("")
  const [enviando, setEnviando] = useState(false)
  useEffect(() => { if (open) setMotivo("") }, [open])
  const ok = motivo.trim().length >= 3
  const confirmar = async () => { if (!ok) return; setEnviando(true); try { await onConfirm(motivo.trim()) } finally { setEnviando(false) } }
  return (
    <Modal open={open} onClose={onClose} title={titulo}
      footer={<>
        <button className="btn btn-default" onClick={onClose}>Cancelar</button>
        <button className="btn btn-wine" disabled={!ok || enviando} onClick={confirmar}>{enviando ? "Guardando…" : boton}</button>
      </>}>
      <p style={{ margin: "0 0 10px", fontSize: 13 }}>{texto}</p>
      <div className="form-row">
        <label>Motivo *</label>
        <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder={placeholder}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); confirmar() } }} />
      </div>
    </Modal>
  )
}

function ReciboModal({ pago, empleados, onClose }) {
  if (!pago) return null
  const emp = empleados.find(e => e.id === pago.empleadoId)
  const imprimir = () => {
    document.body.classList.add("print-recibo")
    window.print()
    document.body.classList.remove("print-recibo")
  }
  const recibo = (
    <div className={"recibo-sueldo" + (pago.estado === "anulado" ? " anulado" : "")}>
      <div className="rs-empresa">"EL TIANGUIS"</div>
      <div className="rs-titulo">Recibo de pago de sueldo · {pago.folio}</div>
      {pago.estado === "anulado" && <div className="rs-anulado">ANULADO · {pago.motivoAnulado}</div>}
      <div className="rs-datos">
        <div><span>Empleado</span><strong>{pago.empleado}</strong></div>
        {(pago.puesto || emp?.puesto) && <div><span>Puesto</span><strong>{pago.puesto || emp?.puesto}</strong></div>}
        <div><span>Sucursal</span><strong>{nombreSuc(pago.sucursal)}</strong></div>
        <div><span>Periodo</span><strong>{fmtFecha(pago.desde)} al {fmtFecha(pago.hasta)}</strong></div>
        <div><span>Fecha de pago</span><strong>{fmtFecha(pago.fechaPago)} {pago.hora}</strong></div>
      </div>
      <div className="rs-lineas">
        <div><span>Sueldo del periodo</span><span>{fmtMoney(pago.sueldo)}</span></div>
        {pago.detalle.map(m => (
          <div key={m.id}><span>{TIPOS[m.tipo]?.label}: {m.concepto}</span><span>{TIPOS[m.tipo]?.signo}{fmtMoney(m.monto)}</span></div>
        ))}
        <div className="rs-total"><span>Total pagado</span><span>{fmtMoney(pago.total)}</span></div>
        <div><span>Forma de pago</span><span>{pago.metodo}{pago.referencia ? ` · ${pago.referencia}` : ""}</span></div>
      </div>
      {pago.notas && <div className="rs-notas">{pago.notas}</div>}
      <div className="rs-firma">
        <div className="rs-linea"></div>
        <div>Recibí de conformidad · {pago.empleado}</div>
      </div>
      <div className="rs-pie">Pagó: {pago.por}</div>
    </div>
  )
  return (
    <>
      {createPortal(<div className="print-recibo-only">{recibo}</div>, document.body)}
      <Modal open onClose={onClose} title={`Recibo ${pago.folio}`}
        footer={<>
          <button className="btn btn-default" onClick={onClose}>Cerrar</button>
          <button className="btn btn-wine" onClick={imprimir}><Icon name="print" size={13} /> Imprimir</button>
        </>}>
        <div className="rs-vista">{recibo}</div>
      </Modal>
    </>
  )
}
