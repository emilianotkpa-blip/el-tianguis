import { useEffect, useMemo, useRef, useState } from "react"
import { motion, AnimatePresence, LayoutGroup, MotionConfig, useReducedMotion } from "framer-motion"
import Icon from "./Icon"
import { fmtMoney, fmtNum } from "../utils"
import { asignarGrupo, precioGrupo } from "../api"
import { coincide } from "../buscar"

// Grupos de productos: cada miembro conserva su código y su inventario, pero
// el precio se puede cambiar para todo el grupo de una vez (o uno por uno con
// "Editar"). El grupo vive en el campo Grupo de cada producto.
const clave = (s) => String(s ?? "").trim().toLowerCase()
const espera = (ms) => new Promise(r => setTimeout(r, ms))
const EASE_OUT = [0.22, 1, 0.36, 1]
const EASE_IN  = [0.64, 0, 0.78, 0]
const EASE_IN_OUT = [0.65, 0, 0.35, 1]
// Mismo ritmo para que los bloques se reacomoden juntos, sin tirones
const REACOMODO = { layout: { duration: 0.7, ease: EASE_IN_OUT } }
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
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); crear() }; if (e.key === "Escape") setCreando(false) }} />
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
  const reduce = useReducedMotion()
  const [precios, setPrecios] = useState({})       // label → texto escrito
  const [ocupado, setOcupado] = useState(false)
  const [buscar, setBuscar] = useState("")
  const [elegidos, setElegidos] = useState([])     // productos por agregar, aún sin guardar
  // Subida animada: los elegidos pasan a "Subiendo" (uno por uno), luego a
  // "Listos" con palomita y al final suben a la nube.
  const [fase, setFase] = useState("idle")         // idle | subiendo | cerrando | nube
  const [cola, setCola] = useState([])             // [{ p, estado: espera|subiendo }]
  const [listos, setListos] = useState([])
  const [recien, setRecien] = useState([])         // ids que acaban de entrar: llegan animados a la tabla
  const finNube = useRef(null)
  const tablaRef = useRef(null)
  // Sacar animado: la fila vuela a una nube y en el camino se vuelve basura
  const [sacando, setSacando] = useState(null)     // { p, x, y, w, h, cx, cy }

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

  const agregarElegidos = async () => {
    if (!elegidos.length || fase !== "idle") return
    const lote = elegidos
    const pausa = (ms) => espera(reduce ? 0 : ms)
    setOcupado(true)
    setElegidos([]); setBuscar("")
    setFase("subiendo"); setListos([])
    setCola(lote.map(p => ({ p, estado: "espera" })))
    await pausa(550)                                   // vuelan al bloque del medio

    const fallidos = []
    for (const p of lote) {
      setCola(c => c.map(x => x.p._id === p._id ? { ...x, estado: "subiendo" } : x))
      try {
        await Promise.all([asignarGrupo({ grupo: nombre, ids: [p._id] }), pausa(280)])
        setCola(c => c.filter(x => x.p._id !== p._id))
        setListos(l => [...l, p])
      } catch (e) {
        fallidos.push(p)
        setCola(c => c.filter(x => x.p._id !== p._id))
        addToast({ kind: "err", msg: `${p.name}: ${e.message}` })
      }
      await pausa(90)
    }
    const ok = lote.filter(p => !fallidos.includes(p))
    if (fallidos.length) setElegidos(fallidos)        // regresan para reintentar

    if (!ok.length) { setFase("idle"); setListos([]); setOcupado(false); return }
    await pausa(450)
    // Primero se cierra el bloque del medio y "Listos" se extiende (solo eso,
    // para que se vea fluido); ya extendido, todo sube a la nube.
    setFase("cerrando")
    await pausa(800)
    // La nube avisa cuando terminó su giro con la palomita.
    await new Promise(res => { finNube.current = res; setFase("nube") })
    await onCambio?.()
    setRecien(ok.map(p => p._id))
    setFase("idle"); setListos([]); setOcupado(false)
    addToast({ kind: "ok", msg: ok.length === 1 ? `${ok[0].name} entró a ${nombre}` : `${ok.length} productos entraron a ${nombre}` })
    setTimeout(() => setRecien([]), 3200)
  }

  const sacar = async (p, ev) => {
    if (sacando || fase !== "idle") return
    const caja = tablaRef.current?.getBoundingClientRect()
    const fila = ev?.currentTarget?.closest("tr")?.getBoundingClientRect()
    if (reduce || !caja || !fila) return correr(() => asignarGrupo({ grupo: "", ids: [p._id] }), `${p.name} salió del grupo`)
    setOcupado(true)
    setSacando({ p, x: fila.left - caja.left, y: fila.top - caja.top, w: fila.width, h: fila.height, cx: caja.width - 64, cy: fila.top - caja.top + fila.height / 2 })
    const guardar = asignarGrupo({ grupo: "", ids: [p._id] }).then(() => true, (e) => { addToast({ kind: "err", msg: `No se sacó ${p.name}: ${e.message}` }); return false })
    const [ok] = await Promise.all([guardar, espera(2900)])
    if (ok) await onCambio?.()
    setSacando(null); setOcupado(false)
  }

  const aplicar = (c) => {
    const precio = Math.round(parseFloat(String(precios[clave(c.label)] ?? "").replace(",", ".")) * 100) / 100
    if (!(precio > 0)) return addToast({ kind: "err", msg: "Escribe el precio nuevo" })
    correr(() => precioGrupo({ grupo: nombre, presId: c.id, presLabel: c.label, precio }), (r) => {
      setPrecios(s => ({ ...s, [clave(c.label)]: "" }))
      const faltan = r.sinPresentacion?.length ? ` · sin "${c.label}": ${r.sinPresentacion.join(", ")}` : ""
      return `${c.label} a ${fmtMoney(precio)} en ${r.actualizados.length} productos${faltan}`
    })
  }

  const stock = (p) => p.stock ?? {}
  const recienIdx = (p) => recien.indexOf(p._id)
  const conBloques = elegidos.length > 0 || fase !== "idle"

  return (
    <div className={`grupo ${abierto ? "abierto" : ""}`}>
      <button className="grupo-fila" onClick={onToggle} aria-expanded={abierto}>
        <Icon name={abierto ? "chevronDown" : "chevronRight"} size={14} />
        <strong>{nombre}</strong>
        <span className="muted">{miembros.length} {miembros.length === 1 ? "producto" : "productos"}</span>
        {columnas[0] && <span className="grupo-precio-resumen">{columnas[0].label}: {columnas[0].unico != null ? fmtMoney(columnas[0].unico) : "precios distintos"}</span>}
      </button>

      {abierto && (
        <MotionConfig reducedMotion="user">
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
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); aplicar(c) } }} />
                  <button className="btn btn-wine btn-sm" disabled={ocupado} onClick={() => aplicar(c)}>Aplicar a todo el grupo</button>
                </div>
              ))}
            </div>
          )}

          <div className="grupo-tabla-envoltura" ref={tablaRef}>
            <AnimatePresence>{sacando && <SacarANube key={sacando.p._id} {...sacando} />}</AnimatePresence>
            <AnimatePresence>
              {recien.length > 0 && (
                <motion.div className="grupo-nube-tabla" key="nube-tabla"
                  initial={{ opacity: 0, y: -18, scale: 0.6 }}
                  animate={{ opacity: 1, y: 0, scale: 1, transition: { type: "spring", stiffness: 260, damping: 18 } }}
                  exit={{ opacity: 0, y: -12, scale: 0.8, transition: { duration: 0.3, ease: EASE_IN } }}>
                  <Nube size={26} conPalomita />
                  <span>{recien.length === 1 ? "1 producto agregado" : `${recien.length} productos agregados`}</span>
                </motion.div>
              )}
            </AnimatePresence>
            <table className="table tarjetas-movil grupo-tabla">
              <thead>
                <tr><th>Código</th><th>Producto</th><th className="num">Centro</th><th className="num">Repostero</th><th className="num">Bodega</th><th>Precios</th><th></th></tr>
              </thead>
              <tbody>
                {miembros.length === 0 && <tr><td colSpan={7} className="muted">Sin productos todavía: búscalos abajo para agregarlos.</td></tr>}
                {miembros.map(p => {
                  const i = recienIdx(p)
                  return (
                    <motion.tr key={p._id} layout="position" className={[i >= 0 ? "grupo-fila-nueva" : "", sacando?.p._id === p._id ? "grupo-fila-saliendo" : ""].join(" ").trim()}
                      initial={i >= 0 ? { opacity: 0, y: -16 } : false}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.45, ease: EASE_OUT, delay: i >= 0 ? 0.35 + Math.min(i, 20) * 0.06 : 0, layout: { duration: 0.45, ease: EASE_IN_OUT } }}>
                      <td data-label="Código" className="mono">{p.sku}</td>
                      <td data-label="Producto">{p.name}</td>
                      <td data-label="Centro" className="num">{fmtNum(stock(p).centro ?? 0)}</td>
                      <td data-label="Repostero" className="num">{fmtNum(stock(p).repostero ?? 0)}</td>
                      <td data-label="Bodega" className="num">{fmtNum(stock(p).bodega ?? 0)}</td>
                      <td data-label="Precios">
                        <div className="grupo-precios-celda">
                          {presActivas(p).map(x => <span key={x.id ?? x.label}>{x.label} {fmtMoney(Number(x.precio) || 0)}</span>)}
                        </div>
                      </td>
                      <td className="grupo-acciones">
                        <button className="btn btn-ghost btn-sm" onClick={() => onEditar?.(p)} title="Cambiar solo este producto">Editar</button>
                        <button className="btn btn-ghost btn-sm" disabled={ocupado || !!sacando} onClick={(e) => sacar(p, e)} title="Sacar del grupo (no se borra)">Sacar</button>
                      </td>
                    </motion.tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <LayoutGroup id={`grupo-${clave(nombre)}`}>
            <div className="grupo-agregar">
              {/* Solo se reacomoda durante la subida: al terminar, la tabla crece arriba y no debe arrastrarlo */}
              <motion.div layout={fase !== "idle"} transition={REACOMODO} className="grupo-buscar">
                <input placeholder="Agregar productos: busca y marca varios…" value={buscar} onChange={e => setBuscar(e.target.value)} disabled={fase !== "idle"} />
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
                      <motion.span key={p._id} layoutId={`gm-${p._id}`} className="grupo-chip"
                        initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }}
                        transition={{ type: "spring", stiffness: 320, damping: 26 }}>
                        {p.name}
                        <button onClick={() => alternar(p)} title="Quitar de la selección" aria-label={`Quitar ${p.name}`}><Icon name="x" size={10} /></button>
                      </motion.span>
                    ))}
                    <button className="btn btn-wine btn-sm" disabled={fase !== "idle"} onClick={agregarElegidos}>
                      <Icon name="plus" size={13} /> {`Agregar ${elegidos.length} al grupo`}
                    </button>
                    <button className="btn btn-ghost btn-sm" disabled={fase !== "idle"} onClick={() => setElegidos([])}>Limpiar</button>
                  </div>
                )}
              </motion.div>

              <AnimatePresence initial={false} mode="popLayout">
                {conBloques && fase !== "nube" && fase !== "cerrando" && (
                  <motion.div key="medio" layout transition={REACOMODO} className="grupo-bloque grupo-bloque-medio"
                    initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.4, ease: EASE_IN_OUT } }}>
                    <div className="grupo-bloque-titulo">Subiendo {cola.length > 0 ? `(${cola.length})` : ""}</div>
                    {cola.length === 0 && fase === "idle" && <p className="grupo-bloque-vacio">Aquí se van subiendo uno por uno</p>}
                    <div className="grupo-bloque-lista">
                      {cola.map(({ p, estado }) => (
                        <motion.div key={p._id} layoutId={`gm-${p._id}`} className={`grupo-item ${estado}`}
                          transition={{ type: "spring", stiffness: 260, damping: 26 }}>
                          <span className="grupo-item-icono">{estado === "subiendo" ? <span className="grupo-giro" /> : <span className="grupo-punto" />}</span>
                          <span className="grupo-item-nombre">{p.name}</span>
                        </motion.div>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <AnimatePresence initial={false}>
                {conBloques && (
                  <motion.div key="listos" layout className={`grupo-bloque grupo-bloque-listos ${fase === "nube" || fase === "cerrando" ? "en-nube" : ""}`}
                    initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}
                    transition={REACOMODO}>
                    <motion.div layout="position" transition={REACOMODO} className="grupo-bloque-titulo">{fase === "nube" ? "Guardando en la nube" : `Listos ${listos.length ? `(${listos.length})` : ""}`}</motion.div>
                    {listos.length === 0 && fase === "idle" && <p className="grupo-bloque-vacio">Aquí llegan con su palomita</p>}
                    {fase === "nube"
                      ? <SubidaNube items={listos} onFin={() => { finNube.current?.(); finNube.current = null }} reduce={reduce} />
                      : (
                        <div className="grupo-bloque-lista">
                          {listos.map(p => (
                            <motion.div key={p._id} layoutId={`gm-${p._id}`} layout="position" className="grupo-item listo"
                              transition={fase === "cerrando" ? REACOMODO : { type: "spring", stiffness: 260, damping: 26 }}>
                              <motion.span className="grupo-item-icono ok" initial={{ scale: 0 }} animate={{ scale: 1 }}
                                transition={{ type: "spring", stiffness: 420, damping: 16, delay: 0.15 }}>
                                <Icon name="check" size={11} />
                              </motion.span>
                              <span className="grupo-item-nombre">{p.name}</span>
                            </motion.div>
                          ))}
                        </div>
                      )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </LayoutGroup>
        </div>
        </MotionConfig>
      )}
    </div>
  )
}

// Todo lo de "Listos" sube a una nube; la nube baja al centro y, con media
// vuelta, se transforma en un círculo verde con la palomita (la nube se va).
// Avisa con onFin cuando terminó, para seguir con la tabla.
function SubidaNube({ items, onFin, reduce }) {
  const [paso, setPaso] = useState("subir")   // subir | centro | circulo
  const fin = useRef(onFin)
  fin.current = onFin
  useEffect(() => {
    // 0.7 s para acomodarse bajo la nube + lo que tardan en subir
    const subir = reduce ? 0 : 1250 + Math.min(items.length, 20) * 55
    const t = [
      setTimeout(() => setPaso("centro"), subir),
      setTimeout(() => setPaso("circulo"), subir + (reduce ? 0 : 450)),
      setTimeout(() => fin.current?.(), subir + (reduce ? 300 : 1750)),
    ]
    return () => t.forEach(clearTimeout)
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  const morfo = { duration: 0.75, ease: EASE_IN_OUT }
  const esCirculo = paso === "circulo"
  return (
    <div className="grupo-nube-escena">
      <motion.div className="grupo-nube-grande"
        initial={{ opacity: 0, scale: 0.4, y: 0 }}
        animate={{ opacity: 1, scale: 1, y: paso === "subir" ? 0 : 70 }}
        transition={{ opacity: { duration: 0.3 }, scale: { type: "spring", stiffness: 240, damping: 18 }, y: { duration: 0.5, ease: EASE_OUT } }}>
        <div className="grupo-morfo">
          <motion.div className="grupo-morfo-capa"
            animate={esCirculo ? { rotate: 160, scale: 0.4, opacity: 0 } : { rotate: 0, scale: 1, opacity: 1 }}
            transition={morfo}>
            <Nube size={64} />
          </motion.div>
          <motion.div className="grupo-morfo-capa"
            initial={false}
            animate={esCirculo ? { rotate: 0, scale: 1, opacity: 1 } : { rotate: -160, scale: 0.4, opacity: 0 }}
            transition={{ ...morfo, delay: esCirculo ? 0.1 : 0 }}>
            <svg width="58" height="58" viewBox="0 0 58 58" aria-hidden="true">
              <circle cx="29" cy="29" r="27" fill="var(--ok, #1f9d55)" />
              <motion.path d="M17 30l8 8 16-17" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"
                initial={{ pathLength: 0, opacity: 0 }}
                animate={esCirculo ? { pathLength: 1, opacity: 1 } : { pathLength: 0, opacity: 0 }}
                transition={{ duration: 0.4, ease: EASE_OUT, delay: esCirculo ? 0.7 : 0 }} />
            </svg>
          </motion.div>
        </div>
      </motion.div>
      <div className="grupo-nube-items">
        {items.map((p, i) => (
          // Afuera: se desliza de la lista a su lugar bajo la nube (mismo
          // layoutId). Adentro: ya acomodado, sube y se mete a la nube.
          <motion.div key={p._id} layoutId={`gm-${p._id}`} layout="position" className="grupo-nube-item" transition={REACOMODO}>
            <motion.div className="grupo-item listo"
              initial={{ opacity: 1, y: 0, scale: 1 }}
              animate={{ opacity: 0, y: -(48 + i * 34), scale: 0.3 }}
              transition={{ duration: 0.55, ease: EASE_IN, delay: 0.75 + Math.min(i, 20) * 0.055 }}>
              <span className="grupo-item-icono ok"><Icon name="check" size={11} /></span>
              <span className="grupo-item-nombre">{p.name}</span>
            </motion.div>
          </motion.div>
        ))}
      </div>
    </div>
  )
}

// La fila que se saca se despega, vuela en arco a la nube y en el camino se
// encoge hasta volverse un bote de basura; la nube se la traga, rebota,
// dibuja un "−" y se va flotando.
function SacarANube({ p, x, y, w, h, cx, cy }) {
  const tx = cx - 22, ty = cy - 22
  // arco: sube un poco por encima de la línea recta entre la fila y la nube
  const midX = (x + w / 2 + cx) / 2, midY = ty - 18
  const T = [0, 0.2, 0.55, 0.85, 1]
  const vuelo = { duration: 1.7, times: T, ease: "easeInOut" }
  const [paso, setPaso] = useState("llega")      // llega | traga | sale
  useEffect(() => {
    const t = [setTimeout(() => setPaso("traga"), 1550), setTimeout(() => setPaso("sale"), 2450)]
    return () => t.forEach(clearTimeout)
  }, [])
  return (
    <div className="sacar-escena" aria-hidden="true">
      <motion.div className="sacar-fantasma"
        initial={{ x, y, width: w, height: h, opacity: 1 }}
        animate={{
          x: [x, x + 6, midX, tx, tx],
          y: [y, y - 8, midY, ty, ty],
          width: [w, Math.min(w, 280), 60, 44, 44],
          height: [h, 40, 44, 44, 44],
          rotate: [0, -1.5, 8, -6, 0],
          scale: [1, 1.03, 1, 0.9, 0],
          opacity: [1, 1, 1, 1, 0],
        }}
        transition={vuelo}>
        <motion.span className="sacar-rojo" animate={{ opacity: [0, 0, 1, 1, 1] }} transition={vuelo} />
        <motion.span className="sacar-texto" animate={{ opacity: [1, 1, 0, 0, 0] }} transition={vuelo}>
          <span className="mono">{p.sku}</span> {p.name}
        </motion.span>
        <motion.span className="sacar-bote" animate={{ opacity: [0, 0, 1, 1, 1], scale: [0.4, 0.4, 1, 1.05, 1] }} transition={vuelo}>
          <Icon name="trash" size={18} />
        </motion.span>
      </motion.div>

      <div className="sacar-nube-fila" style={{ top: cy - 22 }}>
        <motion.div className="sacar-nube"
          initial={{ opacity: 0, scale: 0.3, y: 8 }}
          animate={paso === "llega" ? { opacity: 1, scale: 1, y: 0 }
            : paso === "traga" ? { opacity: 1, scale: [1, 1.22, 0.9, 1.04, 1], y: 0 }
            : { opacity: 0, scale: 0.9, y: -16 }}
          transition={paso === "llega" ? { type: "spring", stiffness: 260, damping: 18 }
            : paso === "traga" ? { duration: 0.55, ease: "easeOut" }
            : { duration: 0.4, ease: EASE_IN }}>
          <svg width="56" height="42" viewBox="0 0 64 48">
            <path d="M18 44h30a12 12 0 0 0 1.6-23.9A17 17 0 0 0 17.2 16 14 14 0 0 0 18 44z"
              fill="var(--bg-elev)" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
            <motion.path d="M24 31h16" fill="none" stroke="var(--err, #c0392b)" strokeWidth="4.5" strokeLinecap="round"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={paso === "llega" ? { pathLength: 0, opacity: 0 } : { pathLength: 1, opacity: 1 }}
              transition={{ duration: 0.3, ease: EASE_OUT, delay: 0.15 }} />
          </svg>
        </motion.div>
        <motion.span className="sacar-aviso"
          initial={{ opacity: 0, x: -6 }}
          animate={paso === "traga" ? { opacity: 1, x: 0 } : { opacity: 0, x: paso === "sale" ? 6 : -6 }}
          transition={{ duration: 0.3, ease: EASE_OUT, delay: paso === "traga" ? 0.2 : 0 }}>
          Salió del grupo
        </motion.span>
      </div>
    </div>
  )
}

function Nube({ size = 24, conPalomita = false }) {
  return (
    <svg className="grupo-nube-svg" width={size} height={size * 0.75} viewBox="0 0 64 48" aria-hidden="true">
      <path d="M18 44h30a12 12 0 0 0 1.6-23.9A17 17 0 0 0 17.2 16 14 14 0 0 0 18 44z"
        fill="var(--bg-elev)" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
      <AnimatePresence>
        {conPalomita && (
          <motion.path key="ok" d="M23 29l7 7 13-14" fill="none" stroke="var(--ok, #1f9d55)" strokeWidth="4.5"
            strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} transition={{ duration: 0.45, ease: EASE_OUT }} />
        )}
      </AnimatePresence>
    </svg>
  )
}
