import { useState, useEffect, useRef, useMemo, useCallback } from "react"
import { createPortal } from "react-dom"
import Icon from "../components/Icon"
import { useRejillaTeclado } from "../teclado"
import PresPicker from "../components/PresPicker"
import BasculaPanel, { sePesa } from "../components/BasculaPanel"
import ProductoLibre from "../components/ProductoLibre"
import NotaImpresa from "../components/NotaImpresa"
import { llevarNota, cancelarNota, getFavoritos, putFavoritos } from "../api"
import LlevarModal from "../components/LlevarModal"
import { useReglasCliente, aplicarPreciosCliente, conPrecioRealCaja } from "../preciosCliente"
import EtiquetaPrecio from "../components/EtiquetaPrecio"
import EditarProductoRapido from "../components/EditarProductoRapido"
import Modal from "../components/Modal"
import { getCatalogo, postNota, cobrarNota, getPromos, actualizarPrecio, precioGrupo, getPerfil, getClientes } from "../api"
import PrecioEditable from "../components/PrecioEditable"
import { puedeEditarPrecios } from "../../shared/roles"
import { fmtMoney, todayISO, precioMenudeo, horaLocal } from "../utils"
import { evaluarPromos } from "../promos"
import { coincide } from "../buscar"
import { imprimirNota as imprimirNotaRollo } from "../impresion"
import ClienteEntrega from "../components/ClienteEntrega"
import TableroMostrador from "../components/TableroMostrador"
import NotasEsperaBarra from "../components/NotasEspera"
import { ponerEnEspera, sacarDeEspera, nombreDe } from "../notasEspera"

// Vista de Venta rápida, de cada equipo: "normal" (los productos a la vista) o
// "tablero" (envíos, pedidos y últimas notas; los productos salen al buscar).
const LLAVE_VISTA = "elt_vr_vista"
const vistaGuardada = () => localStorage.getItem(LLAVE_VISTA) === "tablero" ? "tablero" : "normal"

// Más cambio que esto no se da en mostrador: es un error de captura
const CAMBIO_MAXIMO = 5000

const METODOS = ["Efectivo", "Tarjeta", "Transferencia", "Vale"]
const ICONO_METODO = { Efectivo: "money", Tarjeta: "card", Transferencia: "transfer", Vale: "receipt" }
// En el monto: una letra elige la forma de pago
const LETRA_METODO = { e: "Efectivo", t: "Tarjeta", r: "Transferencia", v: "Vale" }

// Venta rápida: el mostrador cobra sin pasar por el flujo de tres pasos.
// Escanea o toca, cobra e imprime el ticket en la misma pantalla.
// Por dentro hace lo mismo que el camino largo (crear la nota y cobrarla),
// así que el stock y los reportes salen idénticos.
export default function VentaRapida({ sucursal, user, addToast, onClose, onCobrada }) {
  const [productos, setProductos] = useState([])
  const [cargando, setCargando]   = useState(true)
  const [cart, setCart]           = useState([])
  const [search, setSearch]       = useState("")
  const [presProducto, setPres]   = useState(null)
  const [pesando, setPesando]     = useState(null)   // producto en la báscula
  const [libreAbierto, setLibreAbierto] = useState(null)   // null | nombre inicial
  const [editarSku, setEditarSku] = useState(null)          // producto abierto para editar (la nota sigue)
  const [favs, setFavs] = useState([])                      // favoritos de la sucursal (skus)
  const [pagos, setPagos]         = useState([{ metodo: "Efectivo", monto: "" }])
  const [folioTerminal, setFolioTerminal] = useState("")
  const conIva = false   // el IVA ya no se cobra desde ventas
  const [promos, setPromos]       = useState([])
  const [cobrando, setCobrando]   = useState(false)
  const [cobrada, setCobrada]     = useState(null)   // { folio, pagos, totals, cambio, items }
  const searchRef = useRef(null)
  const pagoRefs  = useRef([])
  const rafagaPago = useRef({ n: 0, ultimo: 0, antes: "" })   // detecta la pistola escribiendo en el monto
  const folioRef  = useRef(null)
  const [filaPago, setFilaPago] = useState(-1)   // renglón de pago con el cursor (-1: ninguno)
  const [vista, setVistaEstado] = useState(vistaGuardada)
  const setVista = (v) => { localStorage.setItem(LLAVE_VISTA, v); setVistaEstado(v); setTimeout(() => searchRef.current?.focus(), 0) }
  const [ventas, setVentas] = useState(0)   // el tablero se recarga tras cada cobro
  const enTablero = vista === "tablero"

  // ¿Puede cambiar precios? Igual que en Ventas: se pregunta al abrir para
  // que el permiso que da dirección se note sin cerrar sesión.
  const [editaPrecios, setEditaPrecios] = useState(() => puedeEditarPrecios(user))
  useEffect(() => {
    let vivo = true
    getPerfil().then(p => { if (vivo && p?.gestionable) setEditaPrecios(puedeEditarPrecios(p)) }).catch(() => {})
    return () => { vivo = false }
  }, [user?.email])

  const suc = (sucursal || "centro").toLowerCase()
  // Mostrador o un cliente. Si "se le lleva", la entrega dice de qué sucursal
  // sale la mercancía (el dinero entra aquí de todos modos) y al cobrar queda
  // en Pedidos Clientes.
  const [clientes, setClientes]   = useState([])
  const [cliente, setCliente]     = useState("Mostrador")
  const [domicilio, setDomicilio] = useState(null)
  useEffect(() => { getClientes().then(setClientes).catch(() => {}) }, [])
  useEffect(() => { setDomicilio(d => d ? { ...d, surte: suc } : d) }, [suc])
  const surte = domicilio?.surte || suc

  useEffect(() => {
    getCatalogo()
      .then(c => { setProductos(c); setCargando(false) })
      .catch(err => { addToast({ kind: "err", msg: err.message }); setCargando(false) })
  }, [addToast])

  useEffect(() => { getPromos().then(setPromos).catch(() => setPromos([])) }, [])
  // Favoritos: iguales en todas las compus de la sucursal
  // La ref siempre trae la lista al día: los botones de la lista pueden tener un cierre viejo
  const favsRef = useRef([])
  const ponerFavs = (l) => { favsRef.current = l; setFavs(l) }
  useEffect(() => { getFavoritos(suc).then(r => ponerFavs(r.skus ?? [])).catch(() => {}) }, [suc])
  const esFav = (sku) => favs.includes(sku)
  const toggleFav = (p) => {
    const antes = favsRef.current
    const quitar = antes.includes(p.sku)
    const nuevos = quitar ? antes.filter(s => s !== p.sku) : [...antes, p.sku]
    ponerFavs(nuevos)
    putFavoritos(suc, nuevos)
      .then(() => addToast({ kind: "ok", msg: quitar ? `Quitado de favoritos: ${p.name}` : `En favoritos: ${p.name}` }))
      .catch(err => { ponerFavs(antes); addToast({ kind: "err", msg: err.message }) })
  }
  useEffect(() => { searchRef.current?.focus() }, [cobrada])

  // Precios especiales del cliente de la nota (Clientes › Precios especiales)
  const reglasCliente = useReglasCliente(clientes, cliente)
  useEffect(() => { setCart(c => aplicarPreciosCliente(c, reglasCliente)) }, [cart, reglasCliente])

  // ── Totales (misma regla que el punto de venta) ──────
  const subtotalFact   = cart.filter(it => it.facturable).reduce((s, it) => s + it.precio * it.qty, 0)
  const subtotalNoFact = cart.filter(it => !it.facturable).reduce((s, it) => s + it.precio * it.qty, 0)
  const subtotalBruto = subtotalFact + subtotalNoFact
  const promo    = useMemo(() => evaluarPromos(cart, promos), [cart, promos])
  const subtotal = subtotalBruto - promo.total
  const baseIva  = Math.max(0, subtotalFact - promo.totalFacturable)
  const iva      = conIva ? baseIva * 0.16 : 0
  const total    = subtotal + iva
  // El cobro se puede repartir entre varias formas de pago.
  // Las comparaciones van en centavos enteros: con decimales, 50 + 40.48
  // contra un total de 90.48 dejaba una diferencia de 0.0000000000001 que
  // mostraba "Faltan $0.00" y bloqueaba el cobro.
  const cent      = (n) => Math.round((Number(n) || 0) * 100)
  const pagado    = pagos.reduce((s2, p) => s2 + (parseFloat(p.monto) || 0), 0)
  const cambio    = Math.max(0, cent(pagado) - cent(total)) / 100
  const falta     = Math.max(0, cent(total) - cent(pagado)) / 100
  const tieneTarjeta = pagos.some(p => p.metodo === "Tarjeta" && (parseFloat(p.monto) || 0) > 0)
  // Si nadie puso monto, se cobra el total con la primera forma elegida
  const sinCapturar = pagado === 0
  const puedeCobrar = cart.length > 0 && !cobrando
    && (sinCapturar || falta === 0)
    && (!tieneTarjeta || folioTerminal.trim().length > 0)

  const setPagoField = (i, campo, val) =>
    setPagos(ps => ps.map((p, idx) => idx === i ? { ...p, [campo]: val } : p))
  const addPago = () => {
    // La nueva línea llega con lo que falta, que es lo que casi siempre se cobra
    const n = pagos.length
    setPagos(ps => [...ps, { metodo: METODOS.find(m => !ps.some(p => p.metodo === m)) ?? "Efectivo", monto: falta > 0 ? falta.toFixed(2) : "" }])
    setTimeout(() => irAPago(n), 30)
  }
  const removePago = (i) => setPagos(ps => ps.filter((_, idx) => idx !== i))

  // ── Carrito ──────────────────────────────────────────
  const agregar = (p, presElegida) => {
    // La caja sale con su precio real (el de mayoreo) y el normal de referencia
    const pres = conPrecioRealCaja(presElegida)
    const precio = pres ? pres.precio : p.precio
    const factor = pres ? (pres.factor ?? 1) : (p.piezasPorUnidad ?? 1)
    const label  = pres ? (pres.presLabel ?? pres.label) : (p.unidad || "Pieza")
    const presId = pres ? pres.id + (pres.esMayoreo ? "_may" : "") : "pieza"
    const key    = p.sku + "__" + presId
    setCart(c => {
      const ex = c.find(it => it.key === key)
      if (ex) return c.map(it => it.key === key ? { ...it, qty: it.qty + 1 } : it)
      return [...c, {
        key, sku: p.sku, name: p.name, presId, presLabel: label,
        precio, factor, precioRef: pres?.precioCaja ?? precioMenudeo(p, factor),
        nivel: pres?.nivel ?? "pieza", esMayoreo: !!pres?.esMayoreo,
        facturable: p.facturable !== false, qty: 1,
      }]
    })
  }

  // Bolsas por monto: "vendí $20" → con el precio del kilo sale cuánto peso
  // se descuenta. Va como un renglón de 1 con factor = gramos.
  const precioKiloDe = (p) => {
    if (!(p.tipo === "bolsas" || p.unidadBase === "gramo")) return 0
    const kilo = (p.presentaciones || []).find(x => x.activo !== false && Number(x.factor) === 1000 && Number(x.precio) > 0)
    return kilo ? Number(kilo.precio) : 0
  }
  const agregarMonto = (p, gramos, monto) => {
    const kg = gramos >= 1000 ? `${(gramos / 1000).toFixed(3)} kg` : `${gramos} g`
    const id = Date.now().toString(36)
    setCart(c => [...c, {
      key: `${p.sku}__monto_${id}`, sku: p.sku, name: p.name, presId: "monto", presLabel: kg,
      precio: monto, factor: gramos, precioRef: null, nivel: "gramo", esMayoreo: false,
      porMonto: true, facturable: p.facturable !== false, qty: 1,
    }])
  }

  // Producto sin código: se cobra, no toca inventario y queda en Productos ›
  // Pendientes (el sku no numérico le dice al servidor que no hay stock).
  const agregarLibre = ({ nombre, precio, qty }) => {
    const id = `L${Date.now().toString(36)}`
    setCart(c => [...c, {
      key: `libre__${id}`, sku: id, tipo: "libre", name: nombre,
      presId: "libre", presLabel: "Sin código", precio, factor: 1,
      precioRef: null, nivel: "pieza", facturable: true, esMayoreo: false, qty,
    }])
    setSearch("")
    addToast({ kind: "ok", msg: `${nombre} agregado · queda pendiente de registrar` })
  }

  const setQty = (key, q) =>
    setCart(c => q <= 0 ? c.filter(it => it.key !== key) : c.map(it => it.key === key ? { ...it, qty: q } : it))

  // ── Precio editable con la nube, el mismo de Ventas ──────
  // La marca de "actualizado" vive en el catálogo: la que se puso en Ventas se
  // ve aquí y al revés (al abrir se recarga el catálogo).
  // "pieza" sin más es la línea sin presentación, pero hay productos con una
  // presentación que se llama justo "pieza": esa es real y tiene su precio.
  const presDeLinea = (it) => {
    const id = String(it.presId ?? "").replace(/_may$/, "")
    const prod = productos.find(p => p.sku === it.sku)
    return prod?.presentaciones?.some(x => String(x.id) === id) ? id : null
  }
  const llaveDe = (it) => presDeLinea(it) ? it.presId : (String(it.presId).endsWith("_may") ? "base_may" : "base")
  const marcaDe = (it) => productos.find(p => p.sku === it.sku)?.preciosActualizados?.[llaveDe(it)] ?? null
  const precioBloqueado = (it) => {
    if (it.porMonto || it.precioCliente) return true
    if (it.nivel !== "pieza") return false
    const prod = productos.find(p => p.sku === it.sku)
    const pres = prod?.presentaciones?.find(x => String(x.id) === String(it.presId).replace(/_may$/, ""))
    return prod?.unidadBase === "gramo" || pres?.agregadaEn === "ventas"
  }
  const grupoDe = (it) => {
    const g = String(productos.find(p => p.sku === it.sku)?.grupo ?? "").trim()
    if (!g) return null
    return { nombre: g, total: productos.filter(p => String(p.grupo ?? "").trim().toLowerCase() === g.toLowerCase()).length }
  }
  const guardarPrecio = async (it, nuevo, opciones = {}) => {
    if (it.tipo === "libre") {   // no hay catálogo que actualizar: solo esta venta
      setCart(c => c.map(x => x.key === it.key ? { ...x, precio: nuevo } : x))
      return
    }
    const prod = productos.find(p => p.sku === it.sku)
    if (!prod) return
    const presId  = presDeLinea(it)
    const mayoreo = !!it.esMayoreo || String(it.presId).endsWith("_may")
    const campo   = mayoreo ? "precioMayoreo" : "precio"
    const grupo   = opciones.todoGrupo ? String(prod.grupo ?? "").trim() : ""
    try {
      if (grupo) {
        const presLabel = presId ? (prod.presentaciones.find(x => String(x.id) === presId)?.label ?? it.presLabel) : null
        const r = await precioGrupo({ grupo, presId, presLabel, mayoreo, precio: nuevo, por: user?.name ?? "" })
        const skus = new Set(r.actualizados.map(x => x.sku))
        setCart(c => c.map(x => skus.has(x.sku) && x.presId === it.presId ? { ...x, precio: r.precio } : x))
        getCatalogo().then(setProductos).catch(() => {})
        addToast({ kind: "ok", msg: `${grupo}: ${it.presLabel} → ${fmtMoney(r.precio)} en ${skus.size} productos` })
        return
      }
      const r = await actualizarPrecio(prod._id, { presId, mayoreo, precio: nuevo, por: user?.name ?? "" })
      setCart(c => c.map(x => x.key === it.key ? { ...x, precio: r.precio } : x))
      setProductos(prev => prev.map(p => {
        if (p.sku !== it.sku) return p
        const cambio = presId
          ? { presentaciones: p.presentaciones.map(x => String(x.id) === presId ? { ...x, [campo]: r.precio } : x) }
          : { [campo]: r.precio }
        return { ...p, ...cambio, preciosActualizados: r.preciosActualizados ?? p.preciosActualizados }
      }))
      addToast({ kind: "ok", msg: `Precio actualizado: ${it.name} ${it.presLabel} → ${fmtMoney(r.precio)}` })
    } catch (err) {
      addToast({ kind: "err", msg: `No se guardó el precio: ${err.message}` })
      throw err
    }
  }

  const cerrarBascula = useCallback(() => {
    setPesando(null)
    setTimeout(() => searchRef.current?.focus(), 0)
  }, [])

  // ── Del carrito al cobro sin mouse ───────────────────────
  const irAPago = (i = 0) => {
    const el = pagoRefs.current[i]
    if (!el) return
    setFilaPago(i); el.focus(); el.select()
  }

  const elegirProducto = (p) => {
    if ((p.stock?.[suc] ?? 0) <= 0) return addToast({ kind: "warn", msg: `Sin stock: ${p.name}` })
    const activas = (p.presentaciones || []).filter(x => x.activo !== false)
    if (activas.length > 1 || precioKiloDe(p) > 0 || sePesa(p)) setPres(p)
    else { agregar(p, activas[0] ?? null); setSearch(""); searchRef.current?.focus() }
  }

  // Escáner: código de presentación primero, luego código de producto
  const onEnterBusqueda = (texto) => {
    const q = String(texto ?? search).trim()
    if (!q) return
    setSearch("")
    for (const p of productos) {
      const pres = (p.presentaciones || []).find(pr => pr.codigoBarras && pr.codigoBarras === q)
      if (pres) {
        if ((p.stock?.[suc] ?? 0) <= 0) return addToast({ kind: "warn", msg: `Sin stock: ${p.name}` })
        return agregar(p, pres)
      }
    }
    const exacto = productos.find(p => p.codigoBarras === q || p.sku === q.padStart(4, "0"))
    if (!exacto) return addToast({ kind: "err", msg: `Código no encontrado: ${q}` })
    elegirProducto(exacto)
  }

  // Se ven todos (antes solo 24 y solo los que tenían stock). Para no pintar
  // casi mil botones de golpe, salen de 60 en 60 conforme se baja.
  const TANDA = 60
  const [cuantos, setCuantos] = useState(TANDA)
  useEffect(() => { setCuantos(TANDA) }, [search, suc])
  const coincidentes = useMemo(() => {
    const q = search.trim().toLowerCase()
    const conStock = (p) => (p.stock?.[suc] ?? 0) > 0
    const base = q ? productos.filter(p => coincide(q, p.name, p.sku)) : productos
    // Los que hay en existencia primero; los agotados al final, apagados.
    return [...base.filter(conStock), ...base.filter(p => !conStock(p))]
  }, [productos, search, suc])
  const filtrados = coincidentes.slice(0, cuantos)
  const gridRef = useRef(null)
  const finRef  = useRef(null)
  useEffect(() => {
    const el = finRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setCuantos(n => n + TANDA) }, { root: gridRef.current, rootMargin: "300px" })
    io.observe(el)
    return () => io.disconnect()
  }, [filtrados.length, coincidentes.length])
  // Flechas por los productos; al llegar al final de lo pintado, se pinta más.
  const masProductos = useCallback((d) => {
    if (d < 0 || cuantos >= coincidentes.length) return false
    setCuantos(n => n + TANDA); return false
  }, [cuantos, coincidentes.length])
  useRejillaTeclado({ ref: gridRef, selector: ".vr-tile", searchRef, activo: !presProducto && !pesando && !cobrada && libreAbierto == null, onPasarPagina: masProductos })
  // Tablero: ↓ desde el buscador entra a los renglones y las flechas los recorren
  const tableroRef = useRef(null)
  useRejillaTeclado({ ref: tableroRef, selector: ".vr-fav-tile, .tb-panel-cuerpo button:not(:disabled)", searchRef, activo: enTablero && !search.trim() && !presProducto && !pesando && !cobrada && libreAbierto == null })

  // ── Cobro ────────────────────────────────────────────
  const cobrar = async () => {
    // Un código de barras escaneado en el campo de pago se lee como miles de
    // millones de pesos de cambio (pasó con F-2026-0122). Nadie da tanto cambio.
    if (cambio > CAMBIO_MAXIMO) {
      return addToast({ kind: "err", msg: `El cambio sería ${fmtMoney(cambio)}: revisa lo recibido, parece que se escaneó un código en el pago` })
    }
    if (!puedeCobrar) {
      if (tieneTarjeta && !folioTerminal.trim()) {
        return addToast({ kind: "err", msg: "Falta el folio de la terminal" })
      }
      if (falta > 0) return addToast({ kind: "err", msg: `Faltan ${fmtMoney(falta)} por cubrir` })
      return
    }
    setCobrando(true)
    try {
      const items = cart.map(it => ({
        sku: it.sku, name: it.name, nombre: it.name,
        ...(it.tipo ? { tipo: it.tipo } : {}),
        presId: it.presId, presLabel: it.presLabel,
        precio: it.precio, factor: it.factor, nivel: it.nivel,
        precioRef: it.precioRef ?? null,
        ...(it.precioCliente ? { precioCliente: true, precioLista: it.precioLista } : {}),
        facturable: it.facturable, qty: it.qty,
        iva: conIva && it.facturable !== false,
      }))
      const descuentosPayload = promo.descuentos.map(d => ({
        tipo: "descuento", reglaId: d.reglaId, nombre: d.nombre,
        veces: d.veces, monto: d.monto, facturable: d.facturable,
      }))
      // Sin montos capturados se cobra todo con la primera forma elegida;
      // con reparto, cada línea va como la capturó el cajero
      const pagosPayload = sinCapturar
        ? [{ metodo: pagos[0].metodo, monto: total, ...(pagos[0].metodo === "Vale" ? { vale: String(pagos[0].vale ?? "").trim() } : {}) }]
        : pagos
            .filter(pg => (parseFloat(pg.monto) || 0) > 0)
            .map(pg => ({ metodo: pg.metodo, monto: parseFloat(pg.monto), ...(pg.metodo === "Vale" ? { vale: String(pg.vale ?? "").trim() } : {}) }))
      if (pagosPayload.some(p => p.metodo === "Vale" && !p.vale)) {
        setCobrando(false)
        return addToast({ kind: "err", msg: "Escribe el código del vale (viene en la devolución, p. ej. V-F-2026-0120-1)" })
      }

      // Mismo camino que el flujo largo: se crea la nota y se cobra
      const nota = await postNota({
        fecha: todayISO(), cliente: cliente || "Mostrador",
        vendedor: user?.name ?? "Caja", sucursal: suc,
        items: [...items, ...descuentosPayload], pagos: pagosPayload, subtotal, iva, total,
        observaciones: "Venta rápida",
        domicilio: domicilio ?? undefined,
      })
      const rc = await cobrarNota(nota.id, {
        pagos: pagosPayload,
        sucursal: suc,
        folioTerminal: folioTerminal.trim() || undefined,
        surte: surte !== suc ? surte : undefined,
      })

      setCobrada({
        folio: nota.folio, cliente: cliente || "Mostrador",
        fecha: todayISO(), hora: horaLocal(),
        pagos: pagosPayload,
        totals: { subtotal, iva, total, subtotalFact, subtotalNoFact, descuentos: promo.descuentos },
        cambio,
        items,
      })
      addToast({ kind: "ok", msg: `Cobrado ${fmtMoney(total)} · ${nota.folio}` })
      if (domicilio) addToast(rc?.pedido === false
        ? { kind: "warn", msg: "Se cobró, pero no se creó el pedido del cliente: captúralo en Pedidos Clientes" }
        : { kind: "ok", msg: `Pedido de ${cliente} registrado en Pedidos Clientes` })
      setVentas(n => n + 1)
      onCobrada?.()
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
    } finally {
      setCobrando(false)
    }
  }

  // ── Se lo lleva y paga después ──────────────────────
  // Se crea la nota igual que al cobrar, pero en lugar de cobrarla se marca
  // como llevada: sale del inventario y queda en Caja como Por cobrar.
  const [llevar, setLlevar] = useState(null)   // null | { notaId, folio, faltantes }
  const [llevando, setLlevando] = useState(false)
  const lineasNota = () => [
    ...cart.map(it => ({
      sku: it.sku, name: it.name, nombre: it.name, ...(it.tipo ? { tipo: it.tipo } : {}),
      presId: it.presId, presLabel: it.presLabel, precio: it.precio, factor: it.factor, nivel: it.nivel,
      precioRef: it.precioRef ?? null, ...(it.precioCliente ? { precioCliente: true, precioLista: it.precioLista } : {}),
      facturable: it.facturable, qty: it.qty, iva: false,
    })),
    ...promo.descuentos.map(d => ({ tipo: "descuento", reglaId: d.reglaId, nombre: d.nombre, veces: d.veces, monto: d.monto, facturable: d.facturable })),
  ]
  const abrirLlevar = () => { if (cart.length && !cobrando) setLlevar({ notaId: null, folio: null, faltantes: null }) }
  const cerrarLlevar = () => {
    // Si la nota ya se había creado (faltó inventario) y no se entregó, se cancela
    if (llevar?.notaId) cancelarNota(llevar.notaId).catch(() => {})
    setLlevar(null)
    setTimeout(() => searchRef.current?.focus(), 0)
  }
  const confirmarLlevar = async ({ quien, compromiso, forzar }) => {
    setLlevando(true)
    try {
      let { notaId, folio } = llevar ?? {}
      const lineas = lineasNota()
      if (!notaId) {
        const nota = await postNota({
          fecha: todayISO(), cliente: quien, vendedor: user?.name ?? "Caja", sucursal: suc,
          items: lineas, pagos: [], subtotal, iva, total,
          observaciones: "Venta rápida · se lo llevó, paga después", domicilio: domicilio ?? undefined,
        })
        notaId = nota.id; folio = nota.folio
        setLlevar(l => ({ ...l, notaId, folio }))
      }
      const r = await llevarNota(notaId, { sucursal: suc, quien, compromiso, forzar, forzadoPor: user?.name ?? "", por: user?.name ?? "", surte: surte !== suc ? surte : undefined })
      setLlevar(null)
      setCobrada({
        folio, cliente: quien, fecha: todayISO(), hora: horaLocal(), pagos: [],
        totals: { subtotal, iva, total, subtotalFact, subtotalNoFact, descuentos: promo.descuentos },
        cambio: 0, items: lineas.filter(l => l.tipo !== "descuento"), llevada: true, compromiso,
      })
      addToast({ kind: "ok", msg: `${folio}: ${quien} se lo lleva · queda en Caja por cobrar ${fmtMoney(total)}` })
      if (domicilio && r?.pedido === false) addToast({ kind: "warn", msg: "No se creó el pedido del cliente: captúralo en Pedidos Clientes" })
      setVentas(n => n + 1)
      onCobrada?.()
    } catch (err) {
      if (err.status === 409 && err.datos?.faltantes?.length) setLlevar(l => ({ ...l, faltantes: err.datos.faltantes }))
      else addToast({ kind: "err", msg: err.message })
    } finally { setLlevando(false) }
  }

  const nuevaVenta = () => {
    setCobrada(null); setCart([]); setSearch(""); setCliente("Mostrador"); setDomicilio(null)
    setPagos([{ metodo: "Efectivo", monto: "" }]); setFolioTerminal("")
  }

  const imprimir = () => {
    imprimirNotaRollo()
  }

  // ── Notas en espera: se guarda la actual y se atiende al siguiente ──
  const guardarActual = () => ponerEnEspera({ cart, cliente, domicilio, sucursal: suc, vendedor: user?.name, origen: "rapida" })
  const ponerActualEnEspera = () => {
    if (!cart.length || cobrada) return
    const n = guardarActual()
    nuevaVenta()
    addToast({ kind: "ok", msg: `En espera: ${nombreDe(n)}. Ya puedes atender al siguiente` })
    setTimeout(() => searchRef.current?.focus(), 0)
  }
  // Retomar una: si hay otra a medias, esa se queda en espera en su lugar
  const retomar = (n) => {
    const nota = sacarDeEspera(n.id)
    if (!nota) return
    if (cart.length) guardarActual()
    setCobrada(null); setSearch("")
    setCart(nota.cart); setCliente(nota.cliente || "Mostrador")
    setDomicilio(nota.domicilio ? { ...nota.domicilio, surte: nota.domicilio.surte || suc } : null)
    setPagos([{ metodo: "Efectivo", monto: "" }]); setFolioTerminal("")
    addToast({ kind: "ok", msg: cart.length ? `Retomada ${nombreDe(nota)} · la anterior quedó en espera` : `Retomada ${nombreDe(nota)}` })
    setTimeout(() => searchRef.current?.focus(), 0)
  }

  // ── Teclado: cliente, renglones de la nota y avanzar ──
  const enfocarCliente = () => {
    const b = document.querySelector(".vr-cobro .ce .select-trigger")
    if (!b) return
    b.focus()
    if (b.getAttribute("aria-expanded") !== "true") b.click()
  }
  const lineasDom = () => [...document.querySelectorAll(".vr-items .vr-item")]
  const enfocarLinea = (i) => {
    const ls = lineasDom()
    if (!ls.length) return false
    const el = ls[Math.max(0, Math.min(ls.length - 1, i ?? ls.length - 1))]
    el.focus(); el.scrollIntoView({ block: "nearest" })
    return true
  }
  const enCobro = (t) => pagoRefs.current.includes(t) || t === folioRef.current || !!t?.closest?.(".vr-pago-fila")
  // F10: de los productos al cobro; en el cobro, cobra (o dice qué falta)
  const avanzar = (t) => {
    if (cobrada) return nuevaVenta()
    if (!cart.length) { addToast({ kind: "warn", msg: "La nota está vacía: agrega productos primero" }); return searchRef.current?.focus() }
    if (!enCobro(t)) return irAPago(0)
    if (puedeCobrar) return cobrar()
    if (tieneTarjeta && !folioTerminal.trim()) { addToast({ kind: "warn", msg: "Falta el folio de la terminal" }); return folioRef.current?.focus() }
    if (falta > 0) addToast({ kind: "warn", msg: `Faltan ${fmtMoney(falta)}: escríbelo o agrega otra forma de pago con +` })
  }
  const teclasLinea = (e, i, it) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return
    const qtyInput = e.currentTarget.querySelector(".qty-stepper input")
    const k = e.key
    if (k === "ArrowDown") { e.preventDefault(); if (!enfocarLinea(i + 1) || i + 1 >= cart.length) irAPago(0) }
    else if (k === "ArrowUp") { e.preventDefault(); if (i === 0) searchRef.current?.focus(); else enfocarLinea(i - 1) }
    else if (k === "+" || k === "=") { e.preventDefault(); setQty(it.key, it.qty + 1) }
    else if (k === "-") {
      e.preventDefault(); setQty(it.key, it.qty - 1)
      if (it.qty - 1 <= 0) setTimeout(() => { if (!enfocarLinea(i)) searchRef.current?.focus() }, 30)
    }
    else if (k === "Delete" || k === "Backspace") {
      e.preventDefault(); setQty(it.key, 0)
      setTimeout(() => { if (!enfocarLinea(i)) searchRef.current?.focus() }, 30)
    }
    else if (/^[1-9]$/.test(k) && qtyInput) {
      // El número es la nueva cantidad; los siguientes se escriben en el campo
      e.preventDefault(); setQty(it.key, Number(k))
      setTimeout(() => qtyInput.focus(), 0)
    }
    else if (k === "Enter" && qtyInput) { e.preventDefault(); qtyInput.focus(); qtyInput.select() }
    else if (k === "Escape") { e.preventDefault(); searchRef.current?.focus() }
    else if ((k === "e" || k === "E") && it.tipo !== "libre") { e.preventDefault(); setEditarSku(it.sku) }
  }
  // Al cerrar el editor: si se guardó, se recarga el catálogo (la nota queda igual)
  const cerrarEditor = (guardado) => {
    setEditarSku(null)
    if (guardado) {
      getCatalogo().then(setProductos).catch(() => {})
      addToast({ kind: "ok", msg: "Producto guardado. La nota sigue igual: si cambiaste el precio, quita el renglón y vuelve a agregarlo" })
    }
    setTimeout(() => { if (!enfocarLinea()) searchRef.current?.focus() }, 60)
  }

  // Enter cobra cuando hay carrito y el buscador está vacío
  useEffect(() => {
    const onKey = (e) => {
      if (llevar || editarSku || document.querySelector(".modal-backdrop, .pm-overlay")) return
      const hayVentanita = presProducto || pesando || libreAbierto != null
      // Alt + V: Normal ↔ Tablero (F7 lo toma el navegador para la navegación con cursor)
      if (e.altKey && !e.ctrlKey && (e.key === "v" || e.key === "V" || e.code === "KeyV")) {
        e.preventDefault()
        if (!hayVentanita && !cobrada) setVista(enTablero ? "normal" : "tablero")
        return
      }
      const F = { F2: 1, F3: 1, F4: 1, F6: 1, F7: 1, F9: 1, F10: 1 }
      if (F[e.key]) {
        e.preventDefault()
        if (hayVentanita || document.querySelector(".select-menu") && e.key !== "F10" && e.key !== "F3") return
        if (e.key === "F10") { if (!hayVentanita) avanzar(e.target); return }
        if (cobrada) return
        if (e.key === "F2") { setFilaPago(-1); searchRef.current?.focus(); searchRef.current?.select() }
        else if (e.key === "F3") enfocarCliente()
        else if (e.key === "F4") { if (!enfocarLinea()) addToast({ kind: "warn", msg: "La nota está vacía" }) }
        else if (e.key === "F6") abrirLlevar()
        else if (e.key === "F7") setVista(enTablero ? "normal" : "tablero")
        else if (e.key === "F9") setLibreAbierto(search.trim())
        return
      }
      if (e.key !== "F8" && e.target?.closest?.(".vr-item") && e.target.tagName !== "INPUT") return   // lo maneja el renglón
      if (e.key === "F8") {
        e.preventDefault()
        if (!presProducto && !pesando && libreAbierto == null) ponerActualEnEspera()
        return
      }
      if (e.key === "Escape" && !cobrada) {
        // Desde el cobro, Esc regresa al buscador; sin nada en la nota, cierra.
        if (pagoRefs.current.includes(e.target) || e.target === folioRef.current) { e.preventDefault(); setFilaPago(-1); searchRef.current?.focus(); return }
        if (presProducto || pesando || libreAbierto != null || document.querySelector(".pq-fondo, .precio-editable input")) return
        if (!cart.length) return onClose()
        searchRef.current?.focus(); return
      }
      if (e.key !== "Enter" || e.repeat) return
      const tag = e.target?.tagName
      if (tag === "TEXTAREA" || tag === "BUTTON") return
      if (e.target?.closest?.(".select-wrap") || document.querySelector(".select-menu")) return
      if (presProducto || pesando || libreAbierto != null) return
      // Solo mandan el buscador, los montos y el folio: el Enter del precio o
      // de la cantidad es de su propio campo.
      if (tag === "INPUT" && ![searchRef.current, folioRef.current, ...pagoRefs.current].includes(e.target)) return
      // Enter desde un campo de monto cobra si la cuenta ya cuadra
      if (tag === "INPUT" && e.target !== searchRef.current && !puedeCobrar) {
        if (!pagoRefs.current.includes(e.target)) return
        e.preventDefault()
        if (tieneTarjeta && !folioTerminal.trim()) { folioRef.current?.focus(); return }
        if (falta > 0) addToast({ kind: "warn", msg: `Faltan ${fmtMoney(falta)}: escríbelo o agrega otra forma de pago con +` })
        return
      }
      if (cobrada) { e.preventDefault(); nuevaVenta(); return }
      if (search.trim()) return                                        // lo maneja el buscador
      e.preventDefault()
      // Enter en el buscador con productos en la nota: pasa al cobro (forma de
      // pago y cuánto da el cliente). Enter en el cobro: cobra.
      if (e.target === searchRef.current && cart.length) return irAPago(0)
      cobrar()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })

  const notaProps = cobrada ? {
    folio: cobrada.folio, fecha: cobrada.fecha ?? todayISO(), hora: cobrada.hora, cliente: cobrada.cliente ?? "Mostrador",
    vendedor: user?.name ?? "Caja", sucursal: suc,
    items: cobrada.items, pagos: cobrada.pagos, totals: cobrada.totals, cambio: cobrada.cambio,
    ...(cobrada.llevada ? { porCobrar: cobrada.compromiso || true, pie: "Recibí la mercancía: ______________________" } : {}),
  } : null

  return (
    <div className="vr-overlay">
      {notaProps && createPortal(
        <div className="print-nota-wrapper">
          {/* Una sola copia: la del cliente */}
          <NotaImpresa {...notaProps} />
        </div>,
        document.body
      )}

      <div className="vr-header">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Icon name="cart" size={18} />
          <div style={{ fontWeight: 700, fontSize: "var(--fs-md)" }}>Venta rápida</div>
          <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>Cobro directo · {sucursal}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="unidad-seg vr-vista" role="radiogroup" aria-label="Vista">
            <button type="button" role="radio" aria-checked={!enTablero} className={"unidad-op" + (!enTablero ? " activa" : "")} onClick={() => setVista("normal")}>
              <Icon name="cart" size={13} /> Normal
            </button>
            <button type="button" role="radio" aria-checked={enTablero} className={"unidad-op" + (enTablero ? " activa" : "")} onClick={() => setVista("tablero")}
              title="Envíos de mercancía, pedidos de clientes y últimas notas junto al cobro">
              <Icon name="dashboard" size={13} /> Tablero <kbd className="kbd kbd-atajo">Alt+V</kbd>
            </button>
          </div>
          <button className="btn btn-ghost" onClick={onClose}>
            <Icon name="x" size={14} /> Cerrar
          </button>
        </div>
      </div>

      {cobrada ? (
        // ── Cobrada: ticket y siguiente venta ──
        <div className="vr-exito">
          <div className="cobro-check"><span>✓</span></div>
          <div className="vr-exito-titulo">{cobrada.llevada ? "Se lo llevó · por cobrar" : "Cobrado"}</div>
          {cobrada.llevada && (
            <div className="vr-llevada-txt">
              {cobrada.cliente} · queda en <strong>Caja</strong> como Por cobrar{cobrada.compromiso ? ` · ${cobrada.compromiso}` : ""}
            </div>
          )}
          <div className="vr-exito-folio">{cobrada.folio}</div>
          <div className="vr-exito-total">{fmtMoney(cobrada.totals.total)}</div>
          {cobrada.cambio > 0 && (
            <div className="vr-cambio">Cambio: {fmtMoney(cobrada.cambio)}</div>
          )}
          <div style={{ display: "flex", gap: 10, marginTop: 26 }}>
            <button className="btn btn-default btn-lg" onClick={imprimir}>
              <Icon name="print" size={14} /> Imprimir ticket
            </button>
            <button className="btn btn-wine btn-lg" onClick={nuevaVenta}>
              <Icon name="plus" size={14} /> Otra venta <kbd className="kbd">Enter</kbd>
            </button>
          </div>
        </div>
      ) : (
        <div className={"vr-body" + (enTablero ? " vr-body-tablero" : "")}>
          {/* Productos */}
          <div className="vr-productos">
            {pesando && (
              <BasculaPanel
                producto={pesando} suc={surte}
                onAgregar={(item) => { setCart(c => [...c, item]); setPesando(null); setSearch(""); setTimeout(() => searchRef.current?.focus(), 0) }}
                onCerrar={cerrarBascula}
              />
            )}
            <div className="vr-search">
              <div className="vr-search-campo">
              <Icon name="search" size={15} className="icon" />
              <input
                ref={searchRef}
                data-buscador-principal
                placeholder={enTablero ? "Escanea o escribe para buscar productos…" : "Escanea o busca por nombre o código…"}
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== "Enter") return
                  e.preventDefault()
                  // Con código escrito, el Enter es solo del buscador: si sigue de largo,
                  // el atajo general lo toma como "ir al cobro" y el siguiente escaneo
                  // cae en lo que entrega el cliente.
                  const v = e.currentTarget.value.trim()
                  if (v) { e.stopPropagation(); onEnterBusqueda(v) }
                }}
              />
              <span className="vr-search-scan"><Icon name="barcode" size={15} /></span>
              </div>
              <button type="button" className="btn btn-default btn-sm vr-libre-btn" onClick={() => setLibreAbierto(search.trim())} title="Cobrar algo que no está en el catálogo">
                <Icon name="plus" size={12} /> Sin código <kbd className="kbd kbd-atajo">F9</kbd>
              </button>
            </div>

            {enTablero && !search.trim() ? (
              <div ref={tableroRef} className="vr-tablero-teclas">
                <section className="vr-favs">
                  <header className="vr-favs-cab">
                    <span><span className="vr-favs-estrella">★</span> Favoritos</span>
                    <span className="muted">Busca un producto y toca la ☆ (o la tecla <strong>*</strong>) para fijarlo o quitarlo</span>
                  </header>
                  {favs.length === 0
                    ? <div className="vr-favs-vacio">Sin favoritos todavía. Los que más se llevan (ej. Barra Moka) quedan aquí a un toque.</div>
                    : <div className="vr-favs-grid">
                        {favs.map(sku => productos.find(p => p.sku === sku)).filter(Boolean).map(p => {
                          const pres = (p.presentaciones || []).filter(x => x.activo !== false)
                          const desde = pres.find(x => x.precio > 0)?.precio ?? p.precio
                          const agotado = (p.stock?.[suc] ?? 0) <= 0
                          return (
                            <div key={p.sku} className="vr-fav-wrap">
                              <button type="button" className={"vr-fav-tile" + (agotado ? " agotado" : "")} onClick={() => elegirProducto(p)}
                                onKeyDown={e => { if (e.key === "*" || e.key === "Delete") { e.preventDefault(); e.stopPropagation(); toggleFav(p) } }}
                                title={`${p.name} · Enter agrega · * o Supr lo quita de favoritos`}>
                                {p.imagen ? <img src={p.imagen} alt="" className="vr-fav-img" onError={e => { e.currentTarget.style.visibility = "hidden" }} /> : <span className="vr-fav-img vr-fav-sin"><Icon name="box" size={16} /></span>}
                                <span className="vr-fav-txt">
                                  <span className="vr-fav-nombre">{p.name}</span>
                                  <span className="vr-fav-precio">{fmtMoney(desde)}{agotado ? " · sin stock" : ""}</span>
                                </span>
                              </button>
                              <button type="button" tabIndex={-1} className="vr-fav-quitar" onClick={() => toggleFav(p)} title="Quitar de favoritos" aria-label={`Quitar ${p.name} de favoritos`}>
                                <Icon name="x" size={11} />
                              </button>
                            </div>
                          )
                        })}
                      </div>}
                </section>
                <TableroMostrador suc={suc} user={user} addToast={addToast} refrescar={ventas} onRetomar={retomar} />
              </div>
            ) : (
            <div className="vr-grid" ref={gridRef}>
              {cargando
                ? <div className="muted" style={{ padding: 20 }}>Cargando productos…</div>
                : filtrados.map(p => {
                  const pres = (p.presentaciones || []).filter(x => x.activo !== false)
                  const desde = pres.find(x => x.precio > 0)?.precio ?? p.precio
                  const agotado = (p.stock?.[suc] ?? 0) <= 0
                  return (
                    <div key={p.sku} className="vr-tile-wrap">
                    <button className={"vr-tile" + (agotado ? " agotado" : "")} onClick={() => elegirProducto(p)}
                      onKeyDown={e => { if (e.key === "*") { e.preventDefault(); e.stopPropagation(); toggleFav(p) } }}>
                      <span className="vr-tile-sku">{p.sku}</span>
                      <span className="vr-tile-name">{p.name}</span>
                      <span className="vr-tile-precio">
                        {pres.length > 1 ? "Desde " : ""}{fmtMoney(desde)}
                      </span>
                      {agotado && <span className="vr-tile-agotado">Sin stock</span>}
                    </button>
                    <button type="button" tabIndex={-1} className={"vr-fav-estrella" + (esFav(p.sku) ? " on" : "")}
                      onClick={() => toggleFav(p)} title={esFav(p.sku) ? "Quitar de favoritos (*)" : "Poner en favoritos (*)"} aria-label="Favorito">
                      {esFav(p.sku) ? "★" : "☆"}
                    </button>
                    </div>
                  )
                })
              }
              {!cargando && cuantos < coincidentes.length && <div ref={finRef} className="vr-mas">Cargando más…</div>}
              {!cargando && !coincidentes.length && (
                <div className="sin-resultados-libre" style={{ padding: 20 }}>
                  <div className="muted">No hay productos con «{search.trim()}».</div>
                  <button className="btn btn-wine btn-sm" onClick={() => setLibreAbierto(search.trim())}>
                    <Icon name="plus" size={12} /> Agregarlo como producto sin código
                  </button>
                </div>
              )}
            </div>
            )}
          </div>

          {/* Cobro */}
          <div className="vr-cobro">
            <NotasEsperaBarra suc={suc} hayNota={cart.length > 0} onGuardar={ponerActualEnEspera} onRetomar={retomar} />
            <div className="vr-items">
              {cart.length === 0
                ? <div className="vr-vacio">Escanea un producto para empezar</div>
                : cart.map((it, i) => (
                  <div key={it.key} className="vr-item" tabIndex={0} onKeyDown={e => teclasLinea(e, i, it)}
                    aria-label={`${it.name}, ${it.qty} × ${it.presLabel ?? ""}. + o − cambia la cantidad, Supr la quita`}>
                    <div style={{ minWidth: 0 }}>
                      <div className="vr-item-name">{it.name}</div>
                      <div className="vr-item-pres">
                        <EtiquetaPrecio it={it} />
                        {it.presLabel} ·{" "}
                        <PrecioEditable precio={it.precio} marca={marcaDe(it)} editable={(editaPrecios && !precioBloqueado(it)) || it.tipo === "libre"}
                          grupo={it.tipo === "libre" ? null : grupoDe(it)} onGuardar={(n, o) => guardarPrecio(it, n, o)} />
                      </div>
                    </div>
                    <div className="vr-item-acciones">
                      {it.tipo !== "libre" && (
                        <button type="button" className="vr-item-editar" tabIndex={-1} onClick={() => setEditarSku(it.sku)} title="Editar producto (E) · la nota no se pierde" aria-label={`Editar ${it.name}`}>
                          <Icon name="edit" size={13} />
                        </button>
                      )}
                      <div className="qty-stepper">
                        <button onClick={() => setQty(it.key, it.qty - 1)}>−</button>
                        <input
                          type="number" min="1" value={it.qty}
                          onChange={e => { const n = parseInt(e.target.value); if (!isNaN(n)) setQty(it.key, n) }}
                          onKeyDown={e => {
                            // Enter o Esc: regresa al renglón (y de ahí ↑ ↓ o F10)
                            if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.closest(".vr-item")?.focus() }
                          }}
                        />
                        <button onClick={() => setQty(it.key, it.qty + 1)}>+</button>
                      </div>
                      <div className="vr-item-total">{fmtMoney(it.precio * it.qty)}</div>
                    </div>
                  </div>
                ))
              }
            </div>

            <div className="vr-resumen">
              {promo.descuentos.map(d => (
                <div className="vr-row promo-row" key={d.reglaId}>
                  <span>{d.nombre}{d.veces > 1 ? ` ×${d.veces}` : ""}</span>
                  <span className="num">−{fmtMoney(d.monto)}</span>
                </div>
              ))}
              <div className="vr-row"><span>Subtotal</span><span className="num">{fmtMoney(subtotal)}</span></div>
              <div className="vr-row total"><span>Total</span><span key={total} className="num flash">{fmtMoney(total)}</span></div>

              {/* Formas de pago: se puede repartir entre varias */}
              <div className="vr-pagos">
                {pagos.map((pg, i) => (
                  <div key={i} className={"vr-pago-fila" + (filaPago === i ? " activa" : "")}>
                    <div className="vr-metodos" role="radiogroup" aria-label={`Forma de pago ${i + 1}`}>
                      {METODOS.map(m => (
                        <button key={m} type="button" role="radio" aria-checked={pg.metodo === m} tabIndex={-1}
                          className={"vr-metodo" + (pg.metodo === m ? " sel" : "")} title={m}
                          onClick={() => setPagoField(i, "metodo", m)}>
                          <Icon name={ICONO_METODO[m]} size={18} /><span>{m === "Transferencia" ? "Transf." : m}</span>
                        </button>
                      ))}
                    </div>
                    <input
                      type="number" step="0.01" min="0"
                      className="vr-pago-monto"
                      value={pg.monto}
                      onChange={e => setPagoField(i, "monto", e.target.value)}
                      ref={el => (pagoRefs.current[i] = el)}
                      onFocus={() => setFilaPago(i)}
                      onBlur={() => setFilaPago(f => f === i ? -1 : f)}
                      onKeyDown={e => {
                        // Una ráfaga de dígitos + Enter es la pistola, no la cajera: se regresa
                        // el monto como estaba y el código se agrega como producto.
                        const ahora = performance.now(), r = rafagaPago.current
                        if (/^\d$/.test(e.key)) {
                          if (ahora - r.ultimo > 60) { r.n = 0; r.antes = e.currentTarget.value }
                          r.n++; r.ultimo = ahora
                        } else if (e.key === "Enter" && r.n >= 6 && ahora - r.ultimo < 120) {
                          e.preventDefault(); e.stopPropagation()
                          const v = e.currentTarget.value
                          const codigo = v.startsWith(r.antes) ? v.slice(r.antes.length) : v
                          setPagoField(i, "monto", r.antes); r.n = 0
                          setFilaPago(-1); searchRef.current?.focus()
                          onEnterBusqueda(codigo)
                          return
                        } else if (e.key !== "Shift") r.n = 0
                        // ← → forma de pago · ↑ ↓ otro renglón (↑ desde el primero
                        // regresa al buscador) · + reparte el pago
                        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                          e.preventDefault()
                          const k = METODOS.indexOf(pg.metodo) + (e.key === "ArrowRight" ? 1 : -1)
                          setPagoField(i, "metodo", METODOS[(k + METODOS.length) % METODOS.length])
                        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault()
                          const j = i + (e.key === "ArrowDown" ? 1 : -1)
                          if (j < 0) { setFilaPago(-1); searchRef.current?.focus() }
                          else if (j < pagos.length) irAPago(j)
                          else if (tieneTarjeta) folioRef.current?.focus()
                          else { setFilaPago(-1); enfocarCliente() }
                        } else if (e.key === "+") {
                          e.preventDefault(); addPago()
                        } else if (LETRA_METODO[e.key.toLowerCase()] && !e.ctrlKey && !e.altKey) {
                          e.preventDefault(); setPagoField(i, "metodo", LETRA_METODO[e.key.toLowerCase()])
                        }
                      }}
                      aria-label={`Monto en ${pg.metodo} (← → cambia la forma de pago)`}
                      placeholder={i === 0 && total > 0 ? total.toFixed(2) : "0.00"}
                    />
                    {pagos.length > 1 && (
                      <button className="btn btn-ghost btn-sm" onClick={() => removePago(i)} style={{ color: "var(--err)" }}>
                        <Icon name="x" size={12} />
                      </button>
                    )}
                    {pg.metodo === "Vale" && (
                      <input className="vr-vale" value={pg.vale ?? ""} autoComplete="off" name={`vale-${i}`}
                        onChange={e => setPagoField(i, "vale", e.target.value.toUpperCase())}
                        placeholder="Código del vale (V-F-2026-0120-1)" aria-label="Código del vale de cambio" />
                    )}
                  </div>
                ))}
                {pagos.some(p => p.metodo === "Vale") && (
                  <div className="muted" style={{ fontSize: "var(--fs-xs)" }}>El vale se usa completo y no da cambio: la compra tiene que ser del mismo precio o mayor.</div>
                )}
                <ClienteEntrega clientes={clientes} cliente={cliente} onCliente={setCliente}
                  domicilio={domicilio} onDomicilio={setDomicilio} sucursal={suc} compacto />

                <div className="vr-pagos-pie">
                  <button className="btn btn-default btn-sm" onClick={addPago} disabled={!cart.length}>
                    <Icon name="plus" size={12} /> Repartir pago <span className="kbd">+</span>
                  </button>
                  {!sinCapturar && cambio > 0 && <span className="vr-cambio-chip">Cambio {fmtMoney(cambio)}</span>}
                  {!sinCapturar && falta  > 0 && <span className="vr-falta-chip">Faltan {fmtMoney(falta)}</span>}
                  {sinCapturar && cart.length > 0 && (
                    <span className="muted" style={{ fontSize: "var(--fs-xs)" }}>
                      Sin capturar montos se cobra todo con {pagos[0].metodo.toLowerCase()}
                    </span>
                  )}
                </div>
              </div>

              {cart.length > 0 && (
                <div className="cp-ayuda vr-ayuda">
                  {filaPago < 0
                    ? <><kbd>F10</kbd> pasar al cobro · <kbd>F4</kbd> cambiar cantidades · <kbd>F3</kbd> cliente</>
                    : <><kbd>←</kbd><kbd>→</kbd> o <kbd>E</kbd><kbd>T</kbd><kbd>R</kbd><kbd>V</kbd> forma de pago · <kbd>+</kbd> repartir · <kbd>F3</kbd> cliente · <kbd>F10</kbd> cobrar · <kbd>Esc</kbd> volver</>}
                </div>
              )}

              {/* Folio de terminal — obligatorio si hay tarjeta, igual que en el cobro normal */}
              {tieneTarjeta && (
                <div className="vr-terminal">
                  <label>Folio de la terminal</label>
                  <input ref={folioRef}
                    onKeyDown={e => {
                      if (e.key === "ArrowUp") { e.preventDefault(); irAPago(pagos.length - 1) }
                      else if (e.key === "ArrowDown") { e.preventDefault(); enfocarCliente() }
                    }}
                    value={folioTerminal}
                    onChange={e => setFolioTerminal(e.target.value)}
                    placeholder="Requerido para cobrar con tarjeta"
                    style={{ borderColor: folioTerminal.trim() ? "var(--border-strong)" : "var(--err)" }}
                  />
                </div>
              )}

              <button className="btn btn-default vr-llevar" onClick={abrirLlevar} disabled={!cart.length || cobrando}
                title="El cliente se lleva la mercancía y paga después: sale del inventario y queda en Caja por cobrar">
                <Icon name="truck" size={14} /> Se lo lleva · paga después <kbd className="kbd kbd-atajo">F6</kbd>
              </button>
              <button
                className="btn btn-wine btn-lg vr-cobrar"
                onClick={cobrar}
                disabled={!puedeCobrar}
              >
                <Icon name="check" size={15} />
                {cobrando ? "Cobrando…" : `Cobrar ${fmtMoney(total)}`}
                {!cobrando && puedeCobrar && <kbd className="kbd">F10</kbd>}
              </button>
            </div>
          </div>
        </div>
      )}

      {presProducto && (
        <PresPicker
          producto={presProducto}
          suc={suc}
          cart={cart}
          onSelect={(pres) => { agregar(presProducto, pres); setPres(null); setSearch(""); searchRef.current?.focus() }}
          porMonto={precioKiloDe(presProducto) > 0 ? {
            precioKilo: precioKiloDe(presProducto),
            onAgregar: (g, m) => { agregarMonto(presProducto, g, m); setPres(null); setSearch(""); searchRef.current?.focus() },
          } : null}
          onPesar={() => { setPesando(presProducto); setPres(null) }}
          onEditar={() => { setEditarSku(presProducto.sku); setPres(null) }}
          onClose={() => { setPres(null); searchRef.current?.focus() }}
        />
      )}

      <EditarProductoRapido sku={editarSku} user={user} sucursal={sucursal} addToast={addToast} onCerrar={cerrarEditor} />

      <LlevarModal open={!!llevar} cliente={cliente} total={total} folio={llevar?.folio} faltantes={llevar?.faltantes}
        guardando={llevando} onConfirmar={confirmarLlevar} onClose={cerrarLlevar} />

      <ProductoLibre
        open={libreAbierto !== null}
        nombreInicial={libreAbierto ?? ""}
        onAgregar={agregarLibre}
        onClose={() => { setLibreAbierto(null); searchRef.current?.focus() }}
      />
    </div>
  )
}
