import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"
import NotaImpresa from "./NotaImpresa"
import { TableSkeleton } from "./Skeleton"
import CalendarioVentas from "./CalendarioVentas"
import { getHistorialCaja, getReporteDias } from "../api"
import { fmtMoney, fmtFecha, todayISO } from "../utils"
import { SUCURSALES } from "../data"
import { coincide } from "../buscar"
import { puedeVer } from "../../shared/roles"
import { imprimirNota as imprimirNotaRollo } from "../impresion"
import DevolucionModal from "./DevolucionModal"

const EASE_OUT = [0.22, 1, 0.36, 1]
const TZ = "America/Merida"

const ICONO = { Efectivo: "money", Tarjeta: "card", Transferencia: "transfer" }
const iconoDe = (m) => ICONO[m] ?? (String(m).startsWith("Crédito") ? "credit" : "money")
const nombreSuc = (s) => SUCURSALES.find(x => x.id === String(s ?? "").toLowerCase())?.short ?? (s || "—")
const momento = (n) => n.FechaPago || n.UpdatedAt || n.CreatedAt
const horaDe = (iso) => iso ? new Date(iso).toLocaleTimeString("es-MX", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }) : ""
const fechaDe = (iso) => iso ? new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso)) : ""
const jsonDe = (v, d) => { try { return v ? JSON.parse(v) : d } catch { return d } }

const sumarDias = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const PERIODOS = [
  { id: "hoy",   label: "Hoy",     rango: (h) => [h, h] },
  { id: "ayer",  label: "Ayer",    rango: (h) => [sumarDias(h, -1), sumarDias(h, -1)] },
  { id: "7d",    label: "7 días",  rango: (h) => [sumarDias(h, -6), h] },
  { id: "mes",   label: "Este mes", rango: (h) => [h.slice(0, 8) + "01", h] },
  { id: "otro",  label: "Elegir fechas" },
]

// Historial de ventas.
// · Cajero y vendedor: lo cobrado hoy, sin reimprimir.
// · Gerencia (nivel 3) y dirección: cualquier fecha y sucursal, canceladas
//   incluidas, y pueden reimprimir la nota del cliente.
// · Dirección además ve el resumen por día: ventas por forma de pago, gastos
//   y los cortes de caja con lo que se dejó y si sobró o faltó.
export default function HistorialVentas({ user, sucursalActiva, addToast, getItems, getDescuentos, calcTotals }) {
  const gerencia = puedeVer(user, "gerente")
  const direccion = puedeVer(user, "directivo")
  const hoy = todayISO()

  const [modo, setModo] = useState("notas")            // notas | dias
  const [formato, setFormato] = useState("tabla")      // tabla | calendario (gerencia)
  const enCalendario = gerencia && modo === "notas" && formato === "calendario"
  const [periodo, setPeriodo] = useState("hoy")
  const [desde, setDesde] = useState(hoy)
  const [hasta, setHasta] = useState(hoy)
  const [suc, setSuc] = useState(sucursalActiva || "todas")
  const [estado, setEstado] = useState("pagada")
  const [buscar, setBuscar] = useState("")
  const [notas, setNotas] = useState([])
  const [dias, setDias] = useState([])
  const [cargando, setCargando] = useState(false)
  const [sel, setSel] = useState(null)
  const [abierto, setAbierto] = useState(null)         // fila del resumen por día
  const [reimprimir, setReimprimir] = useState(null)
  const [devolver, setDevolver] = useState(false)
  const sucOperar = sucursalActiva && sucursalActiva !== "todas" ? sucursalActiva : null

  const elegirPeriodo = (id) => {
    setPeriodo(id)
    const p = PERIODOS.find(x => x.id === id)
    if (p?.rango) { const [d, h] = p.rango(hoy); setDesde(d); setHasta(h) }
  }

  const cargar = useCallback(async () => {
    setCargando(true); setSel(null)
    try {
      const filtro = { desde, hasta, sucursal: suc === "todas" ? "" : suc }
      if (modo === "dias") setDias((await getReporteDias(filtro)).dias ?? [])
      else setNotas(await getHistorialCaja(gerencia ? { ...filtro, estado } : { desde: hoy }))
    } catch (e) { addToast?.({ kind: "err", msg: e.message }) }
    finally { setCargando(false) }
  }, [modo, desde, hasta, suc, estado, gerencia, hoy, addToast])
  useEffect(() => { if (!enCalendario) cargar() }, [cargar, enCalendario])

  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    return q ? notas.filter(n => coincide(q, n.Folio ?? "", n.Cliente ?? "", n.Vendedor ?? "")) : notas
  }, [notas, buscar])

  const cobradas = visibles.filter(n => n.EstadoNota !== "cancelada")
  const porMetodo = useMemo(() => {
    const m = {}
    for (const n of cobradas) {
      const pagos = jsonDe(n.Pagos_JSON, [])
      const total = Number(n.Total) || 0
      const otros = pagos.filter(p => p.metodo !== "Efectivo").reduce((s, p) => s + (Number(p.monto) || 0), 0)
      for (const p of pagos) {
        const monto = p.metodo === "Efectivo" ? Math.max(0, Math.min(Number(p.monto) || 0, total - otros)) : Number(p.monto) || 0
        if (monto > 0) m[p.metodo] = (m[p.metodo] || 0) + monto
      }
    }
    return m
  }, [cobradas])

  // ── Reimprimir: una sola copia, la del cliente, marcada como reimpresión ──
  const lanzarReimpresion = (n) => {
    const items = getItems(n)
    const t = calcTotals(items, getDescuentos(n))
    const pagos = jsonDe(n.Pagos_JSON, [])
    const total = Number(n.Total) || t.total
    const pagado = pagos.reduce((s, p) => s + (Number(p.monto) || 0), 0)
    setReimprimir({
      folio: n.Folio, fecha: fechaDe(momento(n)) || n.Fecha, hora: horaDe(momento(n)),
      cliente: n.Cliente, vendedor: n.Vendedor, sucursal: n.Sucursal,
      items, pagos, totals: { ...t, total }, cambio: Math.max(0, pagado - total),
      reimpresion: `${fmtFecha(hoy)} ${horaDe(new Date().toISOString())}`,
    })
  }
  useEffect(() => {
    if (!reimprimir) return
    const t = setTimeout(() => {
      imprimirNotaRollo()
      setReimprimir(null)
    }, 80)
    return () => clearTimeout(t)
  }, [reimprimir])

  const sucursales = [{ id: "todas", short: "Todas" }, ...SUCURSALES]
  const detalle = sel && (() => {
    const items = getItems(sel)
    const pagos = jsonDe(sel.Pagos_JSON, [])
    return { items, pagos }
  })()

  return (
    <div className="hv">
      {reimprimir && createPortal(<div className="print-nota-wrapper"><NotaImpresa {...reimprimir} /></div>, document.body)}

      {/* ── Filtros ── */}
      <div className="hv-filtros">
        {direccion && (
          <div className="range-toggle">
            <button className={modo === "notas" ? "active" : ""} onClick={() => setModo("notas")}><Icon name="receipt" size={13} /> Notas</button>
            <button className={modo === "dias" ? "active" : ""} onClick={() => setModo("dias")}><Icon name="calendar" size={13} /> Resumen por día</button>
          </div>
        )}
        {gerencia && modo === "notas" && (
          <div className="range-toggle">
            <button className={formato === "tabla" ? "active" : ""} onClick={() => setFormato("tabla")}><Icon name="menu" size={13} /> Tabla</button>
            <button className={formato === "calendario" ? "active" : ""} onClick={() => { setFormato("calendario"); setSel(null) }}><Icon name="calendar" size={13} /> Calendario</button>
          </div>
        )}
        {gerencia ? (
          <>
            {!enCalendario && <div className="range-toggle">
              {PERIODOS.map(p => <button key={p.id} className={periodo === p.id ? "active" : ""} onClick={() => elegirPeriodo(p.id)}>{p.label}</button>)}
            </div>}
            {periodo === "otro" && !enCalendario && (
              <div className="hv-fechas">
                <input type="date" value={desde} max={hoy} onChange={e => setDesde(e.target.value)} aria-label="Desde" />
                <span className="muted">a</span>
                <input type="date" value={hasta} max={hoy} onChange={e => setHasta(e.target.value)} aria-label="Hasta" />
              </div>
            )}
            <div className="range-toggle">
              {sucursales.map(s => <button key={s.id} className={suc === s.id ? "active" : ""} onClick={() => setSuc(s.id)}>{s.short}</button>)}
            </div>
            {modo === "notas" && (
              <div className="range-toggle">
                {[["pagada", "Cobradas"], ["cancelada", "Canceladas"], ["todas", "Todas"]].map(([id, l]) =>
                  <button key={id} className={estado === id ? "active" : ""} onClick={() => setEstado(id)}>{l}</button>)}
              </div>
            )}
          </>
        ) : (
          <span className="hv-solo-hoy"><Icon name="calendar" size={13} /> Cobrado hoy</span>
        )}
        {modo === "notas" && !enCalendario && (
          <div className="search-input hv-buscar">
            <Icon name="search" size={14} className="icon" />
            <input placeholder="Folio, cliente o vendedor…" value={buscar} onChange={e => setBuscar(e.target.value)} />
          </div>
        )}
        {!enCalendario && <button className="btn btn-default btn-sm" onClick={cargar}><Icon name="refresh" size={13} /> Actualizar</button>}
        <button className="btn btn-wine btn-sm" disabled={!sucOperar}
          title={sucOperar ? "Devolver o cambiar productos de un ticket (hasta 15 días)" : "Elige una sucursal para recibir la devolución"}
          onClick={() => setDevolver(true)}>
          <Icon name="refresh" size={13} /> Devolución o cambio
        </button>
      </div>
      {devolver && <DevolucionModal sucursal={sucOperar} user={user} addToast={addToast}
        onClose={() => { setDevolver(false); cargar() }} />}

      {/* ── Resumen por día (dirección) ── */}
      {modo === "dias" ? (
        <ResumenDias dias={dias} cargando={cargando} abierto={abierto} setAbierto={setAbierto} />
      ) : (
        <>
          {/* Totales del periodo */}
          {!enCalendario && !cargando && cobradas.length > 0 && (
            <motion.div className="hv-totales" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE_OUT }}>
              <div className="hv-total-grande">
                <span>{cobradas.length} nota{cobradas.length !== 1 ? "s" : ""} cobrada{cobradas.length !== 1 ? "s" : ""}</span>
                <strong>{fmtMoney(cobradas.reduce((s, n) => s + (Number(n.Total) || 0), 0))}</strong>
              </div>
              {Object.entries(porMetodo).sort((a, b) => b[1] - a[1]).map(([m, v]) => (
                <div key={m} className="hv-metodo"><Icon name={iconoDe(m)} size={16} /><span>{m}</span><strong>{fmtMoney(v)}</strong></div>
              ))}
            </motion.div>
          )}

          <div className="hv-cuerpo" style={{ gridTemplateColumns: sel ? "1fr 380px" : "1fr" }}>
            {enCalendario ? <CalendarioVentas sucursal={suc} estado={estado} sel={sel} onSel={setSel} addToast={addToast} /> :
            <div className="card">
              <div className="card-body flush">
                {cargando ? <TableSkeleton rows={6} cols={6} />
                  : visibles.length === 0
                    ? <div className="hv-vacio"><Icon name="receipt" size={28} /><span>Sin notas en este periodo</span></div>
                    : <table className="table">
                        <thead>
                          <tr><th>Folio</th><th>Fecha</th><th>Cliente</th><th>Sucursal</th><th>Vendedor</th><th>Pago</th><th className="num">Total</th>{gerencia && <th></th>}</tr>
                        </thead>
                        <tbody>
                          {visibles.map(n => {
                            const pagos = jsonDe(n.Pagos_JSON, [])
                            const cancelada = n.EstadoNota === "cancelada"
                            return (
                              <tr key={n.Id} className={(sel?.Id === n.Id ? "selected " : "") + (cancelada ? "hv-cancelada" : "")} style={{ cursor: "pointer" }}
                                onClick={() => setSel(sel?.Id === n.Id ? null : n)}>
                                <td className="tnum" data-label="Folio" style={{ fontWeight: 700 }}>{n.Folio}</td>
                                <td className="muted" data-label="Fecha" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{fmtFecha(fechaDe(momento(n)))} · {horaDe(momento(n))}</td>
                                <td className="td-titulo" data-label="Cliente">{n.Cliente}</td>
                                <td data-label="Sucursal"><span className="badge badge-neutral">{nombreSuc(n.Sucursal)}</span></td>
                                <td data-label="Vendedor">{n.Vendedor || "—"}</td>
                                <td data-label="Pago">
                                  {cancelada ? <span className="badge badge-err">Cancelada</span>
                                    : <span className="hv-pagos">{[...new Set(pagos.map(p => p.metodo))].map(m => <span key={m} title={m}><Icon name={iconoDe(m)} size={15} /></span>)}</span>}
                                </td>
                                <td className="num td-importe" data-label="Total"><strong>{fmtMoney(n.Total ?? 0)}</strong></td>
                                {gerencia && (
                                  <td className="actions-cell">
                                    {!cancelada && (
                                      <button className="btn btn-default btn-sm" title="Reimprimir la nota del cliente" onClick={e => { e.stopPropagation(); lanzarReimpresion(n) }}>
                                        <Icon name="print" size={13} />
                                      </button>
                                    )}
                                  </td>
                                )}
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>}
              </div>
            </div>}

            <AnimatePresence>
              {sel && detalle && (
                <motion.div key={sel.Id} className="card hv-detalle" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.25, ease: EASE_OUT }}>
                  <div className="card-header">
                    <div>
                      <div style={{ fontWeight: 700 }}>{sel.Folio}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{sel.Cliente} · {sel.Vendedor} · {nombreSuc(sel.Sucursal)}</div>
                    </div>
                    <button className="btn btn-ghost btn-sm" onClick={() => setSel(null)} aria-label="Cerrar"><Icon name="x" size={13} /></button>
                  </div>
                  <div className="card-body">
                    {detalle.items.map((it, i) => (
                      <div key={i} className="hv-linea">
                        <div><div>{it.nombre ?? it.name}</div>{it.presLabel && <div className="muted" style={{ fontSize: 11 }}>{it.presLabel}</div>}</div>
                        <span className="muted">{it.qty}×</span>
                        <strong>{fmtMoney((it.precio ?? 0) * (it.qty ?? 1))}</strong>
                      </div>
                    ))}
                    <div className="hv-linea hv-linea-total"><span>Total</span><span /><strong>{fmtMoney(sel.Total ?? 0)}</strong></div>
                    {detalle.pagos.map((p, i) => (
                      <div key={i} className="hv-linea muted"><span><Icon name={iconoDe(p.metodo)} size={13} /> {p.metodo}</span><span /><span>{fmtMoney(p.monto)}</span></div>
                    ))}
                    {sel.FolioTerminal && <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>Folio terminal: {sel.FolioTerminal}</div>}
                    {gerencia && sel.EstadoNota !== "cancelada" && (
                      <button className="btn btn-wine" style={{ width: "100%", marginTop: 14, justifyContent: "center" }} onClick={() => lanzarReimpresion(sel)}>
                        <Icon name="print" size={14} /> Reimprimir nota del cliente
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </>
      )}
    </div>
  )
}

const TIPO = { corte: "Corte", cierre: "Cierre del día", sin_cierre: "Quedó sin cerrar" }

function ResumenDias({ dias, cargando, abierto, setAbierto }) {
  if (cargando) return <div className="card"><div className="card-body flush"><TableSkeleton rows={6} cols={8} /></div></div>
  if (!dias.length) return <div className="card"><div className="hv-vacio"><Icon name="calendar" size={28} /><span>Sin movimientos en estas fechas</span></div></div>

  const suma = (k) => dias.reduce((s, d) => s + (Number(d[k]) || 0), 0)
  const sumaMetodo = (m) => dias.reduce((s, d) => s + (Number(d.metodos?.[m]) || 0), 0)
  const credito = (d) => Object.entries(d.metodos ?? {}).filter(([k]) => k.startsWith("Crédito")).reduce((s, [, v]) => s + v, 0)
  const difDia = (d) => d.turnos.filter(t => t.estado === "cerrado").reduce((s, t) => s + (Number(t.diferencia) || 0), 0)

  return (
    <>
      <div className="hv-totales">
        <div className="hv-total-grande"><span>{suma("notas")} notas en {new Set(dias.map(d => d.fecha)).size} días</span><strong>{fmtMoney(suma("total"))}</strong></div>
        {["Efectivo", "Tarjeta", "Transferencia"].map(m => (
          <div key={m} className="hv-metodo"><Icon name={iconoDe(m)} size={16} /><span>{m}</span><strong>{fmtMoney(sumaMetodo(m))}</strong></div>
        ))}
        <div className="hv-metodo"><Icon name="alert" size={16} /><span>Gastos</span><strong>{fmtMoney(suma("gastos"))}</strong></div>
      </div>
      <div className="card">
        <div className="card-body flush">
          <table className="table hv-dias">
            <thead>
              <tr><th>Día</th><th>Sucursal</th><th className="num">Notas</th><th className="num">Efectivo</th><th className="num">Tarjeta</th><th className="num">Transf.</th><th className="num">Crédito</th><th className="num">Gastos</th><th className="num">Total</th><th>Cortes</th><th></th></tr>
            </thead>
            <tbody>
              {dias.map(d => {
                const k = d.fecha + d.sucursal
                const dif = difDia(d)
                const cerrados = d.turnos.filter(t => t.estado === "cerrado").length
                return (
                  <Fragment key={k}>
                    <tr style={{ cursor: "pointer" }} onClick={() => setAbierto(abierto === k ? null : k)} className={abierto === k ? "selected" : ""}>
                      <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>{fmtFecha(d.fecha)}</td>
                      <td><span className="badge badge-neutral">{nombreSuc(d.sucursal)}</span></td>
                      <td className="num">{d.notas}{d.canceladas > 0 && <span className="muted" title="Canceladas"> · {d.canceladas}✕</span>}</td>
                      <td className="num">{fmtMoney(d.metodos?.Efectivo ?? 0)}</td>
                      <td className="num">{fmtMoney(d.metodos?.Tarjeta ?? 0)}</td>
                      <td className="num">{fmtMoney(d.metodos?.Transferencia ?? 0)}</td>
                      <td className="num">{fmtMoney(credito(d))}</td>
                      <td className="num">{d.gastos > 0 ? `−${fmtMoney(d.gastos)}` : "—"}</td>
                      <td className="num"><strong>{fmtMoney(d.total)}</strong></td>
                      <td>
                        {d.turnos.length === 0 ? <span className="muted">—</span> : (
                          <span className="hv-cortes">
                            {cerrados}/{d.turnos.length}
                            {cerrados > 0 && Math.abs(dif) >= 0.5 && <span className={"hv-chip " + (dif > 0 ? "sobra" : "falta")}>{dif > 0 ? "Sobró" : "Faltó"} {fmtMoney(Math.abs(dif))}</span>}
                          </span>
                        )}
                      </td>
                      <td><Icon name={abierto === k ? "chevronDown" : "chevronRight"} size={13} /></td>
                    </tr>
                    {abierto === k && (
                      <tr className="hv-turnos-fila">
                        <td colSpan={11}>
                          {d.turnos.length === 0 ? <div className="muted">No se abrió caja este día.</div> : (
                            <div className="hv-turnos">
                              {d.turnos.map(t => (
                                <div key={t.id} className="hv-turno">
                                  <div className="hv-turno-cab">
                                    <strong>{horaDe(t.abrioHora)}–{t.cerroHora ? horaDe(t.cerroHora) : "abierta"}</strong>
                                    <span className="badge badge-neutral">{t.estado === "cerrado" ? TIPO[t.tipo] ?? "Cerrado" : t.estado === "en_corte" ? "Contando" : "Abierta"}</span>
                                  </div>
                                  <div className="hv-turno-datos">
                                    <span>Abrió <strong>{t.abrioPor || "—"}</strong> con {fmtMoney(t.fondoInicial)}</span>
                                    {t.cerroPor && <span>Cerró <strong>{t.cerroPor}</strong>{t.recibioPor ? <> · recibió <strong>{t.recibioPor}</strong></> : null}</span>}
                                    {t.estado === "cerrado" && <>
                                      <span>Gastos {fmtMoney(t.totalGastos)} · Retiró {fmtMoney(t.retirado)} · Dejó {fmtMoney(t.totalDejado)}</span>
                                      <span>Esperado {fmtMoney(t.efectivoEsperado)} · {Math.abs(t.diferencia) < 0.5 ? "Cuadró" : (t.diferencia > 0 ? "Sobró " : "Faltó ") + fmtMoney(Math.abs(t.diferencia))}</span>
                                    </>}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
