import { TIPOS_CONFIG } from "./data"
import { leerRefresh, guardarRefresh } from "./huella"

// El token de Supabase dura una hora y la jornada es más larga: si caducó a
// media venta, se renueva sin sacar a nadie. Una sola renovación a la vez, para
// que diez peticiones en paralelo no pidan diez tokens.
let renovando = null
async function renovarSesion() {
  const refresh = leerRefresh()
  if (!refresh) return null
  renovando = renovando ?? fetch("/api/auth/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refresh }),
  }).then(async r => {
    const d = await r.json().catch(() => ({}))
    if (!r.ok || !d.token) return null
    sessionStorage.setItem("elt_token", d.token)
    guardarRefresh(d.refresh_token)
    return d.token
  }).finally(() => { renovando = null })
  return renovando
}

async function apiFetch(path, options = {}, reintentado = false) {
  const token = sessionStorage.getItem("elt_token")
  const headers = { ...(options.headers ?? {}) }
  if (token) headers["Authorization"] = `Bearer ${token}`
  const res = await fetch(path, { ...options, headers })
  if (res.status === 401 && path !== "/api/login") {
    if (!reintentado && await renovarSesion()) return apiFetch(path, options, true)
    sessionStorage.removeItem("elt_token")
    sessionStorage.removeItem("elt_refresh")
    sessionStorage.removeItem("elt_user")
    window.location.reload()
    return
  }
  const data = await res.json()
  if (!res.ok) {
    const err = new Error(data.error ?? `Error ${res.status}`)
    err.status = res.status
    err.datos  = data
    throw err
  }
  return data
}

const json  = (body) => ({ method: "POST",  headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
const patch = (body) => ({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })

export const postLogin   = (b) => apiFetch("/api/login", json(b))

// Entrar con huella: el teléfono ya confirmó a la persona; aquí se cambia el
// token guardado por una sesión nueva. Va sin apiFetch porque un 401 aquí no
// es "se venció a media jornada" sino "ese token ya no sirve": no hay que
// recargar la página, sino pedir la contraseña.
export async function entrarConToken(refresh_token) {
  const r = await fetch("/api/auth/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.token) {
    const err = new Error(d.error ?? "No se pudo entrar")
    err.status = r.status
    throw err
  }
  return d
}
export const getStats    = ()  => apiFetch("/api/stats")
export const getAlertas  = ()  => apiFetch("/api/alertas")

// unidadBase no viaja desde el servidor (vive en el catálogo de tipos, que es
// del cliente). Se resuelve aquí, una sola vez, para que ninguna pantalla
// tenga que adivinarla: sin esto, Inventarios trataba las bolsas y los rollos
// como piezas y mostraba "12,400 pzs" donde van 12.4 kg.
export const getCatalogo        = ()       => apiFetch("/api/catalogo").then(prods =>
  prods.map(p => ({
    ...p,
    presentaciones: Array.isArray(p.presentaciones) ? p.presentaciones : [],
    // Un producto puede tener la suya (uno por kilo en un tipo de piezas)
    unidadBase: p.unidadBase || TIPOS_CONFIG[p.tipo]?.unidadBase || "pieza",
  }))
)
export const getNextCodigo      = ()       => apiFetch("/api/catalogo/next-codigo")
export const patchProducto      = (id, b)  => apiFetch(`/api/catalogo/${id}`, patch(b))
// Corrige el precio desde Ventas y deja la marca de "actualizado"
export const actualizarPrecio   = (id, b)  => apiFetch(`/api/catalogo/${id}/precio`, patch(b))
// Tianguis IA: aplicar una propuesta de cambios ya revisada
export const aplicarPropuestaIA = (id) => apiFetch(`/api/ia/aplicar`, json({ id }))
export const asignarCodigo     = (id, b)  => apiFetch(`/api/catalogo/${id}/codigo`, json(b))
// Agrega la venta por pieza a un producto que no la tiene (desde Ventas)
export const agregarPieza       = (id, b)  => apiFetch(`/api/catalogo/${id}/pieza`, json(b))
// Productos vendidos sin código, pendientes de darse de alta
export const getProductosPendientes = ()  => apiFetch("/api/productos-pendientes")
export const resolverPendiente      = (b) => apiFetch("/api/productos-pendientes/resolver", json(b))
// Grupos: productos con su propio código e inventario que comparten precio
export const asignarGrupo = (b) => apiFetch("/api/grupos/asignar", json(b))
export const precioGrupo  = (b) => apiFetch("/api/grupos/precio", json(b))
export const medidaGrupo  = (b) => apiFetch("/api/grupos/medida", json(b))
export const postProducto       = (b)      => apiFetch("/api/catalogo", json(b))
export const deleteProducto     = (id)     => apiFetch(`/api/catalogo/${id}`, { method: "DELETE" })
// La foto viaja ya reducida en el navegador (ver CampoImagen)
export const subirImagenProducto = (id, dataUrl) => apiFetch(`/api/catalogo/${id}/imagen`, json({ dataUrl }))
export const quitarImagenProducto = (id)         => apiFetch(`/api/catalogo/${id}/imagen`, { method: "DELETE" })

export const getVentas          = ()       => apiFetch("/api/ventas")
export const postVenta          = (b)      => apiFetch("/api/ventas", json(b))
export const patchVenta         = (id, b)  => apiFetch(`/api/ventas/${id}`, patch(b))

export const getMovimientos     = ()       => apiFetch("/api/movimientos")
export const postMovimiento     = (b)      => apiFetch("/api/movimientos", json(b))
export const postTraspaso       = (b)      => apiFetch("/api/traspasos", json(b))
export const postAbrirCaja      = (b)      => apiFetch("/api/abrir-caja", json(b))

export const getPedidosClientes  = ()      => apiFetch("/api/pedidos-clientes")
export const postPedidoCliente   = (b)     => apiFetch("/api/pedidos-clientes", json(b))
export const patchPedidoCliente  = (id, b) => apiFetch(`/api/pedidos-clientes/${id}`, patch(b))

export const getPedidosMercancia  = ()      => apiFetch("/api/pedidos-mercancia")
export const postPedidoMercancia  = (b)     => apiFetch("/api/pedidos-mercancia", json(b))
export const patchPedidoMercancia = (id, b) => apiFetch(`/api/pedidos-mercancia/${id}`, patch(b))

export const printFolio        = (folio, printerName) => apiFetch("/api/print/folio", json({ folio, printerName }))
export const getPrinters       = ()       => fetch("/api/print/printers").then(r => r.json())

export const postNota          = (b)      => apiFetch("/api/notas", json(b))
export const crearBorrador     = (b)      => apiFetch("/api/notas/borrador", json(b))
export const confirmarNota     = (id, b)  => apiFetch(`/api/notas/${id}/confirmar`, patch(b))
export const cancelarBorrador  = (id)     => apiFetch(`/api/notas/${id}/cancelar-borrador`, patch({}))
// Va guardando lo capturado en el borrador para que los demás vean la
// mercancía como apartada antes de que la nota llegue a caja.
export const guardarItemsBorrador = (id, items) => apiFetch(`/api/notas/${id}/items`, patch({ items }))
export const getStockComprometido = (sucursal, excluir) =>
  apiFetch(`/api/stock-comprometido?sucursal=${encodeURIComponent(sucursal)}${excluir ? `&excluir=${excluir}` : ""}`)
export const getCaja           = ()       => apiFetch("/api/caja")
// Historial: con { desde, hasta, sucursal, estado } (gerencia) o solo el rango de horas
export const getHistorialCaja  = (f = {}) => {
  const q = typeof f === "string" ? { rango: f } : f
  const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== ""))
  return apiFetch(`/api/caja/historial?${p}`)
}
export const getReporteDias    = (f = {}) => apiFetch(`/api/reportes/dias?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== ""))}`)
export const getCajaPorFolio   = (folio)  => apiFetch(`/api/caja/${folio}`)
export const editarNotaCaja    = (id, b)  => apiFetch(`/api/caja/${id}/editar`, patch(b))
export const cobrarNota        = (id, b)  => apiFetch(`/api/caja/${id}/cobrar`, patch(b))
export const cancelarNota      = (id)     => apiFetch(`/api/caja/${id}/cancelar`, patch({}))

export const getFacturas          = ()       => apiFetch("/api/facturas")
export const solicitarFactura     = (id, b)  => apiFetch(`/api/facturas/${id}/solicitar`, patch(b))
export const cancelarFactura      = (id)     => apiFetch(`/api/facturas/${id}/cancelar`, patch({}))

// Reglas de precio (combos y proporciones)
export const getPromos      = ()      => apiFetch("/api/promos")
export const postPromo      = (b)     => apiFetch("/api/promos", json(b))
export const patchPromo     = (id, b) => apiFetch(`/api/promos/${id}`, patch(b))
export const deletePromo    = (id)    => apiFetch(`/api/promos/${id}`, { method: "DELETE" })

export const getClientes    = ()      => apiFetch("/api/clientes")
export const postCliente    = (b)     => apiFetch("/api/clientes", json(b))
export const patchCliente   = (id, b) => apiFetch(`/api/clientes/${id}`, patch(b))
export const deleteCliente  = (id)    => apiFetch(`/api/clientes/${id}`, { method: "DELETE" })

export const getProveedores  = ()      => apiFetch("/api/proveedores")
export const postProveedor   = (b)     => apiFetch("/api/proveedores", json(b))
export const patchProveedor  = (id, b) => apiFetch(`/api/proveedores/${id}`, patch(b))
export const deleteProveedor = (id)    => apiFetch(`/api/proveedores/${id}`, { method: "DELETE" })

export const getDepositos    = ()      => apiFetch("/api/depositos")
export const postDeposito    = (b)     => apiFetch("/api/depositos", json(b))
export const patchDeposito   = (id, b) => apiFetch(`/api/depositos/${id}`, patch(b))
export const deleteDeposito  = (id)    => apiFetch(`/api/depositos/${id}`, { method: "DELETE" })

// Personas del equipo, para sugerir quién llevó un depósito
export const getEquipoLista  = ()      => apiFetch("/api/equipo/lista")
// Devoluciones y cambios (hasta 15 días, con autorización)
export const buscarNotaDevolucion = (folio) => apiFetch(`/api/devoluciones/nota?folio=${encodeURIComponent(folio)}`)
export const registrarDevolucion  = (b)     => apiFetch("/api/devoluciones", json(b))
// Cobrado en una sucursal, surtido desde otra
export const getEntregas      = (sucursal, todas = false) => apiFetch(`/api/entregas?sucursal=${encodeURIComponent(sucursal ?? "")}${todas ? "&todas=1" : ""}`)
export const marcarEntregada  = (id, b = {}) => apiFetch(`/api/entregas/${id}`, patch(b))
export const getEquipo       = ()      => apiFetch("/api/equipo")
export const editarEquipo    = (id, cambios) => apiFetch(`/api/equipo/${id}`, patch(cambios))

export const getPerfil          = ()  => apiFetch("/api/perfil")
export const cambiarContrasena  = (b) => apiFetch("/api/perfil/contrasena", json(b))

// ── Flujo de efectivo: turno de caja y gastos ──
export const getTurnoCaja    = (sucursal) => apiFetch(`/api/efectivo/turno?sucursal=${encodeURIComponent(sucursal)}`)
export const getGastosCaja   = (sucursal, fecha) => apiFetch(`/api/efectivo/gastos?sucursal=${encodeURIComponent(sucursal)}${fecha ? `&fecha=${fecha}` : ""}`)
export const postGastoCaja   = (b) => apiFetch("/api/efectivo/gastos", json(b))
export const anularGastoCaja = (id) => apiFetch(`/api/efectivo/gastos/${id}/anular`, patch({}))
export const abrirTurnoCaja   = (b) => apiFetch("/api/efectivo/abrir", json(b))
export const cerrarCajaPendiente = (b) => apiFetch("/api/efectivo/cerrar-pendiente", json(b))
export const getCorte        = (sucursal) => apiFetch(`/api/efectivo/corte?sucursal=${encodeURIComponent(sucursal)}`)
export const iniciarCorte    = (b) => apiFetch("/api/efectivo/corte/iniciar", json(b))
export const guardarCorte    = (b) => apiFetch("/api/efectivo/corte", patch(b))
export const cancelarCorte   = (b) => apiFetch("/api/efectivo/corte/cancelar", json(b))
export const finalizarCorte  = (b) => apiFetch("/api/efectivo/corte/finalizar", json(b))
export const getBitacoraCaja = (sucursal, fecha) => apiFetch(`/api/efectivo/bitacora?sucursal=${encodeURIComponent(sucursal ?? "todas")}${fecha ? `&fecha=${fecha}` : ""}`)

// ── Sueldos (solo dirección) ─────────────────────────
export const getSueldos          = ()          => apiFetch("/api/sueldos")
export const postEmpleadoSueldo  = (b)         => apiFetch("/api/sueldos/empleados", json(b))
export const patchEmpleadoSueldo = (id, b)     => apiFetch(`/api/sueldos/empleados/${id}`, patch(b))
export const postMovSueldo       = (b)         => apiFetch("/api/sueldos/movimientos", json(b))
export const anularMovSueldo     = (id, b)     => apiFetch(`/api/sueldos/movimientos/${id}/anular`, patch(b))
export const postPagoSueldo      = (b)         => apiFetch("/api/sueldos/pagos", json(b))
export const anularPagoSueldo    = (id, b)     => apiFetch(`/api/sueldos/pagos/${id}/anular`, patch(b))
export const getBitacoraSueldos  = (q = {})    => apiFetch("/api/sueldos/bitacora?" + new URLSearchParams(Object.entries(q).filter(([, v]) => v)))

// ── Se lo lleva y paga después ───────────────────────
export const llevarNota = (id, b) => apiFetch(`/api/caja/${id}/llevar`, patch(b))

// ── Precios especiales de un cliente ─────────────────
export const putPreciosCliente = (id, precios) => apiFetch(`/api/clientes/${id}/precios`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ precios }) })

// ── Préstamos (salen de la caja y quedan pendientes) ─
export const getPrestamos       = (estado)   => apiFetch(`/api/prestamos${estado ? `?estado=${estado}` : ""}`)
export const getPersonasPrestamo = ()        => apiFetch("/api/prestamos/personas")
export const postPrestamo       = (b)        => apiFetch("/api/prestamos", json(b))
export const abonarPrestamo     = (id, b)    => apiFetch(`/api/prestamos/${id}/abono`, json(b))
export const anularPrestamo     = (id, b)    => apiFetch(`/api/prestamos/${id}/anular`, patch(b))

// ── Cotizaciones ─────────────────────────────────────
export const getCotizaciones   = ()       => apiFetch("/api/cotizaciones")
export const postCotizacion    = (b)      => apiFetch("/api/cotizaciones", json(b))
export const patchCotizacion   = (id, b)  => apiFetch(`/api/cotizaciones/${id}`, patch(b))

// Favoritos de Venta rápida (por sucursal) y recepción de mercancía con foto
export const getFavoritos   = (suc)        => apiFetch(`/api/favoritos?sucursal=${encodeURIComponent(suc)}`)
export const putFavoritos   = (suc, skus)  => apiFetch("/api/favoritos", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sucursal: suc, skus }) })
export const leerRecepcion  = (dataUrl)    => apiFetch("/api/recepciones/leer", json({ dataUrl }))
export const postRecepcion  = (b)          => apiFetch("/api/recepciones", json(b))
export const getRecepciones = ()           => apiFetch("/api/recepciones")
export const getHistorialMercancia = ({ desde, hasta, sucursal = "", sku = "" }) =>
  apiFetch(`/api/historial-mercancia?${new URLSearchParams({ desde, hasta, sucursal, sku })}`)
// Pendientes del equipo (con productos que se abren directo para editarlos)
export const getPendientesEquipo  = ()      => apiFetch("/api/pendientes-equipo")
export const postPendienteEquipo  = (b)     => apiFetch("/api/pendientes-equipo", json(b))
export const patchPendienteEquipo = (id, b) => apiFetch(`/api/pendientes-equipo/${id}`, patch(b))
