import { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { createPortal } from "react-dom"
import Icon from "../components/Icon"
import { useRejillaTeclado, enfocarPrimero } from "../teclado"
import Stepper from "../components/Stepper"
import Modal from "../components/Modal"
import PresPicker, { AbrirCajaModal, CartItemPreciosModal } from "../components/PresPicker"
import { TilesSkeleton } from "../components/Skeleton"
import Select from "../components/Select"
import { SUCURSALES, TIPOS_CONFIG } from "../data"
import { getCatalogo, postNota, crearBorrador, confirmarNota, cancelarBorrador, getClientes, postAbrirCaja, printFolio, getPromos, guardarItemsBorrador, getStockComprometido, actualizarPrecio, getPerfil, precioGrupo, agregarPieza } from "../api"
import PrecioEditable, { NubeActualizado } from "../components/PrecioEditable"
import ProductoLibre from "../components/ProductoLibre"
import BasculaPanel, { sePesa } from "../components/BasculaPanel"
import ClienteEntrega from "../components/ClienteEntrega"
import { puedeEditarPrecios } from "../../shared/roles"
import { fmtMoney, fmtBase, todayISO, tipoLabel, precioMenudeo } from "../utils"
import { evaluarPromos, sugerenciasPromos, describirRegla, simularRegla, soloProductos } from "../promos"
import JsBarcode from "jsbarcode"
import { coincide } from "../buscar"
import NotasEsperaBarra from "../components/NotasEspera"
import { useReglasCliente, aplicarPreciosCliente, conPrecioRealCaja } from "../preciosCliente"
import EtiquetaPrecio from "../components/EtiquetaPrecio"
import EditarProductoRapido from "../components/EditarProductoRapido"
import { ponerEnEspera, sacarDeEspera, nombreDe } from "../notasEspera"

const STEPS = ["Llenar carrito", "Verificar pedido", "Enviar a caja"]

// El folio se dibuja como Code 128 de verdad (con su arranque, su fin y su
// digito de control). Una tipografia de barras se ve igual pero ningun lector
// la reconoce, y este codigo existe justamente para escanearse en caja.
function FolioBarcode({ value }) {
  const svg = useRef(null)
  useEffect(() => {
    if (!svg.current || !value) return
    try {
      JsBarcode(svg.current, value, {
        format: "CODE128", displayValue: false,
        width: 2, height: 60, margin: 0, background: "#fff", lineColor: "#000",
      })
    } catch { /* un folio raro no debe tumbar la pantalla de venta */ }
  }, [value])
  if (!value) return null
  return <svg ref={svg} className="pf-barcode" />
}


export default function VentasPage({ addToast, user, sucursalActiva, preloadedCatalogo, preloadedClientes, onIrACaja }) {
  const [step, setStep]           = useState(0)
  // El IVA ya no se suma solo: se decide en cada venta y arranca apagado
  // El IVA ya no se cobra desde Ventas (se quitó "Para facturar"). Se deja
  // en falso para que las notas nuevas viajen sin IVA.
  const conIva = false
  const [promos, setPromos]       = useState([])
  // En pantalla chica la nota vive abajo como hoja: esto la despliega
  const [notaAbierta, setNotaAbierta] = useState(false)
  const [verPaquetes, setVerPaquetes] = useState(false)
  const [folioImpreso, setFolioImpreso] = useState(false)
  const [borradorId, setBorradorId]     = useState(null)
  const creatingRef = useRef(false) // evita crear borrador duplicado
  const [productos, setProductos] = useState(preloadedCatalogo ?? [])

  // ¿Puede cambiar precios? Se vuelve a preguntar al abrir Ventas: el permiso
  // que dirección da desde Equipo se nota sin cerrar sesión. El servidor
  // revisa lo mismo; esto solo decide si se muestra el lápiz.
  const [editaPrecios, setEditaPrecios] = useState(() => puedeEditarPrecios(user))
  useEffect(() => {
    let vivo = true
    getPerfil()
      .then(p => { if (vivo && p?.gestionable) setEditaPrecios(puedeEditarPrecios(p)) })
      .catch(() => {})
    return () => { vivo = false }
  }, [user?.email])
  const [clientes, setClientes]   = useState(preloadedClientes ?? [])
  const [loading, setLoading]     = useState(true)
  const [search, setSearch]       = useState("")
  const [cat, setCat]             = useState("all")
  const [suc, setSuc]             = useState(sucursalActiva || "centro")
  const [cart, setCart]           = useState([])
  const [cliente, setCliente]     = useState("Mostrador")
  // Se le lleva: { surte, fechaEntrega, horaEntrega, direccion, notas } o null
  const [domicilio, setDomicilio] = useState(null)
  const [saving, setSaving]       = useState(false)
  const [folio, setFolio]         = useState(null)
  const [notaEnviada, setNotaEnviada] = useState(null)
  // Mercancía que otros ya tienen apartada en sus notas sin cobrar
  const [comprometido, setComprometido] = useState({})

  // Selector de presentación
  const [presModal, setPresModal] = useState(null)
  const [editarSku, setEditarSku] = useState(null)   // producto abierto para editar (la nota sigue)
  const cerrarEditor = (guardado) => {
    setEditarSku(null)
    if (guardado) {
      getCatalogo().then(setProductos).catch(() => {})
      addToast({ kind: "ok", msg: "Producto guardado. La nota sigue igual: si cambiaste el precio, quita el renglón y vuelve a agregarlo" })
    }
    setTimeout(() => searchRef.current?.focus(), 60)
  }
  // Producto en la báscula (se abre sobre el catálogo, la nota sigue a la vista)
  const [pesando, setPesando] = useState(null)

  // Abrir caja
  const [cajaModal, setCajaModal] = useState(null) // { producto, pres, cajaLevel }

  // Precios de ítem en carrito
  const [preciosModal, setPreciosModal] = useState(null) // { item, producto }
  const [libreAbierto, setLibreAbierto] = useState(null)  // null | nombre inicial

  const searchRef = useRef(null)

  useEffect(() => { getPromos().then(setPromos).catch(() => setPromos([])) }, [])

  // El stock real no baja hasta que se cobra. Mientras tanto, dos vendedores
  // veían las mismas 9 piezas y vendían 11. Aquí cada uno publica lo que lleva
  // capturado y lee lo que llevan los demás, para restarlo de lo disponible.
  useEffect(() => {
    if (!borradorId) return
    const t = setTimeout(() => {
      guardarItemsBorrador(borradorId, soloProductos(cart)).catch(() => {})
    }, 700)   // se espera a que deje de teclear, no una llamada por clic
    return () => clearTimeout(t)
  }, [cart, borradorId])

  useEffect(() => {
    let vivo = true
    const leer = () => getStockComprometido(suc, borradorId)
      .then(d => { if (vivo) setComprometido(d ?? {}) })
      .catch(() => {})
    leer()
    const t = setInterval(leer, 10000)
    return () => { vivo = false; clearInterval(t) }
  }, [suc, borradorId])

  // El stock real sí cambia cuando alguien cobra, así que el catálogo también
  // se refresca, más espaciado porque es mucho más pesado.
  useEffect(() => {
    const t = setInterval(() => { getCatalogo().then(setProductos).catch(() => {}) }, 60000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (preloadedCatalogo) setLoading(false)
    Promise.all([getCatalogo(), getClientes()])
      .then(([p, c]) => { setProductos(p); setClientes(c) })
      .finally(() => setLoading(false))
  }, [])

  // Auto-foco al montar
  useEffect(() => {
    searchRef.current?.focus()
    const t = setTimeout(() => { if (!document.querySelector("[role=dialog], .modal")) searchRef.current?.focus() }, 120)
    return () => clearTimeout(t)
  }, [])

  // Restaurar borrador de sessionStorage al montar
  const DRAFT_KEY = `elt_draft_${user?.email ?? "guest"}`
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(DRAFT_KEY)
      if (!saved) return
      const d = JSON.parse(saved)
      if (d.cart?.length && d.folio && d.borradorId) {
        setCart(d.cart)
        setFolio(d.folio)
        setBorradorId(d.borradorId)
        if (d.cliente) setCliente(d.cliente)
        if (d.domicilio) setDomicilio(d.domicilio)
        if (d.suc) setSuc(d.suc)
      }
    } catch {}
  }, [])

  // Persistir borrador en sessionStorage cuando cambia el carrito
  useEffect(() => {
    if (cart.length > 0 && borradorId) {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ cart, folio, borradorId, cliente, suc, domicilio }))
    }
  }, [cart, folio, borradorId, cliente, suc, domicilio])

  // Cuando el buscador pierde el foco y no fue hacia un input/modal,
  // lo devolvemos al buscador para que el escáner siempre aterrice ahí
  useEffect(() => {
    const el = searchRef.current
    if (!el) return
    const onBlur = () => {
      setTimeout(() => {
        const active = document.activeElement
        const tag = active?.tagName
        const enModal = active?.closest("[data-modal]")
        if (!enModal && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && tag !== "BUTTON") {
          searchRef.current?.focus()
        }
      }, 80)
    }
    el.addEventListener("blur", onBlur)
    return () => el.removeEventListener("blur", onBlur)
  }, [])

  const tipos = useMemo(() => {
    const set = new Set(productos.map(p => p.tipo).filter(Boolean))
    return [
      { id: "all", name: "Todos" },
      // Nombre legible del tipo ("Rollos alta densidad"), no el id interno
      ...[...set]
        .map(t => ({ id: t, name: tipoLabel(t, TIPOS_CONFIG) }))
        .sort((a, b) => a.name.localeCompare(b.name, "es")),
    ]
  }, [productos])

  const sucObj = SUCURSALES.find(s => s.id === suc)

  const filtered = useMemo(() =>
    productos.filter(p => {
      if (cat !== "all" && p.tipo !== cat) return false
      if (search) {
        // El escáner manda el código tal cual y debe acertar exacto; lo que
        // se teclea a mano se busca por palabras.
        const raw = search.trim()
        const porCodigo = (p.codigoBarras && p.codigoBarras === raw)
          || (Array.isArray(p.presentaciones) && p.presentaciones.some(pr => pr.codigoBarras && pr.codigoBarras === raw))
        if (!porCodigo && !coincide(search, p.name, p.sku)) return false
      }
      return true
    }), [productos, search, cat])

  // El catálogo entero son cientos de tarjetas: de golpe es una pared y hay
  // que rodar mucho para llegar al final. Se parte en páginas.
  const POR_PAGINA = 48
  const [pagina, setPagina] = useState(1)
  const gridRef = useRef(null)
  const totalPaginas = Math.max(1, Math.ceil(filtered.length / POR_PAGINA))
  // Al cambiar de filtro, de sucursal o de búsqueda, volver al principio: si
  // alguien estaba en la página 7 y filtra, la 7 ya no existe y se ve vacío.
  useEffect(() => { setPagina(1) }, [search, cat, suc])
  // Si la lista encoge, la página guardada puede quedar fuera de rango. Se
  // recorta aquí al vuelo en vez de arreglarlo con otro efecto: dos efectos
  // peleando por el mismo número hacían que al buscar desde la página 5
  // cayeras en la ÚLTIMA página de resultados en lugar de la primera.
  const paginaActual = Math.min(pagina, totalPaginas)
  const visibles = filtered.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA)
  // Cambiar de página y quedarse a media altura desorienta: se vuelve arriba.
  useEffect(() => { gridRef.current?.scrollTo({ top: 0 }) }, [paginaActual])

  // Flechas por los productos; al llegar al borde de la página se pasa a la
  // siguiente (o a la anterior) sin soltar el teclado.
  const pasarPagina = useCallback((d) => {
    const n = paginaActual + d
    if (n < 1 || n > totalPaginas) return false
    setPagina(n)
    enfocarPrimero(gridRef, d > 0 ? ".product-tile" : ".product-tile:last-of-type", 120)
    return true
  }, [paginaActual, totalPaginas])
  useRejillaTeclado({
    ref: gridRef, selector: ".product-tile", searchRef, onPasarPagina: pasarPagina,
    activo: step === 0 && !presModal && !pesando && !cajaModal && !preciosModal && libreAbierto == null && !verPaquetes,
  })

  const handleSearchEnter = () => {
    if (!search.trim()) return
    const q = search.trim()
    setSearch("")

    // 1) Barcode exacto de presentación → agrega directo sin modal
    for (const p of productos) {
      const presMatch = Array.isArray(p.presentaciones) && p.presentaciones.find(pr => pr.codigoBarras && pr.codigoBarras === q)
      if (presMatch) {
        const stock = p.stock[suc] ?? 0
        if (stock <= 0) {
          addToast({ kind: "warn", msg: `Sin stock: ${p.name} (${presMatch.label}) en ${suc}` })
          return
        }
        checkAndAdd(p, presMatch)
        return
      }
    }

    // 2) Barcode/SKU de producto → abre modal o agrega directo
    const exact = productos.find(p => p.codigoBarras === q || p.sku === q.padStart(4, "0"))
    if (!exact) {
      addToast({ kind: "err", msg: `Código no encontrado: ${q}` })
      return
    }
    handleProductoClick(exact)
  }

  // ── Agregar al carrito ──────────────────────────────────
  // Señal visual de que el producto entró a la nota (el cajero mira el
  // producto, no el panel: el destello es lo que le confirma el registro)
  const [cartPulse, setCartPulse] = useState(false)
  const pulseCart = () => {
    setCartPulse(false)
    requestAnimationFrame(() => setCartPulse(true))
    setTimeout(() => setCartPulse(false), 450)
  }

  // Listo para el siguiente: buscador vacío (vuelven a verse todos) y con
  // el cursor puesto, para seguir con el teclado o el escáner sin el mouse.
  // En pantallas táctiles no se enfoca, para no abrir el teclado solo.
  const listoParaOtro = () => {
    setSearch("")
    if (window.matchMedia?.("(pointer: fine)").matches) setTimeout(() => searchRef.current?.focus(), 0)
  }

  const addToCartWithPres = (p, presElegida) => {
    // La caja sale con su precio real (el de mayoreo) y el normal de referencia
    const pres = conPrecioRealCaja(presElegida)
    const esMayoreo = pres?.esMayoreo ?? false
    const precio    = pres ? pres.precio : p.precio
    const factor    = pres ? (pres.factor ?? 1) : (p.piezasPorUnidad ?? 1)
    const label     = pres ? (pres.presLabel ?? pres.label) : (p.unidad || "Pieza")
    const presId    = pres ? pres.id + (esMayoreo ? "_may" : "") : "pieza"
    const key       = p.sku + "__" + presId

    setCart(c => {
      const ex = c.find(it => it.key === key)
      if (ex) return c.map(it => it.key === key ? { ...it, qty: it.qty + 1 } : it)
      return [...c, {
        key, sku: p.sku, name: p.name,
        presId, presLabel: label, precio, factor,
        precioRef: pres?.precioCaja ?? precioMenudeo(p, factor),
        nivel: pres?.nivel ?? "pieza",
        facturable: p.facturable !== false,
        esMayoreo,
        qty: 1,
      }]
    })
    pulseCart()
    setNotaAbierta(true)
    listoParaOtro()
    asegurarBorrador()
  }

  // Lo pesado en la báscula: cada pesada es su propio renglón
  const agregarPesada = (item) => {
    setCart(c => [...c, item])
    setPesando(null)
    pulseCart()
    setNotaAbierta(true)
    setSearch("")
    setTimeout(() => searchRef.current?.focus(), 0)
    asegurarBorrador()
  }
  const cerrarBascula = useCallback(() => {
    setPesando(null)
    setTimeout(() => searchRef.current?.focus(), 0)
  }, [])

  // Crear borrador al agregar el primer producto
  const asegurarBorrador = () => {
    if (!borradorId && !creatingRef.current) {
      creatingRef.current = true
      crearBorrador({ sucursal: suc, vendedor: user?.name ?? "" })
        .then(r => { setBorradorId(r.id); setFolio(r.folio) })
        .catch(() => addToast({ kind: "warn", msg: "Sin conexión — folio se generará al enviar" }))
        .finally(() => { creatingRef.current = false })
    }
  }

  // ── Notas en espera (las mismas que ve Venta rápida en esta computadora) ──
  // La nota en espera no guarda el borrador: se cancela para que no aparte
  // mercancía ni folio mientras nadie la toca. Al retomarla se pide uno nuevo.
  const retomadaRef = useRef(false)
  useEffect(() => {
    if (!retomadaRef.current || !cart.length || borradorId) return
    retomadaRef.current = false
    asegurarBorrador()
  }, [cart, borradorId])
  const guardarActual = () => ponerEnEspera({ cart, cliente, domicilio, sucursal: suc, vendedor: user?.name, origen: "ventas" })
  const ponerActualEnEspera = () => {
    if (!cart.length || step !== 0) return
    const n = guardarActual()
    resetVenta()
    addToast({ kind: "ok", msg: `En espera: ${nombreDe(n)}. Ya puedes atender al siguiente` })
  }
  const retomar = (n) => {
    const nota = sacarDeEspera(n.id)
    if (!nota) return
    const habia = cart.length > 0
    if (habia) guardarActual()
    if (borradorId) cancelarBorrador(borradorId).catch(() => {})
    sessionStorage.removeItem(DRAFT_KEY)
    creatingRef.current = false
    setBorradorId(null); setFolio(null)
    retomadaRef.current = true
    setCart(nota.cart); setCliente(nota.cliente || "Mostrador")
    setDomicilio(nota.domicilio ? { ...nota.domicilio } : null)
    setStep(0); setNotaAbierta(true)
    listoParaOtro()
    addToast({ kind: "ok", msg: habia ? `Retomada ${nombreDe(nota)} · la anterior quedó en espera` : `Retomada ${nombreDe(nota)}` })
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "F8") return
      e.preventDefault()
      if (presModal || pesando || cajaModal || preciosModal || libreAbierto != null || verPaquetes || editarSku) return
      if (document.querySelector(".modal-backdrop, .select-menu")) return
      ponerActualEnEspera()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })

  // Completar un paquete desde la sugerencia: agrega justo lo que falta
  const agregarSugerencia = (sug) => {
    for (const falta of sug.faltan) {
      const prod = productos.find(x => String(x.sku) === String(falta.sku))
      if (!prod) { addToast({ kind: "err", msg: `No encuentro ${falta.nombre}` }); continue }
      if ((prod.stock?.[suc] ?? 0) <= 0) { addToast({ kind: "warn", msg: `Sin stock: ${prod.name}` }); continue }
      const pres = (prod.presentaciones || []).find(x => x.id === falta.presId)
        ?? (prod.presentaciones || []).find(x => x.activo !== false)
        ?? null
      for (let i = 0; i < falta.cant; i++) addToCartWithPres(prod, pres)
    }
  }

  // Arma el paquete completo de una regla: todo lo que pide, con su
  // presentación y cantidad. Para una proporción hay que meter la base y el
  // producto beneficiado, si no la regla no se activa.
  const agregarPaquete = (regla) => {
    const c = regla.config ?? {}
    const requisitos = regla.tipo === "proporcion"
      ? [c.porCada, c.aplicaA].filter(Boolean)
      : (c.items ?? []).filter(i => i.sku)
    if (!requisitos.length) return

    let agregados = 0
    for (const req of requisitos) {
      const prod = productos.find(x => String(x.sku) === String(req.sku))
      if (!prod) { addToast({ kind: "err", msg: `No encuentro el producto ${req.sku}` }); continue }
      if ((prod.stock?.[suc] ?? 0) <= 0) { addToast({ kind: "warn", msg: `Sin stock: ${prod.name}` }); continue }
      const pres = (prod.presentaciones || []).find(x => x.id === req.presId)
        ?? (prod.presentaciones || []).find(x => x.activo !== false)
        ?? null
      for (let i = 0; i < (req.cant || 1); i++) addToCartWithPres(prod, pres)
      agregados++
    }
    if (agregados) {
      addToast({ kind: "ok", msg: `${regla.nombre} agregado a la nota` })
      setVerPaquetes(false)
    }
  }

  // Lo que queda: el stock de la sucursal menos lo que ya está apartado en
  // notas de otros vendedores que aún no se cobran.
  // Nunca baja de 0: si lo apartado supera la existencia (notas viejas en caja,
  // o la misma pieza en varias notas) la resta daba "-400" en la tarjeta, que
  // no es inventario sino apartado. El negativo real se avisa aparte.
  const disponibleDe = (p) => Math.max(0, (p.stock?.[suc] ?? 0) - (comprometido[p.sku] ?? 0))

  const handleProductoClick = (p) => {
    const pres    = (p.presentaciones || []).filter(x => x.activo !== false)
    const agotado = disponibleDe(p) <= 0

    if (pres.length === 0) {
      // Sin presentaciones no hay nada que consultar: o se agrega o se avisa
      if (agotado) return addToast({ kind: "warn", msg: (p.stock?.[suc] ?? 0) > 0
        ? `${p.name}: la existencia está apartada en notas sin cobrar (revisa Caja)`
        : `Sin existencia: ${p.name} en ${suc}` })
      addToCartWithPres(p, null)
      return
    }
    // Agotado se abre aunque tenga una sola presentación: es la única forma
    // de consultar precios y empaques con el cliente preguntando
    // Lo que se vende por peso siempre pregunta: ahí está la báscula
    if (agotado || pres.length > 1 || sePesa(p)) { setPresModal(p); return }
    checkAndAdd(p, pres[0])
  }

  const handlePresSelect = (pres) => {
    if (!presModal) return
    setPresModal(null)
    checkAndAdd(presModal, pres)
  }

  // Verifica stock y activa "abrir caja" si es necesario
  const checkAndAdd = (p, pres) => {
    const niveles   = p.stockNiveles?.[suc] ?? {}
    const paqDisp   = niveles.paq   ?? 0
    const piezaDisp = niveles.pieza ?? 0
    const cajasDisp = niveles.caja  ?? 0
    const stockBase = p.stock[suc]  ?? 0

    // Descontar lo que ya está en el carrito para esta presentación
    const enCarrito = cart
      .filter(it => it.sku === p.sku && it.presId === pres.id)
      .reduce((s, it) => s + it.qty, 0)

    // Nivel "paquete" O gramo con factor ≥ 1000 (bolsas 1kg en productos sin migrar)
    const esPaqLevel = pres.nivel === "paquete" ||
      (pres.nivel === "gramo" && pres.factor >= 1000 && pres.id !== "detalle")

    if (esPaqLevel) {
      const factor = pres.factor ?? 1
      // baseStock es la fuente de verdad (incluye cajas cerradas); StockNiveles puede estar desincronizado
      const totalDisp = stockBase > 0
        ? Math.floor(stockBase / factor) - enCarrito
        : paqDisp + Math.floor(piezaDisp / factor) - enCarrito

      if (totalDisp <= 0) {
        addToast({ kind: "warn", msg: `Sin stock: ${p.name} en ${suc}` })
        return
      }
      // Sin paq sueltos pero hay caja/bulto cerrado → preguntar antes de agregar
      if (paqDisp === 0 && cajasDisp > 0) {
        const cajaLevel = (p.presentaciones || []).find(x => x.nivel === "caja" || x.nivel === "bulto")
        if (cajaLevel) { setCajaModal({ producto: p, pres, cajaLevel }); return }
      }
      // Primera vez que se cruza el límite de paq sueltos → avisar que hay que abrir caja/bulto
      if (paqDisp > 0 && enCarrito === paqDisp) {
        addToast({ kind: "warn", msg: `📦 Paq sueltos agotados — necesitas abrir una caja de ${p.name}` })
      }
      addToCartWithPres(p, pres)
      return
    }

    if (pres.nivel === "caja" || pres.nivel === "bulto") {
      // Igual que el paquete: el stock base manda (500 pzs = 10 cajas de 50),
      // aunque no se hayan dado de alta como cajas cerradas
      const cajasReal = stockBase > 0 ? Math.floor(stockBase / (Number(pres.factor) || 1)) : cajasDisp
      if (cajasReal - enCarrito <= 0) {
        addToast({ kind: "warn", msg: `Sin cajas disponibles: ${p.name} en ${suc}` })
        return
      }
    } else {
      // La pieza de una bolsa descuenta gramos: cabe si quedan sus gramos
      const f = pres.nivel === "pieza" && Number(pres.factor) > 1 ? Number(pres.factor) : 1
      if (stockBase - enCarrito * f < f) {
        addToast({ kind: "warn", msg: `Sin stock: ${p.name} en ${suc}` })
        return
      }
    }

    addToCartWithPres(p, pres)
  }

  // Crear la venta por pieza desde la ventana de presentaciones (solo con
  // permiso de precios). Devuelve la presentación para meterla a la nota.
  const crearPieza = async (prod, datos) => {
    try {
      const r = await agregarPieza(prod._id, datos)
      setProductos(prev => prev.map(p => p.sku === prod.sku ? { ...p, presentaciones: r.presentaciones } : p))
      const g = r.presentacion.factor
      addToast({ kind: "ok", msg: r.estimado
        ? `${prod.name}: pieza a ${fmtMoney(r.presentacion.precio)} (≈ ${g} g, calculado por precio; corrígelo en Productos)`
        : `${prod.name}: ahora se vende por pieza a ${fmtMoney(r.presentacion.precio)}` })
      return r.presentacion
    } catch (err) {
      addToast({ kind: "err", msg: `No se agregó la pieza: ${err.message}` })
      throw err
    }
  }

  // La pieza de lo que se vende por peso, o la que se agregó desde Ventas, ya
  // no se corrige aquí: su precio (y sus gramos) se cambian en Productos.
  const precioBloqueado = (it) => {
    if (it.precioCliente) return true   // es el del cliente: se cambia en Clientes
    if (it.nivel !== "pieza") return false
    const prod = productos.find(p => p.sku === it.sku)
    const pres = prod?.presentaciones?.find(x => String(x.id) === String(it.presId).replace(/_may$/, ""))
    return prod?.unidadBase === "gramo" || pres?.agregadaEn === "ventas"
  }

  const confirmarAbrirCaja = async () => {
    if (!cajaModal) return
    const { producto, pres, cajaLevel } = cajaModal
    setCajaModal(null)
    try {
      const paqFactor = pres.factor ?? 1
      const result = await postAbrirCaja({
        producto_codigo: parseInt(producto.sku, 10),
        sucursal: suc,
        cajaFactor: cajaLevel.factor,
        paqFactor,
      })
      // Actualizar stock local — decrementar caja, incrementar paq
      setProductos(prev => prev.map(p => {
        if (p.sku !== producto.sku) return p
        const niveles = { ...(p.stockNiveles ?? {}), }
        const n = { ...(niveles[suc] ?? {}) }
        n.caja = Math.max(0, (n.caja ?? 0) - 1)
        n.paq  = (n.paq ?? 0) + (result.paqsNuevos ?? 0)
        return { ...p, stockNiveles: { ...niveles, [suc]: n } }
      }))
      addToast({ kind: "ok", msg: `Caja abierta → ${result.paqsNuevos} paquetes disponibles` })
    } catch (err) {
      addToast({ kind: "err", msg: `Error al abrir caja: ${err.message}` })
      return
    }
    addToCartWithPres(producto, pres)
  }

  const setQty = (key, qty) => {
    if (qty <= 0) setCart(c => c.filter(it => it.key !== key))
    else setCart(c => c.map(it => it.key === key ? { ...it, qty } : it))
  }

  const incrementQty = (key) => {
    const item = cart.find(it => it.key === key)
    if (!item) return
    if (item.nivel === "paquete") {
      const p = productos.find(pr => pr.sku === item.sku)
      if (p) {
        const niveles   = p.stockNiveles?.[suc] ?? {}
        const paqDisp   = niveles.paq ?? 0
        const stockBase = p.stock?.[suc] ?? 0
        const factor    = item.factor ?? 1
        const totalDisp = stockBase > 0
          ? Math.floor(stockBase / factor) - item.qty
          : (paqDisp + (niveles.pieza ?? 0)) - item.qty
        if (totalDisp <= 0) {
          addToast({ kind: "warn", msg: `Sin stock: ${item.name} en ${suc}` })
          return
        }
        if (paqDisp > 0 && item.qty === paqDisp) {
          addToast({ kind: "warn", msg: `📦 Paq sueltos agotados — necesitas abrir una caja de ${item.name}` })
        }
      }
    }
    setQty(key, item.qty + 1)
  }

  // Precios especiales del cliente de la nota (Clientes › Precios especiales)
  const reglasCliente = useReglasCliente(clientes, cliente)
  useEffect(() => { setCart(c => aplicarPreciosCliente(c, reglasCliente)) }, [cart, reglasCliente])

  const subtotalFact   = cart.filter(it => it.facturable).reduce((s, it) => s + it.precio * it.qty, 0)
  const subtotalNoFact = cart.filter(it => !it.facturable).reduce((s, it) => s + it.precio * it.qty, 0)
  const subtotalBruto  = subtotalFact + subtotalNoFact
  // Reglas de precio: el ahorro se muestra aparte, no se toca el precio de
  // cada línea, y el IVA se calcula ya con el descuento aplicado
  const promo     = useMemo(() => evaluarPromos(cart, promos), [cart, promos])
  const sugerencias = useMemo(
    () => sugerenciasPromos(promo.restantes, promos, productos),
    [promo.restantes, promos, productos],
  )
  // Única lista de lo que se ofrece al vendedor: la usan el contador del botón
  // y el modal. Cuando cada uno tenía su filtro, el modal se quedó sin el de
  // visibilidad y mostraba reglas marcadas como "solo se aplica".
  // Se descarta lo inactivo, lo oculto y lo que no baja el precio de verdad.
  const paquetesOfrecibles = useMemo(
    () => promos.filter(r => {
      if (r.activo === false || r.visible === false) return false
      const sim = simularRegla(r, productos)
      return sim && !sim.incompleta && sim.ahorro > 0
    }),
    [promos, productos],
  )
  const subtotal  = subtotalBruto - promo.total
  const baseIva   = Math.max(0, subtotalFact - promo.totalFacturable)
  const iva       = conIva ? baseIva * 0.16 : 0
  const total     = subtotal + iva

  // Producto sin código: se cobra, no descuenta inventario y queda pendiente
  // de registrar. El sku no es un número a propósito: así el servidor sabe
  // que no hay fila de stock que tocar.
  const agregarLibre = ({ nombre, precio, qty }) => {
    const id = `L${Date.now().toString(36)}`
    setCart(c => [...c, {
      key: `libre__${id}`, sku: id, tipo: "libre", name: nombre,
      presId: "libre", presLabel: "Sin código", precio, factor: 1,
      precioRef: null, nivel: "pieza", facturable: true, esMayoreo: false, qty,
    }])
    pulseCart()
    setNotaAbierta(true)
    listoParaOtro()
    setSearch("")
    if (!borradorId && !creatingRef.current) {
      creatingRef.current = true
      crearBorrador({ sucursal: suc, vendedor: user?.name ?? "" })
        .then(r => { setBorradorId(r.id); setFolio(r.folio) })
        .catch(() => addToast({ kind: "warn", msg: "Sin conexión — folio se generará al enviar" }))
        .finally(() => { creatingRef.current = false })
    }
    addToast({ kind: "ok", msg: `${nombre} agregado · queda pendiente de registrar` })
  }

  const handleCambiarPres = (presNueva) => {
    if (!preciosModal) return
    const nuevaPres = conPrecioRealCaja(presNueva)
    const { item, producto } = preciosModal
    setPreciosModal(null)
    // Quitar el ítem actual del carrito y agregar con la nueva presentación
    setCart(c => c.filter(it => it.key !== item.key))
    // Necesitamos qty actual antes de borrar
    const qty = item.qty
    const esMayoreo = nuevaPres?.esMayoreo ?? false
    const precio    = nuevaPres.precio
    const factor    = nuevaPres.factor ?? 1
    const label     = nuevaPres.presLabel ?? nuevaPres.label
    const presId    = nuevaPres.id + (esMayoreo ? "_may" : "")
    const key       = producto.sku + "__" + presId
    setCart(c => {
      const ex = c.find(it => it.key === key)
      if (ex) return c.map(it => it.key === key ? { ...it, qty: it.qty + qty } : it)
      return [...c, {
        key, sku: producto.sku, name: producto.name,
        presId, presLabel: label, precio, factor,
        precioRef: nuevaPres?.precioCaja ?? precioMenudeo(producto, factor),
        nivel: nuevaPres?.nivel ?? "pieza",
        facturable: producto.facturable !== false,
        esMayoreo, qty,
      }]
    })
  }

  // La marca de "actualizado" de una línea de la nota: misma llave que usa el
  // servidor ("base" sin presentaciones, "caja_may" para mayoreo de caja).
  // "pieza" sin más es la línea sin presentación, pero hay productos con una
  // presentación que se llama justo "pieza": esa es real y tiene su precio.
  const presDeLinea = (it) => {
    const id = String(it.presId ?? "").replace(/_may$/, "")
    const prod = productos.find(p => p.sku === it.sku)
    return prod?.presentaciones?.some(x => String(x.id) === id) ? id : null
  }
  const llaveDe = (it) => presDeLinea(it) ? it.presId : (String(it.presId).endsWith("_may") ? "base_may" : "base")
  const marcaDe = (it) => productos.find(p => p.sku === it.sku)?.preciosActualizados?.[llaveDe(it)] ?? null

  // Corregir el precio en la nota lo corrige en el catálogo: los precios se
  // van poniendo al día conforme se vende.
  const grupoDe = (it) => {
    const g = String(productos.find(p => p.sku === it.sku)?.grupo ?? "").trim()
    if (!g) return null
    return { nombre: g, total: productos.filter(p => String(p.grupo ?? "").trim().toLowerCase() === g.toLowerCase()).length }
  }

  const guardarPrecio = async (it, nuevo, opciones = {}) => {
    if (it.tipo === "libre") {   // no hay catálogo que actualizar: solo esta nota
      setCart(c => c.map(x => x.key === it.key ? { ...x, precio: nuevo } : x))
      return
    }
    const prod = productos.find(p => p.sku === it.sku)
    if (!prod) return
    const presId  = presDeLinea(it)
    const mayoreo = !!it.esMayoreo
    const grupo = opciones.todoGrupo ? String(prod.grupo ?? "").trim() : ""
    if (grupo) {
      try {
        const presLabel = presId ? (prod.presentaciones.find(x => String(x.id) === presId)?.label ?? it.presLabel) : null
        const r = await precioGrupo({ grupo, presId, presLabel, mayoreo, precio: nuevo, por: user?.name ?? "" })
        const skus = new Set(r.actualizados.map(x => x.sku))
        setCart(c => c.map(x => skus.has(x.sku) && x.presId === it.presId ? { ...x, precio: r.precio } : x))
        getCatalogo().then(setProductos).catch(() => {})
        const faltan = r.sinPresentacion?.length ? ` (${r.sinPresentacion.length} no tienen ${it.presLabel})` : ""
        addToast({ kind: "ok", msg: `${grupo}: ${it.presLabel} → ${fmtMoney(r.precio)} en ${skus.size} productos${faltan}` })
      } catch (err) {
        addToast({ kind: "err", msg: `No se guardó el precio del grupo: ${err.message}` })
        throw err
      }
      return
    }
    try {
      const r = await actualizarPrecio(prod._id, { presId, mayoreo, precio: nuevo, por: user?.name ?? "" })
      const campo = mayoreo ? "precioMayoreo" : "precio"
      setCart(c => c.map(x => x.key === it.key ? { ...x, precio: r.precio } : x))
      setProductos(prev => prev.map(p => {
        if (p.sku !== it.sku) return p
        const cambio = presId
          ? { presentaciones: p.presentaciones.map(x => String(x.id) === presId ? { ...x, [campo]: r.precio } : x) }
          : { [campo]: r.precio }
        return { ...p, ...cambio, preciosActualizados: r.preciosActualizados ?? p.preciosActualizados }
      }))
      addToast({ kind: "ok", msg: r.marca
        ? `Precio actualizado: ${it.name} ${it.presLabel} → ${fmtMoney(r.precio)}`
        : `Precio guardado (${fmtMoney(r.precio)}), pero no se pudo guardar la marca de actualizado` })
    } catch (err) {
      addToast({ kind: "err", msg: `No se guardó el precio: ${err.message}` })
      throw err
    }
  }

  const resetVenta = useCallback(() => {
    if (borradorId) cancelarBorrador(borradorId).catch(() => {})
    sessionStorage.removeItem(`elt_draft_${user?.email ?? "guest"}`)
    setBorradorId(null)
    creatingRef.current = false
    setCart([]); setStep(0); setFolio(null); setNotaEnviada(null)
    setFolioImpreso(false)
    setCliente("Mostrador"); setDomicilio(null)
    setSearch(""); setCat("all")
    getCatalogo().then(setProductos).catch(() => {})
  }, [borradorId, user?.email])

  // Los descuentos viajan como líneas propias de la nota: Caja no los
  // recalcula, los cobra tal como se acordaron con el cliente
  const promosPayload = () => promo.descuentos.map(d => ({
    tipo: "descuento", reglaId: d.reglaId, nombre: d.nombre,
    veces: d.veces, monto: d.monto, facturable: d.facturable,
  }))

  const itemsPayload = () => cart.map(it => ({
    sku: it.sku, name: it.name, nombre: it.name,
        ...(it.tipo ? { tipo: it.tipo } : {}),
    presId: it.presId, presLabel: it.presLabel,
    precio: it.precio, factor: it.factor,
    precioRef: it.precioRef ?? null,
    ...(it.precioCliente ? { precioCliente: true, precioLista: it.precioLista } : {}),
    nivel: it.nivel ?? "pieza",
    facturable: it.facturable, qty: it.qty,
    iva: conIva && it.facturable !== false,
  }))

  const enviarACaja = async () => {
    setSaving(true)
    try {
      let resultFolio, resultId
      if (borradorId) {
        await confirmarNota(borradorId, {
          cliente, vendedor: user?.name ?? "Vendedor",
          items: [...itemsPayload(), ...promosPayload()], pagos: [], subtotal, iva, total,
          domicilio,
        })
        resultFolio = folio
        resultId    = borradorId
      } else {
        const r = await postNota({
          fecha: todayISO(), cliente,
          vendedor: user?.name ?? "Vendedor", sucursal: suc,
          items: [...itemsPayload(), ...promosPayload()], pagos: [], subtotal, iva, total,
          domicilio: domicilio ?? undefined,
        })
        resultFolio = r.folio
        resultId    = r.id
      }
      sessionStorage.removeItem(`elt_draft_${user?.email ?? "guest"}`)
      setBorradorId(null)
      setNotaEnviada({ folio: resultFolio, id: resultId })
      setStep(2)
      addToast({ kind: "ok", msg: `Nota ${resultFolio} enviada a Caja` })
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
    } finally {
      setSaving(false)
    }
  }

  // ── Enter avanza el flujo (teclado de PC/laptop) ─────
  // Tres Enter seguidos: verificar → enviar a caja → imprimir folio.
  // La impresión directa (sin cuadro de diálogo) solo puede hacerla el servidor
  // si corre en la misma computadora que la impresora. Cuando no es así, el
  // folio no se pierde: lo imprime el navegador, que sí ve las impresoras de
  // quien está en la caja.
  const imprimirFolioAqui = () => {
    document.body.classList.add("print-folio")
    window.print()
    document.body.classList.remove("print-folio")
  }

  const imprimirFolio = async () => {
    try {
      await printFolio(notaEnviada.folio, localStorage.getItem("elt_printer") || undefined)
      addToast({ kind: "ok", msg: "Folio enviado a impresora" })
    } catch (e) {
      imprimirFolioAqui()
      // Si el servidor avisó que no le toca imprimir, esto es lo normal y no
      // hay nada que reportar; cualquier otro fallo sí vale la pena contarlo.
      addToast(e?.datos?.motivo
        ? { kind: "ok", msg: "Elige la impresora en el cuadro de Windows" }
        : { kind: "err", msg: `La impresora directa falló (${e.message}). Se abrió el cuadro de Windows.` })
    }
    setFolioImpreso(true)
  }

  const avanzarPaso = () => {
    if (saving) return
    if (step === 0) {
      if (cart.length > 0) setStep(1)
      return
    }
    if (step === 1) { enviarACaja(); return }
    if (step === 2 && notaEnviada) {
      if (!folioImpreso) imprimirFolio()
      else resetVenta()
    }
  }

  // ── Verificar (paso 2): ← → recorren Cliente, Editar carrito y Enviar a
  // Caja; Enter hace lo del que esté marcado. Entra marcado "Enviar a Caja",
  // así llegar y dar Enter sigue enviando.
  const verifRef = useRef(null)
  useEffect(() => {
    if (step !== 1) return
    const controles = () => [...(verifRef.current?.querySelectorAll(".verif-ctl, .verif-cliente button.select-trigger, .verif-cliente .select-wrap > button, .verif-cliente .ce-check input") ?? [])]
      .filter((el, i, a) => a.indexOf(el) === i && !el.disabled)
    const t = setTimeout(() => verifRef.current?.querySelector(".verif-enviar")?.focus(), 60)
    const onKey = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Tab") return
      if (document.querySelector(".select-menu")) return
      // En los datos de la entrega las flechas mueven el cursor del campo
      if (document.activeElement?.closest?.(".ce-entrega")) return
      const lista = controles()
      if (!lista.length) return
      // Orden en pantalla: de izquierda a derecha y de arriba abajo
      lista.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return Math.abs(ra.top - rb.top) > 8 ? ra.top - rb.top : ra.left - rb.left })
      const i = lista.indexOf(document.activeElement)
      if (e.key === "Tab" && i < 0) return
      e.preventDefault()
      const dir = e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey) ? -1 : 1
      const j = i < 0 ? lista.length - 1 : (i + dir + lista.length) % lista.length
      lista[j].focus()
    }
    document.addEventListener("keydown", onKey)
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey) }
  }, [step])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Enter" || e.repeat) return
      const t = e.target
      const tag = t?.tagName
      // Los campos y los botones enfocados mandan sobre el atajo
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return
      if (t?.closest?.(".select-wrap")) return
      // Con un menú o el selector de presentación abiertos, Enter es de ellos
      if (document.querySelector(".select-menu")) return
      if (presModal) return
      e.preventDefault()
      avanzarPaso()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })

  // ── STEP 2: Confirmación ─────────────────────────────
  if (step === 2 && notaEnviada) {
    return (
      <div className="page" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: 0, paddingLeft: 12, paddingRight: 12 }}>
        {createPortal(
          <div className="print-folio-only">
            <span className="pf-empresa">"EL TIANGUIS"</span>
            <span className="pf-sep">--------------------</span>
            <span className="pf-folio">{notaEnviada.folio}</span>
            <FolioBarcode value={notaEnviada.folio} />
            <span className="pf-sep">--------------------</span>
            <span className="pf-subtitulo">Recibido en caja</span>
          </div>,
          document.body
        )}
        <Stepper steps={STEPS} current={2} />
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div className="card" style={{ maxWidth: 480, width: "100%", textAlign: "center", padding: 0 }}>
            <div className="card-body" style={{ padding: 40 }}>
              <div style={{ fontSize: 48, marginBottom: 8 }}>✓</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: "var(--ok)", marginBottom: 16 }}>Nota enviada a Caja</div>
              <div style={{ fontSize: 14, color: "var(--text-muted)", marginBottom: 24 }}>
                El cajero puede buscarla por folio o recibirla automáticamente.
              </div>
              <div style={{ background: "var(--bg-sunken)", borderRadius: 8, padding: "20px 32px", marginBottom: 28 }}>
                <div style={{ fontSize: 12, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 1 }}>Folio</div>
                <div style={{ fontSize: 36, fontWeight: 800, fontFamily: "var(--font-mono)", color: "var(--wine-700)", letterSpacing: 2 }}>
                  {notaEnviada.folio}
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
                {!folioImpreso ? (
                  <button className="btn btn-wine" onClick={imprimirFolio}>
                    <Icon name="print" size={13} /> Imprimir folio <kbd className="kbd">Enter</kbd>
                  </button>
                ) : (
                  <button className="btn btn-wine" onClick={resetVenta}>
                    <Icon name="plus" size={13} /> Nueva venta <kbd className="kbd">Enter</kbd>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ── STEP 1: Verificar pedido ─────────────────────────
  if (step === 1) {
    return (
      <div className="page" ref={verifRef} style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: 0, paddingLeft: 12, paddingRight: 12 }}>
        <Stepper steps={STEPS} current={1} />
        <div style={{ flex: 1, overflow: "auto" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12, marginBottom: 16 }}>
            {cart.map((it, i) => {
              // La línea de la nota no guarda la foto: se toma del catálogo,
              // así una foto recién subida ya aparece aquí
              const imagen = productos.find(p => p.sku === it.sku)?.imagen
              return (
              <div key={i} className="card" style={{ padding: 0, overflow: "hidden" }}>
                <div className={"verif-foto" + (imagen ? "" : " sin-foto")}>
                  {imagen
                    ? <img src={imagen} alt={it.name} loading="lazy" />
                    : <Icon name="box" size={24} />}
                </div>
                <div className="card-body" style={{ padding: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 2 }}>{it.name}</div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
                    {it.presLabel}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button className="btn btn-ghost btn-sm" style={{ padding: "0 8px" }} onClick={() => setQty(it.key, it.qty - 1)}>−</button>
                      <span style={{ minWidth: 28, textAlign: "center", fontWeight: 600 }}>{it.qty}</span>
                      <button className="btn btn-ghost btn-sm" style={{ padding: "0 8px" }} onClick={() => incrementQty(it.key)}>+</button>
                    </div>
                    <div style={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>{fmtMoney(it.precio * it.qty)}</div>
                  </div>
                </div>
              </div>
              )
            })}
          </div>
          <div className="card" style={{ position: "sticky", bottom: 0 }}>
            <div className="card-body" style={{ padding: "12px 16px" }}>
              <div className="verif-cliente" style={{ marginBottom: 10 }}>
                <ClienteEntrega clientes={clientes} cliente={cliente} onCliente={setCliente}
                  domicilio={domicilio} onDomicilio={setDomicilio} sucursal={suc} />
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                  {cart.reduce((s, it) => s + it.qty, 0)} artículos · {cart.length} líneas
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 20, fontWeight: 800 }}>{fmtMoney(total)}</div>
                  <button className="btn btn-default verif-ctl" onClick={() => setStep(0)}><Icon name="chevronLeft" size={13} /> Editar carrito</button>
                  <button className="btn btn-wine verif-ctl verif-enviar" onClick={enviarACaja} disabled={saving}>
                    <Icon name="check" size={13} /> {saving ? "Enviando…" : "Enviar a Caja"}
                    {!saving && <kbd className="kbd">Enter</kbd>}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ── STEP 0: Llenar carrito ───────────────────────────
  return (
    <div className="page" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: 0, paddingLeft: 12, paddingRight: 12 }}>
      {/* Los pasos ya no van aquí arriba: viven encima de la nota, en la
          columna derecha, para no robarle alto al catálogo. */}

      {/* Modales */}
      <ProductoLibre
        open={libreAbierto !== null}
        nombreInicial={libreAbierto ?? ""}
        onAgregar={agregarLibre}
        onClose={() => { setLibreAbierto(null); searchRef.current?.focus() }}
      />
      <Modal
        open={verPaquetes}
        onClose={() => setVerPaquetes(false)}
        title="Paquetes disponibles"
        footer={<button className="btn btn-default" onClick={() => setVerPaquetes(false)}>Cerrar</button>}
      >
        <div className="paquetes-lista">
          {paquetesOfrecibles
            .map(r => ({ r, sim: simularRegla(r, productos) }))
            .map(({ r, sim }) => {
            return (
              <button className="paquete-item" key={r.id} onClick={() => agregarPaquete(r)}>
                <div className="paquete-nombre">
                  {r.nombre}
                  <span className="paquete-agregar"><Icon name="plus" size={12} /> Agregar</span>
                </div>
                <div className="paquete-desc">{describirRegla(r, productos)}</div>
                {(
                  <div className="paquete-ahorro">
                    Normal {fmtMoney(sim.normal)} · queda en <strong>{fmtMoney(sim.queda)}</strong>
                    <span className="paquete-badge">Ahorra {fmtMoney(sim.ahorro)}</span>
                  </div>
                )}
              </button>
            )
          })}
        </div>
      </Modal>

      {presModal && (
        <PresPicker
          producto={presModal} suc={suc} cart={cart}
          onSelect={handlePresSelect}
          onClose={() => { setPresModal(null); setTimeout(() => searchRef.current?.focus(), 0) }}
          onAgregarPieza={editaPrecios ? (datos) => crearPieza(presModal, datos) : undefined}
          onPesar={() => { setPesando(presModal); setPresModal(null) }}
          onEditar={() => { setEditarSku(presModal.sku); setPresModal(null) }}
        />
      )}
      <EditarProductoRapido sku={editarSku} user={user} sucursal={suc} addToast={addToast} onCerrar={cerrarEditor} />
      {cajaModal && (
        <AbrirCajaModal
          producto={cajaModal.producto}
          cajaLevel={cajaModal.cajaLevel}
          paqLabel={cajaModal.pres.label}
          onConfirm={confirmarAbrirCaja}
          onCancel={() => { setCajaModal(null); setTimeout(() => searchRef.current?.focus(), 0) }}
        />
      )}
      {preciosModal && (
        <CartItemPreciosModal
          item={preciosModal.item}
          producto={preciosModal.producto}
          suc={suc}
          onCambiar={handleCambiarPres}
          onClose={() => setPreciosModal(null)}
        />
      )}

      <div className="sales-shell">
        <div className="sales-products">
          {pesando && (
            <BasculaPanel producto={pesando} suc={suc} onAgregar={agregarPesada} onCerrar={cerrarBascula} />
          )}
          {/* Tres zonas: sucursal · buscador · filtros. El buscador va en la
              columna de en medio para que quede centrado en la pantalla pase
              lo que pase a los lados. */}
          <div className="pos-barra">
            <div className="pos-barra-izq">
              <span className="pos-etiqueta">Sucursal</span>
              <Select
                value={suc}
                onChange={e => setSuc(e.target.value)}
                className="select-plano"
                ariaLabel="Sucursal"
                options={SUCURSALES.map(x => ({ value: x.id, label: x.name }))}
              />
            </div>

            <div className="pos-buscador">
              <Icon name="search" size={15} className="icon" />
              <input
                ref={searchRef}
                data-buscador-principal
                placeholder="Buscar por nombre, código o escanear…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== "Enter") return
                  // El escáner siempre manda texto: solo el campo vacío avanza
                  if (search.trim()) handleSearchEnter()
                  else avanzarPaso()
                }}
              />
              {search
                ? <button className="pos-limpiar" onClick={() => { setSearch(""); searchRef.current?.focus() }} title="Limpiar">
                    <Icon name="x" size={13} />
                  </button>
                : <span className="pos-escaner" title="Listo para escáner"><Icon name="barcode" size={15} /></span>}
            </div>

            <div className="pos-barra-der">
              <button className="btn btn-default btn-sm" onClick={() => setLibreAbierto(search.trim())} title="Agregar algo que no está en el catálogo">
                <Icon name="plus" size={12} /> Sin código
              </button>
              {paquetesOfrecibles.length > 0 && (
                <button className="btn btn-default btn-sm paquetes-btn" onClick={() => setVerPaquetes(true)}>
                  <Icon name="sparkle" size={12} /> Paquetes
                  <span className="paquetes-num">{paquetesOfrecibles.length}</span>
                </button>
              )}
              <Select
                value={cat}
                onChange={e => setCat(e.target.value)}
                ariaLabel="Filtrar por tipo de producto"
                options={tipos.map(t => ({ value: t.id, label: t.name }))}
              />
              {cat !== "all" && (
                <button className="btn btn-ghost btn-sm" onClick={() => setCat("all")} title="Quitar el filtro">
                  <Icon name="x" size={12} /> Todos
                </button>
              )}
            </div>
          </div>
          <div className="products-grid" ref={gridRef}>
            {loading
              ? <TilesSkeleton count={8} />
              : visibles.length === 0 && search.trim()
              ? (
                <div className="sin-resultados-libre">
                  <div className="muted">No hay ningún producto con «{search.trim()}».</div>
                  <button className="btn btn-wine btn-sm" onClick={() => setLibreAbierto(search.trim())}>
                    <Icon name="plus" size={12} /> Agregarlo como producto sin código
                  </button>
                </div>
              )
              : visibles.map(p => {
                const stock = disponibleDe(p)
                const apartado = comprometido[p.sku] ?? 0
                const out = stock <= 0, low = !out && stock < p.min
                const pres = (p.presentaciones || []).filter(x => x.activo !== false)
                // Mostrar precio base (primera presentación activa con precio > 0)
                const precioMostrar = pres.length > 0
                  ? (pres.find(x => x.precio > 0)?.precio ?? 0)
                  : p.precio
                const presLabels = pres.length > 0
                  ? pres.map(x => x.label).join(" · ")
                  : (p.unidad || "")
                return (
                  <button key={p.sku} className={"product-tile" + (out ? " agotado" : "")} onClick={() => handleProductoClick(p)}>
                    {(() => {
                      // La nube sale si algún precio del producto ya se puso al día;
                      // el globito dice el más reciente.
                      const marcas = Object.values(p.preciosActualizados ?? {})
                      if (!marcas.length) return null
                      const ultima = marcas.reduce((a, b) => `${b.fecha} ${b.hora}` > `${a.fecha} ${a.hora}` ? b : a)
                      return <span className="tile-nube"><NubeActualizado marca={ultima} size={18} /></span>
                    })()}
                    <div className="sku">{p.sku}</div>
                    <div className="name">{p.name}</div>
                    <div className="meta">
                      <span style={{ fontSize: 10 }}>{presLabels || "—"}</span>
                      <span title={apartado > 0 ? `${fmtBase(apartado, p.unidadBase)} apartados en otras notas` : undefined}>
                        {fmtBase(stock, p.unidadBase)}{apartado > 0 && <span className="apartado-marca">•</span>}
                      </span>
                    </div>
                    <div className="price">
                      {pres.length > 1
                        ? <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Desde {precioMostrar > 0 ? fmtMoney(precioMostrar) : "—"}</span>
                        : precioMostrar > 0 ? fmtMoney(precioMostrar) : <span style={{ fontSize: 11, opacity: .5 }}>Sin precio</span>
                      }
                    </div>
                    {pres.length > 1 && <div className="stock-low" style={{ color: "var(--text-muted)", fontSize: 10 }}>Toca para elegir presentación</div>}
                    {low && <div className="stock-low">⚠ Stock bajo</div>}
                    {out && ((p.stock?.[suc] ?? 0) > 0
                      ? <div className="stock-out" title="Hay existencia, pero está apartada en notas sin cobrar">● Apartado en otras notas</div>
                      : (p.stock?.[suc] ?? 0) < 0
                        ? <div className="stock-out" title="Se cobró más de lo que había registrado: hay que hacer un ajuste de inventario">● Inventario en negativo ({fmtBase(p.stock[suc], p.unidadBase)})</div>
                        : <div className="stock-out">● Sin stock</div>)}
                  </button>
                )
              })}
          </div>

          {!loading && filtered.length > 0 && (
            <div className="pos-paginador">
              <span className="pos-cuenta">
                {filtered.length === 1
                  ? "1 producto"
                  : `${(paginaActual - 1) * POR_PAGINA + 1}–${Math.min(paginaActual * POR_PAGINA, filtered.length)} de ${filtered.length} productos`}
              </span>
              {totalPaginas > 1 && (
                <div className="pos-paginas">
                  {/* Con el número en la mano en vez de la forma de función,
                      dos clics seguidos avanzaban una sola página. */}
                  <button className="btn btn-ghost btn-sm" disabled={paginaActual === 1} onClick={() => setPagina(p => Math.max(1, Math.min(p, totalPaginas) - 1))} title="Página anterior">
                    <Icon name="chevronLeft" size={13} />
                  </button>
                  <span className="pos-pagina-num">{paginaActual} / {totalPaginas}</span>
                  <button className="btn btn-ghost btn-sm" disabled={paginaActual === totalPaginas} onClick={() => setPagina(p => Math.min(totalPaginas, p + 1))} title="Página siguiente">
                    <Icon name="chevronRight" size={13} />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="sales-pasos">
          <Stepper steps={STEPS} current={0} compacto />
        </div>

        <div className={"sales-cart" + (notaAbierta ? " abierta" : "")}>
          <div className={"cart-card" + (cartPulse ? " pulse" : "")}>
            <div className="cart-header" onClick={() => setNotaAbierta(v => !v)}>
              <h3>Nota actual</h3>
              {folio && <span className="cart-folio" title="Folio reservado">{folio}</span>}
              {/* En pantalla chica la hoja va colapsada: el total tiene que
                  verse sin abrirla, que es lo único que el cajero necesita */}
              <span className="cart-total-movil">{fmtMoney(total)}</span>
              <span className={"count" + (cartPulse ? " bump" : "")}>{cart.reduce((s, it) => s + it.qty, 0)} arts.</span>
            </div>
            <NotasEsperaBarra suc={suc} hayNota={cart.length > 0} onGuardar={ponerActualEnEspera} onRetomar={retomar} />
            <div className="cart-items">
              {cart.length === 0
                ? <div className="cart-empty"><div className="big"><Icon name="cart" size={28} /></div><div>Selecciona productos<br />para armar la nota</div></div>
                : cart.map(it => (
                  <div key={it.key} className="cart-item">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="name" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {it.name}
                        {(() => {
                          const prod = productos.find(p => p.sku === it.sku)
                          return prod?.presentaciones?.length > 1 ? (
                            <button
                              onClick={() => setPreciosModal({ item: it, producto: prod })}
                              title="Ver precios por presentación"
                              style={{
                                background: "var(--bg-sunken)", border: "1px solid var(--border)",
                                borderRadius: 4, padding: "1px 6px", fontSize: 10, cursor: "pointer",
                                color: "var(--text-muted)", flexShrink: 0,
                              }}
                            >$ precios</button>
                          ) : null
                        })()}
                      </div>
                      <div className="sku">
                        {it.sku} · <strong>{it.presLabel}</strong>
                        <EtiquetaPrecio it={it} />
                      </div>
                      <div className="line2">
                        <div className="qty-stepper">
                          <button onClick={() => setQty(it.key, it.qty - 1)}>−</button>
                          <input type="number" min="1" value={it.qty} onChange={e => setQty(it.key, parseInt(e.target.value) || 0)} />
                          <button onClick={() => incrementQty(it.key)}>+</button>
                        </div>
                        <PrecioEditable precio={it.precio} marca={marcaDe(it)} editable={(editaPrecios && !precioBloqueado(it)) || it.tipo === "libre"} grupo={it.tipo === "libre" ? null : grupoDe(it)} onGuardar={(n, o) => guardarPrecio(it, n, o)} />
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                      <span style={{ display: "flex", gap: 4 }}>
                        {it.tipo !== "libre" && (
                          <button type="button" className="remove cart-editar" onClick={() => setEditarSku(it.sku)} title="Editar producto · la nota no se pierde" aria-label={`Editar ${it.name}`}>
                            <Icon name="edit" size={12} />
                          </button>
                        )}
                        <button className="remove" onClick={() => setQty(it.key, 0)}><Icon name="x" size={12} /></button>
                      </span>
                      <span className="line-total">{fmtMoney(it.precio * it.qty)}</span>
                    </div>
                  </div>
                ))
              }
            </div>
            {sugerencias.length > 0 && (
              <div className="promo-sugerencias">
                {sugerencias.map(sug => (
                  <div className="promo-sugerencia" key={sug.reglaId}>
                    <div className="ps-texto">
                      <div className="ps-titulo">
                        <Icon name="sparkle" size={12} /> {sug.nombre}
                      </div>
                      <div className="ps-detalle">
                        Agrega {sug.faltan.map(f => `${f.cant} × ${f.nombre}`).join(" + ")} y
                        {" "}ahorras <strong>{fmtMoney(sug.ahorro)}</strong>
                      </div>
                    </div>
                    <button className="btn btn-default btn-sm" onClick={() => agregarSugerencia(sug)}>
                      <Icon name="plus" size={12} /> Agregar
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="cart-summary">
              {promo.descuentos.map(d => (
                <div className="row promo-row" key={d.reglaId}>
                  <span><Icon name="sparkle" size={11} /> {d.nombre}{d.veces > 1 ? ` ×${d.veces}` : ""}</span>
                  <span className="num">−{fmtMoney(d.monto)}</span>
                </div>
              ))}
              <div className="row"><span>Subtotal</span><span className="num">{fmtMoney(subtotal)}</span></div>
              <div className="row total"><span>Total</span><span key={total} className="num flash">{fmtMoney(total)}</span></div>
            </div>
            <div className="cart-actions">
              <button className="btn btn-default" onClick={resetVenta} disabled={cart.length === 0} style={{ color: "var(--err)" }}>
                <Icon name="x" size={13} /> Cancelar
              </button>
              <button className="btn btn-wine" onClick={() => setStep(1)} disabled={cart.length === 0}>
Verificar pedido <kbd className="kbd">Enter</kbd> <Icon name="chevronRight" size={13} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
