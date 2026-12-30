import { useState, useEffect, useMemo, useRef } from "react"
import Icon from "../components/Icon"
import { TableSkeleton } from "../components/Skeleton"
import Select from "../components/Select"
import Modal from "../components/Modal"
import Confirm from "../components/Confirm"
import { getPedidosClientes, postPedidoCliente, patchPedidoCliente, getCatalogo, getClientes, postCliente } from "../api"
import { fmtMoney, todayISO, fmtDateTime } from "../utils"
import { coincide } from "../buscar"
import { useRejillaTeclado } from "../teclado"

const SUCURSALES = ["Centro", "Repostero", "Bodega"]
const TIPOS_CLIENTE = ["Mayorista", "Frecuente", "Público", "General"]
const STEPS_PC = ["preparando", "listo", "en_camino", "entregado"]

const parseMeta = (s) => { try { return JSON.parse(s || "{}") } catch { return {} } }

// Presentaciones que se pueden pedir: las activas; sin ninguna, la pieza suelta.
const presDeProducto = (p) => {
  const lista = (p.presentaciones || []).filter(x => x.activo !== false && x.id !== "kilo" && x.id !== "detalle")
  return lista.length ? lista : [{ id: "pieza", label: "Pieza", factor: 1, precio: p.precio ?? 0 }]
}
const etiquetaPres = (x) => x.factor > 1 && !/\d/.test(x.label) ? `${x.label} ×${x.factor}` : x.label

// "Hoy · 11:00", "Mañana · 11:00" o "vie 26 dic · 11:00"
const ISO = (d) => d.toISOString().slice(0, 10)
export function fmtEntrega(fecha, hora) {
  if (!fecha) return null
  const f = String(fecha).slice(0, 10)
  const hoy = new Date(); hoy.setMinutes(hoy.getMinutes() - hoy.getTimezoneOffset())
  const man = new Date(hoy); man.setDate(man.getDate() + 1)
  let dia
  if (f === ISO(hoy)) dia = "Hoy"
  else if (f === ISO(man)) dia = "Mañana"
  else dia = new Date(f + "T12:00").toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short" })
  return hora ? `${dia} · ${hora}` : dia
}

const fmtHora = (ts) => ts
  ? new Date(ts).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false })
  : null

const fmtDur = (ts1, ts2) => {
  if (!ts1 || !ts2) return null
  const min = Math.round((ts2 - ts1) / 60000)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)}h ${min % 60}m`
}

export function badge(e) {
  if (e === "preparando") return <span className="badge badge-info">● Preparando</span>
  if (e === "listo")      return <span className="badge badge-warn">● Listo p/entrega</span>
  if (e === "en_camino")  return <span className="badge" style={{ background: "rgba(160,35,64,.12)", color: "var(--wine-600)" }}>● En camino</span>
  if (e === "entregado")  return <span className="badge badge-ok">● Entregado</span>
  if (e === "cancelado")  return <span className="badge badge-err">● Cancelado</span>
  return <span className="badge badge-neutral">{e}</span>
}

export default function PedidosClientesPage({ addToast }) {
  const [view, setView]             = useState("list")
  const [pedidos, setPedidos]       = useState([])
  const [catalogo, setCatalogo]     = useState([])
  const [clientes, setClientes]     = useState([])
  const [loading, setLoading]       = useState(true)
  const [search, setSearch]         = useState("")
  const [prodSearch, setProdSearch] = useState("")
  // Teclado en el pedido nuevo: el buscador listo al entrar, ↓ a los tamaños
  // de cada producto, flechas entre ellos y Enter lo agrega.
  const buscarRef = useRef(null)
  const rejillaRef = useRef(null)
  useRejillaTeclado({ ref: rejillaRef, selector: ".pc-pres-btn", searchRef: buscarRef, activo: view === "cart" })
  useEffect(() => { if (view === "cart") setTimeout(() => buscarRef.current?.focus(), 60) }, [view])
  const [estado, setEstado]         = useState("todos")
  const [saving, setSaving]         = useState(false)
  const [detalle, setDetalle]       = useState(null)
  const [confirm, setConfirm]       = useState(null)   // { id, estado }

  // Cart state
  const [cart, setCart]                   = useState([])
  const [clienteId, setClienteId]         = useState("")
  const [sucursal, setSucursal]           = useState("Centro")
  const [fechaEntrega, setFechaEntrega]   = useState("")
  const [horaEntrega, setHoraEntrega]     = useState("")
  const [reprog, setReprog]               = useState({ fecha: "", hora: "", guardando: false })
  const [observaciones, setObservaciones] = useState("")

  // Quick-create client
  const [showNuevoCliente, setShowNuevoCliente] = useState(false)
  const [ncForm, setNcForm] = useState({ nombre: "", rfc: "", tipo: "General", telefono: "" })
  const [ncSaving, setNcSaving] = useState(false)
  const setNcF = (k) => (e) => setNcForm((f) => ({ ...f, [k]: e.target.value }))

  const cargar = async () => {
    setLoading(true)
    try {
      const [p, c, cl] = await Promise.all([getPedidosClientes(), getCatalogo(), getClientes()])
      setPedidos(p); setCatalogo(c); setClientes(cl)
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setLoading(false) }
  }
  useEffect(() => { cargar() }, [])

  const filtered = pedidos.filter((p) => {
    if (estado !== "todos" && (p.Estado ?? "").toLowerCase() !== estado) return false
    if (!coincide(search, p.Cliente, p.Folio, p.Sucursal)) return false
    return true
  })

  const prodFiltered = useMemo(
    () => catalogo.filter((p) => coincide(prodSearch, p.name, p.sku)),
    [catalogo, prodSearch]
  )

  // Cada renglón del carrito es producto + presentación: 3 bultos y 20 piezas
  // del mismo producto son dos renglones.
  const addToCart = (prod, pres) => {
    const key = `${prod._id}:${pres.id}`
    setCart((prev) => {
      const existing = prev.find((x) => x.key === key)
      if (existing) return prev.map((x) => x.key === key ? { ...x, qty: x.qty + 1 } : x)
      return [...prev, {
        key, id: prod._id, sku: prod.sku, nombre: prod.name,
        presId: pres.id, presLabel: etiquetaPres(pres), factor: Number(pres.factor) || 1,
        precio: Number(pres.precio) || 0, precioMayoreo: Number(pres.precioMayoreo) || 0, qty: 1,
      }]
    })
  }
  const removeFromCart = (key) => setCart((prev) => prev.filter((x) => x.key !== key))
  const setQty = (key, qty) => {
    if (qty <= 0) { removeFromCart(key); return }
    setCart((prev) => prev.map((x) => x.key === key ? { ...x, qty } : x))
  }
  const setPrecio = (key, precio) => setCart((prev) => prev.map((x) => x.key === key ? { ...x, precio } : x))

  const cartTotal = cart.reduce((s, x) => s + (Number(x.precio) || 0) * x.qty, 0)
  const clienteSeleccionado = clientes.find((c) => String(c.Id) === String(clienteId))

  const resetCart = () => {
    setCart([]); setClienteId(""); setSucursal("Centro")
    setFechaEntrega(""); setHoraEntrega(""); setObservaciones(""); setProdSearch("")
  }

  const confirmarPedido = async () => {
    if (cart.length === 0) return addToast({ kind: "err", msg: "Agrega al menos un producto" })
    if (horaEntrega && !fechaEntrega) return addToast({ kind: "err", msg: "Pon también el día de entrega" })
    setSaving(true)
    try {
      const folio = "PC-" + String(Date.now()).slice(-6)
      await postPedidoCliente({
        folio, fecha: todayISO(),
        cliente: clienteSeleccionado?.Nombre ?? "Mostrador",
        sucursal, estado: "preparando",
        fechaEntrega: fechaEntrega || null,
        horaEntrega: fechaEntrega && horaEntrega ? horaEntrega : null,
        total: cartTotal, observaciones,
        items: cart.map((x) => ({ id: x.id, sku: x.sku, nombre: x.nombre, presId: x.presId, presLabel: x.presLabel, factor: x.factor, precio: Number(x.precio) || 0, qty: x.qty })),
      })
      addToast({ kind: "ok", msg: "Pedido creado correctamente" })
      resetCart(); setView("list"); cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setSaving(false) }
  }

  const cambiarEstado = async (id, nuevoEstado) => {
    try {
      const pedido = pedidos.find(p => String(p.Id) === String(id))
      const meta = parseMeta(pedido?.Meta_JSON)
      if (nuevoEstado === "en_camino")  meta.ts_salida    = Date.now()
      if (nuevoEstado === "entregado")  meta.ts_entregado = Date.now()
      await patchPedidoCliente(id, { Estado: nuevoEstado, Meta_JSON: JSON.stringify(meta) })
      addToast({ kind: "ok", msg: "Estado actualizado" }); cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  // Reprogramar: cambia día y hora de un pedido ya creado
  const abrirDetalle = (p) => {
    setDetalle(p)
    setReprog({ fecha: String(p.FechaEntrega ?? "").slice(0, 10), hora: parseMeta(p.Meta_JSON).hora_entrega ?? "", guardando: false })
  }
  const guardarReprog = async () => {
    if (!reprog.fecha) return addToast({ kind: "err", msg: "Elige el día de entrega" })
    setReprog(r => ({ ...r, guardando: true }))
    try {
      const meta = parseMeta(detalle.Meta_JSON)
      meta.hora_entrega = reprog.hora || null
      await patchPedidoCliente(detalle.Id, { FechaEntrega: reprog.fecha, Meta_JSON: JSON.stringify(meta) })
      addToast({ kind: "ok", msg: `Entrega: ${fmtEntrega(reprog.fecha, reprog.hora)}` })
      setDetalle({ ...detalle, FechaEntrega: reprog.fecha, Meta_JSON: JSON.stringify(meta) })
      cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setReprog(r => ({ ...r, guardando: false })) }
  }

  const crearNuevoCliente = async () => {
    if (!ncForm.nombre) return addToast({ kind: "err", msg: "Nombre es obligatorio" })
    setNcSaving(true)
    try {
      await postCliente({ nombre: ncForm.nombre, rfc: ncForm.rfc, tipo: ncForm.tipo, telefono: ncForm.telefono, email: "", direccion: "", limiteCredito: 0, saldo: 0, notas: "" })
      addToast({ kind: "ok", msg: "Cliente creado" })
      const cl = await getClientes()
      setClientes(cl)
      const creado = [...cl].reverse().find((c) => c.Nombre === ncForm.nombre)
      if (creado) setClienteId(String(creado.Id))
      setShowNuevoCliente(false)
      setNcForm({ nombre: "", rfc: "", tipo: "General", telefono: "" })
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setNcSaving(false) }
  }

  // ── Cart View ──────────────────────────────────────────────────────────────
  if (view === "cart") {
    return (
      <div className="page" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: 0, paddingLeft: 12, paddingRight: 12 }}>
        <div className="page-header">
          <div>
            <h1 className="page-title">Nuevo pedido de cliente</h1>
            <p className="page-subtitle">Selecciona productos y asigna al cliente</p>
          </div>
          <div className="page-actions">
            <button className="btn btn-default btn-sm" onClick={() => { resetCart(); setView("list") }}>
              <Icon name="x" size={13} /> Cancelar
            </button>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 400px", gap: 16, flex: 1, minHeight: 0, overflow: "hidden" }}>
          {/* Product grid */}
          <div className="card" style={{ display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
            <div className="card-body" style={{ paddingBottom: 0, flexShrink: 0 }}>
              <div className="filter-bar">
                <div className="search-input">
                  <Icon name="search" size={14} className="icon" />
                  <input ref={buscarRef} placeholder="Buscar producto… (↓ para elegir)" value={prodSearch} onChange={(e) => setProdSearch(e.target.value)} autoComplete="off" />
                </div>
                <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>{prodFiltered.length} productos</span>
              </div>
            </div>
            <div className="card-body flush" ref={rejillaRef} style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
              <table className="table">
                <thead>
                  <tr><th>Producto</th><th>Agregar por</th></tr>
                </thead>
                <tbody>
                  {prodFiltered.slice(0, 150).map((p) => {
                    const stock = p.stock?.[sucursal.toLowerCase()] ?? 0
                    return (
                      <tr key={p._id}>
                        <td>
                          <div>{p.name}</div>
                          <div className="muted" style={{ fontSize: 11 }}>{String(p.sku).padStart(4, "0")} · {stock.toLocaleString("es-MX")} pzs en {sucursal}</div>
                        </td>
                        <td>
                          <div className="pc-pres">
                            {presDeProducto(p).map((x) => {
                              const n = cart.find((c) => c.key === `${p._id}:${x.id}`)?.qty
                              return (
                                <button key={x.id} className={`pc-pres-btn${n ? " on" : ""}`} onClick={() => addToCart(p, x)}
                                  title={x.factor > 1 ? `${x.factor} piezas` : "Pieza suelta"}>
                                  <span>{etiquetaPres(x)}</span>
                                  <strong>{x.precio > 0 ? fmtMoney(x.precio) : "sin precio"}</strong>
                                  {n ? <em>{n}</em> : <Icon name="plus" size={11} />}
                                </button>
                              )
                            })}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {prodFiltered.length > 150 && (
                    <tr><td colSpan={2} className="muted" style={{ textAlign: "center", fontSize: 12 }}>Escribe para buscar entre los {prodFiltered.length} productos</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cart + order panel: ↓ ↑ entre campos y Enter confirma (teclasFormulario) */}
          <div data-teclas style={{ display: "flex", flexDirection: "column", gap: 12, overflowY: "auto", minHeight: 0 }}>
            <div className="card">
              <div className="card-body">
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Carrito</div>
                {cart.length === 0
                  ? <p className="muted" style={{ fontSize: 13, textAlign: "center", padding: "12px 0" }}>Sin productos agregados</p>
                  : cart.map((x) => (
                    <div key={x.key} className="pc-linea">
                      <div className="pc-linea-top">
                        <div style={{ flex: 1, fontSize: 13, lineHeight: 1.3 }}>
                          {x.nombre}
                          <div className="muted" style={{ fontSize: 11 }}>{x.presLabel}{x.factor > 1 ? ` · ${(x.factor * x.qty).toLocaleString("es-MX")} pzs en total` : ""}</div>
                        </div>
                        <button className="btn btn-ghost btn-sm" title="Quitar" onClick={() => removeFromCart(x.key)}><Icon name="x" size={11} /></button>
                      </div>
                      <div className="pc-linea-bot">
                        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                          <button className="btn btn-ghost btn-sm" style={{ padding: "0 6px" }} onClick={() => setQty(x.key, x.qty - 1)}>−</button>
                          <input className="pc-num" type="number" min="1" value={x.qty} aria-label="Cantidad"
                            onChange={(e) => setQty(x.key, Math.max(0, parseInt(e.target.value, 10) || 0))} />
                          <button className="btn btn-ghost btn-sm" style={{ padding: "0 6px" }} onClick={() => setQty(x.key, x.qty + 1)}>+</button>
                        </div>
                        <span className="muted" style={{ fontSize: 12 }}>×</span>
                        <input className="pc-num pc-precio" type="number" min="0" step="0.01" value={x.precio} aria-label="Precio"
                          onChange={(e) => setPrecio(x.key, e.target.value === "" ? "" : Number(e.target.value))} />
                        {x.precioMayoreo > 0 && Number(x.precio) !== x.precioMayoreo && (
                          <button className="btn btn-ghost btn-sm pc-may" title="Usar precio de mayoreo" onClick={() => setPrecio(x.key, x.precioMayoreo)}>May. {fmtMoney(x.precioMayoreo)}</button>
                        )}
                        <div style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600 }}>{fmtMoney((Number(x.precio) || 0) * x.qty)}</div>
                      </div>
                    </div>
                  ))
                }
                {cart.length > 0 && (
                  <div style={{ borderTop: "1px solid var(--border)", marginTop: 8, paddingTop: 8, display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                    <span>Total</span><span>{fmtMoney(cartTotal)}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-body">
                <div style={{ fontWeight: 600, marginBottom: 10 }}>Datos del pedido</div>
                <div className="form-grid" style={{ gap: 8 }}>
                  <div className="form-row">
                    <label>Cliente</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Select
                        value={clienteId}
                        onChange={(e) => setClienteId(e.target.value)}
                        style={{ flex: 1 }}
                        ariaLabel="Cliente del pedido"
                        options={[
                          { value: "", label: "Mostrador" },
                          ...clientes.map((c) => ({ value: String(c.Id), label: c.Nombre })),
                        ]}
                      />
                      <button className="btn btn-default btn-sm" title="Nuevo cliente" onClick={() => setShowNuevoCliente(true)}>
                        <Icon name="plus" size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="form-row">
                    <label>Sucursal</label>
                    <Select
                      value={sucursal}
                      onChange={(e) => setSucursal(e.target.value)}
                      ariaLabel="Sucursal del pedido"
                      options={SUCURSALES.map((x) => ({ value: x, label: x }))}
                    />
                  </div>
                  <div className="form-row">
                    <label>Entrega programada</label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input type="date" value={fechaEntrega} min={todayISO()} onChange={(e) => setFechaEntrega(e.target.value)} style={{ flex: 1 }} aria-label="Día de entrega" />
                      <input type="time" value={horaEntrega} onChange={(e) => setHoraEntrega(e.target.value)} style={{ width: 110 }} aria-label="Hora de entrega" />
                    </div>
                    {fechaEntrega && <span className="muted" style={{ fontSize: 12 }}>Se entrega: <strong>{fmtEntrega(fechaEntrega, horaEntrega)}</strong></span>}
                  </div>
                  <div className="form-row">
                    <label>Observaciones</label>
                    <textarea rows="2" value={observaciones} onChange={(e) => setObservaciones(e.target.value)} placeholder="Indicaciones especiales…" />
                  </div>
                </div>
              </div>
            </div>

            <button className="btn btn-wine" style={{ width: "100%" }} onClick={confirmarPedido} disabled={saving || cart.length === 0}>
              <Icon name="check" size={13} /> {saving ? "Guardando…" : `Confirmar pedido · ${fmtMoney(cartTotal)}`}
            </button>
          </div>
        </div>

        <Modal
          open={showNuevoCliente}
          onClose={() => setShowNuevoCliente(false)}
          title="Nuevo cliente"
          footer={
            <>
              <button className="btn btn-default" onClick={() => setShowNuevoCliente(false)} disabled={ncSaving}>Cancelar</button>
              <button className="btn btn-wine" onClick={crearNuevoCliente} disabled={ncSaving}>
                <Icon name="check" size={13} /> {ncSaving ? "Guardando…" : "Crear"}
              </button>
            </>
          }
        >
          <div className="form-grid cols-2">
            <div className="form-row" style={{ gridColumn: "1/-1" }}><label>Nombre *</label><input value={ncForm.nombre} onChange={setNcF("nombre")} /></div>
            <div className="form-row"><label>RFC</label><input value={ncForm.rfc} onChange={setNcF("rfc")} placeholder="XAXX010101000" /></div>
            <div className="form-row"><label>Tipo</label>
              <Select
                value={ncForm.tipo}
                onChange={setNcF("tipo")}
                ariaLabel="Tipo de cliente"
                options={TIPOS_CLIENTE.map((t) => ({ value: t, label: t }))}
              />
            </div>
            <div className="form-row" style={{ gridColumn: "1/-1" }}><label>Teléfono</label><input value={ncForm.telefono} onChange={setNcF("telefono")} /></div>
          </div>
        </Modal>
      </div>
    )
  }

  // ── List View ──────────────────────────────────────────────────────────────
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Pedidos de clientes</h1>
          <p className="page-subtitle">{pedidos.length} pedidos registrados</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={cargar}><Icon name="refresh" size={13} /> Actualizar</button>
          <button data-atajo="nuevo" title="Nuevo pedido (N)" className="btn btn-wine btn-sm" onClick={() => setView("cart")}><Icon name="plus" size={13} /> Nuevo pedido <kbd className="kbd kbd-atajo">N</kbd></button>
        </div>
      </div>

      <div className="card">
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <div className="filter-bar">
            <div className="search-input">
              <Icon name="search" size={14} className="icon" />
              <input placeholder="Buscar por folio o cliente…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Select
              value={estado}
              onChange={(e) => setEstado(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por estado del pedido"
              options={[
                { value: "todos",      label: "Todos los estados" },
                { value: "preparando", label: "Preparando" },
                { value: "listo",      label: "Listos" },
                { value: "en_camino",  label: "En camino" },
                { value: "entregado",  label: "Entregados" },
                { value: "cancelado",  label: "Cancelados" },
              ]}
            />
            <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>{filtered.length} resultados</span>
          </div>
        </div>
        <div className="card-body flush">
          {loading
            ? <TableSkeleton rows={6} cols={6} />
            : <table className="table tarjetas-movil">
                <thead>
                  <tr>
                    <th>Folio</th><th>Fecha</th><th>Cliente</th><th>Sucursal</th>
                    <th className="num">Total</th><th>Entrega</th><th>Estado</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((p) => (
                    <tr key={p.Id}>
                      <td className="tnum" data-label="Folio">
                        {p.Folio}
                        {parseMeta(p.Meta_JSON).pagado && <span className="pc-pagado" title="Viene de una venta cobrada en caja">Pagado</span>}
                      </td>
                      <td className="muted" data-label="Fecha">{fmtDateTime(parseMeta(p.Meta_JSON).ts_creado) ?? p.Fecha}</td>
                      <td data-label="Cliente" className="td-titulo"><strong>{p.Cliente}</strong></td>
                      <td data-label="Sucursal"><span className="badge badge-neutral">{p.Sucursal}</span></td>
                      <td className="num td-importe" data-label="Total"><strong>{fmtMoney(p.Total ?? 0)}</strong></td>
                      <td data-label="Entrega">{(() => {
                        const t = fmtEntrega(p.FechaEntrega, parseMeta(p.Meta_JSON).hora_entrega)
                        if (!t) return <span className="muted">—</span>
                        const pronto = /^(Hoy|Mañana)/.test(t) && !["entregado", "cancelado"].includes((p.Estado ?? "").toLowerCase())
                        return <span className={pronto ? "pc-entrega-pronto" : ""}>{t}</span>
                      })()}</td>
                      <td data-label="Estado">{badge((p.Estado ?? "").toLowerCase())}</td>
                      <td className="actions-cell">
                        <button className="btn btn-ghost btn-sm" title="Ver detalle" onClick={() => abrirDetalle(p)}>
                          <Icon name="eye" size={12} />
                        </button>
                        {p.Estado === "preparando" && (
                          <button className="btn btn-ghost btn-sm" title="Marcar listo" onClick={() => setConfirm({ id: p.Id, estado: "listo" })}>
                            <Icon name="check" size={12} />
                          </button>
                        )}
                        {p.Estado === "listo" && (
                          <button className="btn btn-ghost btn-sm" title="Salió de sucursal" onClick={() => setConfirm({ id: p.Id, estado: "en_camino" })}>
                            <Icon name="truck" size={12} />
                          </button>
                        )}
                        {p.Estado === "en_camino" && (
                          <button className="btn btn-ghost btn-sm" title="Pedido entregado" onClick={() => setConfirm({ id: p.Id, estado: "entregado" })}>
                            <Icon name="check" size={12} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr><td colSpan={8} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>Sin pedidos</td></tr>
                  )}
                </tbody>
              </table>
          }
        </div>
      </div>

      <Confirm
        open={!!confirm}
        title={
          confirm?.estado === "en_camino"  ? "¿Salió de sucursal?" :
          confirm?.estado === "entregado"  ? "¿Pedido entregado al cliente?" :
                                             "¿Marcar como listo?"
        }
        message={
          confirm?.estado === "en_camino"  ? "Se registrará la hora exacta de salida." :
          confirm?.estado === "entregado"  ? "El repartidor regresó. Se registrará la hora de entrega." :
                                             "El pedido pasará a estado 'Listo para entrega'."
        }
        confirmLabel={
          confirm?.estado === "en_camino"  ? "Sí, salió" :
          confirm?.estado === "entregado"  ? "Sí, entregado" :
                                             "Sí, marcar listo"
        }
        onConfirm={() => { cambiarEstado(confirm.id, confirm.estado); setConfirm(null) }}
        onCancel={() => setConfirm(null)}
      />

      <Modal
        open={!!detalle}
        onClose={() => setDetalle(null)}
        title={detalle ? `${detalle.Folio} — ${detalle.Cliente}` : ""}
        footer={<button className="btn btn-default" onClick={() => setDetalle(null)}>Cerrar</button>}
      >
        {detalle && (() => {
          let items = []
          try { items = JSON.parse(detalle.Items_JSON || "[]") } catch {}
          const meta    = parseMeta(detalle.Meta_JSON)
          const estNorm = (detalle.Estado ?? "").toLowerCase()
          const stepIdx = STEPS_PC.indexOf(estNorm)
          const horaSalida    = fmtHora(meta.ts_salida)
          const horaEntregado = fmtHora(meta.ts_entregado)
          const duracion      = fmtDur(meta.ts_salida, meta.ts_entregado)
          return (
            <div>
              {/* Step bar */}
              <div className="pc-steps">
                {STEPS_PC.map((s, i) => {
                  const done    = i < stepIdx
                  const current = i === stepIdx
                  const labels  = { preparando: "Preparando", listo: "Listo", en_camino: "En camino", entregado: "Entregado" }
                  return (
                    <div key={s} className="pc-step-wrap">
                      {i > 0 && <div className={`pc-step-line${done || current ? " pc-step-line-done" : ""}`} />}
                      <div className={`pc-step-dot${done ? " done" : current ? " current" : ""}`} />
                      <span className={`pc-step-lbl${current ? " current" : done ? " done" : ""}`}>{labels[s]}</span>
                    </div>
                  )
                })}
              </div>

              {/* Timing banner — only if ts_salida is set */}
              {horaSalida && (
                <div className="pc-delivery-time">
                  <Icon name="truck" size={14} />
                  <span>Salió: <strong>{horaSalida}</strong></span>
                  {horaEntregado && <>
                    <span className="muted">·</span>
                    <span>Entregado: <strong>{horaEntregado}</strong></span>
                    {duracion && <><span className="muted">·</span><span className="pc-duracion">{duracion}</span></>}
                  </>}
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 16px", fontSize: 13, marginBottom: 16 }}>
                <div><span className="muted">Sucursal:</span> {detalle.Sucursal}</div>
                <div><span className="muted">Pedido:</span> {fmtDateTime(meta.ts_creado) ?? detalle.Fecha}</div>
                <div><span className="muted">Entrega:</span> {fmtEntrega(detalle.FechaEntrega, meta.hora_entrega) ?? "—"}</div>
                <div><span className="muted">Estado:</span> {badge(estNorm)}</div>
                {detalle.Observaciones && <div style={{ gridColumn: "1/-1" }}><span className="muted">Obs:</span> {detalle.Observaciones}</div>}
              </div>
              {!["entregado", "cancelado"].includes(estNorm) && (
                <div className="pc-reprog">
                  <Icon name="calendar" size={14} />
                  <span>Programar entrega</span>
                  <input type="date" value={reprog.fecha} onChange={(e) => setReprog(r => ({ ...r, fecha: e.target.value }))} aria-label="Día de entrega" />
                  <input type="time" value={reprog.hora} onChange={(e) => setReprog(r => ({ ...r, hora: e.target.value }))} aria-label="Hora de entrega" />
                  <button className="btn btn-wine btn-sm" disabled={reprog.guardando} onClick={guardarReprog}>{reprog.guardando ? "Guardando…" : "Guardar"}</button>
                </div>
              )}
              {items.length > 0
                ? <table className="table">
                    <thead><tr><th>Producto</th><th className="num">Precio</th><th className="num">Cant.</th><th className="num">Subtotal</th></tr></thead>
                    <tbody>
                      {items.map((it, i) => (
                        <tr key={i}>
                          <td>{it.nombre}{it.presLabel && <div className="muted" style={{ fontSize: 11 }}>{it.presLabel}{it.factor > 1 ? ` · ${(it.factor * it.qty).toLocaleString("es-MX")} pzs` : ""}</div>}</td>
                          <td className="num">{fmtMoney(it.precio)}</td>
                          <td className="num">{it.qty}</td>
                          <td className="num"><strong>{fmtMoney(it.precio * it.qty)}</strong></td>
                        </tr>
                      ))}
                      <tr>
                        <td colSpan={3} style={{ textAlign: "right", fontWeight: 600 }}>Total</td>
                        <td className="num"><strong>{fmtMoney(detalle.Total ?? 0)}</strong></td>
                      </tr>
                    </tbody>
                  </table>
                : <p className="muted" style={{ textAlign: "center", padding: 16 }}>Sin detalle de productos registrado</p>
              }
            </div>
          )
        })()}
      </Modal>
    </div>
  )
}
