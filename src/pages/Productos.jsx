import { useState, useEffect, useMemo, useRef } from "react"
import Icon from "../components/Icon"
import { NubeActualizado } from "../components/PrecioEditable"

const MESES_C = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]
const textoCorto = (m) => {
  const [, mes, dia] = String(m.fecha ?? "").split("-")
  const cuando = mes ? `${Number(dia)} ${MESES_C[Number(mes) - 1]}${m.hora ? ` ${m.hora}` : ""}` : ""
  const pesos = (n) => `${Number(n || 0).toFixed(2)}`
  return [cuando, m.por, m.nuevo != null ? `${m.antes > 0 ? pesos(m.antes) : "sin precio"} → ${pesos(m.nuevo)}` : null].filter(Boolean).join(" · ")
}
import Modal from "../components/Modal"
import { getCatalogo, patchProducto, postProducto, getNextCodigo, deleteProducto, subirImagenProducto, getProductosPendientes, resolverPendiente, asignarCodigo, postMovimiento } from "../api"
import { fmtMoney, fmtNum, fmtBase, exportCSV, tipoLabel } from "../utils"
import { TIPOS_CONFIG, TIPOS_LISTA, SUCURSALES } from "../data"
import { TableSkeleton } from "../components/Skeleton"
import ProductoVista from "../components/ProductoVista"
import { useComparador, MAX_COMPARAR } from "../components/Comparador"
import Select from "../components/Select"
import AjusteStock from "../components/AjusteStock"
import InventarioInicial, { unidadesCaptura, baseCapturada } from "../components/InventarioInicial"
import CampoImagen from "../components/CampoImagen"
import { coincide } from "../buscar"
import GruposPanel from "../components/GruposPanel"

const emptyForm = {
  sku: "", tipo: "", name: "", marca: "", min: 5,
  costo: "", facturable: true, proveedor: "", invMaximo: "", codigoBarras: "", grupo: "",
  // "" = la del tipo (bolsas en gramos, vasos en piezas…); "pieza" o "gramo"
  // si este producto se cuenta distinto que los demás de su tipo
  unidadBase: "",
  // ¿Se pesa en la báscula al venderlo? "" = lo normal (lo que va en gramos sí)
  bascula: "",
}

// Caja o bulto armado con paquetes: su precio normal es la suma de los
// paquetes (20 paq × $25 = $500). El precio real, con el descuento que se le
// hace a quien se lleva la caja, va en el de mayoreo.
const precioCajaAuto = (p, lista) => {
  if (!(p.nivel === "caja" || p.nivel === "bulto")) return null
  const n = parseInt(p.contieneN) || 0
  const pp = parseFloat(lista.find(x => x.id === p.contienePres)?.precio)
  return n > 0 && pp > 0 ? Math.round(n * pp * 100) / 100 : null
}
// Las cajas que siguen en automático toman la suma de sus paquetes
const recalcCajas = (lista) => lista.map(p => {
  const a = precioCajaAuto(p, lista)
  return a != null && p.precioAuto !== false ? { ...p, precio: String(a) } : p
})

// Genera un id único para presentaciones adicionales (multiPaq)
function genPresId(base, presentaciones) {
  let n = 2
  while (presentaciones.find(p => p.id === `${base}_${n}`)) n++
  return `${base}_${n}`
}

function buildPresFromTipo(tipoId) {
  const cfg = TIPOS_CONFIG[tipoId]
  if (!cfg) return []
  return cfg.presentaciones.map(p => ({ ...p, precio: "", codigoBarras: "" }))
}

// editarSku: modo "solo editor" (se abre desde Ventas o Venta rápida sobre la
// nota). Muestra únicamente la ventana de editar ese producto; al cerrar o
// guardar avisa con onCerrarEditor(guardado) y la nota sigue igual.
// Una presentación sin nivel (hecha a mano en la base o por una versión vieja
// de Tianguis IA) no cuenta como paquete ni caja en el inventario
const nivelSupuesto = (x) => Number(x.factor) === 1 ? "pieza"
  : /\bbulto/i.test(x.label ?? "") ? "bulto"
  : /\bcaja/i.test(x.label ?? "") ? "caja"
  : x.factor == null ? "gramo" : "paquete"

export default function ProductosPage({ addToast, user, sucursalActiva, editarSku, onCerrarEditor }) {
  const [productos, setProductos] = useState([])
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState(null)
  const [search, setSearch]       = useState("")
  // Llegando desde Pendientes: solo los productos de ese pendiente
  const [filtroSkus, setFiltroSkus] = useState(() => {
    if (editarSku) return null
    try { const f = JSON.parse(sessionStorage.getItem("elt_filtro_skus") || "null"); return f?.skus?.length ? f : null } catch { return null }
  })
  // Se lee una sola vez: al volver a Productos por el menú ya no filtra
  useEffect(() => { if (!editarSku) sessionStorage.removeItem("elt_filtro_skus") }, [])
  const [tipoFiltro, setTipoFiltro] = useState("all")
  const [factF, setFactF]         = useState("todos")
  const [fotoF, setFotoF]         = useState("todas")
  const [precioF, setPrecioF]     = useState("todos")   // todos · act (precio actualizado en ventas) · sin
  const [estadoF, setEstadoF]     = useState("todos")   // todos · ok · low · out (stock total, como la columna Estado)
  const [editing, setEditing]     = useState(null)
  const [showNew, setShowNew]     = useState(false)
  const [invAbierto, setInvAbierto] = useState(false)
  // Inventario capturado al dar de alta: { centro: { cant, uni }, … }
  const [invNuevo, setInvNuevo] = useState({})
  // Un producto nuevo no tiene dónde colgar la foto hasta crearse
  const [imagenPendiente, setImagenPendiente] = useState(null)
  const [form, setForm]           = useState(emptyForm)
  // Vendidos sin código que esperan darse de alta (ver Ventas › Sin código)
  const [pendientes, setPendientes] = useState([])
  const [verPendientes, setVerPendientes] = useState(!filtroSkus)   // cerrado si vienes de un pendiente del equipo
  const [verGrupos, setVerGrupos] = useState(false)
  const [registrando, setRegistrando] = useState(null)   // pendiente que se está dando de alta
  const registrandoRef = useRef(null)
  useEffect(() => { registrandoRef.current = registrando }, [registrando])
  const [presentaciones, setPresentaciones] = useState([])
  const [saving, setSaving]       = useState(false)
  const [inline, setInline]       = useState(null)
  const [vistaRapida, setVista]   = useState(null)
  const cmp = useComparador()
  const [page, setPage]           = useState(1)
  const PAGE_SIZE = 100

  const setF = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  // ── Inline price edit ─────────────────────────────────
  const startInline = (p, field) => setInline({ id: p._id, field, value: String(p[field] ?? "") })
  const commitInline = async () => {
    if (!inline) return
    try {
      await patchProducto(inline.id, { [inline.field]: Number(inline.value) || 0 })
      setProductos((prev) => prev.map((p) => p._id === inline.id ? { ...p, [inline.field]: Number(inline.value) || 0 } : p))
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    setInline(null)
  }
  const inlineCell = (p, field, fmtFn) => {
    if (inline?.id === p._id && inline?.field === field) {
      return (
        <input autoFocus type="number" step="0.01" value={inline.value}
          onChange={(e) => setInline((s) => ({ ...s, value: e.target.value }))}
          onBlur={commitInline}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitInline() }; if (e.key === "Escape") setInline(null) }}
          style={{ width: 80, textAlign: "right", fontSize: 12, padding: "2px 4px" }}
        />
      )
    }
    return (
      <span title="Clic para editar" style={{ cursor: "pointer", borderBottom: "1px dashed var(--border)" }}
        onClick={() => startInline(p, field)}>
        {p[field] > 0 ? fmtFn(p[field]) : <span className="muted">—</span>}
      </span>
    )
  }

  // ── Abrir modal ───────────────────────────────────────
  const openEdit = (p) => {
    setEditing(p)
    setForm({
      sku: p.sku, tipo: p.tipo, name: p.name, marca: p.marca,
      min: p.min, costo: p.costo || "", facturable: p.facturable !== false,
      proveedor: p.proveedor || "", invMaximo: p.invMaximo || "",
      codigoBarras: p.codigoBarras || "",
      grupo: p.grupo || "",
      unidadBase: p.unidadBase || "",
      bascula: p.bascula || "",
    })
    const pres = Array.isArray(p.presentaciones) && p.presentaciones.length
      ? p.presentaciones.map(x => ({
          ...x,
          nivel:         x.nivel || nivelSupuesto(x),
          activo:        x.activo !== false ? true : false,
          precio:        String(x.precio ?? ""),
          codigoBarras:  x.codigoBarras ?? "",
          mayoreo:       x.mayoreo ?? false,
          precioMayoreo: x.precioMayoreo ? String(x.precioMayoreo) : "",
          contieneN:     x.contieneN || "",
          contienePres:  x.contienePres || "",
        }))
      : buildPresFromTipo(p.tipo)
    // Una caja con un precio distinto a la suma de sus paquetes lo puso alguien a mano: se respeta
    setPresentaciones(pres.map(x => {
      const a = precioCajaAuto(x, pres)
      return a == null ? x : { ...x, precioAuto: !(parseFloat(x.precio) > 0) || Math.abs(parseFloat(x.precio) - a) < 0.005 }
    }))
  }

  const openNew = async () => {
    setShowNew(true)
    setForm(emptyForm)
    setInvNuevo({})
    setPresentaciones([])
    try {
      const { next } = await getNextCodigo()
      const sku = String(next).padStart(4, "0")
      setForm(f => ({ ...f, sku, codigoBarras: f.codigoBarras || (registrandoRef.current ? sku : "") }))
    } catch {}
  }
  const closeModal = (guardado = false) => {
    setEditing(null); setShowNew(false); setInvAbierto(false); setInvNuevo({}); setImagenPendiente(null); setRegistrando(null)
    if (editarSku) onCerrarEditor?.(guardado === true)
  }

  const [confirmDel, setConfirmDel] = useState(null)
  const [deleting, setDeleting]     = useState(false)

  const handleDelete = async () => {
    if (!confirmDel) return
    setDeleting(true)
    try {
      await deleteProducto(confirmDel._id)
      addToast({ kind: "ok", msg: `"${confirmDel.name}" eliminado` })
      setProductos(prev => prev.filter(x => x._id !== confirmDel._id))
      setConfirmDel(null)
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setDeleting(false) }
  }

  // ── Cargar ────────────────────────────────────────────
  const cargar = async () => {
    setLoading(true); setError(null)
    try { setProductos(await getCatalogo()) }
    catch (err) { setError(err.message) }
    finally { setLoading(false) }
  }
  useEffect(() => { cargar() }, [])
  // Modo solo editor: en cuanto llega el catálogo se abre el producto
  const abiertoRef = useRef(false)
  useEffect(() => {
    if (!editarSku || abiertoRef.current || loading) return
    const p = productos.find(x => x.sku === editarSku)
    abiertoRef.current = true
    if (p) openEdit(p)
    else { addToast({ kind: "warn", msg: "Ese producto no está en el catálogo" }); onCerrarEditor?.(false) }
  }, [editarSku, loading, productos])
  // Recarga sin la pantalla de carga: lo usan los grupos para no cerrarse
  const recargarCatalogo = async () => {
    try { setProductos(await getCatalogo()) } catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  // Solo gerencia y dirección la ven: el servidor responde 403 a los demás y
  // entonces simplemente no aparece la sección.
  const cargarPendientes = () => getProductosPendientes().then(l => { setPendientes(l); return l }).catch(() => { setPendientes([]); return [] })
  const pendRef = useRef(null)
  // Desde la campanita: se abre la lista y el pendiente elegido, listo para
  // darlo de alta. Sirve también si Productos ya estaba abierto.
  useEffect(() => {
    const abrir = async () => {
      const clave = sessionStorage.getItem("elt_ir_pendiente")
      const lista = await cargarPendientes()
      if (!clave) return
      sessionStorage.removeItem("elt_ir_pendiente")
      setVerPendientes(true)
      setTimeout(() => pendRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100)
      const p = lista.find(x => x.clave === clave)
      if (p) setVinculando({ pend: p, busca: "", prod: null, codigo: "" })
    }
    abrir()
    window.addEventListener("elt-ir-pendiente", abrir)
    return () => window.removeEventListener("elt-ir-pendiente", abrir)
  }, [])
  const verListaPendientes = () => {
    setVerPendientes(true)
    setTimeout(() => pendRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50)
  }

  // Un pendiente que en realidad ya existe en el catálogo: se liga a ese
  // producto (las ventas quedan registradas a su código) y, si se escanea,
  // se le guarda el código de barras.
  const [vinculando, setVinculando] = useState(null)   // { pend, busca, prod, codigo, guardando }
  const candidatosVinculo = useMemo(() => {
    if (!vinculando) return []
    const q = vinculando.busca || vinculando.pend.nombre
    return productos.filter(p => coincide(q, p.name, p.sku)).slice(0, 8)
  }, [vinculando, productos])
  const guardarVinculo = async () => {
    const v = vinculando
    if (!v?.prod) return addToast({ kind: "err", msg: "Elige a qué producto corresponde" })
    setVinculando({ ...v, guardando: true })
    try {
      const codigo = v.codigo.trim()
      if (codigo) await asignarCodigo(v.prod._id, { codigo })
      await resolverPendiente({ clave: v.pend.clave, sku: v.prod.sku })
      addToast({ kind: "ok", msg: `"${v.pend.nombre}" quedó como ${v.prod.name}${codigo ? ` con código ${codigo}` : ""}` })
      setVinculando(null)
      cargarPendientes(); recargarCatalogo?.()
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
      setVinculando({ ...v, guardando: false })
    }
  }

  const registrarPendiente = async (pend) => {
    registrandoRef.current = pend
    setRegistrando(pend)
    await openNew()
    setForm(f => ({ ...f, name: pend.nombre }))
  }

  const descartarPendiente = async (pend) => {
    try {
      await resolverPendiente({ clave: pend.clave, descartar: true })
      addToast({ kind: "ok", msg: `"${pend.nombre}" quitado de pendientes` })
      cargarPendientes()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  // Tras un movimiento de stock: refresca el catálogo y el producto abierto,
  // sin tocar el formulario para no perder lo que se esté capturando.
  const refrescarStock = async () => {
    try {
      const lista = await getCatalogo()
      setProductos(lista)
      setEditing(e => e ? (lista.find(p => p._id === e._id) ?? e) : e)
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
  }

  // ── Filtros ───────────────────────────────────────────
  const tipos = useMemo(() => {
    const set = new Set(productos.map((p) => p.tipo).filter(Boolean))
    return [{ id: "all", name: "Todos" }, ...[...set]
      .map((t) => ({ id: t, name: tipoLabel(t, TIPOS_CONFIG) }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"))]
  }, [productos])

  const gruposNombres = useMemo(() => {
    const m = new Map()
    for (const p of productos) { const g = String(p.grupo ?? "").trim(); if (g && !m.has(g.toLowerCase())) m.set(g.toLowerCase(), g) }
    return [...m.values()].sort((a, b) => a.localeCompare(b, "es"))
  }, [productos])

  // Producto nuevo dentro de un grupo (p. ej. una medida que no tenía código):
  // se copian tipo, presentaciones y precios de un producto del grupo.
  const baseDelGrupo = useMemo(() => {
    const g = String(form.grupo ?? "").trim().toLowerCase()
    return g ? productos.find(p => String(p.grupo ?? "").trim().toLowerCase() === g) ?? null : null
  }, [form.grupo, productos])
  const copiarDelGrupo = () => {
    const b = baseDelGrupo
    if (!b) return
    setForm(f => ({ ...f, tipo: b.tipo, unidadBase: b.unidadBase || "", marca: f.marca || b.marca || "", proveedor: f.proveedor || b.proveedor || "", costo: f.costo || b.costo || "", facturable: b.facturable !== false }))
    setPresentaciones((b.presentaciones ?? []).map(x => ({
      ...x,
      activo:        x.activo !== false,
      precio:        String(x.precio ?? ""),
      codigoBarras:  "",
      mayoreo:       x.mayoreo ?? false,
      precioMayoreo: x.precioMayoreo ? String(x.precioMayoreo) : "",
      contieneN:     x.contieneN || "",
      contienePres:  x.contienePres || "",
    })))
    addToast({ kind: "ok", msg: `Copiado de ${b.name}: revisa el nombre y el código de barras` })
  }

  // La marca más reciente de los precios que se actualizaron (en Ventas,
  // Venta rápida, Productos o con Tianguis IA): la nube de "actualizado".
  const ultimaMarca = (p) => Object.values(p.preciosActualizados ?? {})
    .filter(m => m && m.fecha)
    .sort((a, b) => `${b.fecha} ${b.hora ?? ""}`.localeCompare(`${a.fecha} ${a.hora ?? ""}`))[0] ?? null
  const totalActualizados = useMemo(() => productos.filter(p => ultimaMarca(p)).length, [productos])

  // Mismo criterio que la columna Estado: el stock de las tres sucursales junto
  const estadoDe = (p) => {
    const total = (p.stock?.centro ?? 0) + (p.stock?.repostero ?? 0) + (p.stock?.bodega ?? 0)
    return total <= 0 ? "out" : total < p.min ? "low" : "ok"
  }
  const conteoEstados = useMemo(() => {
    const c = { ok: 0, low: 0, out: 0 }
    productos.forEach(p => { c[estadoDe(p)]++ })
    return c
  }, [productos])

  const filtered = useMemo(() => {
    const soloSkus = filtroSkus ? new Set(filtroSkus.skus) : null
    const lista = productos.filter((p) => {
      if (soloSkus && !soloSkus.has(p.sku)) return false
      if (estadoF !== "todos" && estadoDe(p) !== estadoF) return false
      if (precioF === "act" && !ultimaMarca(p)) return false
      if (precioF === "sin" && ultimaMarca(p)) return false
      if (tipoFiltro !== "all" && p.tipo !== tipoFiltro) return false
      if (factF === "si" && !p.facturable) return false
      if (factF === "no" && p.facturable) return false
      if (fotoF === "con" && !p.imagen) return false
      if (fotoF === "sin" && p.imagen) return false
      if (search) {
        const q = search.toLowerCase()
        const match = coincide(q, p.name, p.sku, p.tipo, p.codigoBarras, p.marca)
          || (p.codigoBarras ?? "").includes(search)
        if (!match) return false
      }
      return true
    })
    // Actualizados: el último cambio primero, para ver qué se movió hoy
    if (precioF === "act") {
      const llave = (p) => { const m = ultimaMarca(p); return `${m.fecha} ${m.hora ?? ""}` }
      lista.sort((a, b) => llave(b).localeCompare(llave(a)))
    }
    return lista
  }, [productos, search, tipoFiltro, factF, fotoF, precioF, estadoF, filtroSkus])

  // Avance de fotos: cuenta dentro del tipo elegido, para poder ir por tandas
  // ("Contenedores: 12 de 35 con foto")
  const avanceFotos = useMemo(() => {
    const base = tipoFiltro === "all" ? productos : productos.filter(p => p.tipo === tipoFiltro)
    return { con: base.filter(p => p.imagen).length, total: base.length }
  }, [productos, tipoFiltro])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const paged      = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  useMemo(() => setPage(1), [search, tipoFiltro, factF, fotoF, precioF, estadoF])

  // ── Cambio de tipo ────────────────────────────────────
  const handleTipoChange = (nuevoTipo) => {
    const cfg = TIPOS_CONFIG[nuevoTipo]
    const pend = registrandoRef.current
    setForm(f => ({
      ...f,
      tipo: nuevoTipo,
      unidadBase: cfg?.unidadBase ?? "pieza",
      name: pend
        ? (cfg?.prefijo && !pend.nombre.startsWith(cfg.prefijo) ? `${cfg.prefijo} ${pend.nombre}` : pend.nombre)
        : cfg ? (cfg.prefijo ? cfg.prefijo + " " : "") : f.name,
    }))
    // Al registrar un pendiente, la pieza arranca con el precio al que se vendió
    let puesto = false
    setPresentaciones(cfg ? cfg.presentaciones.map(p => {
      if (pend && !puesto && (p.nivel === "pieza" || Number(p.factor) === 1)) { puesto = true; return { ...p, precio: String(pend.ultimoPrecio) } }
      return { ...p, precio: "" }
    }) : [])
  }

  // ── Nombre con prefijo forzado ────────────────────────
  const handleNameChange = (e) => {
    const cfg = TIPOS_CONFIG[form.tipo]
    if (!cfg?.prefijo) { setForm(f => ({ ...f, name: e.target.value })); return }
    const prefijo = cfg.prefijo + " "
    const val = e.target.value
    if (!val.startsWith(prefijo)) {
      setForm(f => ({ ...f, name: prefijo }))
    } else {
      setForm(f => ({ ...f, name: val }))
    }
  }

  // ── Gestión de presentaciones ─────────────────────────
  const togglePres = (idx) => {
    setPresentaciones(prev => prev.map((p, i) => i === idx ? { ...p, activo: !p.activo } : p))
  }
  const setPresPrecio = (idx, val) => {
    setPresentaciones(prev => recalcCajas(prev.map((p, i) => {
      if (i !== idx) return p
      // Escribir el precio de una caja a mano la saca del automático
      const a = precioCajaAuto(p, prev)
      return { ...p, precio: val, ...(a != null ? { precioAuto: Math.abs((parseFloat(val) || 0) - a) < 0.005 } : {}) }
    })))
  }
  const usarPrecioCajaAuto = (idx) => {
    setPresentaciones(prev => recalcCajas(prev.map((p, i) => i === idx ? { ...p, precioAuto: true } : p)))
  }
  const setPresFactor = (idx, val) => {
    const num = parseInt(val, 10) || 1
    setPresentaciones(prev => prev.map((p, i) => i !== idx ? p : { ...p, factor: num }))
  }
  const setPresLabel = (idx, val) => {
    setPresentaciones(prev => prev.map((p, i) => i === idx ? { ...p, label: val } : p))
  }
  const setPresCodigoBarras = (idx, val) => {
    setPresentaciones(prev => prev.map((p, i) => i === idx ? { ...p, codigoBarras: val } : p))
  }
  const setPresMayoreo = (idx, val) => {
    setPresentaciones(prev => prev.map((p, i) => i === idx ? { ...p, precioMayoreo: val } : p))
  }
  // Orden de las presentaciones (así salen al vender): arrastrando la agarradera
  const [agarrada, setAgarrada]     = useState(null)
  const [arrastrando, setArrastrando] = useState(null)
  const moverPres = (de, a) => setPresentaciones(prev => {
    const l = [...prev]; const [x] = l.splice(de, 1); l.splice(a, 0, x); return l
  })

  const toggleMayoreo = (idx) => {
    setPresentaciones(prev => prev.map((p, i) => {
      if (i !== idx) return p
      const next = !p.mayoreo
      return { ...p, mayoreo: next, precioMayoreo: next ? (p.precioMayoreo || "") : "" }
    }))
  }

  // ── Caja/bulto: definir en términos de paquetes ───────
  const setPresContieneN = (idx, n) => {
    setPresentaciones(prev => prev.map((p, i) => {
      if (i !== idx) return p
      const paqPres  = prev.find(x => x.id === p.contienePres)
      const paqFac   = paqPres?.factor ?? 0
      const newN     = parseInt(n) || 0
      return { ...p, contieneN: newN || "", factor: newN > 0 && paqFac > 0 ? newN * paqFac : p.factor }
    }))
    setPresentaciones(prev => recalcCajas(prev))
  }
  const setPresContienePres = (idx, presId) => {
    setPresentaciones(prev => prev.map((p, i) => {
      if (i !== idx) return p
      const paqPres = prev.find(x => x.id === presId)
      const paqFac  = paqPres?.factor ?? 0
      const n       = parseInt(p.contieneN) || 0
      return { ...p, contienePres: presId, factor: n > 0 && paqFac > 0 ? n * paqFac : p.factor }
    }))
    setPresentaciones(prev => recalcCajas(prev))
  }

  const addPresType = (nivel) => {
    const DEFAULTS = {
      pieza:   { id: "pza",  label: "Pieza",   factor: 1  },
      paquete: { id: "paq",  label: "Paquete", factor: 50 },
      caja:    { id: "caja", label: "Caja",    factor: 100 },
      bulto:   { id: "bul",  label: "Bulto",   factor: 100 },
    }
    const d = DEFAULTS[nivel] ?? DEFAULTS.pieza
    const newId = genPresId(d.id, presentaciones)
    setPresentaciones(prev => {
      const newPres = {
        id: newId, label: d.label, factor: d.factor, nivel,
        activo: true, opcional: true, descuento: false, precio: "",
        libre: true, codigoBarras: "",
      }
      // Insertar antes de caja si es paquete
      if (nivel === "paquete") {
        const idxCaja = prev.findIndex(p => p.nivel === "caja" || p.nivel === "bulto")
        if (idxCaja >= 0) {
          const copy = [...prev]; copy.splice(idxCaja, 0, newPres); return copy
        }
      }
      return [...prev, newPres]
    })
  }

  const removePres = (idx) => {
    setPresentaciones(prev => prev.filter((_, i) => i !== idx))
  }

  // ── Guardar ───────────────────────────────────────────
  const saveModal = async () => {
    if (!form.name) return addToast({ kind: "err", msg: "El nombre es obligatorio" })
    if (!editing && !form.codigoBarras?.trim()) return addToast({ kind: "err", msg: "El código de barras es obligatorio" })
    const presActivas = presentaciones.filter(p => p.activo)
    if (presActivas.length === 0) return addToast({ kind: "err", msg: "Configura al menos una presentación activa" })
    // Las apagadas que ya tenía el producto se guardan apagadas (p. ej. una
    // que espera precio); las de la plantilla del tipo que nunca se usaron, no
    const yaTenia = new Set((editing?.presentaciones ?? []).map(x => String(x.id)))
    const aGuardar = presentaciones.filter(p => p.activo || yaTenia.has(String(p.id)))
    setSaving(true)
    try {
      const presPayload = aGuardar.map(p => ({
        id: p.id, label: p.label, factor: p.factor ?? null,
        nivel: p.nivel, precio: parseFloat(p.precio) || 0,
        activo: p.activo !== false,
        descuento: p.descuento || false,
        codigoBarras: p.codigoBarras?.trim() || "",
        mayoreo: p.mayoreo || false,
        precioMayoreo: p.mayoreo ? (parseFloat(p.precioMayoreo) || 0) : 0,
        ...(p.contieneN && p.contienePres
          ? { contieneN: parseInt(p.contieneN), contienePres: p.contienePres }
          : {}),
      }))
      const payload = {
        nombre: form.name, tipo: form.tipo, marca: form.marca,
        min: form.min, costo: form.costo,
        facturable: form.facturable,
        proveedor: form.proveedor || "",
        invMaximo: form.invMaximo ? Number(form.invMaximo) : 0,
        codigoBarras: form.codigoBarras?.trim() || "",
        grupo: form.grupo?.trim() || "",
        presentaciones: presPayload,
        // precio legacy = primera presentación activa con factor > 0
        precio: presActivas.find(p => p.factor)?.precio ? parseFloat(presActivas.find(p => p.factor).precio) : 0,
        piezasPorUnidad: presActivas.find(p => p.nivel === "pieza")?.factor ?? 1,
        unidadBase: unidad,
        bascula: form.bascula || "",
      }
      if (editing) { await patchProducto(editing._id, payload) }
      else {
        const creado = await postProducto({ sku: form.sku, ...payload })
        // El inventario capturado arriba entra como una entrada normal por
        // sucursal, con su desglose por empaque. El producto ya existe aunque
        // alguna falle: se avisa cuál, para capturarla después desde Editar.
        const capt = baseCapturada(invNuevo, unidadesCaptura(presActivas, unidad))
        const fallidas = []
        for (const [suc, { n, u }] of Object.entries(capt)) {
          const s = SUCURSALES.find(x => x.id === suc)
          await postMovimiento({
            tipo: "Entrada", producto_codigo: parseInt(form.sku, 10), sucursal: s?.short ?? suc,
            cantidad: n, nivel: u.nivel, factor: u.factor,
            descripcion: form.name, observaciones: "Inventario inicial (alta del producto)",
          }).catch(() => fallidas.push(s?.short ?? suc))
        }
        if (fallidas.length) addToast({ kind: "warn", msg: `El producto se creó, pero no se pudo registrar el inventario de ${fallidas.join(", ")}` })
        if (registrando) {
          // Cierra el pendiente; si no se capturó inventario, arranca en 100 por sucursal
          await resolverPendiente({ clave: registrando.clave, sku: form.sku, stockInicial: Object.keys(capt).length === 0 })
            .then((r) => addToast({ kind: "ok", msg: `Registrado con código ${form.sku}${r?.stockInicial ? " · inventario inicial 100 por sucursal" : ""}` }))
            .catch(() => addToast({ kind: "warn", msg: "El producto se creó, pero no se pudo quitar de pendientes" }))
          cargarPendientes()
        }
        if (imagenPendiente && creado?.id) {
          // El producto ya existe aunque la foto falle: se avisa y no se pierde lo demás
          await subirImagenProducto(creado.id, imagenPendiente).catch(() =>
            addToast({ kind: "warn", msg: "El producto se creó, pero la imagen no se pudo subir" }))
        }
      }
      addToast({ kind: "ok", msg: editing ? "Producto actualizado" : "Producto creado" })
      closeModal(true); if (!editarSku) cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setSaving(false) }
  }

  if (loading) return (
    <div className="page">
      <div className="page-header"><h1 className="page-title">Catálogo de productos</h1></div>
      <div className="card"><div className="card-body flush"><TableSkeleton rows={8} cols={6} /></div></div>
    </div>
  )
  if (error) return (
    <div className="page">
      <div className="page-header"><h1 className="page-title">Catálogo de productos</h1></div>
      <div className="ia-error" style={{ margin: 24 }}>
        <Icon name="alert" size={14} /> {error}
        <button className="btn btn-default btn-sm" style={{ marginLeft: 12 }} onClick={cargar}>Reintentar</button>
      </div>
    </div>
  )

  const cfg = TIPOS_CONFIG[form.tipo]
  // En qué se cuenta el stock de este producto: lo elegido en el formulario o,
  // si no, lo de su tipo
  const unidad = form.unidadBase || cfg?.unidadBase || "pieza"
  const esGramoF = unidad === "gramo"
  // Cambiar la unidad de un producto con existencias las volvería otra cosa
  // (100 piezas pasarían a ser 100 g): solo se permite con el stock en cero.
  const stockEditando = editing ? Object.values(editing.stock ?? {}).reduce((s, v) => s + (Number(v) || 0), 0) : 0
  const unidadBloqueada = !!editing && stockEditando !== 0
  // Presentaciones que pueden ser referenciadas por caja/bulto como "contiene N × paq"
  // ¿Se pesa? Lo elegido aquí o, si no se eligió, lo normal: lo que va en gramos sí
  const seBascula = form.bascula ? form.bascula === "si" : esGramoF
  const precioKiloForm = (() => {
    const det = presentaciones.find(x => x.id === "detalle" || (x.factor == null && x.nivel === "gramo"))
    if (parseFloat(det?.precio) > 0) return parseFloat(det.precio)
    const kilo = presentaciones.find(x => Number(x.factor) === 1000 && parseFloat(x.precio) > 0)
    return kilo ? parseFloat(kilo.precio) : 0
  })()
  const elegirBascula = (v) => {
    if (v === "no") return setForm(f => ({ ...f, bascula: "no" }))
    if (!esGramoF && unidadBloqueada) {
      return addToast({ kind: "warn", msg: "Este producto se cuenta en piezas y tiene inventario: déjalo en cero para pasarlo a kilaje" })
    }
    setForm(f => ({ ...f, bascula: "si", unidadBase: "gramo" }))
    // Para pesar hace falta el precio del kilo al detalle
    setPresentaciones(prev => prev.some(x => x.factor == null && x.nivel === "gramo") ? prev : [{
      id: "detalle", label: "Al detalle", factor: null, nivel: "gramo", activo: true, opcional: true, descuento: false,
      precio: String(prev.find(x => Number(x.factor) === 1000 && parseFloat(x.precio) > 0)?.precio ?? ""), codigoBarras: "",
    }, ...prev])
  }
  const availablePaqs = presentaciones.filter(p =>
    p.nivel === "paquete" || (p.nivel === "gramo" && p.factor >= 1000)
  )

  return (
    <div className={"page" + (editarSku ? " prod-solo-editor" : "")}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Catálogo de productos</h1>
          <p className="page-subtitle">{productos.length} productos · {productos.filter(p => p.facturable).length} facturables · {productos.filter(p => !p.facturable).length} sin factura</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={cargar}><Icon name="refresh" size={13} /> Actualizar</button>
          <button className={`btn btn-sm ${pendientes.length ? "btn-pendientes" : "btn-default"}`} onClick={verListaPendientes}
            title="Productos vendidos sin código que falta dar de alta">
            <Icon name="alert" size={13} /> Pendientes{pendientes.length ? ` (${pendientes.length})` : ""}
          </button>
          <button className="btn btn-default btn-sm" onClick={() => exportCSV(filtered.map((p) => ({
            Codigo: p.sku, Nombre: p.name, Tipo: p.tipo,
            Facturable: p.facturable ? "Sí" : "No", Costo: p.costo,
            StockCentro: p.stock.centro, StockRepostero: p.stock.repostero, StockBodega: p.stock.bodega,
          })), "catalogo.csv")}>
            <Icon name="download" size={13} /> Exportar CSV
          </button>
          <button className={`btn btn-sm ${verGrupos ? "btn-wine" : "btn-default"}`} onClick={() => setVerGrupos(v => !v)} aria-pressed={verGrupos}>
            <Icon name="box" size={13} /> Grupos{gruposNombres.length ? ` (${gruposNombres.length})` : ""}
          </button>
          <button data-atajo="nuevo" title="Nuevo producto (N)" className="btn btn-wine btn-sm" onClick={openNew}><Icon name="plus" size={13} /> Nuevo producto <kbd className="kbd kbd-atajo">N</kbd></button>
        </div>
      </div>

      {verGrupos && <GruposPanel productos={productos} addToast={addToast} onCambio={recargarCatalogo} onEditar={openEdit} />}

      {pendientes.length > 0 && (
        <div className="card pendientes-registro" ref={pendRef} style={{ marginBottom: 16, scrollMarginTop: 70 }}>
          <div className="card-body">
            <button className="pend-titulo" onClick={() => setVerPendientes(v => !v)} aria-expanded={verPendientes}>
              <Icon name="alert" size={15} />
              <strong>Vendidos sin registrar</strong>
              <span className="badge badge-neutral">{pendientes.length}</span>
              <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
                Se cobraron como “sin código” en Ventas. Regístralos para que tengan código e inventario.
              </span>
              <Icon name={verPendientes ? "chevronDown" : "chevronRight"} size={14} />
            </button>
            {verPendientes && (
              <table className="table tarjetas-movil" style={{ marginTop: 10 }}>
                <thead>
                  <tr><th>Nombre</th><th className="num">Veces</th><th className="num">Cantidad</th><th className="num">Último precio</th><th>Última venta</th><th></th></tr>
                </thead>
                <tbody>
                  {pendientes.map(p => (
                    <tr key={p.clave}>
                      <td data-label="Nombre" className="td-titulo">{p.nombre}</td>
                      <td data-label="Veces" className="num">{p.veces}</td>
                      <td data-label="Cantidad" className="num">{fmtNum(p.cantidad)}</td>
                      <td data-label="Último precio" className="num">{fmtMoney(p.ultimoPrecio)}</td>
                      <td data-label="Última venta" className="muted" title={p.folios.join(", ")}>{p.ultimaFecha?.slice(0, 10)} · {p.folios[p.folios.length - 1]}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button className="btn btn-wine btn-sm" onClick={() => registrarPendiente(p)} title="Darlo de alta como producto nuevo, con su código"><Icon name="plus" size={12} /> Registrar nuevo</button>
                        <button className="btn btn-default btn-sm" onClick={() => setVinculando({ pend: p, busca: "", prod: null, codigo: "" })} title="Ya está en el catálogo: ligarlo y ponerle su código de barras"><Icon name="barcode" size={12} /> Ya existe</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => descartarPendiente(p)} title="Fue algo de una sola vez: quitar de la lista">Descartar</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      <Modal
        open={!!vinculando}
        onClose={() => !vinculando?.guardando && setVinculando(null)}
        title={vinculando ? `¿Qué producto es «${vinculando.pend.nombre}»?` : ""}
        footer={<>
          <button className="btn btn-default" onClick={() => setVinculando(null)} disabled={vinculando?.guardando}>Cancelar</button>
          <button className="btn btn-default" onClick={() => { const p = vinculando.pend; setVinculando(null); registrarPendiente(p) }} disabled={vinculando?.guardando}>
            <Icon name="plus" size={13} /> No existe, registrarlo nuevo
          </button>
          <button className="btn btn-wine" onClick={guardarVinculo} disabled={!vinculando?.prod || vinculando?.guardando}>
            <Icon name="check" size={13} /> {vinculando?.guardando ? "Guardando…" : "Guardar"}
          </button>
        </>}
      >
        {vinculando && (
          <div className="vinculo">
            <p className="muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
              Vendido {vinculando.pend.veces} {vinculando.pend.veces === 1 ? "vez" : "veces"} sin código, último a {fmtMoney(vinculando.pend.ultimoPrecio)}. Si ya está en el catálogo, elígelo y escanea su código de barras.
            </p>
            <div className="search-input vinculo-busca" style={{ marginBottom: 8 }}>
              <Icon name="search" size={14} className="icon" />
              <input autoFocus placeholder={vinculando.pend.nombre} value={vinculando.busca}
                onChange={e => setVinculando({ ...vinculando, busca: e.target.value })} />
            </div>
            <div className="vinculo-lista">
              {candidatosVinculo.map(p => (
                <button key={p._id} className={"vinculo-op" + (vinculando.prod?._id === p._id ? " on" : "")}
                  onClick={() => setVinculando({ ...vinculando, prod: p })}>
                  <span className="mono">{String(p.sku).padStart(4, "0")}</span>
                  <span style={{ flex: 1 }}>{p.name}</span>
                  <span className="muted">{p.codigoBarras ? `código ${p.codigoBarras}` : "sin código de barras"}</span>
                </button>
              ))}
              {candidatosVinculo.length === 0 && <div className="muted" style={{ padding: 10, fontSize: 13 }}>Nada parecido. Escribe otro nombre o regístralo nuevo.</div>}
            </div>
            <div className="form-row" style={{ marginTop: 12 }}>
              <label>Código de barras (escanéalo o escríbelo; opcional)</label>
              <input value={vinculando.codigo} onChange={e => setVinculando({ ...vinculando, codigo: e.target.value })}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); guardarVinculo() } }}
                placeholder={vinculando.prod?.codigoBarras ? `ya tiene ${vinculando.prod.codigoBarras}` : "750…"} />
            </div>
          </div>
        )}
      </Modal>

      {filtroSkus && (
        <div className="pe-filtro">
          <Icon name="check" size={14} />
          <span>Pendiente: <strong>{filtroSkus.titulo}</strong> · {filtroSkus.skus.length} productos</span>
          <button className="btn btn-ghost btn-sm" onClick={() => window.dispatchEvent(new CustomEvent("elt:ir", { detail: "pendientes" }))}>Volver a Pendientes</button>
          <button className="btn btn-default btn-sm" onClick={() => setFiltroSkus(null)}>Ver todos</button>
        </div>
      )}
      <div className="card">
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <div className="filter-bar">
            <div className="search-input">
              <Icon name="search" size={14} className="icon" />
              <input placeholder="Buscar por código o nombre…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Select
              value={tipoFiltro}
              onChange={(e) => setTipoFiltro(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por tipo"
              options={tipos.map((t) => ({ value: t.id, label: t.name }))}
            />
            <Select
              value={estadoF}
              onChange={(e) => setEstadoF(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por estado de stock"
              options={[
                { value: "todos", label: "Todos los estados" },
                { value: "ok",    label: `Normal (${conteoEstados.ok})` },
                { value: "low",   label: `Stock bajo (${conteoEstados.low})` },
                { value: "out",   label: `Agotado (${conteoEstados.out})` },
              ]}
            />
            <Select
              value={factF}
              onChange={(e) => setFactF(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por facturación"
              options={[
                { value: "todos", label: "Todos" },
                { value: "si",    label: "Facturables" },
                { value: "no",    label: "Sin factura" },
              ]}
            />
            <Select
              value={fotoF}
              onChange={(e) => setFotoF(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por foto"
              options={[
                { value: "todas", label: "Con y sin foto" },
                { value: "con",   label: "Con foto" },
                { value: "sin",   label: "Sin foto" },
              ]}
            />
            <Select
              value={precioF}
              onChange={(e) => setPrecioF(e.target.value)}
              className="select-filtro"
              ariaLabel="Filtrar por precio actualizado"
              options={[
                { value: "todos", label: "Todos los precios" },
                { value: "act",   label: `Precio actualizado (${totalActualizados})` },
                { value: "sin",   label: "Sin actualizar" },
              ]}
            />
            <span className="avance-fotos" title="Productos con foto">
              <Icon name="camera" size={13} />
              <strong className="tnum">{avanceFotos.con}</strong>
              <span className="muted">de {avanceFotos.total} con foto</span>
            </span>
            {tipoFiltro !== "all" && filtered.length > 1 && (
              <button
                className="btn btn-default btn-sm"
                onClick={() => {
                  filtered.forEach(p => cmp?.agregar(p))
                  cmp?.setAbierto(true)
                }}
                title="Comparar todos los de esta clasificación"
              >
                <Icon name="eye" size={13} /> Visualizar todos
              </button>
            )}
            <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>{filtered.length} resultados</span>
            {totalPages > 1 && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <button className="btn btn-ghost btn-sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}>‹</button>
                <span className="muted">{page} / {totalPages}</span>
                <button className="btn btn-ghost btn-sm" disabled={page === totalPages} onClick={() => setPage(p => p + 1)}>›</button>
              </div>
            )}
          </div>
        </div>
        <div className="card-body flush">
          <table className="table tarjetas-movil">
            <thead>
              <tr>
                <th className="col-check">
                  {/* Marca de un golpe todo lo que está a la vista */}
                  <input
                    type="checkbox"
                    aria-label="Comparar todos los visibles"
                    checked={paged.length > 0 && paged.every(p => cmp?.tiene(p.sku))}
                    onChange={e => {
                      if (!e.target.checked) return paged.forEach(p => cmp?.quitar(p.sku))
                      const nuevos = paged.filter(p => !cmp?.tiene(p.sku))
                      const caben  = MAX_COMPARAR - (cmp?.seleccion.length ?? 0)
                      nuevos.slice(0, caben).forEach(p => cmp?.agregar(p))
                      if (nuevos.length > caben) addToast({
                        kind: "warn",
                        msg: `El comparador admite ${MAX_COMPARAR} productos a la vez; se agregaron ${Math.max(0, caben)}`,
                      })
                    }}
                  />
                </th>
                <th>Cód.</th><th>Producto</th><th>Tipo</th><th>Presentaciones activas</th>
                <th className="num">Precio ref.</th><th className="num">Stock</th><th>Factura</th><th>Estado</th><th></th>
              </tr>
            </thead>
            <tbody>
              {paged.map((p) => {
                const total  = (p.stock.centro ?? 0) + (p.stock.repostero ?? 0) + (p.stock.bodega ?? 0)
                const status = total <= 0 ? "out" : total < p.min ? "low" : "ok"
                const presArr    = Array.isArray(p.presentaciones) ? p.presentaciones : []
                const presLabels = presArr.length
                  ? presArr.map(x => x.label).join(" · ")
                  : (p.unidad || "—")
                const precioRef  = presArr.find(x => x.nivel === "pieza")?.precio
                  ?? presArr.find(x => x.activo !== false && x.precio > 0)?.precio
                  ?? p.precio ?? 0
                return (
                  <tr key={p._id} className={cmp?.tiene(p.sku) ? "fila-comparando" : ""} onClick={() => setVista(p)} style={{ cursor: "pointer" }}>
                    <td className="col-check" data-label="Comparar" onClick={e => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Comparar ${p.name}`}
                        checked={!!cmp?.tiene(p.sku)}
                        onChange={e => e.target.checked ? cmp?.agregar(p) : cmp?.quitar(p.sku)}
                      />
                    </td>
                    <td className="tnum" data-label="Código" style={{ fontSize: 11.5 }}>{p.sku}</td>
                    <td data-label="Producto" className="td-titulo">
                      <span className="prod-nombre">
                        {p.imagen ? (
                          <span className="prod-mini">
                            <img src={p.imagen} alt="" loading="lazy" decoding="async" width="32" height="32" />
                          </span>
                        ) : (
                          // Sin foto: el recuadro es un atajo para subirla
                          <button
                            type="button"
                            className="prod-mini sin-foto"
                            title="Sin foto · toca para agregarla"
                            aria-label={`Agregar foto a ${p.name}`}
                            onClick={e => { e.stopPropagation(); openEdit(p) }}
                          >
                            <Icon name="cameraOff" size={15} />
                          </button>
                        )}
                        <strong>{p.name}</strong>
                        <NubeActualizado marca={ultimaMarca(p)} size={15} />
                      </span>
                      {precioF === "act" && ultimaMarca(p) && (
                        <span className="prod-marca-detalle">{textoCorto(ultimaMarca(p))}</span>
                      )}
                    </td>
                    <td data-label="Tipo"><span className="badge badge-neutral">{tipoLabel(p.tipo, TIPOS_CONFIG)}</span></td>
                    <td data-label="Presentaciones" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{presLabels}</td>
                    <td className="num" data-label="Precio ref.">{precioRef > 0 ? fmtMoney(precioRef) : <span className="muted">—</span>}</td>
                    <td className="num" data-label="Stock">{fmtNum(total)}</td>
                    <td data-label="Factura">{p.facturable ? <span className="badge badge-ok">Sí</span> : <span className="badge badge-neutral">No</span>}</td>
                    <td data-label="Estado">
                      {status === "out" && <span className="badge badge-err">● Agotado</span>}
                      {status === "low" && <span className="badge badge-warn">● Bajo</span>}
                      {status === "ok"  && <span className="badge badge-ok">● Normal</span>}
                    </td>
                    <td className="actions-cell" onClick={e => e.stopPropagation()}>
                      <button className="btn btn-ghost btn-sm" onClick={() => openEdit(p)} title="Editar"><Icon name="edit" size={12} /></button>
                      <button className="btn btn-ghost btn-sm" style={{ color: "var(--err)" }} onClick={() => setConfirmDel(p)} title="Eliminar producto"><Icon name="trash" size={12} /></button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Modal confirmación eliminar ──────────────────── */}
      <Modal
        open={!!confirmDel}
        onClose={() => !deleting && setConfirmDel(null)}
        title="Eliminar producto"
        footer={
          <>
            <button className="btn btn-default" onClick={() => setConfirmDel(null)} disabled={deleting}>Cancelar</button>
            <button className="btn btn-err" onClick={handleDelete} disabled={deleting} style={{ background: "var(--err)", color: "#fff", border: "none" }}>
              <Icon name="trash" size={13} /> {deleting ? "Eliminando…" : "Sí, eliminar"}
            </button>
          </>
        }
      >
        <div style={{ padding: "4px 0 8px", fontSize: 14 }}>
          <p style={{ marginBottom: 8 }}>
            ¿Estás seguro de eliminar <strong>"{confirmDel?.name}"</strong>?
          </p>
          <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Esta acción no se puede deshacer. El producto se eliminará del catálogo permanentemente.
          </p>
        </div>
      </Modal>

      {/* ── Modal ────────────────────────────────────────── */}
      <Modal
        open={!!editing || showNew}
        onClose={closeModal}
        title={editing ? `Editar: ${editing.name}` : "Nuevo producto"}
        footer={
          <>
            <button className="btn btn-default" onClick={closeModal} disabled={saving}>Cancelar</button>
            <button className="btn btn-wine" onClick={saveModal} disabled={saving}><Icon name="check" size={13} /> {saving ? "Guardando…" : "Guardar"}</button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>

          {/* Producto nuevo: el inventario se captura aquí y se guarda con él */}
          {!editing && (
            <InventarioInicial
              abierto={invAbierto}
              onToggle={() => setInvAbierto(v => !v)}
              captura={invNuevo}
              onCaptura={setInvNuevo}
              presentaciones={presentaciones}
              unidadBase={unidad}
              user={user}
              listo={!!form.tipo && presentaciones.length > 0}
            />
          )}

          {/* Inventario: mover stock sin salir a la pantalla de Inventarios */}
          {editing && (
            <div className="inv-edicion">
              <button
                type="button"
                className={"inv-edicion-cabeza" + (invAbierto ? " abierto" : "")}
                onClick={() => setInvAbierto(v => !v)}
                aria-expanded={invAbierto}
              >
                <span className="inv-edicion-icono"><Icon name="warehouse" size={18} /></span>
                <span className="inv-edicion-textos">
                  <span className="inv-edicion-titulo">Inventario</span>
                  <span className="inv-edicion-sub">
                    {invAbierto ? "Captura la entrada, salida o traspaso abajo" : "Agrega o ajusta existencias aquí mismo, sin ir a Inventarios"}
                  </span>
                </span>
                <span className="inv-edicion-stock">
                  {SUCURSALES.map(su => {
                    const v = editing.stock?.[su.id] ?? 0
                    const est = v <= 0 ? "out" : v < editing.min ? "low" : "ok"
                    return (
                      <span key={su.id} className={"inv-chip " + est} title={est === "out" ? "Agotado" : est === "low" ? "Stock bajo" : "Normal"}>
                        <span className="inv-chip-suc">{su.short}</span>
                        <strong>{fmtBase(v, editing.unidadBase)}</strong>
                      </span>
                    )
                  })}
                </span>
                <span className="inv-edicion-cta">
                  {invAbierto
                    ? <><Icon name="chevronDown" size={13} /> Ocultar</>
                    : <><Icon name="plus" size={13} /> Agregar inventario</>}
                </span>
              </button>

              {invAbierto && (
                <div className="inv-edicion-cuerpo">
                  <p className="inv-edicion-aviso">
                    <Icon name="alert" size={12} />
                    El movimiento se registra al momento de aplicarlo: no espera al botón Guardar.
                  </p>
                  <AjusteStock
                    key={editing._id}
                    producto={editing}
                    sucursalInicial={SUCURSALES.find(s => s.id === sucursalActiva)?.short}
                    user={user}
                    addToast={addToast}
                    onAplicado={refrescarStock}
                    notaIdle=""
                  />
                </div>
              )}
            </div>
          )}

          {/* Datos generales */}
          <div className="form-grid cols-2">
            <div className="form-row">
              <label>Código</label>
              <input
                value={form.sku || "…"}
                readOnly
                style={{ background: "var(--bg-sunken)", color: "var(--text-muted)", cursor: "default", fontFamily: "var(--font-mono)" }}
              />
            </div>
            <div className="form-row">
              <label style={{ display: "flex", alignItems: "center", gap: 5 }}><Icon name="barcode" size={13} /> Código de barras *</label>
              <input
                value={form.codigoBarras}
                onChange={setF("codigoBarras")}
                placeholder="Escanea o escribe el código"
                style={{ fontFamily: "var(--font-mono)" }}
              />
            </div>
            <div className="form-row">
              <label>Tipo *</label>
              <Select
                value={form.tipo}
                onChange={e => handleTipoChange(e.target.value)}
                disabled={!!editing}
                placeholder="— Selecciona tipo —"
                options={TIPOS_LISTA.map(t => ({ value: t.id, label: t.label }))}
              />
            </div>
            <div className="form-row" style={{ gridColumn: "1/-1" }}>
              <label>Nombre del producto *</label>
              <input
                value={form.name}
                onChange={handleNameChange}
                placeholder={cfg?.prefijo ? `${cfg.prefijo} …` : "Nombre del producto"}
              />
              {cfg?.prefijo && (
                <span style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  Debe comenzar con "{cfg.prefijo}"
                </span>
              )}
            </div>
            <div className="form-row" style={{ gridColumn: "1/-1" }}>
              <label>Imagen</label>
              <CampoImagen
                productoId={editing?._id ?? null}
                imagen={editing?.imagen ?? null}
                pendiente={imagenPendiente}
                onPendiente={setImagenPendiente}
                addToast={addToast}
                onCambio={(url) => {
                  // La foto se guarda al momento: se refleja ya en la lista y en
                  // el producto abierto, sin esperar a Guardar
                  setEditing(e => e ? { ...e, imagen: url } : e)
                  setProductos(ps => ps.map(p => p._id === editing?._id ? { ...p, imagen: url } : p))
                }}
              />
            </div>
            <div className="form-row"><label>Marca</label><input value={form.marca} onChange={setF("marca")} /></div>
            <div className="form-row">
              <label>Grupo <span className="muted" style={{ fontWeight: 400 }}>(opcional: productos que valen lo mismo)</span></label>
              <input list="grupos-existentes" value={form.grupo} onChange={setF("grupo")} placeholder="Sin grupo" />
              <datalist id="grupos-existentes">{gruposNombres.map(g => <option key={g} value={g} />)}</datalist>
              {!editing && baseDelGrupo && (
                <button type="button" className="btn btn-default btn-sm" style={{ marginTop: 6, alignSelf: "flex-start" }} onClick={copiarDelGrupo}>
                  Copiar tipo, presentaciones y precios de {baseDelGrupo.name}
                </button>
              )}
            </div>
            <div className="form-row"><label>Proveedor</label><input value={form.proveedor} onChange={setF("proveedor")} placeholder="Nombre del proveedor" /></div>
            <div className="form-row"><label>Stock mínimo</label><input type="number" value={form.min} onChange={setF("min")} /></div>
            <div className="form-row"><label>Stock máximo</label><input type="number" value={form.invMaximo} onChange={setF("invMaximo")} placeholder="0 = sin límite" /></div>
            <div className="form-row"><label>Costo base (por pieza/gramo)</label><input type="number" step="0.01" value={form.costo} onChange={setF("costo")} placeholder="0.00" /></div>
            <div className="form-row">
              <label>Facturación</label>
              <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13 }}>
                  <input type="radio" name="facturable" checked={form.facturable === true || form.facturable === "true"} onChange={() => setForm(f => ({ ...f, facturable: true }))} />
                  Facturable
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13 }}>
                  <input type="radio" name="facturable" checked={form.facturable === false || form.facturable === "false"} onChange={() => setForm(f => ({ ...f, facturable: false }))} />
                  Sin factura
                </label>
              </div>
            </div>
          </div>

          {/* Presentaciones */}
          {presentaciones.length > 0 && (
            <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>
                Presentaciones y precios
              </div>
              {/* Piezas o gramos: lo normal viene del tipo, pero un producto
                  puede venderse por peso aunque los de su tipo vayan por pieza */}
              <div className="unidad-elegir">
                <span className="unidad-elegir-txt">Se cuenta en</span>
                <div className="unidad-seg" role="radiogroup" aria-label="Unidad del inventario">
                  {[["pieza", "Piezas"], ["gramo", "Gramos (kilaje)"]].map(([v, l]) => (
                    <button
                      key={v} type="button" role="radio" aria-checked={unidad === v}
                      className={"unidad-op" + (unidad === v ? " activa" : "")}
                      disabled={unidadBloqueada}
                      onClick={() => setForm(f => ({ ...f, unidadBase: v, bascula: v === "pieza" && f.bascula === "si" ? "" : f.bascula }))}
                    >{l}</button>
                  ))}
                </div>
                <span className="unidad-elegir-ayuda">
                  {unidadBloqueada
                    ? "Tiene inventario: para cambiarlo, déjalo primero en cero"
                    : esGramoF ? "Cada presentación dice cuántos gramos trae (p. ej. 10 g, 250 g, 1000 g)" : "Cada presentación dice cuántas piezas trae"}
                </span>
              </div>

              {/* Báscula: lo que va por kilaje se pesa al venderlo, salvo que aquí se diga que no */}
              <div className="unidad-elegir">
                <span className="unidad-elegir-txt">Báscula</span>
                <div className="unidad-seg" role="radiogroup" aria-label="¿Se pesa al venderlo?">
                  {[["si", "Se pesa"], ["no", "No se pesa"]].map(([v, l]) => (
                    <button
                      key={v} type="button" role="radio" aria-checked={seBascula === (v === "si")}
                      className={"unidad-op" + (seBascula === (v === "si") ? " activa" : "")}
                      onClick={() => elegirBascula(v)}
                    >{v === "si" && <Icon name="scale" size={12} />} {l}</button>
                  ))}
                </div>
                <span className="unidad-elegir-ayuda">
                  {seBascula
                    ? (precioKiloForm > 0
                        ? `Al venderlo se abre la báscula a ${fmtMoney(precioKiloForm)}/kg (precio de «Al detalle» o del kilo)`
                        : "Al venderlo se abre la báscula. Falta el precio por kilo: ponlo en «Al detalle»")
                    : esGramoF ? "Se vende solo por sus presentaciones (1 kg, bulto…), sin pesar" : "Se vende por pieza o paquete"}
                </span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {presentaciones.map((pres, idx) => {
                  return (
                    <div key={pres.id}
                      className={"pres-card" + (arrastrando === idx ? " arrastrando" : "")}
                      draggable={agarrada === idx}
                      onDragStart={e => { setArrastrando(idx); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(idx)) }}
                      onDragOver={e => { if (arrastrando == null) return; e.preventDefault(); if (arrastrando !== idx) { moverPres(arrastrando, idx); setArrastrando(idx) } }}
                      onDragEnd={() => { setArrastrando(null); setAgarrada(null) }}
                      style={{
                      background: pres.activo ? "var(--bg-sunken)" : "transparent",
                      borderRadius: 6,
                      opacity: pres.activo ? 1 : 0.45,
                      border: "1px solid var(--border)",
                      padding: "6px 8px",
                    }}>
                      {/* Fila principal */}
                      <div className="pres-row" style={{
                        display: "grid",
                        gridTemplateColumns: "18px 28px 1fr 96px 100px 52px auto",
                        alignItems: "center",
                        gap: 6,
                      }}>
                        {/* Agarradera: arrastra (o flechas ↑↓) para cambiar el orden en que se ofrecen */}
                        <button type="button" className="pres-grip" title="Arrastra para mover (o usa ↑ ↓)"
                          aria-label={`Mover ${pres.label}`}
                          onPointerDown={() => setAgarrada(idx)} onPointerUp={() => { if (arrastrando == null) setAgarrada(null) }}
                          onKeyDown={e => {
                            if (e.key === "ArrowUp" && idx > 0) { e.preventDefault(); moverPres(idx, idx - 1); requestAnimationFrame(() => document.querySelectorAll(".pres-grip")[idx - 1]?.focus()) }
                            if (e.key === "ArrowDown" && idx < presentaciones.length - 1) { e.preventDefault(); moverPres(idx, idx + 1); requestAnimationFrame(() => document.querySelectorAll(".pres-grip")[idx + 1]?.focus()) }
                          }}>
                          <Icon name="grip" size={14} />
                        </button>
                        {/* Toggle */}
                        <input
                          type="checkbox"
                          checked={pres.activo}
                          onChange={() => togglePres(idx)}
                          style={{ cursor: "pointer" }}
                        />

                        {/* Label — siempre editable */}
                        <input
                          value={pres.label}
                          onChange={e => setPresLabel(idx, e.target.value)}
                          style={{ fontSize: 13, width: "100%" }}
                          placeholder="Nombre"
                        />

                        {/* Factor: libre para pieza/paquete, derivado para caja/bulto con paqs */}
                        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                          {(pres.nivel === "caja" || pres.nivel === "bulto") && availablePaqs.length > 0
                            ? (
                              <span style={{ fontSize: 10, color: "var(--text-muted)", fontStyle: pres.factor ? "normal" : "italic" }}>
                                {pres.factor > 0
                                  ? (esGramoF
                                      ? (pres.factor >= 1000 ? `${pres.factor / 1000} kg` : `${pres.factor} g`)
                                      : `${pres.factor} pzs`)
                                  : "define abajo"}
                              </span>
                            )
                            : pres.factor === null
                              ? <span style={{ fontSize: 11, fontStyle: "italic", color: "var(--text-muted)" }}>libre</span>
                              : <input
                                  type="number" min="1"
                                  value={pres.factor}
                                  onChange={e => setPresFactor(idx, e.target.value)}
                                  style={{ width: 70, fontSize: 12, textAlign: "right" }}
                                />
                          }
                          {!((pres.nivel === "caja" || pres.nivel === "bulto") && availablePaqs.length > 0) && (
                            <span style={{ fontSize: 10, color: "var(--text-muted)" }}>
                              {esGramoF ? "g" : "pzs"}
                            </span>
                          )}
                        </div>

                        {/* Precio */}
                        <input
                          type="number" step="0.01" min="0"
                          value={pres.precio}
                          onChange={e => setPresPrecio(idx, e.target.value)}
                          placeholder="$0.00"
                          style={{ width: "100%", textAlign: "right", fontSize: 13 }}
                          disabled={!pres.activo}
                        />

                        {/* Margen sobre costo */}
                        {(() => {
                          const costo  = parseFloat(form.costo)
                          const precio = parseFloat(pres.precio)
                          const fac    = pres.factor
                          if (!costo || !precio || !fac || fac <= 0) return <span />
                          const precioUnit = precio / fac
                          const m = ((precioUnit - costo) / costo) * 100
                          return (
                            <span style={{
                              fontSize: 10, fontWeight: 700, textAlign: "center",
                              whiteSpace: "nowrap",
                              color: m >= 0 ? "var(--ok)" : "var(--err)",
                            }}>
                              {m >= 0 ? "+" : ""}{m.toFixed(0)}%
                            </span>
                          )
                        })()}

                        {/* Quitar — siempre disponible */}
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: "0 4px", color: "var(--err)" }}
                          onClick={() => removePres(idx)}
                          title="Eliminar presentación"
                        >
                          <Icon name="x" size={11} />
                        </button>
                      </div>

                      {/* Fila "Contiene" — solo para caja/bulto cuando hay paquetes definidos */}
                      {pres.activo && (pres.nivel === "caja" || pres.nivel === "bulto") && availablePaqs.length > 0 && (
                        <div style={{ paddingLeft: 34, marginTop: 6, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Contiene:</span>
                          <input
                            type="number" min="1"
                            value={pres.contieneN || ""}
                            onChange={e => setPresContieneN(idx, e.target.value)}
                            placeholder="0"
                            style={{ width: 64, fontSize: 12, textAlign: "right" }}
                          />
                          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>×</span>
                          <Select
                            value={pres.contienePres || ""}
                            onChange={e => setPresContienePres(idx, e.target.value)}
                            className="select-compacto"
                            style={{ minWidth: 130 }}
                            placeholder="— tipo de paq —"
                            ariaLabel="Tipo de paquete que contiene"
                            options={availablePaqs.map(pq => ({ value: pq.id, label: pq.label }))}
                          />
                          {(() => {
                            const a = precioCajaAuto(pres, presentaciones)
                            if (a == null) return null
                            const paq = presentaciones.find(x => x.id === pres.contienePres)
                            return pres.precioAuto !== false
                              ? <span className="caja-auto">Precio = {pres.contieneN} × {fmtMoney(parseFloat(paq?.precio))} = <strong>{fmtMoney(a)}</strong> (automático)</span>
                              : <span className="caja-auto manual">Puesto a mano · la suma da {fmtMoney(a)} <button type="button" className="btn btn-ghost btn-sm" onClick={() => usarPrecioCajaAuto(idx)}>Usar {fmtMoney(a)}</button></span>
                          })()}
                          {pres.contieneN && pres.contienePres && pres.factor > 0 && (
                            <span style={{ fontSize: 10, color: "var(--ok)", fontWeight: 600 }}>
                              = {esGramoF
                                ? (pres.factor >= 1000 ? `${pres.factor / 1000} kg total` : `${pres.factor} g total`)
                                : `${pres.factor} pzs total`}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Fila código de barras + mayoreo */}
                      {pres.activo && (
                        <div style={{ paddingLeft: 34, marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                          {/* Barcode */}
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 4 }}><Icon name="barcode" size={12} /> Cód. barra:</span>
                            <input
                              value={pres.codigoBarras || ""}
                              onChange={e => setPresCodigoBarras(idx, e.target.value)}
                              placeholder={`${form.sku}${idx + 1}`}
                              style={{ fontSize: 11, width: 130, padding: "2px 6px", fontFamily: "var(--font-mono)" }}
                            />
                          </div>

                          {/* Mayoreo toggle + precio */}
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, cursor: "pointer", color: "var(--text-muted)" }}>
                              <input
                                type="checkbox"
                                checked={pres.mayoreo || false}
                                onChange={() => toggleMayoreo(idx)}
                              />
                              {(pres.nivel === "caja" || pres.nivel === "bulto")
                                ? "Precio real de la caja (el que se cobra; la nota muestra el descuento)"
                                : "Precio mayoreo (clientes especiales)"}
                            </label>

                            {pres.mayoreo && (
                              <>
                                <input
                                  type="number" step="0.01" min="0"
                                  value={pres.precioMayoreo || ""}
                                  onChange={e => setPresMayoreo(idx, e.target.value)}
                                  placeholder="$0.00"
                                  style={{ width: 80, fontSize: 11, textAlign: "right", padding: "2px 6px" }}
                                />
                                {/* Comparativa por pieza */}
                                {pres.factor > 1 && parseFloat(pres.precio) > 0 && parseFloat(pres.precioMayoreo) > 0 && (() => {
                                  const pzaNormal  = parseFloat(pres.precio)      / pres.factor
                                  const pzaMayoreo = parseFloat(pres.precioMayoreo) / pres.factor
                                  const pct = Math.round((1 - pzaMayoreo / pzaNormal) * 100)
                                  const esDesc = pzaMayoreo < pzaNormal
                                  return (
                                    <span style={{
                                      display: "inline-flex", alignItems: "center", gap: 4,
                                      fontSize: 10, background: "var(--bg-sunken)",
                                      border: "1px solid var(--border)", borderRadius: 5,
                                      padding: "2px 7px",
                                    }}>
                                      <span style={{ color: "var(--text-muted)" }}>
                                        Normal: <strong>${pzaNormal.toFixed(2)}/pza</strong>
                                      </span>
                                      <span style={{ color: "var(--text-muted)" }}>→</span>
                                      <span style={{ color: esDesc ? "var(--ok)" : "var(--err)" }}>
                                        Mayoreo: <strong>${pzaMayoreo.toFixed(2)}/pza</strong>
                                      </span>
                                      <span style={{
                                        fontWeight: 700,
                                        color: esDesc ? "var(--ok)" : "var(--err)",
                                      }}>
                                        ({esDesc ? "−" : "+"}{Math.abs(pct)}%)
                                      </span>
                                    </span>
                                  )
                                })()}
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Botones de agregar */}
              <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button className="btn btn-default btn-sm" onClick={() => addPresType("pieza")}>
                  <Icon name="plus" size={12} /> Pieza
                </button>
                <button className="btn btn-default btn-sm" onClick={() => addPresType("paquete")}>
                  <Icon name="plus" size={12} /> Paquete
                </button>
                <button className="btn btn-default btn-sm" onClick={() => addPresType("caja")}>
                  <Icon name="plus" size={12} /> Caja
                </button>
              </div>

              {/* Resumen visual */}
              {presentaciones.some(p => p.activo && parseFloat(p.precio) > 0) && (
                <div style={{ marginTop: 12, fontSize: 11, color: "var(--text-muted)" }}>
                  <strong>Resumen:</strong>{" "}
                  {presentaciones.filter(p => p.activo && parseFloat(p.precio) > 0).map(p =>
                    `${p.label}: ${fmtMoney(parseFloat(p.precio))}`
                  ).join(" · ")}
                </div>
              )}
            </div>
          )}

          {/* Si no tiene tipo seleccionado */}
          {!form.tipo && (
            <div style={{ marginTop: 16, textAlign: "center", color: "var(--text-muted)", fontSize: 13, padding: "16px 0", borderTop: "1px solid var(--border)" }}>
              Selecciona un tipo para configurar las presentaciones y precios
            </div>
          )}
        </div>
      </Modal>

      {vistaRapida && (
        <ProductoVista
          producto={vistaRapida}
          onCerrar={() => setVista(null)}
          onEditar={openEdit}
        />
      )}
    </div>
  )
}
