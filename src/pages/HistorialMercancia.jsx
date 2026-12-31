import { useEffect, useMemo, useState } from "react"
import Icon from "../components/Icon"
import BuscarProducto from "../components/BuscarProducto"
import { getHistorialMercancia, getCatalogo } from "../api"
import { SUCURSALES, TIPOS_CONFIG } from "../data"
import { exportCSV, todayISO } from "../utils"

// Qué fue cada movimiento. "tono" pinta el ícono y los puntos del calendario.
const CLASES = {
  compra:     { label: "Compra a proveedor", icon: "truck",    tono: "ok" },
  entrada:    { label: "Entrada",            icon: "download", tono: "ok" },
  devolucion: { label: "Devolución",         icon: "refresh",  tono: "ok" },
  envio:      { label: "Envío",              icon: "transfer", tono: "info" },
  venta:      { label: "Ventas",             icon: "cart",     tono: "wine" },
  salida:     { label: "Salida",             icon: "upload",   tono: "wine" },
  merma:      { label: "Merma",              icon: "alert",    tono: "err" },
  ajuste:     { label: "Ajuste",             icon: "edit",     tono: "muted" },
  apertura:   { label: "Apertura de caja",   icon: "box",      tono: "muted" },
}
const FILTROS = [
  ["todo", "Todo"],
  ["compra", "Compras"],
  ["envio", "Envíos"],
  ["venta", "Ventas"],
  ["otros", "Mermas y ajustes"],
  ["devolucion", "Devoluciones"],
]
const pasaFiltro = (clase, f) => f === "todo" ? true
  : f === "otros" ? ["merma", "ajuste", "salida", "entrada", "apertura"].includes(clase)
  : clase === f

const DIAS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
const DIAS_LARGO = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"]

const fmtN = (n) => Number(n).toLocaleString("es-MX", { maximumFractionDigits: 2 })
const ultimoDia = (mes) => { const [a, m] = mes.split("-").map(Number); return new Date(a, m, 0).getDate() }
const moverMes = (mes, d) => { const [a, m] = mes.split("-").map(Number); const x = new Date(a, m - 1 + d, 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}` }
const fechaLarga = (iso) => { const [a, m, d] = iso.split("-").map(Number); const x = new Date(a, m - 1, d); return `${DIAS_LARGO[x.getDay()]} ${d} de ${MESES[m - 1]}` }
const sucCorta = (id) => SUCURSALES.find(s => s.id === id)?.short ?? ""

export default function HistorialMercanciaPage({ addToast = () => {}, sucursalActiva }) {
  const hoy = todayISO()
  const [mes, setMes] = useState(hoy.slice(0, 7))
  const [suc, setSuc] = useState("")
  const [prod, setProd] = useState(null)
  const [buscandoProd, setBuscandoProd] = useState(false)
  const [filtro, setFiltro] = useState("todo")
  const [dia, setDia] = useState(null)
  const [eventos, setEventos] = useState([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState("")
  const [catalogo, setCatalogo] = useState([])
  const [abiertos, setAbiertos] = useState(() => new Set())

  useEffect(() => { getCatalogo().then(setCatalogo).catch(() => {}) }, [])
  useEffect(() => {
    let vivo = true
    setCargando(true); setError("")
    getHistorialMercancia({ desde: `${mes}-01`, hasta: `${mes}-${String(ultimoDia(mes)).padStart(2, "0")}`, sucursal: suc, sku: prod?.sku ?? "" })
      .then(r => { if (vivo) { setEventos(r.eventos ?? []); setAbiertos(new Set()) } })
      .catch(err => { if (vivo) { setError(err.message); setEventos([]) } })
      .finally(() => { if (vivo) setCargando(false) })
    return () => { vivo = false }
  }, [mes, suc, prod])

  const porSku = useMemo(() => Object.fromEntries(catalogo.map(p => [p.sku, p])), [catalogo])
  const esGramo = (sku) => { const p = porSku[sku]; return (p?.unidadBase || TIPOS_CONFIG[p?.tipo]?.unidadBase || "pieza") === "gramo" }
  const cant = (sku, base) => esGramo(sku) ? `${fmtN(base / 1000)} kg` : `${fmtN(base)} pzs`

  const visibles = useMemo(() => eventos.filter(e => pasaFiltro(e.clase, filtro)), [eventos, filtro])

  // Lo que pinta cada día del calendario
  const porDia = useMemo(() => {
    const m = {}
    for (const e of visibles) {
      const d = m[e.fecha] ??= { entra: new Set(), sale: new Set(), clases: new Set(), notas: new Set(), base: 0, n: 0 }
      const g = e.clase + "|" + e.grupo
      if (e.signo > 0) d.entra.add(g); else if (e.signo < 0) d.sale.add(g)
      if (e.clase === "venta" && e.folio) d.notas.add(e.folio)
      d.clases.add(e.clase); d.base += e.signo * e.cantidad; d.n++
    }
    return m
  }, [visibles])
  const maxN = Math.max(1, ...Object.values(porDia).map(d => d.n))

  // Línea de tiempo: un renglón por recepción, envío o ventas del día, con sus productos
  const dias = useMemo(() => {
    const grupos = new Map()
    for (const e of visibles) {
      if (dia && e.fecha !== dia) continue
      const k = `${e.fecha}|${e.clase}|${e.grupo}`
      let g = grupos.get(k)
      if (!g) {
        g = { key: k, fecha: e.fecha, hora: e.hora, clase: e.clase, signo: e.signo, sucursal: e.sucursal, proveedor: e.proveedor, grupo: e.grupo, detalle: e.detalle, items: new Map(), notas: new Set(), n: 0 }
        grupos.set(k, g)
      }
      if (e.hora && (!g.hora || e.hora > g.hora)) g.hora = e.hora
      if (e.folio) g.notas.add(e.folio)
      const ik = e.sku || e.nombre
      const it = g.items.get(ik) ?? { sku: e.sku, nombre: e.nombre, cantidad: 0, veces: 0 }
      it.cantidad += e.cantidad; it.veces++
      g.items.set(ik, it); g.n++
    }
    const porFecha = new Map()
    for (const g of grupos.values()) {
      g.items = [...g.items.values()].sort((a, b) => b.cantidad - a.cantidad)
      if (!porFecha.has(g.fecha)) porFecha.set(g.fecha, [])
      porFecha.get(g.fecha).push(g)
    }
    return [...porFecha.entries()].sort((a, b) => b[0].localeCompare(a[0]))
      .map(([fecha, gs]) => ({ fecha, grupos: gs.sort((a, b) => (b.hora || "").localeCompare(a.hora || "")) }))
  }, [visibles, dia])

  const resumen = useMemo(() => {
    const base = dia ? visibles.filter(e => e.fecha === dia) : visibles
    const grupos = (c) => new Set(base.filter(e => e.clase === c).map(e => e.fecha + e.grupo)).size
    const r = {
      compras: grupos("compra"), envios: grupos("envio"), devoluciones: grupos("devolucion"),
      notas: new Set(base.filter(e => e.clase === "venta").map(e => e.folio)).size,
      mermas: base.filter(e => e.clase === "merma").length,
      // Registros sueltos (los importados no dicen si fue compra o envío)
      entradas: new Set(base.filter(e => e.clase === "entrada").map(e => e.fecha + e.grupo)).size,
      salidas: new Set(base.filter(e => e.clase === "salida").map(e => e.fecha + e.grupo)).size,
    }
    if (prod) {
      r.entro = base.filter(e => e.signo > 0).reduce((t, e) => t + e.cantidad, 0)
      r.salio = base.filter(e => e.signo < 0 && e.clase !== "venta").reduce((t, e) => t + e.cantidad, 0)
      r.vendido = base.filter(e => e.clase === "venta").reduce((t, e) => t + e.cantidad, 0)
    }
    return r
  }, [visibles, dia, prod])

  const [anio, mesN] = mes.split("-").map(Number)
  const primero = (new Date(anio, mesN - 1, 1).getDay() + 6) % 7   // lunes = 0
  const celdas = [...Array(primero).fill(null), ...Array.from({ length: ultimoDia(mes) }, (_, i) => `${mes}-${String(i + 1).padStart(2, "0")}`)]

  const alternar = (k) => setAbiertos(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })
  const titulo = (g) => {
    if (g.clase === "venta") return `Ventas${g.sucursal ? ` · ${sucCorta(g.sucursal)}` : ""}`
    if (g.clase === "compra") return g.grupo
    if (g.clase === "envio" || g.clase === "devolucion") return g.grupo || CLASES[g.clase].label
    return `${CLASES[g.clase]?.label ?? g.clase}${g.sucursal ? ` · ${sucCorta(g.sucursal)}` : ""}`
  }
  const subtitulo = (g) => {
    const partes = []
    if (g.clase === "compra") { const p = g.detalle.split(" · ").find(x => !/^(recepción|nota|costo)/i.test(x)); if (p) partes.push(p) }
    if (g.proveedor) partes.push(g.proveedor)
    if (g.clase === "venta") partes.push(`${g.notas.size} nota${g.notas.size === 1 ? "" : "s"}`)
    if (g.items.length > 1) partes.push(`${g.items.length} productos`)
    if (g.clase !== "venta" && g.clase !== "compra" && g.sucursal && !titulo(g).includes(sucCorta(g.sucursal))) partes.push(sucCorta(g.sucursal))
    return partes.join(" · ")
  }

  const descargar = () => exportCSV(visibles.filter(e => !dia || e.fecha === dia).map(e => ({
    Fecha: e.fecha, Hora: e.hora, Tipo: CLASES[e.clase]?.label ?? e.clase, Sucursal: sucCorta(e.sucursal) || e.proveedor,
    Codigo: e.sku, Producto: e.nombre, Cantidad: e.signo * (esGramo(e.sku) ? e.cantidad / 1000 : e.cantidad),
    Unidad: esGramo(e.sku) ? "kg" : "pzs", Detalle: e.detalle,
  })), `historial-mercancia-${dia ?? mes}.csv`)

  return (
    <div className="page hm">
      <div className="page-header">
        <div>
          <h1 className="page-title">Historial de mercancía</h1>
          <p className="page-subtitle">Lo que entró y salió: compras, envíos entre sucursales, ventas, mermas y devoluciones</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={descargar} disabled={!visibles.length}><Icon name="download" size={13} /> CSV</button>
        </div>
      </div>

      <div className="card hm-filtros">
        <div className="unidad-seg" role="radiogroup" aria-label="Sucursal">
          {[["", "Todas"], ...SUCURSALES.map(s => [s.id, s.short])].map(([v, l]) => (
            <button key={v || "todas"} type="button" role="radio" aria-checked={suc === v} className={"unidad-op" + (suc === v ? " activa" : "")} onClick={() => setSuc(v)}>{l}</button>
          ))}
        </div>
        <div className="hm-prod">
          {prod ? (
            <span className="hm-prod-chip">
              <Icon name="box" size={13} /> <strong>{prod.sku}</strong> {prod.name}
              <button type="button" onClick={() => setProd(null)} aria-label="Quitar filtro de producto"><Icon name="x" size={12} /></button>
            </span>
          ) : buscandoProd ? (
            <div className="hm-prod-buscar">
              <BuscarProducto productos={catalogo} autoFocus placeholder="Un producto: nombre o código…" onElegir={(p) => { setProd(p); setBuscandoProd(false) }} />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setBuscandoProd(false)}>Cancelar</button>
            </div>
          ) : (
            <button type="button" className="btn btn-default btn-sm" onClick={() => setBuscandoProd(true)}><Icon name="search" size={13} /> Ver un producto</button>
          )}
        </div>
        <div className="hm-chips" role="radiogroup" aria-label="Tipo de movimiento">
          {FILTROS.map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={filtro === v} className={"hm-chip" + (filtro === v ? " activa" : "")} onClick={() => setFiltro(v)}>{l}</button>
          ))}
        </div>
      </div>

      <div className="hm-cuerpo">
        <aside className="card hm-cal">
          <header className="hm-cal-cab">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setMes(moverMes(mes, -1)); setDia(null) }} aria-label="Mes anterior"><Icon name="chevronLeft" size={15} /></button>
            <div className="hm-cal-mes">{MESES[mesN - 1]} {anio}</div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setMes(moverMes(mes, 1)); setDia(null) }} aria-label="Mes siguiente" disabled={mes >= hoy.slice(0, 7)}><Icon name="chevronRight" size={15} /></button>
          </header>
          <div className="hm-cal-grid">
            {DIAS.map(d => <div key={d} className="hm-cal-dow">{d}</div>)}
            {celdas.map((f, i) => {
              if (!f) return <div key={"v" + i} />
              const d = porDia[f]
              const futuro = f > hoy
              return (
                <button key={f} type="button" disabled={futuro}
                  className={"hm-dia" + (d ? " con" : "") + (dia === f ? " sel" : "") + (f === hoy ? " hoy" : "")}
                  style={d ? { "--hm-int": (0.12 + 0.5 * d.n / maxN).toFixed(2) } : undefined}
                  onClick={() => setDia(dia === f ? null : f)}
                  aria-pressed={dia === f}
                  aria-label={`${fechaLarga(f)}${d ? `: ${d.entra.size} entradas, ${d.sale.size} salidas` : ": sin movimientos"}`}>
                  <span className="hm-dia-n">{Number(f.slice(8))}</span>
                  {d && (prod
                    ? <span className={"hm-dia-cant" + (d.base < 0 ? " sale" : "")}>{d.base > 0 ? "+" : d.base < 0 ? "−" : ""}{esGramo(prod.sku) ? fmtN(Math.abs(d.base) / 1000) : fmtN(Math.abs(d.base))}</span>
                    : <span className="hm-dia-marcas">
                        {d.entra.size > 0 && <span className="hm-m entra">↓{d.entra.size}</span>}
                        {d.sale.size > 0 && <span className="hm-m sale">↑{d.sale.size}</span>}
                      </span>)}
                </button>
              )
            })}
          </div>
          <div className="hm-cal-ley">
            <span><span className="hm-m entra">↓</span> entradas</span>
            <span><span className="hm-m sale">↑</span> salidas</span>
            {dia && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDia(null)}>Ver todo el mes</button>}
          </div>
        </aside>

        <section className="hm-linea">
          <div className="hm-resumen">
            <div className="hm-res-tit">{dia ? fechaLarga(dia) : `Todo ${MESES[mesN - 1]}`}{suc ? ` · ${sucCorta(suc)}` : ""}</div>
            <div className="hm-res-datos">
              {prod ? <>
                <span><strong className={resumen.entro ? "ok" : ""}>{resumen.entro ? "+" : ""}{cant(prod.sku, resumen.entro)}</strong> entró</span>
                <span><strong className={resumen.vendido ? "wine" : ""}>{resumen.vendido ? "−" : ""}{cant(prod.sku, resumen.vendido)}</strong> vendido</span>
                {resumen.salio > 0 && <span><strong className="wine">−{cant(prod.sku, resumen.salio)}</strong> otras salidas</span>}
              </> : <>
                <span><strong>{resumen.compras}</strong> compra{resumen.compras === 1 ? "" : "s"}</span>
                <span><strong>{resumen.envios}</strong> envío{resumen.envios === 1 ? "" : "s"}</span>
                <span><strong>{resumen.notas}</strong> nota{resumen.notas === 1 ? "" : "s"} vendida{resumen.notas === 1 ? "" : "s"}</span>
                {resumen.entradas > 0 && <span><strong>{resumen.entradas}</strong> otra{resumen.entradas === 1 ? "" : "s"} entrada{resumen.entradas === 1 ? "" : "s"}</span>}
                {resumen.salidas > 0 && <span><strong>{resumen.salidas}</strong> salida{resumen.salidas === 1 ? "" : "s"}</span>}
                {resumen.devoluciones > 0 && <span><strong>{resumen.devoluciones}</strong> devoluci{resumen.devoluciones === 1 ? "ón" : "ones"}</span>}
                {resumen.mermas > 0 && <span><strong>{resumen.mermas}</strong> merma{resumen.mermas === 1 ? "" : "s"}</span>}
              </>}
            </div>
          </div>

          {cargando ? <div className="hm-vacio"><span className="rc-spin" /> Cargando…</div>
            : error ? <div className="hm-vacio err"><Icon name="alert" size={15} /> {error}</div>
            : !dias.length ? <div className="hm-vacio">Sin movimientos {dia ? "este día" : "este mes"}{prod ? " para este producto" : ""}.</div>
            : dias.map(({ fecha, grupos }) => (
              <div key={fecha} className="hm-fecha">
                <div className="hm-fecha-tit">{fechaLarga(fecha)}{fecha === hoy ? " · hoy" : ""}</div>
                <ol className="hm-eventos">
                  {grupos.map(g => {
                    const c = CLASES[g.clase] ?? CLASES.entrada
                    const abierto = abiertos.has(g.key)
                    const uno = g.items.length === 1 ? g.items[0] : null
                    return (
                      <li key={g.key} className={"hm-ev t-" + c.tono}>
                        <span className="hm-ev-ico"><Icon name={c.icon} size={15} /></span>
                        <div className="hm-ev-cuerpo">
                          <button type="button" className="hm-ev-cab" onClick={() => alternar(g.key)} aria-expanded={abierto}>
                            <span className="hm-ev-txt">
                              <span className="hm-ev-tit">{titulo(g)}</span>
                              <span className="hm-ev-sub">{uno && g.items.length === 1 && !prod ? `${uno.sku} ${uno.nombre}` : subtitulo(g)}</span>
                            </span>
                            <span className="hm-ev-der">
                              {uno
                                ? <span className={"hm-ev-cant" + (g.signo < 0 ? " sale" : g.signo > 0 ? " entra" : "")}>{g.signo > 0 ? "+" : g.signo < 0 ? "−" : ""}{cant(uno.sku, uno.cantidad)}</span>
                                : <span className="hm-ev-cant muted">{g.items.length} prod.</span>}
                              {g.hora && <span className="hm-ev-hora">{g.hora}</span>}
                              <Icon name={abierto ? "chevronDown" : "chevronRight"} size={13} />
                            </span>
                          </button>
                          {abierto && (
                            <div className="hm-ev-det">
                              {g.clase !== "venta" && g.detalle && <div className="hm-ev-nota">{g.detalle}</div>}
                              <ul>
                                {g.items.slice(0, 200).map(it => (
                                  <li key={it.sku || it.nombre}>
                                    <span className="mono">{it.sku}</span>
                                    <span className="hm-it-nom">{it.nombre}{g.clase === "venta" && it.veces > 1 ? <span className="muted"> · {it.veces} notas</span> : null}</span>
                                    <span className={"hm-it-cant" + (g.signo < 0 ? " sale" : g.signo > 0 ? " entra" : "")}>{g.signo > 0 ? "+" : g.signo < 0 ? "−" : ""}{cant(it.sku, it.cantidad)}</span>
                                    {!prod && it.sku && <button type="button" className="hm-it-ver" title="Ver solo este producto" onClick={() => { const p = porSku[it.sku]; if (p) setProd(p); else addToast({ kind: "warn", msg: "Ese producto ya no está en el catálogo" }) }}><Icon name="search" size={11} /></button>}
                                  </li>
                                ))}
                                {g.items.length > 200 && <li className="muted">… y {g.items.length - 200} más (descarga el CSV)</li>}
                              </ul>
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ol>
              </div>
            ))}
        </section>
      </div>
    </div>
  )
}
