import { useEffect, useMemo, useState } from "react"
import Icon from "../components/Icon"
import BuscarProducto from "../components/BuscarProducto"
import EditarProductoRapido from "../components/EditarProductoRapido"
import { getPendientesEquipo, postPendienteEquipo, patchPendienteEquipo, getCatalogo } from "../api"
import { puedeVer } from "../../shared/roles"

// Pendientes del equipo: lo que le toca al negocio (precios, piezas por caja…).
// Cada producto de un pendiente abre directo su ventana de editar; al quedar
// se palomea. "Ver en Productos" lleva a la lista con solo esos productos.
export default function PendientesEquipoPage({ addToast, user, sucursalActiva, onCambio }) {
  const [lista, setLista]     = useState(null)
  const [verHechos, setVerHechos] = useState(false)
  const [editarSku, setEditarSku] = useState(null)
  const [nuevo, setNuevo]     = useState(null)       // { titulo, detalle, productos: [{ sku, nombre }] }
  const [catalogo, setCatalogo] = useState([])
  const [ocupado, setOcupado] = useState(false)
  const esGerente = puedeVer(user, "gerente")

  const poner = (l) => { setLista(l); onCambio?.(l.filter(p => p.estado === "abierto").length) }
  const cargar = () => getPendientesEquipo().then(poner).catch(e => { setLista([]); addToast({ kind: "error", msg: e.message }) })
  useEffect(() => { cargar() }, [])
  useEffect(() => { if (nuevo && !catalogo.length) getCatalogo().then(setCatalogo).catch(() => {}) }, [nuevo])

  const abiertos = useMemo(() => (lista ?? []).filter(p => p.estado === "abierto"), [lista])
  const hechos   = useMemo(() => (lista ?? []).filter(p => p.estado === "hecho"), [lista])

  const cambiar = async (id, b, msg) => {
    setOcupado(true)
    try { const r = await patchPendienteEquipo(id, b); poner(r.pendientes); if (msg) addToast({ kind: "ok", msg }) }
    catch (e) { addToast({ kind: "error", msg: e.message }) }
    finally { setOcupado(false) }
  }

  const verEnProductos = (p) => {
    sessionStorage.setItem("elt_filtro_skus", JSON.stringify({ titulo: p.titulo, skus: p.productos.map(x => x.sku) }))
    window.dispatchEvent(new CustomEvent("elt:ir", { detail: "productos" }))
  }

  const guardarNuevo = async () => {
    if (!nuevo.titulo.trim()) return addToast({ kind: "warn", msg: "Ponle un título" })
    setOcupado(true)
    try {
      const r = await postPendienteEquipo({ titulo: nuevo.titulo, detalle: nuevo.detalle, productos: nuevo.productos.map(x => x.sku) })
      poner(r.pendientes); setNuevo(null); addToast({ kind: "ok", msg: "Pendiente agregado" })
    } catch (e) { addToast({ kind: "error", msg: e.message }) }
    finally { setOcupado(false) }
  }

  const tarjeta = (p) => {
    const listos = p.productos.filter(x => x.hecho).length
    return (
      <div key={p.id} className={"card pe-card" + (p.estado === "hecho" ? " hecho" : "")}>
        <div className="pe-cab">
          <div>
            <h3 className="pe-titulo">{p.titulo}</h3>
            {p.detalle && <p className="pe-detalle">{p.detalle}</p>}
          </div>
          {p.productos.length > 0 && (
            <span className={"pe-avance" + (listos === p.productos.length ? " ok" : "")}>{listos} de {p.productos.length}</span>
          )}
        </div>

        {p.productos.length > 0 && (
          <ul className="pe-prods">
            {p.productos.map(x => (
              <li key={x.sku} className={x.hecho ? "listo" : ""}>
                <button className="pe-check" disabled={ocupado || p.estado === "hecho"} title={x.hecho ? "Quitar palomita" : "Ya quedó"}
                  onClick={() => cambiar(p.id, { sku: x.sku, hecho: !x.hecho })}>
                  {x.hecho && <Icon name="check" size={12} />}
                </button>
                <button className="pe-prod" disabled={!x.existe} onClick={() => setEditarSku(x.sku)} title="Abrir el producto para editarlo">
                  <span className="pe-sku">{x.sku}</span>
                  <span className="pe-nombre">{x.nombre}</span>
                  {x.que && <span className="pe-que">{x.que}</span>}
                  {x.existe && <Icon name="edit" size={12} className="pe-ir" />}
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="pe-pie">
          <span className="pe-meta">
            {p.estado === "hecho" ? `Terminado por ${p.hechoPor || "—"} · ${p.hechoFecha}` : `Desde ${String(p.fecha).slice(0, 10)}`}
          </span>
          <div className="pe-acciones">
            {p.productos.length > 0 && (
              <button className="btn btn-default btn-sm" onClick={() => verEnProductos(p)}><Icon name="box" size={13} /> Ver en Productos</button>
            )}
            {p.estado === "abierto"
              ? <button className="btn btn-primary btn-sm" disabled={ocupado} onClick={() => cambiar(p.id, { estado: "hecho" }, "Pendiente terminado")}><Icon name="check" size={13} /> Terminado</button>
              : <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => cambiar(p.id, { estado: "abierto" })}>Reabrir</button>}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="page pe">
      <div className="page-header">
        <div>
          <h1 className="page-title">Pendientes</h1>
          <p className="page-subtitle">Lo que le toca al equipo. Toca un producto para abrirlo y palomea cuando quede.</p>
        </div>
        <div className="page-actions">
          {esGerente && !nuevo && (
            <button className="btn btn-default btn-sm" onClick={() => setNuevo({ titulo: "", detalle: "", productos: [] })}><Icon name="plus" size={13} /> Nuevo</button>
          )}
        </div>
      </div>

      {nuevo && (
        <div className="card pe-card pe-nuevo">
          <input className="input" placeholder="¿Qué hay que hacer?" value={nuevo.titulo} autoFocus
            onChange={e => setNuevo({ ...nuevo, titulo: e.target.value })} />
          <textarea className="input" rows={2} placeholder="Detalle (opcional)" value={nuevo.detalle}
            onChange={e => setNuevo({ ...nuevo, detalle: e.target.value })} />
          <BuscarProducto productos={catalogo} placeholder="Agregar producto (opcional)…"
            onElegir={p => setNuevo(n => n.productos.some(x => x.sku === p.sku) ? n : { ...n, productos: [...n.productos, { sku: p.sku, nombre: p.name }] })} />
          {nuevo.productos.length > 0 && (
            <div className="pe-chips">
              {nuevo.productos.map(x => (
                <span key={x.sku} className="pe-chip">{x.sku} {x.nombre}
                  <button onClick={() => setNuevo(n => ({ ...n, productos: n.productos.filter(y => y.sku !== x.sku) }))}><Icon name="x" size={11} /></button>
                </span>
              ))}
            </div>
          )}
          <div className="pe-acciones">
            <button className="btn btn-ghost btn-sm" onClick={() => setNuevo(null)}>Cancelar</button>
            <button className="btn btn-primary btn-sm" disabled={ocupado} onClick={guardarNuevo}>Guardar</button>
          </div>
        </div>
      )}

      {lista === null ? <div className="pe-vacio">Cargando…</div>
        : abiertos.length === 0 ? <div className="pe-vacio"><Icon name="check" size={18} /> No hay pendientes abiertos</div>
        : abiertos.map(tarjeta)}

      {hechos.length > 0 && (
        <div className="pe-hechos">
          <button className="btn btn-ghost btn-sm" onClick={() => setVerHechos(v => !v)}>
            <Icon name={verHechos ? "chevronDown" : "chevronRight"} size={13} /> Terminados ({hechos.length})
          </button>
          {verHechos && hechos.map(tarjeta)}
        </div>
      )}

      <EditarProductoRapido sku={editarSku} user={user} sucursal={sucursalActiva} addToast={addToast}
        onCerrar={() => { setEditarSku(null); cargar() }} />
    </div>
  )
}
