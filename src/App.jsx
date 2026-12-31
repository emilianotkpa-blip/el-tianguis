import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react"
import { SUCURSALES } from "./data"
import Icon from "./components/Icon"
import RelojHeader from "./components/RelojHeader"
import Toast from "./components/Toast"
import ErrorBoundary from "./components/ErrorBoundary"
import Login from "./pages/Login"
import VentasPage from "./pages/Ventas"
import ProductosPage from "./pages/Productos"
import FacturasPage from "./pages/Facturas"
import PedidosMercanciaPage from "./pages/PedidosMercancia"
import PedidosClientesPage from "./pages/PedidosClientes"
import InventariosPage from "./pages/Inventarios"
import UtilidadesPage from "./pages/Utilidades"
import TianguisIAPage from "./pages/TianguisIA"
import HistorialMercanciaPage from "./pages/HistorialMercancia"
import PendientesEquipoPage from "./pages/PendientesEquipo"
import ClientesPage from "./pages/Clientes"
import CotizacionesPage from "./pages/Cotizaciones"
import ReglasPage from "./pages/Reglas"
import ProveedoresPage from "./pages/Proveedores"
import DepositosPage from "./pages/Depositos"
import EquipoPage from "./pages/Equipo"
import SueldosPage from "./pages/Sueldos"
import PerfilPage from "./pages/Perfil"
import { ComparadorProvider, ComparadorFlotante } from "./components/Comparador"
import CajaPage from "./pages/Caja"
import { getStats, getAlertas, getCatalogo, getClientes, getPrinters, printFolio, getTurnoCaja, iniciarCorte, getPendientesEquipo } from "./api"
import AperturaCaja from "./components/AperturaCaja"
import CortePanel from "./components/CortePanel"
import { guardarRefresh } from "./huella"
import logoUrl from "./assets/logo.jpeg"
import LogoAnimado from "./components/LogoAnimado"
import { HOJAS, hojaGuardada, aplicarHoja, descargarAccesoCaja, ANCHOS_ROLLO, anchoRollo, aplicarAnchoRollo } from "./impresion"
import { puedeVer, esAdmin, puedeElegirSucursal, entraSinElegirSucursal, puedeCambiarSucursal, sucursalParaOperar, TODAS, esTodas } from "../shared/roles"
import ElegirSucursal from "./components/ElegirSucursal"
import { coincide } from "./buscar"
import VerComo from "./components/VerComo"
import AtajosTeclado from "./components/AtajosTeclado"

function SplashScreen({ progress = 0, statusText = "Cargando negocio…", onDone }) {
  const [fading, setFading] = useState(false)
  const [displayPct, setDisplayPct] = useState(0)

  // Suavizar el progreso para que no salte bruscamente
  useEffect(() => {
    if (progress <= displayPct) return
    let frame
    const animate = () => {
      setDisplayPct(prev => {
        const next = Math.min(prev + 1, progress)
        if (next < progress) frame = requestAnimationFrame(animate)
        return next
      })
    }
    frame = requestAnimationFrame(animate)
    return () => cancelAnimationFrame(frame)
  }, [progress])

  // Cuando llega a 100, esperar un momento y hacer fade-out
  useEffect(() => {
    if (displayPct < 100) return
    const t1 = setTimeout(() => setFading(true), 300)
    const t2 = setTimeout(() => onDone(), 800)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [displayPct, onDone])

  return (
    <div
      style={{
        position: "fixed", inset: 0, zIndex: 9999,
        background: "#5e1220",
        display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center",
        gap: 24,
        opacity: fading ? 0 : 1,
        transition: "opacity 0.5s ease",
      }}
    >
      <div style={{ width: "min(340px, 76vw)" }}>
        <LogoAnimado size={340} ciclo />
      </div>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.6)", letterSpacing: 2 }}>
          {statusText.toUpperCase()}
        </div>
      </div>
      <div style={{ width: "min(340px, 76vw)", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{
          width: "100%", height: 6, borderRadius: 99,
          background: "rgba(255,255,255,0.15)", overflow: "hidden",
        }}>
          <div style={{
            height: "100%", borderRadius: 99,
            background: "linear-gradient(90deg, #c89417, #f0bf2e)",
            width: `${displayPct}%`,
            transition: "width 0.08s linear",
            boxShadow: "0 0 8px #f0bf2e88",
          }} />
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "rgba(255,255,255,0.35)" }}>
          <span>{statusText}</span>
          <span>{displayPct}%</span>
        </div>
      </div>

    </div>
  )
}

function SinPermiso() {
  return (
    <div className="page">
      <div className="page-header"><h1 className="page-title">Sin acceso</h1></div>
      <div className="ia-error" style={{ margin: 24 }}>
        <Icon name="alert" size={14} /> Esta pantalla es solo para dirección.
      </div>
    </div>
  )
}

const SUC_ICONS = { centro: "🏪", repostero: "🍰", bodega: "📦" }

// Sin sucursal asignada no se puede vender ni cobrar: todo se registraría
// en el aire. Se dice qué falta y a quién pedírselo, en vez de dejar entrar
// a un panel que va a fallar en la primera venta.
function SinSucursal({ user, onSalir }) {
  return (
    <div className="sin-sucursal">
      <div className="ss-caja">
        <h2>Falta asignarte una sucursal</h2>
        <p>
          Hola, <strong>{user.name}</strong>. Tu cuenta funciona, pero todavía no tiene
          sucursal, y sin ella no se puede registrar una venta ni un cobro.
        </p>
        <p className="ss-pide">Pídele a dirección que te la asigne desde <strong>Equipo</strong>.</p>
        <button className="btn btn-default" onClick={onSalir}>Cerrar sesión</button>
      </div>
    </div>
  )
}

function SucursalPicker({ user, onSelect, conTodas = false }) {
  // Queda marcada la sucursal de siempre (o la abierta): Enter entra, las
  // flechas pasan a otra
  const gruposRef = useRef(null)
  useEffect(() => {
    const g = gruposRef.current
    if (!g) return
    ;(g.querySelector("[data-predeterminada]") ?? g.querySelector("button"))?.focus()
  }, [])
  return (
    <div style={{
      position: "fixed", inset: 0, background: "var(--bg)",
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      gap: 32, padding: 24,
    }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 4 }}>
          Bienvenido, <strong>{user.name}</strong>
        </div>
        <h2 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>¿Desde dónde estás trabajando hoy?</h2>
        <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 6 }}>
          Todas las ventas y cobros se registrarán en la sucursal seleccionada.
          {conTodas && <><br />En «Todas las sucursales» ves el negocio completo, pero no se crean notas ni se cobra.</>}
        </p>
      </div>

      <div ref={gruposRef} data-flechas style={{ display: "flex", gap: 16, flexWrap: "wrap", justifyContent: "center", maxWidth: conTodas ? 1060 : 700 }}>
        {conTodas && (
          <button
            onClick={() => onSelect(TODAS)}
            style={{
              display: "flex", flexDirection: "column", alignItems: "center",
              gap: 10, padding: "28px 32px", minWidth: 180,
              background: "var(--bg-elev)",
              border: esTodas(user.sucursal) ? "2px solid var(--gold-500)" : "2px solid var(--border)",
              borderRadius: 14, cursor: "pointer",
              transition: "all .15s ease",
              color: "var(--text)",
            }}
            className="suc-card"
          >
            <span style={{ fontSize: 40 }}>🏙️</span>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Todas las sucursales</div>
              <div style={{ fontSize: 11, opacity: .65, marginTop: 3 }}>Vista de dirección</div>
              <div style={{ fontSize: 10, opacity: .5, marginTop: 4, maxWidth: 180, lineHeight: 1.4 }}>
                Solo consulta: sin crear notas ni cobrar
              </div>
            </div>
          </button>
        )}
        {SUCURSALES.map(s => {
          // Dirección no tiene "su" sucursal: se resalta la que tiene abierta
          const isDefault = conTodas ? user.sucursal === s.id : user.sucursalDefault === s.id
          return (
            <button
              key={s.id}
              data-predeterminada={isDefault || undefined}
              onClick={() => onSelect(s.id)}
              style={{
                display: "flex", flexDirection: "column", alignItems: "center",
                gap: 10, padding: "28px 32px", minWidth: 180,
                background: isDefault ? "var(--wine-800)" : "var(--bg-elev)",
                border: isDefault ? "2px solid var(--gold-500)" : "2px solid var(--border)",
                borderRadius: 14, cursor: "pointer",
                transition: "all .15s ease",
                color: isDefault ? "#fff" : "var(--text)",
              }}
              className="suc-card"
            >
              <span style={{ fontSize: 40 }}>{SUC_ICONS[s.id] ?? "🏬"}</span>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{s.name}</div>
                <div style={{ fontSize: 11, opacity: .65, marginTop: 3 }}>{s.desc}</div>
                {s.direccion && (
                  <div style={{ fontSize: 10, opacity: .5, marginTop: 4, maxWidth: 180, lineHeight: 1.4 }}>
                    {s.direccion}
                  </div>
                )}
              </div>
              {isDefault && (
                <span style={{
                  fontSize: 10, background: "var(--gold-500)", color: "#000",
                  borderRadius: 99, padding: "2px 8px", fontWeight: 600,
                }}>{conTodas ? "Abierta ahora" : "Tu sucursal"}</span>
              )}
            </button>
          )
        })}
      </div>

      <style>{`
        .suc-card:hover, .suc-card:focus-visible { transform: translateY(-3px); box-shadow: 0 8px 24px rgba(0,0,0,.15); }
        .suc-card:focus-visible { outline: 3px solid var(--gold-500); outline-offset: 3px; }
      `}</style>
    </div>
  )
}


const NAV = [
  { section: "Operación" },
  { id: "ventas",            label: "Ventas",           icon: "cart" },
  { id: "pendientes",        label: "Pendientes",       icon: "check" },
  { id: "caja",              label: "Caja",             icon: "receipt",  rolMin: "cajero" },
  { id: "cotizaciones",      label: "Cotizaciones",     icon: "clipboard" },
  { id: "productos",         label: "Productos",        icon: "box" },
  { id: "facturas",          label: "Facturas",         icon: "receipt",  rolMin: "gerente" },
  { id: "reglas",            label: "Reglas de precio", icon: "sparkle",  rolMin: "gerente" },
  { section: "Logística" },
  { id: "pedidos-mercancia", label: "Pedidos Mercancía",icon: "truck" },
  { id: "pedidos-clientes",  label: "Pedidos Clientes", icon: "users" },
  { id: "clientes",          label: "Clientes",         icon: "user" },
  { id: "inventarios",       label: "Inventarios",      icon: "warehouse" },
  { id: "historial-mercancia", label: "Historial mercancía", icon: "calendar" },
  // Dinero que sale del negocio y datos bancarios: solo dirección
  { section: "Compras" },
  { id: "proveedores",       label: "Proveedores",      icon: "building", rolMin: "directivo" },
  { id: "depositos",         label: "Depósitos",        icon: "money",    rolMin: "gerente" },
  { section: "Administración" },
  { id: "equipo",            label: "Equipo",           icon: "users",    rolMin: "directivo" },
  // Lo que gana cada quien: solo dirección
  { id: "sueldos",           label: "Sueldos",          icon: "money",    rolMin: "directivo" },
  // Ingresos, costos y margen del negocio: solo dirección
  { section: "Reportes" },
  { id: "utilidades",        label: "Utilidades",       icon: "chart",    rolMin: "directivo" },
  { section: "Inteligencia" },
  { id: "ia",                label: "Tianguis IA",      icon: "sparkle",  rolMin: "directivo" },
  { section: "Mi cuenta" },
  { id: "perfil",            label: "Mi perfil",        icon: "user" },
]

const PAGE_INFO = {
  // `sub` es una miga extra: el nombre largo de la pantalla vive aquí arriba
  // y así no gasta una línea de alto dentro del contenido.
  ventas:            { title: "Ventas",           parent: "Operación", sub: "Punto de venta" },
  productos:         { title: "Productos",        parent: "Operación" },
  facturas:          { title: "Facturas",         parent: "Operación" },
  reglas:            { title: "Reglas de precio", parent: "Operación" },
  "pedidos-mercancia": { title: "Pedidos Mercancía", parent: "Logística" },
  "pedidos-clientes":  { title: "Pedidos Clientes",  parent: "Logística" },
  clientes:          { title: "Clientes",          parent: "Logística" },
  inventarios:       { title: "Inventarios",       parent: "Logística" },
  proveedores:       { title: "Proveedores",       parent: "Compras" },
  depositos:         { title: "Depósitos",         parent: "Compras" },
  equipo:            { title: "Equipo",            parent: "Administración" },
  sueldos:           { title: "Sueldos",           parent: "Administración" },
  caja:              { title: "Caja",              parent: "Operación" },
  cotizaciones:      { title: "Cotizaciones",      parent: "Operación" },
  utilidades:        { title: "Utilidades",       parent: "Reportes" },
  ia:                { title: "Tianguis IA",      parent: "Inteligencia" },
  perfil:            { title: "Mi perfil",        parent: "Mi cuenta" },
}

function AppShell({ user, usuarioReal, verComo, onVerComo, onLogout, theme, setTheme, onCambiarSucursal, onCambiarSucursalDirecto, preloadedData, onRelevo }) {
  // La Báscula ya no es pantalla: vive dentro de Ventas y Venta rápida
  const [page, setPage]         = useState(() => { const p = sessionStorage.getItem("elt_page"); return !p || p === "balanza" ? "ventas" : p })
  const [verComoAbierto, setVerComoAbierto] = useState(false)

  const navTo = (p) => { setPage(p); sessionStorage.setItem("elt_page", p); setMenuAbierto(false) }
  // Otras pantallas piden cambiar de sección con window.dispatchEvent(new CustomEvent("elt:ir", { detail: "pagina" }))
  useEffect(() => {
    const ir = (e) => { if (typeof e.detail === "string") navTo(e.detail) }
    window.addEventListener("elt:ir", ir)
    return () => window.removeEventListener("elt:ir", ir)
  }, [])
  // Una alerta con destino: abre la pantalla y le dice qué mostrar (por
  // ahora, un producto vendido sin código para darlo de alta).
  const irAAlerta = (ir) => {
    setNotifOpen(false)
    if (ir.pendiente) sessionStorage.setItem("elt_ir_pendiente", ir.pendiente)
    navTo(ir.page)
    setTimeout(() => window.dispatchEvent(new Event("elt-ir-pendiente")), 50)
  }

  // ── Caja del día ──────────────────────────────────────
  // Quien tiene acceso a caja y ya está en una sucursal concreta ve la
  // bienvenida si la caja de hoy no se ha abierto. "Ahora no" la guarda
  // para esta pestaña y este día; en Caja queda el botón para abrirla.
  const sucCaja = user.sucursal && !esTodas(user.sucursal) ? user.sucursal : null
  const conCaja = Boolean(sucCaja && puedeVer(user, "cajero"))
  const [estadoCaja, setEstadoCaja] = useState(null)
  const [aperturaVisible, setAperturaVisible] = useState(false)
  const revisarCaja = useCallback(async (mostrar = true) => {
    if (!conCaja) { setEstadoCaja(null); return }
    try {
      const e = await getTurnoCaja(sucCaja)
      setEstadoCaja(e)
      const omitida = sessionStorage.getItem(`elt_apertura_${sucCaja}_${e.hoy}`)
      if (mostrar && !e.abierta && !e.cerradaHoy && !omitida) setAperturaVisible(true)
    } catch { /* sin red o tablas aún no creadas: no se estorba la venta */ }
  }, [conCaja, sucCaja])
  useEffect(() => { setAperturaVisible(false); setCorteVivo(false); revisarCaja() }, [revisarCaja])

  // Corte o cierre en curso: el panel se queda montado (aunque se cambie de
  // pantalla) hasta que se termina; minimizado queda una pastilla.
  const [corteVivo, setCorteVivo] = useState(false)
  const [corteMin, setCorteMin] = useState(() => sessionStorage.getItem("elt_corte_min") === "1")
  const minimizarCorte = (v) => { setCorteMin(v); sessionStorage.setItem("elt_corte_min", v ? "1" : "0") }
  const enCorte = conCaja && estadoCaja?.turno?.estado === "en_corte"
  useEffect(() => { if (enCorte) setCorteVivo(true) }, [enCorte])
  const iniciarCorteCaja = async (tipo) => {
    try {
      await iniciarCorte({ sucursal: sucCaja, tipo, por: user.name })
      minimizarCorte(false)
      await revisarCaja(false)
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
  }
  const corteTerminado = () => { setCorteVivo(false); revisarCaja(false) }
  const aperturaDespues = () => {
    if (estadoCaja?.hoy) sessionStorage.setItem(`elt_apertura_${sucCaja}_${estadoCaja.hoy}`, "1")
    setAperturaVisible(false)
  }

  const [notifOpen, setNotifOpen] = useState(false)
  const [toasts, setToasts]     = useState([])

  // ── Pastilla deslizante del sidebar ───────────────────
  const navRef = useRef(null)
  const mainRef = useRef(null)
  const [indicator, setIndicator] = useState({ top: 0, height: 0, on: false })
  const [headerScrolled, setHeaderScrolled] = useState(false)
  // En tablet y móvil la barra lateral se esconde y entra deslizando
  const [menuAbierto, setMenuAbierto] = useState(false)
  // En escritorio la barra se puede esconder para ganar espacio; entonces
  // se abre con el botón de menú, encima de la pantalla, como en tablet.
  const [barraOculta, setBarraOculta] = useState(() => localStorage.getItem("elt_barra_oculta") === "1")
  const cambiarBarra = (oculta) => { setBarraOculta(oculta); setMenuAbierto(false); localStorage.setItem("elt_barra_oculta", oculta ? "1" : "0") }

  useLayoutEffect(() => {
    const el = navRef.current?.querySelector(".sidebar-item.active")
    if (!el) return setIndicator(i => ({ ...i, on: false }))
    setIndicator({ top: el.offsetTop, height: el.offsetHeight, on: true })
  }, [page, user?.rol])

  // El header solo proyecta sombra cuando hay contenido corrido debajo
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    const onScroll = () => setHeaderScrolled(el.scrollTop > 4)
    el.addEventListener("scroll", onScroll, { passive: true })
    onScroll()
    return () => el.removeEventListener("scroll", onScroll)
  }, [])
  const [stats, setStats]       = useState(() => preloadedData?.stats ?? { alertasStock: 0, pedidosPendientes: 0 })
  const [alertas, setAlertas]   = useState(() => preloadedData?.alertas ?? [])
  const [notasCaja, setNotasCaja] = useState(0)
  const [globalSearch, setGlobalSearch] = useState("")
  const [buscaAbierta, setBuscaAbierta] = useState(false)   // la lista solo con el buscador en uso
  const [buscaSel, setBuscaSel] = useState(0)               // destino marcado con ↑ ↓
  const [atajos, setAtajos] = useState(false)               // glosario de teclas (F1)
  // Si el navegador metió el correo del login aquí, se limpia
  useEffect(() => { if (/@/.test(globalSearch) && !buscaAbierta) setGlobalSearch("") }, [globalSearch, buscaAbierta])
  // Un clic o toque fuera del buscador cierra la lista (y su aviso)
  useEffect(() => {
    if (!buscaAbierta) return
    const fuera = (e) => { if (!e.target.closest?.(".header-search")) setBuscaAbierta(false) }
    document.addEventListener("pointerdown", fuera)
    document.addEventListener("mousedown", fuera)
    return () => { document.removeEventListener("pointerdown", fuera); document.removeEventListener("mousedown", fuera) }
  }, [buscaAbierta])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [installPrompt, setInstallPrompt] = useState(null)
  const [installed, setInstalled] = useState(() => {
    // Si se está abriendo desde la app instalada, ya está instalada
    if (window.matchMedia?.("(display-mode: standalone)")?.matches) return true
    if (window.navigator.standalone) return true
    try { return localStorage.getItem("elt_instalada") === "1" } catch { return false }
  })

  useEffect(() => {
    const handler = (e) => { e.preventDefault(); setInstallPrompt(e) }
    const yaEsta = () => {
      setInstalled(true)
      setInstallPrompt(null)
      try { localStorage.setItem("elt_instalada", "1") } catch {}
    }
    window.addEventListener("beforeinstallprompt", handler)
    window.addEventListener("appinstalled", yaEsta)
    // Chrome sabe si la PWA está instalada aunque se abra desde el navegador
    navigator.getInstalledRelatedApps?.()
      .then(apps => { if (apps?.length) yaEsta() })
      .catch(() => {})
    return () => {
      window.removeEventListener("beforeinstallprompt", handler)
      window.removeEventListener("appinstalled", yaEsta)
    }
  }, [])

  const handleInstall = async () => {
    if (!installPrompt) return
    installPrompt.prompt()
    const { outcome } = await installPrompt.userChoice
    if (outcome === "accepted") setInstalled(true)
    setInstallPrompt(null)
  }
  const searchRef = useRef(null)
  const [pendAbiertos, setPendAbiertos] = useState(0)   // pendientes del equipo sin terminar

  useEffect(() => {
    // Si ya vienen del splash, no volvemos a fetchear al montar
    if (!preloadedData?.stats)   getStats().then(setStats).catch(() => {})
    if (!preloadedData?.alertas) getAlertas().then(setAlertas).catch(() => {})
    getPendientesEquipo().then(l => setPendAbiertos(l.filter(p => p.estado === "abierto").length)).catch(() => {})
  }, [])

  useEffect(() => {
    if (user?.rol === "vendedor") return
    const refresh = () => import("./api").then(({ getCaja }) => getCaja().then(n => setNotasCaja(n.length))).catch(() => {})
    refresh()
    const t = setInterval(refresh, 20000)
    return () => clearInterval(t)
  }, [user?.rol])

  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
      if (e.key === "Escape") setGlobalSearch("")
      // F1 (o Ctrl + /, o ? fuera de un campo): glosario de teclas
      const enCampo = e.target?.closest?.("input, textarea, select, [contenteditable=true]")
      if (e.key === "F1" || ((e.ctrlKey || e.metaKey) && e.key === "/") || (e.key === "?" && !enCampo)) {
        e.preventDefault(); setAtajos(true); return
      }
      // Ctrl + M: al menú de la izquierda (la pantalla abierta queda marcada)
      if ((e.ctrlKey || e.metaKey) && (e.key === "m" || e.key === "M") && !e.shiftKey) {
        e.preventDefault()
        if (document.querySelector(".vr-overlay")) return   // Venta rápida tapa el menú
        const nav = navRef.current
        const el = nav?.querySelector(".sidebar-item.active") ?? nav?.querySelector(".sidebar-item")
        if (window.matchMedia("(max-width: 900px)").matches) setMenuAbierto(true)
        el?.focus(); el?.scrollIntoView({ block: "nearest" })
      }
    }
    const abrir = () => setAtajos(true)
    window.addEventListener("keydown", handler)
    window.addEventListener("elt:atajos", abrir)
    return () => { window.removeEventListener("keydown", handler); window.removeEventListener("elt:atajos", abrir) }
  }, [])

  // En el menú: ↑ ↓ (Inicio / Fin) recorren las pantallas, Enter abre, Esc
  // regresa a la pantalla abierta.
  const teclasMenu = (e) => {
    const items = [...(navRef.current?.querySelectorAll(".sidebar-item") ?? [])]
    const i = items.indexOf(document.activeElement)
    if (i < 0) return
    const ir = (j) => { e.preventDefault(); items[(j + items.length) % items.length]?.focus() }
    if (e.key === "ArrowDown") ir(i + 1)
    else if (e.key === "ArrowUp") ir(i - 1)
    else if (e.key === "Home") ir(0)
    else if (e.key === "End") ir(items.length - 1)
    else if (e.key === "Escape") {
      e.preventDefault()
      document.activeElement.blur()
      const campo = mainRef.current?.querySelector("[data-buscador-principal], input:not([type=hidden]):not([disabled])")
      if (campo) campo.focus()
    }
  }

  const addToast = (t) => {
    const id = Date.now() + Math.random()
    setToasts((ts) => [...ts, { ...t, id }])
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), 3500)
  }
  const dismissToast = (id) => setToasts((ts) => ts.filter((x) => x.id !== id))

  const renderPage = () => {
    switch (page) {
      // En "todas" no hay dónde registrar la nota: primero se elige sucursal.
      case "ventas":             return esTodas(user.sucursal)
        ? <ElegirSucursal variante="pantalla" accion="crear notas" onElegir={onCambiarSucursalDirecto} />
        : <VentasPage addToast={addToast} user={user} sucursalActiva={sucursalParaOperar(user.sucursal)} preloadedCatalogo={preloadedData?.catalogo} preloadedClientes={preloadedData?.clientes} onIrACaja={() => setPage("caja")} />
      case "productos":          return <ProductosPage addToast={addToast} user={user} sucursalActiva={sucursalParaOperar(user.sucursal)} />
      case "facturas":           return puedeVer(user, "gerente")
                                   ? <FacturasPage addToast={addToast} />
                                   : <SinPermiso />
      case "pedidos-mercancia":  return <PedidosMercanciaPage addToast={addToast} user={user} />
      case "pedidos-clientes":   return <PedidosClientesPage addToast={addToast} />
      case "reglas":             return puedeVer(user, "gerente")
                                   ? <ReglasPage addToast={addToast} />
                                   : <SinPermiso />
      case "proveedores":        return puedeVer(user, "directivo")
                                   ? <ProveedoresPage addToast={addToast} />
                                   : <SinPermiso />
      case "depositos":          return puedeVer(user, "gerente")
                                   ? <DepositosPage addToast={addToast} user={user} />
                                   : <SinPermiso />
      case "equipo":             return puedeVer(user, "directivo")
                                   ? <EquipoPage addToast={addToast} />
                                   : <SinPermiso />
      case "sueldos":            return puedeVer(user, "directivo")
                                   ? <SueldosPage addToast={addToast} user={user} />
                                   : <SinPermiso />
      case "perfil":             return <PerfilPage addToast={addToast} user={user} />
      case "clientes":           return <ClientesPage addToast={addToast} user={user} />
      case "cotizaciones":       return <CotizacionesPage addToast={addToast} user={user} sucursalActiva={sucursalParaOperar(user.sucursal)} />
      case "pendientes":         return <PendientesEquipoPage addToast={addToast} user={user} sucursalActiva={sucursalParaOperar(user.sucursal)} onCambio={setPendAbiertos} />
      case "historial-mercancia": return <HistorialMercanciaPage addToast={addToast} sucursalActiva={sucursalParaOperar(user.sucursal)} />
      case "inventarios":        return <InventariosPage addToast={addToast} sucursalActiva={sucursalParaOperar(user.sucursal)} user={user} />
      // En "todas" la caja se puede revisar, pero no cobrar: sin sucursal llega null
      case "caja":               return <CajaPage addToast={addToast} sucursalActiva={esTodas(user.sucursal) ? null : user.sucursal} onElegirSucursal={onCambiarSucursalDirecto} user={user} estadoCaja={conCaja ? estadoCaja : null} onAbrirCaja={() => setAperturaVisible(true)} onIniciarCorte={iniciarCorteCaja} onVerCorte={() => minimizarCorte(false)} />
      case "utilidades":         return puedeVer(user, "directivo")
                                   ? <UtilidadesPage />
                                   : <SinPermiso />
      case "ia":                 return puedeVer(user, "directivo")
                                   ? <TianguisIAPage addToast={addToast} />
                                   : <SinPermiso />
      default:                   return <VentasPage addToast={addToast} />
    }
  }

  return (
    <ComparadorProvider>
    <div className={"app" + (menuAbierto ? " menu-abierto" : "") + (barraOculta ? " barra-oculta" : "") + (corteVivo && conCaja && !corteMin ? " con-corte" : "")}>
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <img src={logoUrl} alt="El Tianguis" className="sidebar-logo-img" />
          <div className="name">El <span className="gold">Tianguis</span></div>
          <button className="barra-toggle" onClick={() => cambiarBarra(!barraOculta)}
            title={barraOculta ? "Dejar la barra fija" : "Esconder la barra"} aria-label={barraOculta ? "Dejar la barra fija" : "Esconder la barra"}>
            <Icon name={barraOculta ? "chevronRight" : "chevronLeft"} size={14} />
          </button>
        </div>

        {/* Quien no puede elegir sucursal igual necesita saber en cuál está
            trabajando: se muestra, pero sin ser un botón. */}
        {user.sucursal && (() => {
          const puedeCambiar = puedeCambiarSucursal(user)
          const Caja = puedeCambiar ? "button" : "div"
          return (
            <Caja
              onClick={puedeCambiar ? onCambiarSucursal : undefined}
              title={puedeCambiar ? "Cambiar sucursal" : "Tu sucursal la asigna dirección"}
              style={{
                display: "flex", alignItems: "center", gap: 8,
                margin: "0 10px 4px", padding: "7px 10px",
                background: "rgba(240,191,46,.12)", border: "1px solid rgba(240,191,46,.3)",
                borderRadius: 8, cursor: puedeCambiar ? "pointer" : "default",
                width: "calc(100% - 20px)",
              }}
            >
              <span style={{ fontSize: 16 }}>{esTodas(user.sucursal) ? "🏙️" : (SUC_ICONS[user.sucursal] ?? "🏬")}</span>
              <div style={{ textAlign: "left", flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--gold-500)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {esTodas(user.sucursal)
                    ? "Todas las sucursales"
                    : (SUCURSALES.find(s => s.id === user.sucursal)?.name ?? user.sucursal)}
                </div>
                <div style={{ fontSize: 9, color: "rgba(255,255,255,.4)", marginTop: 1 }}>
                  {esTodas(user.sucursal) ? "toca para cambiar"
                    : puedeCambiar ? "toca para cambiar" : "asignada por dirección"}
                </div>
              </div>
            </Caja>
          )
        })()}

        <nav className="sidebar-nav" ref={navRef} onKeyDown={teclasMenu} aria-label="Menú (Ctrl + M)">
          <span
            className={"sidebar-indicator" + (indicator.on ? " on" : "")}
            style={{ transform: `translateY(${indicator.top}px)`, height: indicator.height }}
            aria-hidden="true"
          />
          {NAV.map((item, i) => {
            if (item.section) {
              // Una sección sin nada visible para este rol no deja su título suelto
              const siguientes = NAV.slice(i + 1)
              const fin = siguientes.findIndex(x => x.section)
              const suyos = fin < 0 ? siguientes : siguientes.slice(0, fin)
              if (!suyos.some(x => puedeVer(user, x.rolMin))) return null
              return <div key={i} className="sidebar-section">{item.section}</div>
            }
            // Ocultar items que requieren rol mínimo
            if (!puedeVer(user, item.rolMin)) return null
            const dynBadge = item.id === "pedidos-clientes" ? stats.pedidosPendientes
                           : item.id === "inventarios"      ? stats.alertasStock
                           : item.id === "caja"             ? notasCaja
                           : item.id === "pendientes"       ? pendAbiertos
                           : 0
            return (
              <button
                key={item.id}
                className={"sidebar-item" + (page === item.id ? " active" : "")}
                onClick={() => navTo(item.id)}
              >
                <Icon name={item.icon} size={15} className="icon" />
                <span>{item.label}</span>
                {dynBadge > 0 && item.id === "inventarios" && <span className="badge alert">{dynBadge}</span>}
                {dynBadge > 0 && item.id !== "inventarios" && <span className="badge">{dynBadge}</span>}
              </button>
            )
          })}
        </nav>

        <InstallBanner
          installPrompt={installPrompt}
          installed={installed}
          onInstall={handleInstall}
        />

        <div className="sidebar-footer">
          <span>v{__APP_VERSION__}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#3fcc6e" }}></span>
            En línea
          </span>
        </div>
      </aside>

      <header className={"app-header" + (headerScrolled ? " scrolled" : "")}>
        <button
          className="menu-btn"
          onClick={() => setMenuAbierto(v => !v)}
          aria-label="Menú"
          aria-expanded={menuAbierto}
        >
          <Icon name={menuAbierto ? "x" : "menu"} size={18} />
        </button>
        <div className="breadcrumb">
          <span>{PAGE_INFO[page]?.parent}</span>
          <span className="sep">›</span>
          <span className={PAGE_INFO[page]?.sub ? "" : "current"}>{PAGE_INFO[page]?.title}</span>
          {PAGE_INFO[page]?.sub && <>
            <span className="sep">›</span>
            <span className="current">{PAGE_INFO[page].sub}</span>
          </>}
        </div>
        <div className="header-spacer"></div>

        <div className="header-search" style={{ position: "relative" }}>
          <Icon name="search" size={14} className="icon" />
          <input
            ref={searchRef}
            type="search"
            name="ir-a-pantalla"
            autoComplete="off"
            data-lpignore="true" data-1p-ignore="true" data-form-type="other"
            placeholder="Ir a una pantalla… (Ctrl+K)"
            value={globalSearch}
            onChange={(e) => { setGlobalSearch(e.target.value); setBuscaAbierta(true); setBuscaSel(0) }}
            onFocus={() => setBuscaAbierta(true)}
            onBlur={() => setTimeout(() => setBuscaAbierta(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "Escape") { setGlobalSearch(""); setBuscaAbierta(false); e.currentTarget.blur(); return }
              // ↑ ↓ eligen la pantalla y Enter la abre
              const destinos = NAV.filter(n => n.id && puedeVer(user, n.rolMin)).filter(n => coincide(globalSearch, n.label))
              if (!globalSearch || !destinos.length) return
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                setBuscaSel(s => (s + (e.key === "ArrowDown" ? 1 : -1) + destinos.length) % destinos.length)
              } else if (e.key === "Enter") {
                e.preventDefault()
                navTo(destinos[Math.min(buscaSel, destinos.length - 1)].id)
                setGlobalSearch(""); setBuscaAbierta(false); e.currentTarget.blur()
                setTimeout(() => mainRef.current?.querySelector("[data-buscador-principal], input:not([type=hidden]):not([disabled])")?.focus(), 80)
              }
            }}
          />
          {globalSearch && (
            <button type="button" className="header-search-limpiar" aria-label="Borrar búsqueda"
              onMouseDown={(e) => { e.preventDefault(); setGlobalSearch(""); setBuscaAbierta(false) }}>
              <Icon name="x" size={12} />
            </button>
          )}
          {globalSearch && buscaAbierta && (
            <div style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0, background: "var(--bg-elev)", border: "1px solid var(--border)", borderRadius: 6, boxShadow: "0 4px 12px rgba(0,0,0,.15)", zIndex: 100, maxHeight: 280, overflowY: "auto" }}>
              {(() => {
                // Salen del propio menú: escrita a mano, la lista se quedaba
                // corta (sin Caja ni Equipo) y ofrecía pantallas que esa
                // persona no puede abrir.
                const destinos = NAV
                  .filter(n => n.id && puedeVer(user, n.rolMin))
                  .filter(n => coincide(globalSearch, n.label))
                if (!destinos.length) return (
                  <div style={{ padding: "12px 34px 12px 14px", fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5, position: "relative" }}>
                    Aquí se cambia de pantalla. Para buscar un <strong>producto</strong>,
                    entra a Inventarios o Productos y usa el buscador de ahí.
                    <button type="button" className="header-search-cerrar" aria-label="Cerrar aviso"
                      onMouseDown={(e) => { e.preventDefault(); setGlobalSearch(""); setBuscaAbierta(false) }}>
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                )
                return destinos.map((n, i) => (
                  <div
                    key={n.id}
                    style={{ padding: "10px 14px", cursor: "pointer", fontSize: 13, borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10, background: i === Math.min(buscaSel, destinos.length - 1) ? "var(--bg-hover, rgba(0,0,0,.05))" : undefined }}
                    onMouseDown={() => { navTo(n.id); setGlobalSearch("") }}
                  >
                    <Icon name={n.icon} size={14} /> {n.label}
                  </div>
                ))
              })()              }
            </div>
          )}
        </div>

        <RelojHeader />

        <div className="header-actions" style={{ position: "relative" }}>
          <button className="header-icon-btn" onClick={() => window.location.reload()} title="Recargar página">
            <Icon name="refresh" size={16} />
          </button>
          <button
            className="header-icon-btn"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            title={theme === "dark" ? "Modo claro" : "Modo oscuro"}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
          <button className="header-icon-btn" onClick={() => setAtajos(true)} title="Atajos de teclado (F1)" aria-label="Atajos de teclado">
            <Icon name="keyboard" size={16} />
          </button>
          <button className="header-icon-btn" onClick={() => setNotifOpen(!notifOpen)} title="Notificaciones">
            <Icon name="bell" size={16} />
            {alertas.length > 0 && <span className="dot"></span>}
          </button>
          {notifOpen && (
            <>
              <div style={{ position: "fixed", inset: 0, zIndex: 49 }} onClick={() => setNotifOpen(false)}></div>
              <div className="notif-pop">
                <div className="notif-head">
                  <span>Notificaciones</span>
                  <button className="btn btn-ghost btn-sm" onClick={() => setNotifOpen(false)}>Cerrar</button>
                </div>
                <div className="notif-list">
                  {alertas.length === 0
                    ? <div style={{ padding: 16, textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>Sin alertas activas</div>
                    : alertas.map((n, i) => (
                      <div key={i} className={"notif-item " + n.type + (n.ir ? " con-enlace" : "")}
                        role={n.ir ? "button" : undefined} tabIndex={n.ir ? 0 : undefined}
                        onClick={n.ir ? () => irAAlerta(n.ir) : undefined}
                        onKeyDown={n.ir ? (e) => { if (e.key === "Enter") { e.preventDefault(); irAAlerta(n.ir) } } : undefined}>
                        <div className="icon-wrap">
                          <Icon name={n.type === "err" || n.type === "warn" ? "alert" : n.type === "ok" ? "check" : "info"} size={14} />
                        </div>
                        <div className="body">
                          <div className="title">{n.title}</div>
                          <div className="time">{n.time}</div>
                        </div>
                      </div>
                    ))
                  }
                </div>
              </div>
            </>
          )}
        </div>

        <button className="header-icon-btn" onClick={() => setSettingsOpen(true)} title="Ajustes de impresión">
          <Icon name="print" size={16} />
        </button>

        {esAdmin(usuarioReal) && (
          <button className={"header-icon-btn" + (verComo ? " prestado" : "")}
            onClick={() => setVerComoAbierto(true)} title="Ver el panel como otra cuenta">
            <Icon name="eye" size={16} />
          </button>
        )}

        <div style={{ width: 1, height: 24, background: "var(--border)", margin: "0 4px" }}></div>

        <button className="header-user" onClick={() => navTo("perfil")} title="Mi perfil">
          <div className="avatar">{user.name.split(" ").map((p) => p[0]).slice(0, 2).join("")}</div>
          <div className="who">
            <div className="name">{user.name}</div>
            <div className="role">{user.role}</div>
          </div>
        </button>
        <button className="header-icon-btn" onClick={onLogout} title="Cerrar sesión">
          <Icon name="logout" size={16} />
        </button>
      </header>

      {verComoAbierto && (
        <VerComo
          usuarioReal={usuarioReal} verComo={verComo}
          onElegir={(quien) => { onVerComo(quien); setVerComoAbierto(false) }}
          onCerrar={() => setVerComoAbierto(false)}
        />
      )}

      {aperturaVisible && conCaja && (
        <AperturaCaja
          key={sucCaja}
          user={user} sucursal={sucCaja} addToast={addToast}
          onListo={() => { setAperturaVisible(false); revisarCaja(false) }}
          onDespues={aperturaDespues}
        />
      )}

      {corteVivo && conCaja && (
        <CortePanel
          key={sucCaja}
          user={user} sucursal={sucCaja} addToast={addToast}
          minimizado={corteMin} onMinimizar={minimizarCorte}
          onTerminado={corteTerminado}
          onRelevo={(r) => { setCorteVivo(false); onRelevo?.(r); revisarCaja(false) }}
        />
      )}

      {menuAbierto && <div className="menu-telon" onClick={() => setMenuAbierto(false)} />}

      <main className="app-main" ref={mainRef}>
        {verComo && (
          <div className="aviso-prestado">
            <Icon name="eye" size={14} />
            <span>Estás viendo el panel como <strong>{verComo.name}</strong> ({verComo.rol || "sin rol"}). Lo que registres queda a tu nombre.</span>
            <button className="btn btn-sm" onClick={() => onVerComo(null)}>Volver a mi cuenta</button>
          </div>
        )}
        <ErrorBoundary key={page} title={PAGE_INFO[page]?.title}>
          {renderPage()}
        </ErrorBoundary>
      </main>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} addToast={addToast} />}
      <Toast toasts={toasts} onDismiss={dismissToast} />
      <AtajosTeclado open={atajos} onClose={() => setAtajos(false)} />
      <ComparadorFlotante />
    </div>
    </ComparadorProvider>
  )
}

function InstallBanner({ installPrompt, installed, onInstall }) {
  const [showTip, setShowTip] = useState(false)

  // Ya instalada: no hay nada que ofrecer ni que avisar
  if (installed) return null

  if (installPrompt) {
    return (
      <button
        onClick={onInstall}
        style={{
          margin: "8px 10px 4px", padding: "9px 12px",
          background: "rgba(240,191,46,.15)", border: "1px solid rgba(240,191,46,.4)",
          borderRadius: 8, cursor: "pointer", width: "calc(100% - 20px)",
          display: "flex", alignItems: "center", gap: 8, color: "var(--gold-500)",
          fontSize: 12, fontWeight: 600,
        }}
      >
        <Icon name="download" size={14} />
        Instalar aplicación
      </button>
    )
  }

  return (
    <div style={{ margin: "8px 10px 4px", position: "relative" }}>
      <button
        onClick={() => setShowTip(t => !t)}
        style={{
          padding: "9px 12px", width: "100%",
          background: "rgba(240,191,46,.08)", border: "1px dashed rgba(240,191,46,.3)",
          borderRadius: 8, cursor: "pointer",
          display: "flex", alignItems: "center", gap: 8, color: "rgba(240,191,46,.7)",
          fontSize: 12, fontWeight: 600,
        }}
      >
        <Icon name="download" size={14} />
        Instalar aplicación
      </button>
      {showTip && (
        <div style={{
          position: "absolute", bottom: "calc(100% + 8px)", left: 0, right: 0,
          background: "var(--bg-elev)", border: "1px solid var(--border)",
          borderRadius: 8, padding: "12px 14px", fontSize: 11,
          color: "var(--text-muted)", lineHeight: 1.6, zIndex: 50,
          boxShadow: "0 4px 16px rgba(0,0,0,.25)",
        }}>
          <div style={{ fontWeight: 700, color: "var(--text)", marginBottom: 6, fontSize: 12 }}>¿Cómo instalar?</div>
          <div><strong>Chrome / Edge</strong> — Busca el ícono <strong>⊕</strong> o <strong>↓</strong> en la barra de dirección y haz clic en "Instalar".</div>
          <div style={{ marginTop: 6 }}><strong>Android</strong> — Menú ⋮ → "Añadir a pantalla de inicio".</div>
          <div style={{ marginTop: 6 }}><strong>iPhone/iPad</strong> — Safari → Compartir <strong>⎙</strong> → "Añadir a pantalla de inicio".</div>
          <div style={{ marginTop: 8, color: "var(--gold-500)", fontSize: 10 }}>El botón automático aparece solo en Chrome/Edge sobre HTTPS.</div>
        </div>
      )}
    </div>
  )
}

function SettingsModal({ onClose, addToast }) {
  const [hoja, setHoja]             = useState(hojaGuardada)
  const [ancho, setAncho]           = useState(anchoRollo)
  const [printers, setPrinters]     = useState([])
  const [motivo, setMotivo]         = useState(null)
  const [loading, setLoading]       = useState(true)
  const [selected, setSelected]     = useState(() => localStorage.getItem("elt_printer") ?? "")
  const [saving, setSaving]         = useState(false)
  const [testing, setTesting]       = useState(false)

  useEffect(() => {
    getPrinters()
      .then(data => {
        // Windows las manda como texto; si alguna llega como objeto nos
        // quedamos con su nombre, porque un objeto suelto rompe el render.
        const lista = Array.isArray(data) ? data : (data.printers ?? [])
        setPrinters(lista.map(p => (typeof p === "string" ? p : (p?.name ?? p?.Name ?? ""))).filter(Boolean))
        setMotivo(Array.isArray(data) ? null : (data.motivo ?? null))
        setLoading(false)
      })
      .catch(() => { setPrinters([]); setMotivo("error"); setLoading(false) })
  }, [])

  const save = () => {
    if (!selected) return
    setSaving(true)
    localStorage.setItem("elt_printer", selected)
    setTimeout(() => {
      setSaving(false)
      addToast({ type: "ok", title: `Impresora guardada: ${selected}` })
      onClose()
    }, 300)
  }

  return (
    <>
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 900 }} onClick={onClose} />
      <div style={{
        position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)",
        background: "var(--bg-elev)", border: "1px solid var(--border)", borderRadius: 12,
        padding: "28px 28px 24px", zIndex: 901, width: 420, maxWidth: "92vw",
        boxShadow: "0 12px 40px rgba(0,0,0,.35)",
      }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Icon name="print" size={18} style={{ color: "var(--gold-500)" }} />
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Ajustes del dispositivo</h3>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ marginBottom: 8, fontSize: 13, fontWeight: 600, color: "var(--text-muted)" }}>
          TIPO DE HOJA
        </div>
        <p style={{ margin: "0 0 12px", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
          Con qué papel imprime este equipo las notas. Se guarda al elegirlo.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 20 }}>
          {Object.values(HOJAS).map(h => (
            <label key={h.valor} style={{
              display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 12px",
              borderRadius: 8, cursor: "pointer", fontSize: 13,
              background: hoja === h.valor ? "rgba(240,191,46,.1)" : "var(--bg-sunken)",
              border: hoja === h.valor ? "1px solid var(--gold-400)" : "1px solid var(--border)",
              transition: "all .15s",
            }}>
              <input
                type="radio" name="hoja" value={h.valor} checked={hoja === h.valor}
                onChange={() => {
                  setHoja(aplicarHoja(h.valor))
                  addToast({ kind: "ok", msg: `Las notas se imprimirán en ${h.nombre.toLowerCase()}` })
                }}
                style={{ accentColor: "var(--gold-500)", marginTop: 2 }}
              />
              <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <strong style={{ fontWeight: 600 }}>{h.nombre}</strong>
                <small style={{ color: "var(--text-muted)", fontSize: 11 }}>{h.detalle}</small>
              </span>
            </label>
          ))}
        </div>

        {hoja === "rollo" && (
          <>
            <div style={{ marginBottom: 8, fontSize: 13, fontWeight: 600, color: "var(--text-muted)" }}>
              ANCHO QUE IMPRIME EL ROLLO
            </div>
            <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              Si la nota sale angosta y sobra papel a los lados, sube el ancho. Si se corta el texto de la derecha, bájalo.
            </p>
            <div className="ancho-rollo" role="radiogroup" aria-label="Ancho del rollo">
              {ANCHOS_ROLLO.map(mm => (
                <button key={mm} role="radio" aria-checked={ancho === mm} className={ancho === mm ? "on" : ""}
                  onClick={() => { setAncho(aplicarAnchoRollo(mm)); addToast({ kind: "ok", msg: `Las notas se imprimirán a ${mm} mm` }) }}>
                  {mm} mm{mm === 48 ? " · normal" : ""}
                </button>
              ))}
            </div>
          </>
        )}

        <div style={{ marginBottom: 8, fontSize: 13, fontWeight: 600, color: "var(--text-muted)" }}>
          IMPRESORA DE TICKETS
        </div>
        {printers.length > 0 && (
          <p style={{ margin: "0 0 12px", fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
            Selecciona la impresora de este dispositivo. Se guarda localmente y no afecta a otros equipos.
          </p>
        )}

        {loading ? (
          <div style={{ textAlign: "center", padding: "24px 0", color: "var(--text-muted)", fontSize: 13 }}>
            Cargando impresoras…
          </div>
        ) : printers.length === 0 ? (
          <div style={{ padding: "14px 16px", background: "var(--bg-sunken)", borderRadius: 8, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.6 }}>
            {motivo === "remoto" ? (
              <>
                <strong style={{ color: "var(--text)" }}>Este panel no corre en esta computadora</strong>, sino en el
                servidor, así que no alcanza a ver tus impresoras. Tu impresora sí sirve: al imprimir una nota o un
                folio se abre el cuadro de Windows y ahí la eliges.
                <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
                  <strong style={{ color: "var(--text)" }}>Imprimir directo, sin el cuadro (computadora de caja)</strong>
                  <ol style={{ margin: "6px 0 10px", paddingLeft: 18 }}>
                    <li>En Windows, pon la impresora de tickets como <strong>predeterminada</strong> (Configuración › Impresoras).</li>
                    <li>Descarga el acceso de caja y ábrelo una vez: deja el ícono <strong>El Tianguis - Caja</strong> en el escritorio y en el inicio de Windows.</li>
                    <li>Desde entonces la caja se abre sola al prender la computadora; si la cierran, entra con el ícono del escritorio. La primera vez pide iniciar sesión.</li>
                  </ol>
                  Desde ahí las notas y folios salen directo. Para probar con el cuadro, abre el panel normal.
                  <div style={{ marginTop: 10 }}>
                    <button className="btn btn-default btn-sm" onClick={() => { descargarAccesoCaja(); addToast({ kind: "ok", msg: "Abre el archivo una vez: crea el ícono en el escritorio y en el inicio de Windows" }) }}>
                      <Icon name="download" size={13} /> Descargar acceso de caja
                    </button>
                  </div>
                </div>
              </>
            ) : motivo === "error" ? (
              <>Windows no devolvió la lista de impresoras. Se imprime igual con el cuadro de Windows al mandar una nota.</>
            ) : (
              <>No hay ninguna impresora instalada en el equipo donde corre el panel.</>
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16, maxHeight: 220, overflowY: "auto" }}>
            {printers.map(p => (
              <label key={p} style={{
                display: "flex", alignItems: "center", gap: 10, padding: "10px 12px",
                borderRadius: 8, cursor: "pointer", fontSize: 13,
                background: selected === p ? "rgba(240,191,46,.1)" : "var(--bg-sunken)",
                border: selected === p ? "1px solid var(--gold-400)" : "1px solid var(--border)",
                transition: "all .15s",
              }}>
                <input
                  type="radio"
                  name="printer"
                  value={p}
                  checked={selected === p}
                  onChange={() => setSelected(p)}
                  style={{ accentColor: "var(--gold-500)" }}
                />
                <Icon name="print" size={14} style={{ color: selected === p ? "var(--gold-500)" : "var(--text-muted)", flexShrink: 0 }} />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p}</span>
                {selected === p && localStorage.getItem("elt_printer") === p && (
                  <span style={{ fontSize: 10, color: "var(--gold-500)", fontWeight: 700 }}>ACTIVA</span>
                )}
              </label>
            ))}
          </div>
        )}

        {selected && (
          <div style={{ marginBottom: 16, padding: "8px 12px", background: "rgba(240,191,46,.08)", borderRadius: 8, fontSize: 12, color: "var(--text-muted)" }}>
            Seleccionada: <strong style={{ color: "var(--gold-500)" }}>{selected}</strong>
          </div>
        )}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button className="btn btn-ghost" onClick={onClose}>{printers.length > 0 ? "Cancelar" : "Cerrar"}</button>
          {selected && (
            <button
              className="btn btn-default"
              disabled={testing}
              onClick={async () => {
                setTesting(true)
                try {
                  await printFolio("TEST-CONEXION", selected)
                  addToast({ kind: "ok", msg: "Impresora respondió correctamente" })
                } catch (e) {
                  addToast({ kind: "err", msg: `Sin respuesta: ${e.message}` })
                } finally { setTesting(false) }
              }}
            >
              <Icon name="print" size={13} /> {testing ? "Probando…" : "Prueba de impresión"}
            </button>
          )}
          {printers.length > 0 && (
            <button
              className="btn btn-primary"
              onClick={save}
              disabled={!selected || saving}
              style={{ minWidth: 120 }}
            >
              {saving ? "Guardando…" : "Guardar impresora"}
            </button>
          )}
        </div>
      </div>
    </>
  )
}

export default function App() {
  const _storedUser = (() => { try { return JSON.parse(sessionStorage.getItem("elt_user")) } catch { return null } })()
  const [user, setUser]               = useState(null)
  // Vista prestada: admin mirando el panel como otra cuenta. Vive aparte de la
  // sesión para que recargar no deje a nadie atrapado en la piel de otro.
  const [verComo, setVerComo]         = useState(null)
  const [pendingUser, setPendingUser] = useState(_storedUser)
  const [splash, setSplash]           = useState(!!_storedUser)
  const [splashProgress, setSplashProgress] = useState(0)
  const [splashStatus, setSplashStatus]     = useState("Conectando…")
  const [showSucPicker, setShowSucPicker]   = useState(false)
  const [theme, setTheme]             = useState(() => localStorage.getItem("elt_theme") || "light")

  // Datos precargados durante el splash
  const [preloadedData, setPreloadedData] = useState(null)

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
    localStorage.setItem("elt_theme", theme)
  }, [theme])

  // El tipo de hoja debe estar puesto desde el arranque: si alguien imprime
  // antes de abrir Ajustes, igual sale con el papel que tiene configurado
  useEffect(() => { aplicarHoja(hojaGuardada()) }, [])

  // Cuando splash está activo, arrancar las fetches reales
  useEffect(() => {
    if (!splash) return
    let cancelled = false

    const load = async () => {
      setSplashProgress(8)
      setSplashStatus("Conectando al servidor…")
      await new Promise(r => setTimeout(r, 200))

      if (cancelled) return
      setSplashProgress(15)
      setSplashStatus("Cargando catálogo de productos…")

      const [catalogo, clientes] = await Promise.all([
        getCatalogo().then(data => {
          if (!cancelled) setSplashProgress(80)
          return data
        }).catch(() => []),
        getClientes().then(data => {
          if (!cancelled) setSplashProgress(prev => Math.max(prev, 85))
          return data
        }).catch(() => []),
      ])

      if (cancelled) return
      setSplashProgress(90)
      setSplashStatus("Cargando estadísticas…")

      const [stats, alertas] = await Promise.all([
        getStats().catch(() => ({})),
        getAlertas().catch(() => []),
      ])

      if (cancelled) return
      setSplashProgress(97)
      setSplashStatus("¡Listo!")
      setPreloadedData({ catalogo, clientes, stats, alertas })

      await new Promise(r => setTimeout(r, 150))
      if (!cancelled) setSplashProgress(100)
    }

    load()
    return () => { cancelled = true }
  }, [splash])

  const handleLogin = (u) => {
    setPendingUser(u)
    setSplashProgress(0)
    setSplashStatus("Verificando credenciales…")
    setSplash(true)
  }

  const handleSplashDone = () => {
    const u = pendingUser
    setSplash(false)
    setPendingUser(null)
    // De gerencia para arriba se elige sucursal al entrar. Para abajo se
    // trabaja en la que dirección haya asignado en Equipo; si no le pusieron
    // ninguna, se avisa en vez de dejar pasar sin sucursal.
    // Dirección no elige: entra viendo el negocio completo. Si en esta misma
    // sesión ya se puso en una sucursal (y solo recargó la página), sigue ahí:
    // volver a "todas" a media jornada le bloquearía ventas y cobros.
    if (entraSinElegirSucursal(u)) {
      setUser({ ...u, sucursal: u?.sucursalElegida && u?.sucursal ? u.sucursal : TODAS })
      return
    }
    if (!puedeElegirSucursal(u)) {
      setUser({ ...u, sucursal: u?.sucursalDefault || null })
      return
    }
    setUser(u)
    if (!u?.sucursal) setShowSucPicker(true)
  }

  const handleSucursalSelect = useCallback((sucId) => {
    setUser(prev => {
      // `sucursalElegida`: la eligió a mano en esta sesión (ver handleSplashDone)
      const updated = { ...prev, sucursal: sucId, sucursalElegida: true }
      sessionStorage.setItem("elt_user", JSON.stringify(updated))
      return updated
    })
    setShowSucPicker(false)
  }, [])

  const cambiarVerComo = useCallback((quien) => {
    setVerComo(quien && esAdmin(user) ? quien : null)
  }, [user])

  // Solo se presta el nombre y el rol: la sucursal sigue siendo la que está
  // abierta, para no mandar a nadie de vuelta al selector a media jornada.
  const userEfectivo = verComo ? { ...user, ...verComo, role: verComo.rol } : user

  // Relevo de caja: quien recibió el corte ya puso su contraseña y el servidor
  // devolvió su sesión; la caja sigue en la misma sucursal, ahora a su nombre.
  const handleRelevo = useCallback((relevo) => {
    if (!relevo?.sesion?.token || !relevo.user) return
    sessionStorage.setItem("elt_token", relevo.sesion.token)
    if (relevo.sesion.refresh_token) guardarRefresh(relevo.sesion.refresh_token, relevo.user.email)
    else sessionStorage.removeItem("elt_refresh")
    setVerComo(null)
    setUser(prev => {
      const u = { ...relevo.user, sucursal: prev?.sucursal, sucursalElegida: true }
      sessionStorage.setItem("elt_user", JSON.stringify(u))
      return u
    })
  }, [])

  const handleLogout = () => {
    // La huella se queda (es de este teléfono), pero no se pide al salir:
    // el login la ofrece con un botón en vez de saltar solo
    sessionStorage.setItem("elt_salio", "1")
    sessionStorage.removeItem("elt_refresh")
    sessionStorage.removeItem("elt_token")
    sessionStorage.removeItem("elt_user")
    sessionStorage.removeItem("elt_page")
    setUser(null)
    setVerComo(null)
    setShowSucPicker(false)
  }

  return (
    <>
      {splash && <SplashScreen progress={splashProgress} statusText={splashStatus} onDone={handleSplashDone} />}
      {!splash && !user && <Login onLogin={handleLogin} />}
      {!splash && user && showSucPicker && puedeCambiarSucursal(user) && (
        <SucursalPicker user={user} onSelect={handleSucursalSelect} conTodas={entraSinElegirSucursal(user)} />
      )}
      {!splash && user && !user.sucursal && !puedeElegirSucursal(user) && (
        <SinSucursal user={user} onSalir={handleLogout} />
      )}
      {!splash && user && !showSucPicker && (user.sucursal || puedeElegirSucursal(user)) && (
        <AppShell
          user={userEfectivo} usuarioReal={user}
          verComo={verComo} onVerComo={cambiarVerComo}
          onLogout={handleLogout}
          theme={theme} setTheme={setTheme}
          onCambiarSucursal={() => setShowSucPicker(true)}
          onCambiarSucursalDirecto={handleSucursalSelect}
          preloadedData={preloadedData}
          onRelevo={handleRelevo}
        />
      )}
    </>
  )
}
