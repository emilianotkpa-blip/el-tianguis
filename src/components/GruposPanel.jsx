import { useMemo, useState } from "react"
import Icon from "./Icon"
import { fmtMoney, fmtNum } from "../utils"
import { asignarGrupo, precioGrupo, medidaGrupo } from "../api"
import { coincide } from "../buscar"

// Grupos de productos: cada miembro conserva su código y su inventario, pero
// el precio se puede cambiar para todo el grupo de una vez (o uno por uno con
// "Editar"). El grupo vive en el campo Grupo de cada producto.
const clave = (s) => String(s ?? "").trim().toLowerCase()
const presActivas = (p) => (p.presentaciones ?? []).filter(x => x.activo !== false && x.label)

export default function GruposPanel({ productos, addToast, onCambio, onEditar }) {
  const [abierto, setAbierto] = useState(null)     // nombre del grupo desplegado
  const [nuevo, setNuevo] = useState("")
  const [creando, setCreando] = useState(false)

  const grupos = useMemo(() => {
    const m = new Map()
    for (const p of productos) {
      const g = String(p.grupo ?? "").trim()
      if (!g) continue
      const k = clave(g)
      if (!m.has(k)) m.set(k, { nombre: g, miembros: [] })
      m.get(k).miembros.push(p)
    }
    return [...m.values()]
      .map(g => ({ ...g, miembros: g.miembros.sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true })) }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
  }, [productos])

  const crear = () => {
    const n = nuevo.replace(/\s+/g, " ").trim()
    if (n.length < 2) return addToast({ kind: "err", msg: "Ponle un nombre al grupo" })
    if (grupos.some(g => clave(g.nombre) === clave(n))) { setAbierto(grupos.find(g => clave(g.nombre) === clave(n)).nombre); setNuevo(""); setCreando(false); return }
    setAbierto(n); setNuevo(""); setCreando(false)
  }

  // Un grupo recién nombrado todavía no tiene miembros: se muestra vacío
  const lista = abierto && !grupos.some(g => clave(g.nombre) === clave(abierto))
    ? [{ nombre: abierto, miembros: [] }, ...grupos] : grupos

  return (
    <div className="card grupos-panel" style={{ marginBottom: 16 }}>
      <div className="card-body">
        <div className="grupos-cabeza">
          <div>
            <h3 className="pend-titulo-texto">Grupos de productos</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Productos que valen lo mismo. Cada uno conserva su código y su inventario; el precio se cambia para todo el grupo o uno por uno.
            </p>
          </div>
          {creando ? (
            <div className="grupos-nuevo">
              <input autoFocus placeholder="Nombre del grupo, p. ej. Bolsa Polpusa chica" value={nuevo}
                onChange={e => setNuevo(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") crear(); if (e.key === "Escape") setCreando(false) }} />
              <button className="btn btn-wine btn-sm" onClick={crear}>Crear</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setCreando(false)}>Cancelar</button>
            </div>
          ) : (
            <button className="btn btn-default btn-sm" onClick={() => setCreando(true)}><Icon name="plus" size={13} /> Nuevo grupo</button>
          )}
        </div>

        {lista.length === 0 && <p className="muted" style={{ marginTop: 10 }}>Todavía no hay grupos.</p>}

        <div className="grupos-lista">
          {lista.map(g => (
            <Grupo key={clave(g.nombre)} grupo={g} productos={productos}
              abierto={clave(abierto) === clave(g.nombre)}
              onToggle={() => setAbierto(a => clave(a) === clave(g.nombre) ? null : g.nombre)}
              addToast={addToast} onCambio={onCambio} onEditar={onEditar} />
          ))}
        </div>
      </div>
    </div>
  )
}

function Grupo({ grupo, productos, abierto, onToggle, addToast, onCambio, onEditar }) {
  const { nombre, miembros } = grupo
  const [precios, setPrecios] = useState({})       // label → texto escrito
  const [ocupado, setOcupado] = useState(false)
  const [buscar, setBuscar] = useState("")
  const [medida, setMedida] = useState("")
  const [elegidos, setElegidos] = useState([])     // productos por agregar, aún sin guardar

  // Presentaciones del grupo: la unión por nombre; el precio "actual" es el
  // que tienen todos, o "varios" si no coinciden
  const columnas = useMemo(() => {
    const m = new Map()
    for (const p of miembros) for (const x of presActivas(p)) {
      const k = clave(x.label)
      if (!m.has(k)) m.set(k, { label: x.label, id: x.id, precios: [] })
      m.get(k).precios.push(Number(x.precio) || 0)
    }
    return [...m.values()].map(c => ({ ...c, unico: c.precios.every(v => v === c.precios[0]) ? c.precios[0] : null, tienen: c.precios.length }))
  }, [miembros])

  const candidatos = useMemo(() => {
    const q = buscar.trim()
    if (q.length < 2) return []
    return productos.filter(p => clave(p.grupo) !== clave(nombre) && (coincide(q, p.name, p.sku, p.codigoBarras) || p.sku === q.padStart(4, "0"))).slice(0, 15)
  }, [buscar, productos, nombre])

  const correr = async (fn, ok) => {
    setOcupado(true)
    try { const r = await fn(); if (ok) addToast({ kind: "ok", msg: typeof ok === "function" ? ok(r) : ok }); await onCambio?.() }
    catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setOcupado(false) }
  }

  // Se van eligiendo varios (se marcan y aparecen abajo) y se guardan juntos
  const elegido = (p) => elegidos.some(x => x._id === p._id)
  const alternar = (p) => setElegidos(l => elegido(p) ? l.filter(x => x._id !== p._id) : [...l, p])
  const agregarElegidos = () => {
    if (!elegidos.length) return
    const n = elegidos.length
    correr(() => asignarGrupo({ grupo: nombre, ids: elegidos.map(p => p._id) }), () => {
      setElegidos([]); setBuscar("")
      return n === 1 ? `${elegidos[0].name} entró a ${nombre}` : `${n} productos entraron a ${nombre}`
    })
  }
  const sacar = (p) => correr(() => asignarGrupo({ grupo: "", ids: [p._id] }), `${p.name} salió del grupo`)

  const aplicar = (c) => {
    const precio = Math.round(parseFloat(String(precios[clave(c.label)] ?? "").replace(",", ".")) * 100) / 100
    if (!(precio > 0)) return addToast({ kind: "err", msg: "Escribe el precio nuevo" })
    correr(() => precioGrupo({ grupo: nombre, presId: c.id, presLabel: c.label, precio }), (r) => {
      setPrecios(s => ({ ...s, [clave(c.label)]: "" }))
      const faltan = r.sinPresentacion?.length ? ` · sin "${c.label}": ${r.sinPresentacion.join(", ")}` : ""
      return `${c.label} a ${fmtMoney(precio)} en ${r.actualizados.length} productos${faltan}`
    })
  }

  const crearMedida = () => {
    const n = medida.replace(/\s+/g, " ").trim()
    if (n.length < 2) return addToast({ kind: "err", msg: "Escribe el nombre de la medida, p. ej. Bolsa Polpusa 18x30" })
    if (!miembros.length) return addToast({ kind: "err", msg: "Primero agrega al menos un producto al grupo para copiar sus precios" })
    correr(() => medidaGrupo({ grupo: nombre, nombre: n }), (r) => { setMedida(""); return `${n} quedó con el código ${r.sku} y 100 de inventario` })
  }

  const stock = (p) => p.stock ?? {}

  return (
    <div className={`grupo ${abierto ? "abierto" : ""}`}>
      <button className="grupo-fila" onClick={onToggle} aria-expanded={abierto}>
        <Icon name={abierto ? "chevronDown" : "chevronRight"} size={14} />
        <strong>{nombre}</strong>
        <span className="muted">{miembros.length} {miembros.length === 1 ? "producto" : "productos"}</span>
        {columnas[0] && <span className="grupo-precio-resumen">{columnas[0].label}: {columnas[0].unico != null ? fmtMoney(columnas[0].unico) : "precios distintos"}</span>}
      </button>

      {abierto && (
        <div className="grupo-cuerpo">
          {columnas.length > 0 && (
            <div className="grupo-precios">
              <div className="grupo-sub">Cambiar precio a todo el grupo</div>
              {columnas.map(c => (
                <div key={clave(c.label)} className="grupo-precio-fila">
                  <span className="grupo-pres">{c.label}</span>
                  <span className="muted">{c.unico != null ? `hoy ${fmtMoney(c.unico)}` : "hoy con precios distintos"}{c.tienen < miembros.length ? ` · ${c.tienen} de ${miembros.length} la tienen` : ""}</span>
                  <input type="number" step="0.01" min="0" placeholder="Nuevo $" disabled={ocupado}
                    value={precios[clave(c.label)] ?? ""}
                    onChange={e => setPrecios(s => ({ ...s, [clave(c.label)]: e.target.value }))}
                    onKeyDown={e => { if (e.key === "Enter") aplicar(c) }} />
                  <button className="btn btn-wine btn-sm" disabled={ocupado} onClick={() => aplicar(c)}>Aplicar a todo el grupo</button>
                </div>
              ))}
            </div>
          )}

          <table className="table tarjetas-movil grupo-tabla">
            <thead>
              <tr><th>Código</th><th>Producto</th><th className="num">Centro</th><th className="num">Repostero</th><th className="num">Bodega</th><th>Precios</th><th></th></tr>
            </thead>
            <tbody>
              {miembros.length === 0 && <tr><td colSpan={7} className="muted">Sin productos todavía: búscalos abajo para agregarlos.</td></tr>}
              {miembros.map(p => (
                <tr key={p._id}>
                  <td data-label="Código" className="mono">{p.sku}</td>
                  <td data-label="Producto">{p.name}</td>
                  <td data-label="Centro" className="num">{fmtNum(stock(p).centro ?? 0)}</td>
                  <td data-label="Repostero" className="num">{fmtNum(stock(p).repostero ?? 0)}</td>
                  <td data-label="Bodega" className="num">{fmtNum(stock(p).bodega ?? 0)}</td>
                  <td data-label="Precios" className="grupo-precios-celda">
                    {presActivas(p).map(x => <span key={x.id ?? x.label}>{x.label} {fmtMoney(Number(x.precio) || 0)}</span>)}
                  </td>
                  <td className="grupo-acciones">
                    <button className="btn btn-ghost btn-sm" onClick={() => onEditar?.(p)} title="Cambiar solo este producto">Editar</button>
                    <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => sacar(p)} title="Sacar del grupo (no se borra)">Sacar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grupo-agregar">
            <div className="grupo-buscar">
              <input placeholder="Agregar productos: busca y marca varios…" value={buscar} onChange={e => setBuscar(e.target.value)} disabled={ocupado} />
              {candidatos.length > 0 && (
                <div className="grupo-sugerencias">
                  {candidatos.map(p => (
                    <button key={p._id} className={elegido(p) ? "elegido" : ""} onClick={() => alternar(p)} aria-pressed={elegido(p)}>
                      <span className="grupo-check">{elegido(p) ? <Icon name="check" size={12} /> : null}</span>
                      <span className="mono">{p.sku}</span> {p.name}
                      {p.grupo ? <em className="muted"> · ahora en {p.grupo}</em> : null}
                    </button>
                  ))}
                </div>
              )}
              {elegidos.length > 0 && (
                <div className="grupo-elegidos">
                  {elegidos.map(p => (
                    <span key={p._id} className="grupo-chip">
                      {p.name}
                      <button onClick={() => alternar(p)} title="Quitar de la selección" aria-label={`Quitar ${p.name}`}><Icon name="x" size={10} /></button>
                    </span>
                  ))}
                  <button className="btn btn-wine btn-sm" disabled={ocupado} onClick={agregarElegidos}>
                    <Icon name="plus" size={13} /> {ocupado ? "Agregando…" : `Agregar ${elegidos.length} al grupo`}
                  </button>
                  <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => setElegidos([])}>Limpiar</button>
                </div>
              )}
            </div>
            <div className="grupo-medida">
              <input placeholder="Medida que no existe, p. ej. Bolsa Polpusa 18x30" value={medida} onChange={e => setMedida(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") crearMedida() }} disabled={ocupado} />
              <button className="btn btn-default btn-sm" disabled={ocupado} onClick={crearMedida}><Icon name="plus" size={13} /> Dar de alta con los precios del grupo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
