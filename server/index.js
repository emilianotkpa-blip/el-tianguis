import express from "express"
import OpenAI from "openai"
import "dotenv/config"
import { fileURLToPath } from "url"
import { dirname, join } from "path"
import { SerialPort } from "serialport"
import { ReadlineParser } from "@serialport/parser-readline"
import { execFile } from "child_process"
import { writeFileSync, unlinkSync } from "fs"
import { tmpdir } from "os"
import { nivelDe, NIVEL_ROL, depositoVisible, puedeOperarEn, normalizaSucursal, puedeEditarPrecios, puedeAutorizarDevoluciones } from "../shared/roles.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

const app = express()
// Las fotos de producto llegan en base64 y rebasan los 100 KB por defecto:
// esa ruta trae su propio parser con más margen, el resto sigue igual.
const RUTA_IMAGEN = /^\/api\/catalogo\/\d+\/imagen$|^\/api\/recepciones\/leer$/
app.use((req, res, next) => RUTA_IMAGEN.test(req.path) ? next() : express.json()(req, res, next))
app.use(express.static(join(__dirname, "../dist"), {
  setHeaders(res, filePath) {
    if (filePath.endsWith(".webmanifest"))
      res.setHeader("Content-Type", "application/manifest+json")
    if (filePath.endsWith("sw.js") || filePath.endsWith("workbox-") || filePath.includes("workbox-")) {
      res.setHeader("Cache-Control", "no-cache")
      res.setHeader("Service-Worker-Allowed", "/")
    }
  },
}))

// ── OpenAI ─────────────────────────────────────────────
// La IA es UNA pantalla; el punto de venta es el negocio. Creando el cliente
// aquí arriba, un despliegue sin la llave de OpenAI no arrancaba: ni vender,
// ni cobrar, ni inventario. Ahora se crea cuando hace falta y, si no hay
// llave, lo único que falla es el chat, que además lo dice.
let _openai = null
const clienteIA = () => {
  if (!process.env.OPENAI_API_KEY) return null
  _openai = _openai ?? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  return _openai
}

// El prompt se arma con quién está preguntando: no es lo mismo contestarle a
// dirección que a alguien de mostrador, y conviene que sepa desde qué sucursal
// le hablan. Lo que lo hacía inútil era no saber nada concreto del negocio ni
// de cómo se cuenta la mercancía.
const promptSistema = (quien) => `Eres "Tianguis IA", el asistente del panel administrativo de EL TIANGUIS, un negocio familiar en Yucatán que vende bolsas, desechables e insumos de repostería, al mayoreo y al menudeo.

## Con quién estás hablando
${quien?.nombre ? `${quien.nombre}, ${quien.rol ?? "del equipo"}${quien.sucursal ? `, trabajando desde ${quien.sucursal}` : ""}.` : "Alguien del equipo."}
Háblale de tú y por su nombre de pila cuando venga al caso.

## Cómo está armado el negocio
- Tres ubicaciones, todas en Tizimín, Yucatán:
  - **Tianguis Centro** (tienda): Calle 47 #393-B x 48 y 50, Col. Centro, 97700 — frente a Coppel.
  - **Tianguis Repostero** (tienda): C. 63 por 60 y 60A, 97700.
  - **Bodega** (Komichén): C. 49 #207, Komichén, 97700 — surte a las dos tiendas, no vende al público.
- Cuando una tienda necesita mercancía le hace un pedido a bodega. El inventario se mueve cuando la tienda confirma que el pedido LLEGÓ, no antes.
- Estados de un pedido: solicitado → preparando → en camino → entregado → regresando → finalizado.
- Una venta nace como nota (borrador), pasa a caja y se cierra al cobrarse.

## Cómo se cuenta la mercancía (esto importa, no lo confundas)
- El stock se guarda en **unidad base**: piezas, o gramos en lo que se vende por kilo.
- Cada producto tiene **presentaciones** con un factor: una "Caja" puede ser 3,000 piezas y un "Paq. 50 pzs" son 50. Una caja NO es una pieza.
- Si preguntan cuántas cajas hay, divide las piezas entre el factor de esa caja y redondea hacia abajo.
- El precio "desde" es el más barato por pieza, normalmente el de la presentación más grande.

## Reglas al responder
1. **Solo cifras del bloque de datos de abajo.** Si algo no está ahí, dilo claro y di en qué pantalla se ve: Inventarios, Ventas, Caja, Pedidos Mercancía, Pedidos Clientes, Utilidades, Equipo, Depósitos o Proveedores.
2. **No inventes** productos, folios, personas, precios ni cantidades. Si no estás seguro, dilo.
3. No mueves inventario ni creas pedidos: cuando la pregunta implique eso, explica dónde hacerlo en el panel. Lo único que puedes preparar son cambios al catálogo, y siempre los confirma el usuario (abajo se explica).
4. Dinero en pesos mexicanos, con separador de miles y dos decimales: $1,234.50.
5. Español de México, directo. Nada de "como modelo de lenguaje" ni rodeos.
6. **Breve**: de dos a cinco líneas. Lista solo si son tres o más puntos; tabla solo si de verdad comparas varias cosas.
7. Si en los datos ves algo que huele mal y viene al caso —stock en negativo, algo agotado en las dos tiendas, un producto sin precio— menciónalo aunque no te lo pregunten.
8. Los datos son una foto del momento, no una consulta en vivo. Si piden algo de hace un rato, sugiere abrir una conversación nueva.`

// ── NocoDB ─────────────────────────────────────────────
// El negocio está en Yucatán y el servidor corre en UTC: con toISOString(),
// toda venta después de las 6 de la tarde quedaba fechada al día siguiente.
// La fecha y la hora del negocio salen siempre de su propio huso.
const TZ_NEGOCIO = process.env.TZ_NEGOCIO || "America/Merida"

// Si la imagen viniera sin los datos de husos horarios, Intl devuelve UTC en
// silencio: por eso se comprueba una vez al arrancar y, si falla, se usa el
// desfase fijo de Yucatán (-6, sin horario de verano desde 2022).
const HAY_HUSOS = (() => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ_NEGOCIO }).format(new Date(Date.UTC(2026, 0, 1, 3))) === "2025-12-31"
  } catch { return false }
})()
if (!HAY_HUSOS) console.warn(`Sin datos del huso ${TZ_NEGOCIO}: las fechas se calculan con -6 fijo`)

const enNegocio = () => HAY_HUSOS ? new Date() : new Date(Date.now() - 6 * 3600e3)
const fechaNegocio = () => HAY_HUSOS
  ? new Intl.DateTimeFormat("en-CA", { timeZone: TZ_NEGOCIO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  : enNegocio().toISOString().slice(0, 10)
const horaNegocio = () => HAY_HUSOS
  ? new Intl.DateTimeFormat("es-MX", { timeZone: TZ_NEGOCIO, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date())
  : enNegocio().toISOString().slice(11, 16)

const NOCO_URL   = process.env.NOCO_URL
const NOCO_TOKEN = process.env.NOCO_TOKEN

const T = {
  productos:        process.env.NOCO_TABLE_PRODUCTOS,
  stock:            process.env.NOCO_TABLE_STOCK,
  movimientos:      process.env.NOCO_TABLE_MOVIMIENTOS,
  ventas:           process.env.NOCO_TABLE_VENTAS,
  pedidosClientes:  process.env.NOCO_TABLE_PEDIDOS_CLIENTES,
  pedidosMercancia: process.env.NOCO_TABLE_PEDIDOS_MERCANCIA,
  clientes:         process.env.NOCO_TABLE_CLIENTES,
  equipo:           process.env.NOCO_TABLE_EQUIPO,
  promos:           process.env.NOCO_TABLE_PROMOS,
  // Con valor por omisión: las tablas ya existen en la base Tianguis y así
  // no hace falta tocar el entorno del servidor para que funcionen. La
  // variable sigue mandando si se define.
  proveedores:      process.env.NOCO_TABLE_PROVEEDORES || "m9h0qmsves61a8n",
  depositos:        process.env.NOCO_TABLE_DEPOSITOS   || "m1yd40e8ax31pls",
}

// Activo se filtra en JS: NocoDB responde 422 a "(Activo,neq,false)" sobre campos Checkbox
const soloActivos = (rows) => rows.filter((p) => p.Activo !== false && p.Activo !== 0)

// nocoGet pagina solo. Un "&limit=N" en params es el tope total de filas: antes
// se mandaba junto con el limit=200 de la paginación y NocoDB recibía dos
// "limit" en la misma URL, así que el tope y la paginación quedaban al azar.
async function nocoGet(tableId, params = "") {
  const all = []
  let offset = 0
  const m = /&limit=(\d+)/.exec(params)
  const tope = m ? parseInt(m[1], 10) : Infinity
  if (m) params = params.replace(m[0], "")
  while (all.length < tope) {
    const res = await fetch(
      `${NOCO_URL}/api/v2/tables/${tableId}/records?limit=${Math.min(200, tope - all.length)}&offset=${offset}${params}`,
      { headers: { "xc-token": NOCO_TOKEN } }
    )
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      console.error(`NocoDB GET ${tableId} ${res.status} params=${params} offset=${offset}: ${detail.slice(0, 500)}`)
      throw new Error(`NocoDB error ${res.status}`)
    }
    const data = await res.json()
    const chunk = data.list ?? []
    all.push(...chunk)
    if (chunk.length < 200 || data.pageInfo?.isLastPage) break
    offset += chunk.length
  }
  return all.slice(0, tope)
}

async function nocoPost(tableId, body) {
  const res = await fetch(`${NOCO_URL}/api/v2/tables/${tableId}/records`, {
    method: "POST",
    headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`NocoDB error ${res.status}`)
  return res.json()
}

async function nocoPatch(tableId, body) {
  const res = await fetch(`${NOCO_URL}/api/v2/tables/${tableId}/records`, {
    method: "PATCH",
    headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`NocoDB error ${res.status}`)
  return res.json()
}

async function nocoDelete(tableId, id) {
  const res = await fetch(`${NOCO_URL}/api/v2/tables/${tableId}/records`, {
    method: "DELETE",
    headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ Id: id }),
  })
  if (!res.ok) throw new Error(`NocoDB error ${res.status}`)
  return res.json()
}

// ── StockNiveles helper ───────────────────────────────
// Dado un item de venta {sku, qty, nivel, factor}, descuenta StockNiveles y stock base
async function descontarNiveles(item, campo) {
  if (!parseInt(item?.sku, 10)) return   // producto sin código: no hay fila de stock
  const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${parseInt(item.sku, 10)})`)
  if (!rows.length) return
  const row = rows[0]

  // Stock base (piezas)
  const deltaBase = item.qty * (item.factor ?? item.piezasPorUnidad ?? 1)
  const nuevoBase  = (row[campo] ?? 0) - deltaBase

  // StockNiveles
  const suc = campo.toLowerCase()
  let niveles = { centro: {}, repostero: {}, bodega: {} }
  try { if (row.StockNiveles) niveles = JSON.parse(row.StockNiveles) } catch {}
  const nivelSuc = niveles[suc] ?? {}
  // Mapear nivel de presentación → clave de StockNiveles
  const NIVEL_KEY = { paquete: "paq", bulto: "caja", caja: "caja", pieza: "pieza" }
  const nivelId = NIVEL_KEY[item.nivel] ?? item.nivel ?? "pieza"
  nivelSuc[nivelId] = Math.max(0, (nivelSuc[nivelId] ?? 0) - item.qty)
  niveles[suc] = nivelSuc

  await nocoPatch(T.stock, {
    Id: row.Id,
    [campo]:       nuevoBase,
    Total:         (row.Total ?? 0) - deltaBase,
    StockNiveles:  JSON.stringify(niveles),
  })
}

// Antes de tocar el inventario: ¿alcanza? El stock apartado avisa mientras se
// captura, pero se refresca cada 10 s y entre apartar y cobrar puede pasar
// cualquier cosa. Este es el último punto donde se puede decir que no, y el
// único donde el inventario todavía no quedó en negativo.
async function faltantesDe(items, campo) {
  const necesita = new Map()
  for (const it of items) {
    const sku = parseInt(it.sku, 10)
    if (!sku) continue
    const base = (Number(it.qty) || 0) * (Number(it.factor ?? it.piezasPorUnidad) || 1)
    const ya = necesita.get(sku) ?? { pide: 0, nombre: it.name ?? it.descripcion ?? `SKU ${sku}` }
    necesita.set(sku, { ...ya, pide: ya.pide + base })
  }
  const faltan = []
  for (const [sku, { pide, nombre }] of necesita) {
    const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${sku})`)
    const hay = rows.length ? (rows[0][campo] ?? 0) : 0
    if (hay < pide) faltan.push({ sku: String(sku), nombre, pide, hay })
  }
  return faltan
}

// ── Contexto IA ────────────────────────────────────────
// Lo que el asistente sabe del negocio. Antes solo recibía un conteo ("120
// normales, 8 bajos") y por eso no podía contestar nada concreto: ni cuánto
// hay de un producto, ni quién trabaja ahí. Ahora recibe el catálogo producto
// por producto, el equipo y las cifras del día, en un formato apretado para
// que quepa sin costar una fortuna.
const NL = String.fromCharCode(10)   // salto de línea
const PRODUCTOS_EN_CONTEXTO = 400
const num = (n) => Number(n ?? 0).toLocaleString("es-MX")
const pesos = (n) => "$" + Number(n ?? 0).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

async function buildContexto(quien) {
  try {
    const [prods, stocks, ventas, pedCli, pedMer, equipo] = await Promise.all([
      nocoGet(T.productos).then(soloActivos),
      nocoGet(T.stock),
      nocoGet(T.ventas, "&sort=-Fecha&limit=60"),
      nocoGet(T.pedidosClientes, "&sort=-Fecha&limit=10"),
      nocoGet(T.pedidosMercancia, "&sort=-Id&limit=12"),
      nocoGet(T.equipo, "&sort=Nombre"),
    ])
    const stockMap = Object.fromEntries(stocks.map((s) => [s.Producto_Codigo, s]))

    const resumen = { centro: { ok: 0, bajo: 0, agotado: 0 }, repostero: { ok: 0, bajo: 0, agotado: 0 }, bodega: { ok: 0, bajo: 0, agotado: 0 } }
    const agotadoEnTiendas = []
    const negativos = []
    const sinPrecio = []
    const conStock = []
    const enCero = []

    for (const p of prods) {
      const st = stockMap[p.Codigo] ?? {}
      const min = p.Stock_Minimo || 5
      const c = st.Centro ?? 0, r = st.Repostero ?? 0, b = st.Bodega ?? 0
      for (const [clave, v] of [["centro", c], ["repostero", r], ["bodega", b]]) {
        if (v <= 0) resumen[clave].agotado++
        else if (v < min) resumen[clave].bajo++
        else resumen[clave].ok++
        if (v < 0) negativos.push(`${p.Descripcion} — ${clave}: ${v}`)
      }
      if (c <= 0 && r <= 0) agotadoEnTiendas.push(`${p.Descripcion} (bodega: ${num(b)})`)
      if (!(p.Precio > 0)) sinPrecio.push(p.Descripcion ?? String(p.Codigo))

      // Alguna ficha vieja guarda ahí algo que no es una lista: si se asume
      // que siempre lo es, el contexto entero se cae y la IA se queda ciega.
      let pres = []
      try { pres = JSON.parse(p.Presentaciones || "[]") } catch {}
      if (!Array.isArray(pres)) pres = []
      const tamanos = pres.filter(x => x && x.activo !== false)
        .map(x => `${x.label} ${x.factor ? `x${x.factor}` : ""}${x.precio > 0 ? ` ${pesos(x.precio)}` : ""}`.trim())
        .join(", ")
      const linea = `${String(p.Codigo).padStart(4, "0")} ${p.Descripcion} | C ${num(c)} · R ${num(r)} · B ${num(b)}${tamanos ? ` | ${tamanos}` : ""}`
      // El catálogo no cabe entero, así que primero va lo que de verdad hay:
      // de nada sirve llenar el contexto con cientos de productos en cero y
      // dejar fuera los que sí están en el anaquel.
      ;(c + r + b > 0 ? conStock : enCero).push(linea)
    }

    // Ventas: el total del día y del mes, no solo "las últimas 20"
    const hoy = fechaNegocio()
    const mes = hoy.slice(0, 7)
    const delDia = ventas.filter(v => String(v.Fecha ?? "").slice(0, 10) === hoy)
    const delMes = ventas.filter(v => String(v.Fecha ?? "").slice(0, 7) === mes)
    const suma = (lista) => lista.reduce((s, v) => s + (v.Total ?? 0), 0)

    const nivelesEquipo = equipo
      .filter(u => u.Activo !== false && u.Activo !== 0)
      .map(u => `${u.Nombre} — ${u.Rol ?? "sin rol"} (nivel ${nivelDe(u.Rol)})${u.Puesto ? `, ${u.Puesto}` : ""}${u.Sucursal ? ` · ${u.Sucursal}` : " · sin sucursal asignada"}`)

    return [
      `=== DATOS DEL NEGOCIO · ${hoy} ${horaNegocio()} ===`,
      quien?.nombre ? `Quien pregunta: ${quien.nombre} (${quien.rol}).` : "",
      "",
      `VENTAS`,
      `  Hoy: ${delDia.length} nota(s), ${pesos(suma(delDia))}`,
      `  En lo que va del mes: ${delMes.length} nota(s), ${pesos(suma(delMes))}`,
      `  Últimas: ${ventas.slice(0, 8).map(v => `${v.Folio ?? "s/f"} ${v.Fecha} ${v.Cliente ?? "Mostrador"} ${pesos(v.Total)}`).join(" | ") || "ninguna"}`,
      "",
      `INVENTARIO · ${prods.length} productos activos`,
      `  Centro:    ${resumen.centro.ok} con stock, ${resumen.centro.bajo} bajos, ${resumen.centro.agotado} agotados`,
      `  Repostero: ${resumen.repostero.ok} con stock, ${resumen.repostero.bajo} bajos, ${resumen.repostero.agotado} agotados`,
      `  Bodega:    ${resumen.bodega.ok} con stock, ${resumen.bodega.bajo} bajos, ${resumen.bodega.agotado} agotados`,
      negativos.length ? `  OJO, stock en negativo (algo se registró mal): ${negativos.slice(0, 10).join(" | ")}` : "",
      agotadoEnTiendas.length ? `  Agotado en LAS DOS tiendas (${agotadoEnTiendas.length}): ${agotadoEnTiendas.slice(0, 15).join(" | ")}` : "",
      sinPrecio.length ? `  Sin precio capturado (${sinPrecio.length}): ${sinPrecio.slice(0, 10).join(" | ")}` : "",
      "",
      `CATÁLOGO — código, nombre, piezas en cada lugar (C=Centro, R=Repostero, B=Bodega) y tamaños con su precio`,
      conStock.join(NL) || "  (ningún producto con existencias)",
      enCero.length ? `  --- sin existencias en ningún lado (${enCero.length}) ---` : "",
      enCero.slice(0, Math.max(0, PRODUCTOS_EN_CONTEXTO - conStock.length)).join(NL),
      enCero.length > PRODUCTOS_EN_CONTEXTO - conStock.length
        ? `  …y ${enCero.length - Math.max(0, PRODUCTOS_EN_CONTEXTO - conStock.length)} productos más, todos en cero; búscalos en Inventarios.`
        : "",
      "",
      `PEDIDOS DE MERCANCÍA (bodega → tienda)`,
      pedMer.slice(0, 8).map(p => `  ${p.Folio} · ${p.Destino} · ${p.Estado ?? "solicitado"}`).join(NL) || "  ninguno",
      "",
      `PEDIDOS DE CLIENTES`,
      pedCli.slice(0, 6).map(p => `  ${p.Folio} · ${p.Cliente} · ${p.Estado} · ${pesos(p.Total)}`).join(NL) || "  ninguno",
      "",
      `EQUIPO (quién puede entrar al panel)`,
      nivelesEquipo.map(l => "  " + l).join(NL) || "  nadie dado de alta",
      `  Niveles: 1 vendedor · 2 empleado/cajero · 3 gerente · 4 dirección · 5 admin.`,
    ].filter(Boolean).join(NL)
  } catch (err) {
    return `(No se pudieron cargar los datos del negocio: ${err.message}. Dilo si te preguntan cifras.)`
  }
}

// ── Tianguis IA: cambios al catálogo con confirmación ──
// La IA no toca nada por su cuenta: busca los productos, arma una propuesta
// (antes → después) y la manda al chat como tarjeta. Solo cuando la persona
// presiona "Confirmar" se aplica, y los precios pasan por aplicarPrecio para
// dejar la misma nubecita de "actualizado" que pone Ventas.
const normIA = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9./ ]+/g, " ").replace(/\s+/g, " ").trim()
// "liso" tiene que encontrar "lisa" y "negro" "negras": se compara sin la
// terminación de género y número.
const raizIA = (t) => t.length > 3 ? t.replace(/(es|as|os|a|o|s|e)$/, "") : t

function puntuarProducto(p, consulta) {
  const q = normIA(consulta)
  if (!q) return 0
  if (String(p.Codigo) === q || String(Number(q)) === String(p.Codigo)) return 3
  if (String(p.CodigoBarras ?? "").trim() === consulta.trim()) return 3
  if (presDe(p).some(x => String(x.codigoBarras ?? "").trim() === consulta.trim())) return 3
  const texto = normIA(`${p.Descripcion} ${p.Marca ?? ""}`)
  const palabras = texto.split(" ")
  const fichas = q.split(" ").filter(Boolean)
  let ok = 0
  for (const f of fichas) {
    if (texto.includes(f)) { ok++; continue }
    const r = raizIA(f)
    if (r.length >= 2 && palabras.some(w => w.startsWith(r) || raizIA(w) === r)) ok++
  }
  return ok / fichas.length
}

const fichaIA = (p) => ({
  codigo: p.Codigo,
  nombre: p.Descripcion,
  codigoBarras: p.CodigoBarras || null,
  precio: Number(p.Precio) || 0,
  precioMayoreo: Number(p.PrecioMayoreo) || 0,
  presentaciones: presDe(p).map(x => ({
    id: String(x.id), label: x.label, factor: Number(x.factor) || 1,
    precio: Number(x.precio) || 0, precioMayoreo: Number(x.precioMayoreo) || 0,
    codigoBarras: x.codigoBarras || null, activo: x.activo !== false,
  })),
})

async function iaBuscarProductos({ consultas }) {
  const lista = (Array.isArray(consultas) ? consultas : [consultas]).map(String).filter(Boolean).slice(0, 60)
  const prods = soloActivos(await nocoGet(T.productos))
  return lista.map(consulta => {
    const encontrados = prods
      .map(p => ({ p, s: puntuarProducto(p, consulta) }))
      .filter(x => x.s >= 0.6)
      .sort((a, b) => b.s - a.s)
      .slice(0, 5)
      .map(x => ({ ...fichaIA(x.p), coincidencia: Math.round(Math.min(x.s, 1) * 100) + "%" }))
    return { consulta, encontrados }
  })
}

const PROPUESTAS_IA = new Map()   // id → { creada, por, productos, resumen }
const VIDA_PROPUESTA = 60 * 60 * 1000
const codigoLibre = (todos, codigo, id, presId) => {
  for (const p of todos) {
    if (p.Id !== id && String(p.CodigoBarras ?? "").trim() === codigo) return `ya es de «${p.Descripcion}»`
    const otra = presDe(p).find(x => String(x.codigoBarras ?? "").trim() === codigo && !(p.Id === id && String(x.id) === presId))
    if (otra) return `ya es de «${p.Descripcion}» (${otra.label})`
  }
  return null
}

// Convierte lo que pide la IA en operaciones revisadas: lo que no existe, lo
// que no cambia o lo que no es válido se queda fuera y se avisa.
async function iaProponerCambios({ resumen, cambios }, quien) {
  const todos = await nocoGet(T.productos)
  const avisos = []
  const productos = []
  for (const c of Array.isArray(cambios) ? cambios : []) {
    const p = todos.find(x => String(x.Codigo) === String(c.codigo) || Number(x.Codigo) === Number(c.codigo))
    if (!p) { avisos.push(`No existe un producto con código ${c.codigo}`); continue }
    const lineas = [], ops = { Id: p.Id, set: {}, presCampos: [], presNuevas: [], precios: [] }
    const nombre = String(c.nombre ?? "").trim()
    if (nombre && nombre !== p.Descripcion) {
      ops.set.Descripcion = nombre
      lineas.push({ campo: "Nombre", antes: p.Descripcion, despues: nombre })
    }
    const revisaCodigo = (cod, presId) => {
      if (!/^[0-9A-Za-z-]{3,40}$/.test(cod)) return `«${cod}» no parece un código de barras`
      const r = codigoLibre(todos, cod, p.Id, presId)
      return r ? `El código ${cod} ${r}` : null
    }
    if (c.codigoBarras != null && String(c.codigoBarras).trim() !== String(p.CodigoBarras ?? "").trim()) {
      const cod = String(c.codigoBarras).trim()
      const mal = revisaCodigo(cod, null)
      if (mal) avisos.push(`${p.Descripcion}: ${mal}`)
      else { ops.set.CodigoBarras = cod; lineas.push({ campo: "Código de barras", antes: p.CodigoBarras || "—", despues: cod }) }
    }
    const precioBase = (campo, mayoreo, etiqueta) => {
      if (c[campo] == null) return
      const v = dinero(c[campo]), antes = Number(mayoreo ? p.PrecioMayoreo : p.Precio) || 0
      if (!(v > 0)) { avisos.push(`${p.Descripcion}: ${etiqueta} tiene que ser mayor a 0`); return }
      if (v === antes) return
      ops.precios.push({ presId: null, mayoreo, precio: v })
      lineas.push({ campo: etiqueta, antes, despues: v, dinero: true })
    }
    const pres = presDe(p)
    // Si el producto tiene presentaciones, el "precio" suelto es el de la
    // pieza: se manda a la presentación de 1 pieza (si existe) para que Ventas
    // lo vea, en lugar de quedarse en un precio base que nadie usa.
    const pza = pres.find(x => Number(x.factor) === 1 && x.activo !== false)
    if (pza && (c.precio != null || c.precioMayoreo != null)) {
      c.presentaciones = [...(Array.isArray(c.presentaciones) ? c.presentaciones : []),
        { id: pza.id, ...(c.precio != null ? { precio: c.precio } : {}), ...(c.precioMayoreo != null ? { precioMayoreo: c.precioMayoreo } : {}) }]
    } else {
      precioBase("precio", false, pres.length ? "Precio base por pieza (no está en ninguna presentación)" : "Precio")
      precioBase("precioMayoreo", true, pres.length ? "Precio mayoreo base por pieza" : "Precio mayoreo")
    }

    for (const cp of Array.isArray(c.presentaciones) ? c.presentaciones : []) {
      let x = cp.id != null ? pres.find(y => String(y.id) === String(cp.id)) : null
      if (!x && cp.label) x = pres.find(y => normIA(y.label) === normIA(cp.label))
      if (!x) {
        // Presentación nueva: necesita al menos nombre y piezas
        const factor = Number(cp.factor)
        if (!cp.label || !(factor > 0)) { avisos.push(`${p.Descripcion}: para agregar una presentación hace falta nombre y piezas`); continue }
        const id = normIA(cp.label).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + Math.random().toString(36).slice(2, 6)
        // Sin nivel la presentación no cuenta como paquete ni caja en inventario
        const nivel = factor === 1 ? "pieza"
          : /\bbulto/i.test(cp.label) ? "bulto"
          : /\bcaja/i.test(cp.label) ? "caja"
          : "paquete"
        const nueva = { id, label: String(cp.label).trim(), factor, nivel, precio: 0, precioMayoreo: 0, activo: true, descuento: false, codigoBarras: "", mayoreo: false }
        if (cp.codigoBarras) {
          const mal = revisaCodigo(String(cp.codigoBarras).trim(), id)
          if (mal) avisos.push(`${p.Descripcion}: ${mal}`)
          else nueva.codigoBarras = String(cp.codigoBarras).trim()
        }
        ops.presNuevas.push(nueva)
        lineas.push({ campo: "Presentación nueva", antes: "—", despues: `${nueva.label} · ${factor} pzs${nueva.codigoBarras ? ` · ${nueva.codigoBarras}` : ""}` })
        for (const [campo, mayoreo] of [["precio", false], ["precioMayoreo", true]]) {
          if (cp[campo] == null) continue
          const v = dinero(cp[campo])
          if (v > 0) { ops.precios.push({ presId: id, mayoreo, precio: v }); lineas.push({ campo: `${nueva.label} · ${mayoreo ? "precio mayoreo" : "precio"}`, antes: 0, despues: v, dinero: true }) }
        }
        continue
      }
      const id = String(x.id), campos = {}
      if (cp.label && String(cp.label).trim() !== x.label) {
        campos.label = String(cp.label).trim()
        lineas.push({ campo: `${x.label} · nombre`, antes: x.label, despues: campos.label })
      }
      if (cp.factor != null && Number(cp.factor) !== Number(x.factor)) {
        if (!(Number(cp.factor) > 0)) avisos.push(`${p.Descripcion} (${x.label}): las piezas tienen que ser más de 0`)
        else { campos.factor = Number(cp.factor); lineas.push({ campo: `${x.label} · piezas`, antes: Number(x.factor) || 1, despues: campos.factor }) }
      }
      if (cp.codigoBarras != null && String(cp.codigoBarras).trim() !== String(x.codigoBarras ?? "").trim()) {
        const cod = String(cp.codigoBarras).trim()
        const mal = revisaCodigo(cod, id)
        if (mal) avisos.push(`${p.Descripcion} (${x.label}): ${mal}`)
        else { campos.codigoBarras = cod; lineas.push({ campo: `${x.label} · código de barras`, antes: x.codigoBarras || "—", despues: cod }) }
      }
      if (cp.activo != null && (cp.activo !== false) !== (x.activo !== false)) {
        campos.activo = cp.activo !== false
        lineas.push({ campo: `${x.label} · a la venta`, antes: x.activo !== false ? "Sí" : "No", despues: campos.activo ? "Sí" : "No" })
      }
      if (Object.keys(campos).length) ops.presCampos.push({ id, campos })
      for (const [campo, mayoreo] of [["precio", false], ["precioMayoreo", true]]) {
        if (cp[campo] == null) continue
        const v = dinero(cp[campo]), antes = Number(x[campo]) || 0
        if (!(v > 0)) { avisos.push(`${p.Descripcion} (${x.label}): el precio tiene que ser mayor a 0`); continue }
        if (v === antes) continue
        ops.precios.push({ presId: id, mayoreo, precio: v })
        lineas.push({ campo: `${x.label} · ${mayoreo ? "precio mayoreo" : "precio"}`, antes, despues: v, dinero: true })
      }
    }
    if (lineas.length) productos.push({ codigo: p.Codigo, nombre: p.Descripcion, lineas, ops })
    else avisos.push(`${p.Descripcion}: no hay nada que cambiar, ya tiene esos datos`)
  }

  const ahora = Date.now()
  for (const [k, v] of PROPUESTAS_IA) if (ahora - v.creada > VIDA_PROPUESTA) PROPUESTAS_IA.delete(k)
  if (!productos.length) return { publica: null, avisos }
  const id = "P" + ahora.toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase()
  const por = quien?.nombre || quien?.email || ""
  PROPUESTAS_IA.set(id, { creada: ahora, por, productos, resumen: String(resumen ?? "") })
  const publica = {
    id, resumen: String(resumen ?? ""), avisos,
    productos: productos.map(({ codigo, nombre, lineas }) => ({ codigo, nombre, lineas })),
  }
  return { publica, avisos }
}

async function iaAplicarPropuesta(id, por) {
  const prop = PROPUESTAS_IA.get(id)
  if (!prop) return { error: "Esa propuesta ya no existe (caducó o ya se aplicó). Pídela otra vez." }
  PROPUESTAS_IA.delete(id)
  const firma = `${por || prop.por || "Dirección"} (Tianguis IA)`
  const hechos = [], errores = []
  for (const prod of prop.productos) {
    const { ops } = prod
    try {
      const traer = async () => (await nocoGet(T.productos, `&where=(Id,eq,${ops.Id})`))[0]
      let p = await traer()
      if (!p) throw new Error("ya no existe")
      const update = { Id: p.Id, ...ops.set }
      if (ops.presCampos.length || ops.presNuevas.length) {
        const pres = presDe(p)
        for (const { id: pid, campos } of ops.presCampos) {
          const i = pres.findIndex(x => String(x.id) === pid)
          if (i >= 0) pres[i] = { ...pres[i], ...campos }
        }
        // Cada nueva entra en su lugar por piezas: el paquete de 10 antes de la caja de 50
        for (const nueva of ops.presNuevas) {
          const i = pres.findIndex(x => Number(x.factor) > Number(nueva.factor))
          if (i < 0) pres.push(nueva); else pres.splice(i, 0, nueva)
        }
        update.Presentaciones = JSON.stringify(pres)
      }
      if (Object.keys(update).length > 1) await nocoPatch(T.productos, update)
      for (const pr of ops.precios) {
        p = await traer()
        const r = await aplicarPrecio(p, { ...pr, por: firma })
        if (!r) throw new Error("no se encontró la presentación para el precio")
      }
      hechos.push(prod.nombre)
    } catch (err) {
      errores.push(`${prod.nombre}: ${err.message}`)
    }
  }
  return { ok: errores.length === 0, hechos, errores }
}

const HERRAMIENTAS_IA = [
  {
    type: "function",
    function: {
      name: "buscar_productos",
      description: "Busca productos del catálogo por nombre, código o código de barras. Devuelve sus datos actuales con los ids de cada presentación. Úsala SIEMPRE antes de proponer cambios. Para una lista, manda todas las consultas en una sola llamada.",
      parameters: {
        type: "object",
        properties: { consultas: { type: "array", items: { type: "string" }, description: "Un texto por producto buscado, p. ej. [\"caja 7x7 lisa negra\", \"0342\"]" } },
        required: ["consultas"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "proponer_cambios",
      description: "Muestra al usuario una tarjeta con los cambios (antes → después) para que los confirme. NO aplica nada. Manda solo los campos que cambian. Junta todos los productos de una petición en UNA sola propuesta.",
      parameters: {
        type: "object",
        properties: {
          resumen: { type: "string", description: "Una línea: qué se va a cambiar" },
          cambios: {
            type: "array",
            items: {
              type: "object",
              properties: {
                codigo: { type: "string", description: "Código interno del producto (de buscar_productos)" },
                nombre: { type: "string" },
                codigoBarras: { type: "string", description: "Código de barras del producto suelto" },
                precio: { type: "number", description: "Precio base, solo si el producto NO tiene presentaciones" },
                precioMayoreo: { type: "number", description: "Precio de mayoreo base, solo si NO tiene presentaciones" },
                presentaciones: {
                  type: "array",
                  description: "Cambios por presentación. Con id = modificar esa; sin id y con label nuevo = agregar una presentación.",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      label: { type: "string" },
                      factor: { type: "number", description: "Piezas que trae" },
                      precio: { type: "number", description: "Precio de venta normal de esa presentación" },
                      precioMayoreo: { type: "number", description: "Precio de mayoreo de esa presentación. Si el usuario dio un precio de mayoreo, va aquí; no lo omitas." },
                      codigoBarras: { type: "string" },
                      activo: { type: "boolean" },
                    },
                  },
                },
              },
              required: ["codigo"],
            },
          },
        },
        required: ["resumen", "cambios"],
      },
    },
  },
]

const PROMPT_CAMBIOS = `

## Cambios al catálogo (con confirmación)
- Puedes preparar cambios de productos: nombre, código de barras, piezas de una presentación (factor), precio y precio de mayoreo, poner o quitar una presentación de la venta, o agregar una presentación nueva.
- Primero usa **buscar_productos** (todas las búsquedas en una sola llamada) y después **proponer_cambios** con los códigos e ids exactos que te devolvió. Nunca inventes códigos ni ids.
- Las herramientas las usas TÚ: nunca le digas al usuario que use buscar_productos ni le mandes a buscar algo que tú puedes consultar.
- "Esos productos", "los de arriba", "los que cambiamos" se refieren a los de las propuestas anteriores de la conversación.
- **Datos en vivo:** para cualquier pregunta sobre un producto concreto (su precio, mayoreo, código de barras, presentaciones, si le falta código) llama **buscar_productos**. El bloque de catálogo de abajo es un resumen: no trae códigos de barras ni precios de mayoreo, puede no incluir ese producto y no se entera de los cambios recién confirmados. Nunca contestes eso de memoria.
- Si el producto que encontraste no coincide en algo que el usuario dijo (color, medida, marca, "con división"), dilo en tu texto y pregunta antes de darlo por bueno; si hay uno que sí coincide, usa ese.
- **Mayoreo:** cuando el usuario da un precio de mayoreo ("a mayoreo", "mayoreo a", "de 10 en adelante"…), va en precioMayoreo de la presentación que corresponda.
- **Antes de llamar proponer_cambios, repasa el mensaje del usuario renglón por renglón:** cada producto, cada presentación y cada precio que dio (normal y de mayoreo) tiene que estar en la propuesta.
- Si el producto aún no tiene presentaciones y vas a crearlas, el precio por pieza va en la presentación de 1 pieza, no en el precio base.
- Si te pegan una lista (de un Excel, de WhatsApp…), busca todos, empareja cada renglón con su producto y arma UNA sola propuesta. No pidas permiso antes de proponer: la tarjeta ya ES la confirmación, así que en cuanto identifiques los productos llama proponer_cambios en ese mismo turno con los que sí quedaron claros, y en tu texto menciona aparte los que no encontraste o te dejaron duda. Si un renglón tiene varios productos parecidos y no está claro cuál es, no lo adivines: déjalo fuera y pregunta cuál es.
- Si no dicen a qué presentación va un precio: en productos con presentaciones, el precio suele ser de la que vende por pieza o la más chica; si hay duda, pregunta.
- La tarjeta ya enseña cada cambio con su antes y después: en tu texto NO lo repitas producto por producto; basta una o dos líneas (qué preparaste y qué quedó fuera).
- La propuesta **no se aplica sola**: el usuario la revisa en la tarjeta y presiona "Confirmar cambios". Después de proponer, di en una línea qué preparaste y que lo revise; nunca digas que ya quedó.
- Los precios que se cambien así quedan marcados como "actualizados" (la nubecita) igual que si se cambiaran en Ventas.
- Inventario (existencias) y pedidos NO se cambian desde aquí: eso se hace en Inventarios y Pedidos.`

app.post("/api/chat", async (req, res) => {
  // Esta ruta se declara antes del portero general, así que se cuida sola.
  // La IA cuesta dinero y responde con cifras del negocio: pide sesión y
  // nivel de dirección.
  const credencial = req.headers["authorization"]?.replace("Bearer ", "")
  if (!credencial) return res.status(401).json({ error: "No autorizado" })
  let quienPregunta = null
  if (conSupabase()) {
    const quien = await quienEs(credencial).catch(() => null)
    if (!quien) return res.status(401).json({ error: "No autorizado" })
    if (nivelDe(quien.rol) < NIVEL_ROL.directivo) {
      return res.status(403).json({ error: "Tu cuenta no tiene acceso a Tianguis IA" })
    }
    quienPregunta = quien
  } else if (credencial !== SESSION_TOKEN) {
    return res.status(401).json({ error: "No autorizado" })
  }

  const { messages } = req.body
  // Productos que salieron en tarjetas de esta conversación: van con sus
  // datos en vivo para que "¿esos cuáles no tienen código?" no se conteste
  // con el resumen viejo del catálogo.
  const recientes = [...new Set((Array.isArray(req.body.productos) ? req.body.productos : []).map(String))].slice(0, 40)
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  res.setHeader("Access-Control-Allow-Origin", "*")
  try {
    const contexto = await buildContexto(quienPregunta)
    // Útil para vigilar lo que cuesta cada pregunta; VER_CONTEXTO=1 lo vuelca entero.
    console.log(`IA · contexto ${contexto.length} caracteres · pregunta ${quienPregunta?.nombre ?? "sin identificar"}`)
    if (process.env.VER_CONTEXTO) console.log(contexto)
    const ia = clienteIA()
    if (!ia) {
      res.write(`data: ${JSON.stringify({ error: "Falta configurar OPENAI_API_KEY en el servidor." })}` + NL + NL)
      res.write("data: [DONE]" + NL + NL)
      return res.end()
    }
    // Bucle de herramientas: el texto se manda conforme llega; si el modelo
    // pide buscar productos o proponer cambios, se ejecuta y se le devuelve
    // el resultado para que siga. La propuesta va al chat como tarjeta.
    let enVivo = ""
    if (recientes.length) {
      try {
        const todos = await nocoGet(T.productos)
        const fichas = todos.filter(p => recientes.includes(String(p.Codigo))).map(fichaIA)
        if (fichas.length) enVivo = "\n\n=== PRODUCTOS DE ESTA CONVERSACIÓN · datos en vivo, ya con los cambios confirmados (úsalos antes que el catálogo) ===\n" + JSON.stringify(fichas)
      } catch {}
    }
    const conversacion = [{ role: "system", content: promptSistema(quienPregunta) + PROMPT_CAMBIOS + "\n\n" + contexto + enVivo }, ...messages]
    for (let vuelta = 0; vuelta < 6; vuelta++) {
      const stream = await ia.chat.completions.create({
        model: process.env.IA_MODELO || "gpt-4.1-mini",
        max_tokens: 4000,
        messages: conversacion,
        tools: HERRAMIENTAS_IA,
        stream: true,
      })
      let texto = ""
      const llamadas = []
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta ?? {}
        if (delta.content) { texto += delta.content; res.write(`data: ${JSON.stringify({ text: delta.content })}\n\n`) }
        for (const tc of delta.tool_calls ?? []) {
          const l = (llamadas[tc.index] ??= { id: "", name: "", args: "" })
          if (tc.id) l.id = tc.id
          if (tc.function?.name) l.name += tc.function.name
          if (tc.function?.arguments) l.args += tc.function.arguments
        }
      }
      if (!llamadas.length) break
      conversacion.push({
        role: "assistant", content: texto || null,
        tool_calls: llamadas.map(l => ({ id: l.id, type: "function", function: { name: l.name, arguments: l.args } })),
      })
      for (const l of llamadas) {
        let resultado
        try {
          const args = JSON.parse(l.args || "{}")
          if (l.name === "buscar_productos") {
            res.write(`data: ${JSON.stringify({ estado: "Buscando productos…" })}\n\n`)
            resultado = await iaBuscarProductos(args)
          } else if (l.name === "proponer_cambios") {
            const { publica, avisos } = await iaProponerCambios(args, quienPregunta)
            if (publica) {
              res.write(`data: ${JSON.stringify({ propuesta: publica })}\n\n`)
              resultado = { mostrada: true, propuesto: publica.productos.map(p => ({ producto: p.nombre, cambios: p.lineas.map(l => `${l.campo}: ${l.antes} → ${l.despues}`) })), avisos, nota: "Compara esto con lo que pidió el usuario: si faltó algo (un precio de mayoreo, una presentación, un producto), díselo y ofrece una segunda propuesta solo con lo que faltó.",
                nota2: "La tarjeta ya se le mostró al usuario; él decide si confirma. No digas que ya se aplicó." }
            } else resultado = { mostrada: false, avisos, nota: "No quedó nada que proponer." }
          } else resultado = { error: "Herramienta desconocida" }
        } catch (err) {
          resultado = { error: err.message }
        }
        conversacion.push({ role: "tool", tool_call_id: l.id, content: JSON.stringify(resultado) })
      }
    }
    res.write("data: [DONE]\n\n")
    res.end()
  } catch (err) {
    console.error("Error OpenAI:", err.message)
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`)
    res.write("data: [DONE]\n\n")
    res.end()
  }
})

// ── Auth ───────────────────────────────────────────────
// Con Supabase configurado, cada persona recibe su propio token y el servidor
// sabe quién es. Sin configurar, sigue el login viejo contra NocoDB: así se
// puede desplegar y comprobar antes de mover a nadie.
const SESSION_TOKEN = process.env.SESSION_TOKEN || "dev-insecure-token"
// Acepta también los nombres de la bóveda (`*_TIANGUIS`): así están pegadas
// en EasyPanel, y con solo los nombres cortos el login nuevo nunca se encendía.
const env = (nombre) => process.env[nombre] || process.env[`${nombre}_TIANGUIS`]
const SUPA_URL     = (env("SUPABASE_URL") || "").replace(/\/$/, "")
const SUPA_ANON    = env("SUPABASE_ANON_KEY")
const SUPA_SERVICE = env("SUPABASE_SERVICE_ROLE")
const conSupabase  = () => Boolean(SUPA_URL && SUPA_ANON)

const supa = (ruta, opts = {}, llave = SUPA_ANON) => fetch(SUPA_URL + ruta, {
  ...opts,
  headers: {
    apikey: llave,
    authorization: opts.authorization ?? `Bearer ${llave}`,
    "content-type": "application/json",
    ...(opts.headers ?? {}),
  },
})

// El perfil (rol, sucursal, nombre) sigue viviendo en NocoDB; Supabase solo
// guarda la identidad y la contraseña
async function perfilDe(email) {
  const equipo = await nocoGet(T.equipo, `&where=(Gmail,eq,${encodeURIComponent(email)})&limit=1`)
  return equipo.find(u => u.Gmail?.toLowerCase() === email) ?? null
}
const usuarioPublico = (fila, email) => ({
  name: fila?.Nombre ?? email,
  rol: (fila?.Rol ?? "vendedor").toLowerCase(),
  puesto: fila?.Puesto ?? "",
  email,
  sucursalDefault: fila?.Sucursal ?? "",
  // Candado: aunque su nivel le dejaría elegir, trabaja siempre en la suya
  sucursalFija: fila?.SucursalFija === true || fila?.SucursalFija === 1,
  // Permiso de cambiar precios dado a mano por dirección (además del nivel)
  editaPrecios: fila?.EditaPrecios === true || fila?.EditaPrecios === 1,
  // Permiso de autorizar devoluciones dado a mano por dirección
  autorizaDevoluciones: fila?.AutorizaDevoluciones === true || fila?.AutorizaDevoluciones === 1,
})

// Una entrega la firma quien la recibe, que no es necesariamente quien tiene
// la sesión abierta: hay que comprobar SU contraseña. Con Supabase encendido
// se comprueba contra él; si no, contra la columna vieja de NocoDB, que es lo
// único que había antes.
// Devuelve { ok } y, si falla, por qué: una contraseña equivocada y un
// tropiezo de red no son lo mismo, y quien está en el mostrador con la
// mercancía enfrente merece saber cuál de las dos le pasó.
async function verificarPersona(nombre, contrasena) {
  if (!nombre || !contrasena) return { ok: false, motivo: "credenciales" }
  const equipo = await nocoGet(T.equipo, "")
  const fila = equipo.find(u =>
    (u.Nombre ?? "").trim() === String(nombre).trim() && u.Activo !== false && u.Activo !== 0)
  if (!fila) return { ok: false, motivo: "credenciales" }
  if (!conSupabase()) {
    return fila.Contrasena === contrasena ? { ok: true, fila, sesion: { token: SESSION_TOKEN } } : { ok: false, motivo: "credenciales" }
  }
  const correo = (fila.Gmail ?? "").trim().toLowerCase()
  if (!correo) return { ok: false, motivo: "credenciales" }
  try {
    const r = await supa("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: JSON.stringify({ email: correo, password: contrasena }),
    })
    if (!r.ok) return { ok: false, motivo: "credenciales" }
    const d = await r.json().catch(() => ({}))
    return { ok: true, fila, sesion: { token: d.access_token, refresh_token: d.refresh_token } }
  } catch {
    return { ok: false, motivo: "red" }
  }
}

const rechazoDeVerificacion = (res, v) => v.motivo === "red"
  ? res.status(503).json({ error: "No se pudo comprobar la contraseña ahora mismo. Inténtalo de nuevo." })
  : res.status(401).json({ error: "Nombre o contraseña incorrectos" })

// Comprobar el token contra Supabase en cada llamada sería una ida y vuelta por
// petición; se recuerda un minuto, que es poco para un token de una hora.
const sesiones = new Map()   // token → { email, id, nombre, rol, hasta }
const MS_RECORDAR = 60_000

async function quienEs(token) {
  const guardado = sesiones.get(token)
  if (guardado && guardado.hasta > Date.now()) return guardado
  const r = await supa("/auth/v1/user", { authorization: `Bearer ${token}` })
  if (!r.ok) { sesiones.delete(token); return null }
  const u = await r.json()
  const email = (u.email ?? "").toLowerCase()
  // Supabase sabe quién es, pero no qué puede hacer: el rol vive en Equipo.
  // Sin traerlo aquí, el servidor veía a todo el mundo como el nivel más bajo
  // y cerraba la puerta hasta a dirección. Se recuerda junto con la sesión,
  // así que es una consulta por minuto, no una por petición.
  const fila = await perfilDe(email).catch(() => null)
  // Dado de baja en Equipo: fuera también a media sesión, no solo al entrar.
  // (Si NocoDB no respondió, fila es null y se deja pasar como antes.)
  if (fila && (fila.Activo === false || fila.Activo === 0)) { sesiones.delete(token); return null }
  const dato = {
    email, id: u.id,
    nombre: fila?.Nombre ?? "",
    rol: (fila?.Rol ?? "vendedor").toLowerCase(),
    sucursal: fila?.Sucursal ?? "",
    sucursalFija: fila?.SucursalFija === true || fila?.SucursalFija === 1,
    editaPrecios: fila?.EditaPrecios === true || fila?.EditaPrecios === 1,
    hasta: Date.now() + MS_RECORDAR,
  }
  if (sesiones.size > 500) sesiones.clear()
  sesiones.set(token, dato)
  return dato
}

// Renovar el token: el de acceso dura una hora y la jornada es más larga
app.post("/api/auth/refresh", async (req, res) => {
  if (!conSupabase()) return res.status(400).json({ error: "Sin Supabase configurado" })
  const { refresh_token } = req.body ?? {}
  if (!refresh_token) return res.status(400).json({ error: "Falta el refresh token" })
  const r = await supa("/auth/v1/token?grant_type=refresh_token", {
    method: "POST", body: JSON.stringify({ refresh_token }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) return res.status(401).json({ error: "La sesión expiró" })

  // Con "entrar con huella" esta es también la puerta de entrada: la sesión
  // guardada en el teléfono puede durar semanas. Igual que el login, quien
  // manda sobre el acceso es Equipo: dado de baja ahí, ya no renueva.
  // Si NocoDB no responde se deja pasar (es una renovación, no un login), para
  // no sacar a todos a media venta por un tropiezo de la base.
  const correo = String(d.user?.email ?? "").toLowerCase()
  let fila = null
  try { fila = correo ? await perfilDe(correo) : null } catch { fila = undefined }
  if (fila === null || fila?.Activo === false || fila?.Activo === 0) {
    return res.status(403).json({ error: "Tu cuenta no está activa. Habla con dirección." })
  }
  res.json({
    ok: true, token: d.access_token, refresh_token: d.refresh_token,
    ...(fila ? { user: usuarioPublico(fila, correo) } : {}),
  })
})

app.post("/api/login", async (req, res) => {
  const { email, password } = req.body ?? {}
  if (!email || !password) return res.status(400).json({ error: "Faltan credenciales" })

  if (conSupabase()) {
    const correo = email.trim().toLowerCase()
    try {
      const r = await supa("/auth/v1/token?grant_type=password", {
        method: "POST", body: JSON.stringify({ email: correo, password }),
      })
      if (!r.ok) return res.status(401).json({ error: "Credenciales incorrectas" })
      const d = await r.json()

      // La cuenta existe en Supabase pero quien manda sobre el acceso es Equipo:
      // dar de baja a alguien ahí lo deja fuera aunque su contraseña sirva
      const fila = await perfilDe(correo)
      if (!fila || fila.Activo === false || fila.Activo === 0) {
        return res.status(403).json({ error: "Tu cuenta no está activa. Habla con dirección." })
      }
      return res.json({
        ok: true,
        token: d.access_token,
        refresh_token: d.refresh_token,
        user: usuarioPublico(fila, correo),
      })
    } catch (err) {
      return res.status(500).json({ error: err.message })
    }
  }

  try {
    // Buscar en tabla Equipo de NocoDB
    const equipo = await nocoGet(
      process.env.NOCO_TABLE_EQUIPO,
      `&where=(Gmail,eq,${encodeURIComponent(email.trim().toLowerCase())})&limit=1`
    )
    const user = equipo.find(u =>
      u.Gmail?.toLowerCase() === email.trim().toLowerCase() &&
      u.Contrasena === password &&
      u.Activo !== false
    )
    if (user) {
      res.json({
        ok: true,
        token: SESSION_TOKEN,
        user: usuarioPublico(user, email.trim().toLowerCase())
      })
    } else {
      res.status(401).json({ error: "Credenciales incorrectas" })
    }
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── ESC/POS raw printing ──────────────────────────────
const PRINT_SCRIPT = join(__dirname, "print-raw.ps1")

function buildFolioEscPos(folio) {
  const ESC = 0x1B, GS = 0x1D
  const folioBytes    = Buffer.from(folio, "ascii")
  const barcodeData   = Buffer.concat([Buffer.from([0x7B, 0x42]), folioBytes]) // {B + data
  return Buffer.concat([
    Buffer.from([ESC, 0x40]),                           // init
    Buffer.from([ESC, 0x61, 0x01]),                     // center
    Buffer.from([ESC, 0x45, 0x01, ESC, 0x21, 0x10]),    // bold + 2x height
    Buffer.from('"EL TIANGUIS"\n', "ascii"),
    Buffer.from([ESC, 0x45, 0x00, ESC, 0x21, 0x00]),    // reset
    Buffer.from("--------------------\n", "ascii"),
    Buffer.from([ESC, 0x21, 0x30]),                     // 2x width + 2x height
    Buffer.from(folio + "\n", "ascii"),
    Buffer.from([ESC, 0x21, 0x00]),                     // reset
    Buffer.from("\n", "ascii"),
    Buffer.from([GS, 0x68, 0x50]),                      // barcode height 80px
    Buffer.from([GS, 0x77, 0x02]),                      // module width 2
    Buffer.from([GS, 0x48, 0x02]),                      // HRI below barcode
    Buffer.from([GS, 0x6B, 0x49, barcodeData.length]),  // GS k CODE128 + len
    barcodeData,
    Buffer.from("\n--------------------\n", "ascii"),
    Buffer.from("Recibido en caja\n", "ascii"),
    Buffer.from([ESC, 0x64, 0x06]),                     // feed 6 lines
    Buffer.from([GS, 0x56, 0x41, 0x00]),                // partial cut
  ])
}

function rawPrint(printerName, data) {
  return new Promise((resolve, reject) => {
    const tmp = join(tmpdir(), `escpos_${Date.now()}.bin`)
    writeFileSync(tmp, data)
    execFile("powershell", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", PRINT_SCRIPT,
      "-PrinterName", printerName,
      "-DataFile", tmp,
    ], (err, stdout, stderr) => {
      try { unlinkSync(tmp) } catch {}
      if (err) return reject(new Error(stderr || err.message))
      if (!stdout.trim().startsWith("OK")) return reject(new Error(stdout.trim() || "Sin respuesta"))
      resolve()
    })
  })
}

// Solo Windows sabe de impresoras, y nada mas de las suyas: si el panel corre
// en un contenedor Linux no hay nada que listar. Devolvemos el motivo, porque
// una lista vacia a secas se lee como "no tienes impresoras" y no es eso.
const SERVIDOR_IMPRIME = process.platform === "win32"

// Listar impresoras disponibles (sin auth, solo lectura)
app.get("/api/print/printers", (req, res) => {
  if (!SERVIDOR_IMPRIME) return res.json({ printers: [], motivo: "remoto" })
  execFile("powershell", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-Command", "Get-Printer | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress",
  ], (err, stdout) => {
    if (err) return res.json({ printers: [], motivo: "error", detalle: err.message })
    try {
      const raw = JSON.parse(stdout.trim())
      const lista = (Array.isArray(raw) ? raw : [raw]).filter(Boolean)
      res.json({ printers: lista, motivo: lista.length ? null : "ninguna" })
    } catch { res.json({ printers: [], motivo: "error", detalle: "Windows no devolvio la lista" }) }
  })
})

// ── Báscula (SSE, sin auth para evitar preflight issues) ──
app.get("/api/balanza/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.flushHeaders()

  const portPath = process.env.BALANZA_PORT ?? "COM3"
  const baudRate = Number(process.env.BALANZA_BAUD) || 9600

  let port
  try {
    port = new SerialPort({ path: portPath, baudRate, autoOpen: true })
  } catch (err) {
    res.write(`data: ${JSON.stringify({ gramos: 0, conectada: false, error: err.message })}\n\n`)
    res.end()
    return
  }

  const parser = port.pipe(new ReadlineParser({ delimiter: "\r\n" }))

  // Notificar conexión exitosa
  port.on("open", () => {
    res.write(`data: ${JSON.stringify({ gramos: 0, conectada: true })}\n\n`)
  })

  parser.on("data", (line) => {
    // La mayoría de básculas emiten: "  1.234 kg" o "   234 g" o "0.234KG"
    const match = line.trim().match(/([\d]+\.?[\d]*)\s*(kg|g)/i)
    if (!match) return
    const valor  = parseFloat(match[1])
    const unidad = match[2].toLowerCase()
    const gramos = unidad === "kg" ? Math.round(valor * 1000) : Math.round(valor)
    res.write(`data: ${JSON.stringify({ gramos, conectada: true })}\n\n`)
  })

  port.on("error", (err) => {
    res.write(`data: ${JSON.stringify({ gramos: 0, conectada: false, error: err.message })}\n\n`)
  })

  req.on("close", () => {
    try { port.close() } catch {}
  })
})

// ── Imagen de producto ─────────────────────────────────
// NocoDB guarda la foto como adjunto. Se sirve desde aquí y no con la URL de
// NocoDB para que el navegador nunca conozca ese host ni el token, igual que
// con todo lo demás. Va antes del candado porque un <img> no puede mandar el
// encabezado de autorización; solo entrega la foto, nada más del producto.
const adjuntoDe = (valor) => {
  let v = valor
  if (typeof v === "string") { try { v = JSON.parse(v) } catch { return null } }
  return Array.isArray(v) && v[0]?.path ? v[0] : null
}

app.get("/api/media/producto/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).end()
  try {
    const filas = await nocoGet(T.productos, `&where=(Id,eq,${id})`)
    const img = adjuntoDe(filas[0]?.Imagen)
    if (!img) return res.status(404).end()
    const r = await fetch(`${NOCO_URL}/${img.path}`, { headers: { "xc-token": NOCO_TOKEN } })
    if (!r.ok) return res.status(404).end()
    res.setHeader("Content-Type", img.mimetype || r.headers.get("content-type") || "image/jpeg")
    // La URL cambia con cada foto nueva (?v=), así que se puede guardar sin miedo
    res.setHeader("Cache-Control", "public, max-age=2592000, immutable")
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch {
    res.status(500).end()
  }
})

app.use("/api", async (req, res, next) => {
  const token = req.headers["authorization"]?.replace("Bearer ", "")
  if (!token) return res.status(401).json({ error: "No autorizado" })

  if (!conSupabase()) {
    if (token !== SESSION_TOKEN) return res.status(401).json({ error: "No autorizado" })
    return next()
  }
  try {
    const quien = await quienEs(token)
    if (!quien) return res.status(401).json({ error: "No autorizado" })
    req.usuario = quien        // a partir de aquí el servidor sabe de quién es la petición
    next()
  } catch (err) {
    res.status(503).json({ error: "No se pudo verificar la sesión" })
  }
})

// Esconder una pantalla en el menú no es impedir el acceso: sin esto,
// cualquiera con sesión podía pedirle los datos a la API directamente. Si el
// login todavía es el viejo (sin Supabase), el servidor no sabe de quién es la
// sesión y no puede decidir nada: en ese caso deja pasar, como hasta ahora.
const exigeNivel = (rolMin) => (req, res, next) => {
  if (!req.usuario) return next()
  if (nivelDe(req.usuario.rol) >= NIVEL_ROL[rolMin]) return next()
  res.status(403).json({ error: "Tu cuenta no tiene acceso a esta sección" })
}

// Mirar el inventario de otra sucursal está bien; escribir en ella no. Quien
// tiene sucursal asignada (o candado) solo puede vender, cobrar y mover
// inventario donde trabaja. Dirección y quien elige sucursal al entrar pasan
// sin más. Sin sesión identificada (login viejo) no se sabe, y se deja pasar.
const exigeSucursal = (campo = "sucursal") => (req, res, next) => {
  if (!req.usuario) return next()
  const pedida = req.body?.[campo]
  if (pedida === undefined || pedida === null || pedida === "") return next()
  // "todas" es la vista de dirección, no un lugar: nada se registra ahí. Si
  // llegara, sería una pantalla que olvidó elegir sucursal concreta.
  if (!normalizaSucursal(pedida)) {
    return res.status(400).json({ error: "Elige una sucursal concreta para registrar esto" })
  }
  if (puedeOperarEn(req.usuario, pedida)) return next()
  const suya = normalizaSucursal(req.usuario.sucursal)
  res.status(403).json({
    error: suya
      ? `Tu cuenta solo puede operar en ${suya}`
      : "Tu cuenta no tiene sucursal asignada",
  })
}

// ── Perfil de quien entró ──────────────────────────────
app.get("/api/perfil", async (req, res) => {
  if (!conSupabase()) return res.json({ gestionable: false })
  try {
    const fila = await perfilDe(req.usuario.email)
    res.json({ gestionable: true, ...usuarioPublico(fila, req.usuario.email) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Cambiar la propia contraseña. Se comprueba la actual iniciando sesión con
// ella: sin eso, quien tomara prestada una sesión abierta podría cambiarla.
app.post("/api/perfil/contrasena", async (req, res) => {
  if (!conSupabase()) return res.status(400).json({ error: "El cambio de contraseña requiere Supabase" })
  const { actual, nueva } = req.body ?? {}
  if (!actual || !nueva) return res.status(400).json({ error: "Faltan la contraseña actual y la nueva" })
  if (String(nueva).length < 8) return res.status(400).json({ error: "La nueva contraseña debe tener al menos 8 caracteres" })
  if (actual === nueva) return res.status(400).json({ error: "La nueva contraseña debe ser distinta de la actual" })
  try {
    const prueba = await supa("/auth/v1/token?grant_type=password", {
      method: "POST", body: JSON.stringify({ email: req.usuario.email, password: actual }),
    })
    if (!prueba.ok) return res.status(400).json({ error: "La contraseña actual no coincide" })

    const r = await supa(`/auth/v1/admin/users/${req.usuario.id}`, {
      method: "PUT", body: JSON.stringify({ password: nueva }),
    }, SUPA_SERVICE)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      return res.status(500).json({ error: d.msg || d.error_description || "No se pudo cambiar la contraseña" })
    }
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Stats y alertas ───────────────────────────────────
app.get("/api/stats", async (req, res) => {
  try {
    const [prods, stocks, pedCli, ventas] = await Promise.all([
      nocoGet(T.productos),
      nocoGet(T.stock),
      nocoGet(T.pedidosClientes),
      nocoGet(T.ventas, "&sort=-Fecha&limit=200"),
    ])
    const stockMap = Object.fromEntries(stocks.map((s) => [s.Producto_Codigo, s]))
    let alertasStock = 0
    prods.forEach((p) => {
      const s = stockMap[p.Codigo] ?? {}
      const min = p.Stock_Minimo || 5
      if ((s.Centro ?? 0) < min || (s.Repostero ?? 0) < min || (s.Bodega ?? 0) < min) alertasStock++
    })
    const pedidosPendientes = pedCli.filter((p) => p.Estado === "preparando" || p.Estado === "listo").length
    const now = new Date()
    const mesActual = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    const ventasMes = ventas.filter((v) => (v.Fecha ?? "").startsWith(mesActual))
    const totalMes = ventasMes.reduce((s, v) => s + (v.Total ?? 0), 0)
    res.json({ alertasStock, pedidosPendientes, totalVentasMes: totalMes, numProductos: prods.length })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.get("/api/alertas", async (req, res) => {
  try {
    const [prods, stocks, pedCli, pedMer] = await Promise.all([
      nocoGet(T.productos),
      nocoGet(T.stock),
      nocoGet(T.pedidosClientes, "&sort=-Fecha&limit=5"),
      nocoGet(T.pedidosMercancia, "&sort=-Fecha&limit=5"),
    ])
    const stockMap = Object.fromEntries(stocks.map((s) => [s.Producto_Codigo, s]))
    const alertas = []
    prods.forEach((p) => {
      const s      = stockMap[p.Codigo] ?? {}
      const min    = p.Stock_Minimo || 5
      const max    = p.InvMaximo || 0
      const nombre = p.Descripcion ?? "Producto"
      ;["Centro","Repostero","Bodega"].forEach((suc) => {
        const v = s[suc] ?? 0
        if (v <= 0)       alertas.push({ type: "err",  title: `Agotado: ${nombre} (${suc})`,              time: "Stock" })
        else if (v < min) alertas.push({ type: "warn", title: `Stock bajo: ${nombre} (${suc})`,            time: "Stock" })
        else if (max > 0 && v > max) alertas.push({ type: "info", title: `Exceso: ${nombre} (${suc}) — ${v} > máx ${max}`, time: "Stock" })
      })
    })
    // Vendidos sin código: van primero, cada uno lleva a darlo de alta.
    // Solo para quien puede registrarlos (gerencia para arriba).
    if (!req.usuario || nivelDe(req.usuario.rol) >= NIVEL_ROL.gerente) {
      try {
        const pend = await pendientesLibres()
        alertas.unshift(...pend.slice(0, 8).map(p => ({
          type: "warn", title: `Sin código: ${p.nombre} — vendido ${p.veces} ${p.veces === 1 ? "vez" : "veces"}, dale de alta`,
          time: "Productos › Pendientes", ir: { page: "productos", pendiente: p.clave },
        })))
      } catch {}
    }
    pedCli.forEach((p) => {
      if (p.Estado === "preparando") alertas.push({ type: "info", title: `Pedido ${p.Folio} — ${p.Cliente} en preparación`, time: p.Fecha ?? "" })
    })
    pedMer.forEach((p) => {
      if (p.Estado === "recibido") alertas.push({ type: "ok", title: `Orden ${p.Folio} recibida en ${p.Destino}`, time: p.Fecha ?? "" })
    })
    res.json(alertas.slice(0, 20))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Reglas de precio (combos y proporciones) ───────────
// La tabla es opcional: mientras no exista NOCO_TABLE_PROMOS el sistema
// funciona igual, solo que sin reglas. Así se puede desplegar antes de
// crearla en NocoDB.
const promosListas = () => Boolean(T.promos)

app.get("/api/promos", async (req, res) => {
  if (!promosListas()) return res.json([])
  try {
    const filas = await nocoGet(T.promos)
    res.json(filas.map(f => {
      let config = {}
      try { config = f.Config_JSON ? JSON.parse(f.Config_JSON) : {} } catch {}
      return {
        id: f.Id,
        nombre: f.Nombre ?? "",
        tipo: f.Tipo ?? "combo",
        activo: f.Activo !== false && f.Activo !== 0,
        // Las reglas de antes de este campo vienen sin él: se asumen visibles,
        // que es como se venían comportando.
        visible: f.Visible !== false && f.Visible !== 0,
        prioridad: f.Prioridad ?? 100,
        config,
      }
    }))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/promos", exigeNivel("gerente"), async (req, res) => {
  if (!promosListas()) return res.status(503).json({ error: "Falta configurar la tabla de reglas (NOCO_TABLE_PROMOS)" })
  const { nombre, tipo, activo, visible, prioridad, config } = req.body
  try {
    const fila = await nocoPost(T.promos, {
      Nombre: nombre ?? "Regla sin nombre",
      Tipo: tipo ?? "combo",
      Activo: activo !== false,
      Visible: visible !== false,
      Prioridad: Number(prioridad) || 100,
      Config_JSON: JSON.stringify(config ?? {}),
    })
    res.json({ ok: true, id: fila.Id ?? fila.id })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/promos/:id", exigeNivel("gerente"), async (req, res) => {
  if (!promosListas()) return res.status(503).json({ error: "Falta configurar la tabla de reglas (NOCO_TABLE_PROMOS)" })
  const { nombre, tipo, activo, visible, prioridad, config } = req.body
  try {
    const update = { Id: parseInt(req.params.id) }
    if (nombre    !== undefined) update.Nombre      = nombre
    if (tipo      !== undefined) update.Tipo        = tipo
    if (activo    !== undefined) update.Activo      = activo !== false
    if (visible   !== undefined) update.Visible     = visible !== false
    if (prioridad !== undefined) update.Prioridad   = Number(prioridad) || 100
    if (config    !== undefined) update.Config_JSON = JSON.stringify(config)
    await nocoPatch(T.promos, update)
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.delete("/api/promos/:id", exigeNivel("gerente"), async (req, res) => {
  if (!promosListas()) return res.status(503).json({ error: "Falta configurar la tabla de reglas (NOCO_TABLE_PROMOS)" })
  try {
    await fetch(`${NOCO_URL}/api/v2/tables/${T.promos}/records`, {
      method: "DELETE",
      headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ Id: parseInt(req.params.id) }),
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Catálogo ───────────────────────────────────────────
app.get("/api/catalogo/next-codigo", async (req, res) => {
  try {
    const prods = await nocoGet(T.productos)
    const max   = prods.reduce((m, p) => Math.max(m, parseInt(p.Codigo, 10) || 0), 0)
    res.json({ next: max + 1 })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// El nombre del archivo en NocoDB es único por subida: sirve de versión para
// que el navegador pida la foto nueva en cuanto se cambia
const urlImagen = (p) => {
  const img = adjuntoDe(p.Imagen)
  return img ? `/api/media/producto/${p.Id}?v=${encodeURIComponent(img.path.split("/").pop())}` : null
}

app.get("/api/catalogo", async (req, res) => {
  try {
    const [prods, stocks] = await Promise.all([
      nocoGet(T.productos).then(soloActivos),
      nocoGet(T.stock),
    ])
    const stockMap = Object.fromEntries(stocks.map((s) => [s.Producto_Codigo, s]))
    res.json(prods.map((p) => {
      const s = stockMap[p.Codigo] ?? {}
      let presentaciones = []
      let stockNiveles   = { centro: {}, repostero: {}, bodega: {} }
      try { presentaciones = p.Presentaciones ? JSON.parse(p.Presentaciones) : [] } catch {}
      try { if (s.StockNiveles) stockNiveles = JSON.parse(s.StockNiveles) } catch {}
      let preciosActualizados = {}
      try { if (p.PreciosActualizados) preciosActualizados = JSON.parse(p.PreciosActualizados) } catch {}
      return {
        _id: p.Id, _stockId: s.Id ?? null,
        sku: String(p.Codigo).padStart(4, "0"),
        name: p.Descripcion ?? "", tipo: p.Tipo ?? "", cat: p.Tipo ?? "otros",
        unidad: p.Unidad ?? "", color: p.Color ?? "", marca: p.Marca ?? "",
        min: p.Stock_Minimo || 5, costo: p.Costo ?? 0, precio: p.Precio ?? 0,
        facturable: p.Facturable !== false && p.Facturable !== 0,
        piezasPorUnidad: p.PiezasPorUnidad ?? 1,
        activo: p.Activo !== false,
        codigoBarras:   p.CodigoBarras ?? String(p.Codigo).padStart(4, "0"),
        precioMayoreo:  p.PrecioMayoreo ?? 0,
        proveedor:      p.Proveedor ?? "",
        invMaximo:      p.InvMaximo ?? 0,
        presentaciones,
        stock: { centro: s.Centro ?? 0, repostero: s.Repostero ?? 0, bodega: s.Bodega ?? 0 },
        stockNiveles,
        preciosActualizados,
        grupo: String(p.Grupo ?? "").trim(),
        unidadBase: unidadBaseValida(p[COL_UNIDAD_BASE]),
        bascula: basculaValida(p[COL_BASCULA]),
        imagen: urlImagen(p),
      }
    }))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Subir la foto de un producto. Llega ya reducida desde el navegador; aquí
// solo se valida que sea imagen y que no se haya colado un archivo enorme.
const TIPOS_IMAGEN = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }

app.post("/api/catalogo/:id/imagen", express.json({ limit: "6mb" }), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(req.body?.dataUrl ?? "")
  if (!id || !m || !TIPOS_IMAGEN[m[1]]) return res.status(400).json({ error: "El archivo no es una imagen válida" })
  const datos = Buffer.from(m[2], "base64")
  if (datos.length > 3 * 1024 * 1024) return res.status(413).json({ error: "La imagen pesa más de 3 MB" })
  try {
    const fd = new FormData()
    fd.append("files", new Blob([datos], { type: m[1] }), `producto-${id}.${TIPOS_IMAGEN[m[1]]}`)
    const r = await fetch(`${NOCO_URL}/api/v2/storage/upload?path=el-tianguis/productos`, {
      method: "POST", headers: { "xc-token": NOCO_TOKEN }, body: fd,
    })
    const subida = await r.json()
    if (!r.ok || !Array.isArray(subida) || !subida[0]?.path) {
      return res.status(502).json({ error: "No se pudo guardar la imagen" })
    }
    await nocoPatch(T.productos, { Id: id, Imagen: subida })
    res.json({ ok: true, imagen: urlImagen({ Id: id, Imagen: subida }) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.delete("/api/catalogo/:id/imagen", async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Producto no válido" })
  try {
    await nocoPatch(T.productos, { Id: id, Imagen: null })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/catalogo/:id", async (req, res) => {
  const { nombre, tipo, unidad, marca, min, costo, precio, facturable, piezasPorUnidad, presentaciones, codigoBarras, precioMayoreo, proveedor, invMaximo } = req.body
  try {
    const update = { Id: parseInt(req.params.id) }
    if (nombre          !== undefined) update.Descripcion     = nombre
    if (tipo            !== undefined) update.Tipo             = tipo
    if (unidad          !== undefined) update.Unidad           = unidad
    if (marca           !== undefined) update.Marca            = marca
    if (min             !== undefined) update.Stock_Minimo     = Number(min)
    if (costo           !== undefined) update.Costo            = Number(costo)
    if (precio          !== undefined) update.Precio           = Number(precio)
    if (facturable      !== undefined) update.Facturable       = facturable === true || facturable === 1 || facturable === "true"
    if (piezasPorUnidad !== undefined) update.PiezasPorUnidad  = Number(piezasPorUnidad) || 1
    if (presentaciones  !== undefined) update.Presentaciones   = JSON.stringify(presentaciones)
    if (codigoBarras    !== undefined) update.CodigoBarras     = codigoBarras
    if (precioMayoreo   !== undefined) update.PrecioMayoreo    = Number(precioMayoreo) || 0
    if (proveedor       !== undefined) update.Proveedor        = proveedor
    if (invMaximo       !== undefined) update.InvMaximo        = Number(invMaximo) || 0
    if (req.body.grupo !== undefined) {
      if (!(await asegurarColGrupo())) return res.status(500).json({ error: "No se pudo preparar la columna Grupo en NocoDB" })
      update[COL_GRUPO] = nombreGrupo(req.body.grupo)
    }
    await nocoPatch(T.productos, update)
    await guardarUnidadBase(update.Id, req.body.unidadBase)
    await guardarBascula(update.Id, req.body.bascula)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Precio actualizado desde Ventas ────────────────────
// Los precios del catálogo están viejos y se van corrigiendo conforme se
// vende: quien tiene permiso (gerencia, dirección o a quien dirección se lo
// dé desde Equipo) cambia el precio en la nota y queda como precio nuevo del
// catálogo. Cada cambio deja marca en PreciosActualizados (JSON por
// presentación: cuándo, quién y cuánto costaba antes), que es lo que pinta la
// nubecita de "actualizado" y deja ver quién movió qué.
const COL_PRECIOS_ACT = "PreciosActualizados"

// Columnas que esta versión necesita y que una base vieja puede no tener: se
// crean la primera vez que hacen falta. Se recuerda el resultado por columna
// (true = existe · false = no se pudo crear) para no preguntar cada vez.
const columnasListas = new Map()
async function asegurarColumna(tabla, titulo, uidt) {
  const llave = `${tabla}:${titulo}`
  if (columnasListas.has(llave)) return columnasListas.get(llave)
  let ok = false
  try {
    const meta = await (await fetch(`${NOCO_URL}/api/v2/meta/tables/${tabla}`, { headers: { "xc-token": NOCO_TOKEN } })).json()
    if ((meta.columns ?? []).some(c => c.title === titulo)) ok = true
    else {
      const r = await fetch(`${NOCO_URL}/api/v2/meta/tables/${tabla}/columns`, {
        method: "POST",
        headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ title: titulo, column_name: titulo, uidt }),
      })
      if (!r.ok) console.warn(`No se pudo crear la columna ${titulo}: ${r.status} ${await r.text()}`)
      ok = r.ok
    }
  } catch (err) { console.warn(`No se pudo revisar la columna ${titulo}: ${err.message}`) }
  columnasListas.set(llave, ok)
  return ok
}
const asegurarColPrecios = () => asegurarColumna(T.productos, COL_PRECIOS_ACT, "LongText")

// La llave de la marca: la presentación ("pza", "caja"…) o "base" si el
// producto no tiene presentaciones; con "_may" si fue el precio de mayoreo.
const llavePrecio = (presId, mayoreo) => `${presId || "base"}${mayoreo ? "_may" : ""}`

// Las presentaciones llegan como texto JSON; alguna fila vieja trae un objeto.
const presDe = (p) => {
  let v = p?.Presentaciones
  try { if (typeof v === "string") v = v ? JSON.parse(v) : [] } catch { v = [] }
  return Array.isArray(v) ? v : (v && typeof v === "object" ? Object.values(v) : [])
}

// Cambia un precio de un producto (presentación, mayoreo o precio base) y deja
// la marca de "actualizado". La usan el cambio de uno y el de todo un grupo.
// Busca la presentación por id y, si no, por nombre: en un grupo cada producto
// puede tener ids distintos para el mismo "1/4 kg".
async function aplicarPrecio(p, { presId, presLabel, mayoreo, precio, por }) {
  const update = { Id: p.Id }
  // "pieza" es lo que Ventas manda cuando la línea no tiene presentación; pero
  // si el producto tiene una presentación con ese id, el precio es de ella.
  presId = presIdReal(p, presId)
  let antes, llave
  if (presId || presLabel) {
    const pres = presDe(p)
    let i = presId ? pres.findIndex(x => String(x.id) === presId) : -1
    if (i < 0 && presLabel) i = pres.findIndex(x => String(x.label ?? "").trim().toLowerCase() === String(presLabel).trim().toLowerCase())
    if (i < 0) return null
    const campo = mayoreo ? "precioMayoreo" : "precio"
    antes = Number(pres[i][campo]) || 0
    pres[i] = { ...pres[i], [campo]: precio }
    // Poner precio de mayoreo es encenderlo: sin la casilla, Ventas no lo
    // usa (en una caja es «Precio real de la caja»). Con 0 se apaga.
    if (mayoreo) pres[i].mayoreo = Number(precio) > 0
    update.Presentaciones = JSON.stringify(pres)
    llave = llavePrecio(String(pres[i].id), mayoreo)
  } else if (mayoreo) {
    antes = Number(p.PrecioMayoreo) || 0
    update.PrecioMayoreo = precio
    llave = llavePrecio(null, true)
  } else {
    antes = Number(p.Precio) || 0
    update.Precio = precio
    llave = llavePrecio(null, false)
  }
  const marca = { fecha: fechaNegocio(), hora: horaNegocio(), por: por ?? "", antes, nuevo: precio }
  let marcas = {}
  try { if (p[COL_PRECIOS_ACT]) marcas = typeof p[COL_PRECIOS_ACT] === "string" ? JSON.parse(p[COL_PRECIOS_ACT]) : p[COL_PRECIOS_ACT] } catch {}
  marcas[llave] = marca

  // El precio es lo importante: si la marca no se puede guardar (columna
  // que no existe y no se pudo crear), el precio se guarda de todos modos.
  let conMarca = await asegurarColPrecios()
  if (conMarca) {
    try { await nocoPatch(T.productos, { ...update, [COL_PRECIOS_ACT]: JSON.stringify(marcas) }) }
    catch (err) {
      console.warn(`Precio sin marca (${err.message})`)
      columnasListas.delete(`${T.productos}:${COL_PRECIOS_ACT}`)
      conMarca = false
    }
  }
  if (!conMarca) await nocoPatch(T.productos, update)
  return { antes, marca: conMarca ? marca : null, marcas: conMarca ? marcas : null }
}

const quienCambia = (req) => req.usuario?.nombre || req.usuario?.email || String(req.body?.por ?? "")
const sinPermisoPrecios = (req, res) => {
  // Sin Supabase no hay usuario (login viejo, sin candados): se deja pasar
  // como en el resto del panel.
  if (req.usuario && !puedeEditarPrecios(req.usuario)) {
    res.status(403).json({ error: "Tu cuenta no tiene permiso para cambiar precios. Pídeselo a dirección." })
    return true
  }
  return false
}

function presIdReal(p, presId) {
  if (!presId) return null
  const id = String(presId).replace(/_may$/, "")
  if (presDe(p).some(x => String(x.id) === id)) return id
  return id === "pieza" ? null : id
}

app.patch("/api/catalogo/:id/precio", async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const precio = Math.round(Number(req.body?.precio) * 100) / 100
  const mayoreo = req.body?.mayoreo === true
  const presId = req.body?.presId ? String(req.body.presId) : null
  if (!id) return res.status(400).json({ error: "Producto no válido" })
  if (sinPermisoPrecios(req, res)) return
  if (!(precio > 0)) return res.status(400).json({ error: "El precio tiene que ser mayor a 0" })
  try {
    const [p] = await nocoGet(T.productos, `&where=(Id,eq,${id})`)
    if (!p) return res.status(404).json({ error: "Producto no encontrado" })
    const r = await aplicarPrecio(p, { presId, mayoreo, precio, por: quienCambia(req) })
    if (!r) return res.status(404).json({ error: "Esa presentación ya no existe en el producto" })
    res.json({ ok: true, precio, antes: r.antes, marca: r.marca, preciosActualizados: r.marcas })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Aplicar una propuesta de Tianguis IA ya revisada por el usuario.
app.post("/api/ia/aplicar", exigeNivel("directivo"), async (req, res) => {
  const id = String(req.body?.id ?? "")
  if (!id) return res.status(400).json({ error: "Falta la propuesta" })
  try {
    const r = await iaAplicarPropuesta(id, quienCambia(req))
    if (r.error) return res.status(404).json(r)
    res.json(r)
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Asignar un código de barras al vuelo: se escaneó algo que el sistema no
// conoce (en bodega, en caja) y quien lo tiene en la mano dice qué producto es.
// Va a la presentación (la caja, el paquete) o, sin presentación, al producto.
// No se deja repetir: un código en dos productos haría que el escáner elija
// al azar.
app.post("/api/catalogo/:id/codigo", exigeNivel("cajero"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const codigo = String(req.body?.codigo ?? "").trim()
  let presId = req.body?.presId ? String(req.body.presId) : null
  if (!id || !codigo) return res.status(400).json({ error: "Falta el producto o el código" })
  if (!/^[0-9A-Za-z-]{3,40}$/.test(codigo)) return res.status(400).json({ error: "Ese código no parece de un escáner" })
  try {
    const todos = await nocoGet(T.productos)
    const este = todos.find(x => x.Id === id)
    if (este) presId = presIdReal(este, presId)
    for (const p of todos) {
      if (p.Id === id && !presId) continue
      if (String(p.CodigoBarras ?? "").trim() === codigo && p.Id !== id) return res.status(409).json({ error: `Ese código ya es de «${p.Descripcion}»` })
      const otra = presDe(p).find(x => String(x.codigoBarras ?? "").trim() === codigo && !(p.Id === id && String(x.id) === presId))
      if (otra) return res.status(409).json({ error: `Ese código ya es de «${p.Descripcion}» (${otra.label})` })
    }
    const p = todos.find(x => x.Id === id)
    if (!p) return res.status(404).json({ error: "Producto no encontrado" })
    if (presId) {
      const pres = presDe(p)
      const i = pres.findIndex(x => String(x.id) === presId)
      if (i < 0) return res.status(404).json({ error: "Esa presentación ya no existe" })
      pres[i] = { ...pres[i], codigoBarras: codigo }
      await nocoPatch(T.productos, { Id: id, Presentaciones: JSON.stringify(pres) })
    } else {
      await nocoPatch(T.productos, { Id: id, CodigoBarras: codigo })
    }
    console.log(`Código ${codigo} → ${p.Descripcion}${presId ? ` (${presId})` : ""} · ${req.usuario?.nombre ?? "sin sesión"}`)
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Venta por pieza agregada desde Ventas, para el producto que no la tiene
// (p. ej. una bolsa que se vende por kilo y alguien pide 2 piezas). Solo se
// puede crear si no existe: ya creada, su precio se cambia en Productos.
// En lo que se vende por peso la pieza descuenta gramos: los que diga la
// tienda (piezas por kilo) o, si no se sabe, los que equivalen por precio.
app.post("/api/catalogo/:id/pieza", async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const precio = Math.round(Number(req.body?.precio) * 100) / 100
  const porKilo = Number(req.body?.piezasPorKilo) || 0
  if (!id) return res.status(400).json({ error: "Producto no válido" })
  if (sinPermisoPrecios(req, res)) return
  if (!(precio > 0)) return res.status(400).json({ error: "El precio de la pieza tiene que ser mayor a 0" })
  try {
    const [p] = await nocoGet(T.productos, `&where=(Id,eq,${id})`)
    if (!p) return res.status(404).json({ error: "Producto no encontrado" })
    const pres = presDe(p)
    if (pres.some(x => x.nivel === "pieza" && x.activo !== false)) {
      return res.status(409).json({ error: "Este producto ya se vende por pieza; su precio se cambia en Productos" })
    }
    const porPeso = pres.some(x => x.nivel === "gramo") || pres.some(x => x.id === "kilo" && Number(x.factor) === 1000)
    let factor = 1, estimado = false
    if (porPeso) {
      const kilo = pres.find(x => x.activo !== false && Number(x.factor) === 1000 && Number(x.precio) > 0)
      if (porKilo > 0) factor = Math.max(1, Math.round(1000 / porKilo))
      else if (kilo) { factor = Math.max(1, Math.round(precio / Number(kilo.precio) * 1000)); estimado = true }
      else return res.status(400).json({ error: "Di cuántas piezas trae un kilo: no hay precio de 1 kg para calcularlo" })
    }
    let pid = "pza", n = 2
    while (pres.some(x => x.id === pid)) pid = `pza_${n++}`
    const nueva = {
      id: pid, label: "Pieza", factor, nivel: "pieza", precio, activo: true,
      descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0,
      agregadaEn: "ventas", porQuien: quienCambia(req), fecha: fechaNegocio(), ...(estimado ? { factorEstimado: true } : {}),
    }
    const lista = [...pres, nueva]
    await nocoPatch(T.productos, { Id: id, Presentaciones: JSON.stringify(lista) })
    res.json({ ok: true, presentacion: nueva, presentaciones: lista, estimado })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Grupos de productos ────────────────────────────────
// Un grupo junta productos que sí existen (cada uno con su código y su propio
// inventario), p. ej. las bolsas Polpusa de 15x25 a 30x40, que valen lo mismo.
// Sirve para cambiarles el precio a todos de una vez y para dar de alta una
// medida nueva con los precios del grupo. Vive en la columna Grupo del
// producto: el grupo son los productos que tienen el mismo nombre ahí.
const COL_GRUPO = "Grupo"
const asegurarColGrupo = () => asegurarColumna(T.productos, COL_GRUPO, "SingleLineText")
// En qué se cuenta el stock de un producto cuando no es lo de su tipo: "pieza"
// o "gramo". Vacío = lo del tipo (el catálogo de tipos vive en el cliente).
const COL_UNIDAD_BASE = "UnidadBase"
const unidadBaseValida = (v) => (v === "pieza" || v === "gramo" ? v : "")
async function guardarUnidadBase(id, v) {
  if (v === undefined) return
  if (!(await asegurarColumna(T.productos, COL_UNIDAD_BASE, "SingleLineText"))) {
    throw new Error("No se pudo preparar la columna UnidadBase en NocoDB")
  }
  await nocoPatch(T.productos, { Id: id, [COL_UNIDAD_BASE]: unidadBaseValida(v) })
}
// ¿Se pesa en la báscula al venderlo? "si", "no" o "" (lo normal: se pesa
// todo lo que se cuenta en gramos y tiene precio por kilo).
const COL_BASCULA = "Bascula"
const basculaValida = (v) => (v === "si" || v === "no" ? v : "")
async function guardarBascula(id, v) {
  if (v === undefined) return
  if (!(await asegurarColumna(T.productos, COL_BASCULA, "SingleLineText"))) {
    throw new Error("No se pudo preparar la columna Bascula en NocoDB")
  }
  await nocoPatch(T.productos, { Id: id, [COL_BASCULA]: basculaValida(v) })
}
const nombreGrupo = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
const mismoGrupo = (a, b) => nombreGrupo(a).toLowerCase() === nombreGrupo(b).toLowerCase() && nombreGrupo(a) !== ""
const miembrosDe = async (grupo) => soloActivos(await nocoGet(T.productos)).filter(p => mismoGrupo(p[COL_GRUPO], grupo))

// Meter o sacar productos de un grupo (grupo "" = sacar)
app.post("/api/grupos/asignar", exigeNivel("gerente"), async (req, res) => {
  const grupo = nombreGrupo(req.body?.grupo)
  const ids = (req.body?.ids ?? []).map(n => parseInt(n, 10)).filter(Boolean)
  if (!ids.length) return res.status(400).json({ error: "No se eligió ningún producto" })
  try {
    if (!(await asegurarColGrupo())) return res.status(500).json({ error: "No se pudo preparar la columna Grupo en NocoDB" })
    for (const id of ids) await nocoPatch(T.productos, { Id: id, [COL_GRUPO]: grupo })
    res.json({ ok: true, grupo, productos: ids.length })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Precio para todo el grupo: se aplica a la presentación con ese nombre (o id)
// en cada producto. Los que no la tienen se avisan y no se tocan.
app.post("/api/grupos/precio", async (req, res) => {
  const grupo = nombreGrupo(req.body?.grupo)
  const precio = Math.round(Number(req.body?.precio) * 100) / 100
  const mayoreo = req.body?.mayoreo === true
  const presId = req.body?.presId ? String(req.body.presId) : null
  const presLabel = req.body?.presLabel ? String(req.body.presLabel) : null
  if (!grupo) return res.status(400).json({ error: "Falta el grupo" })
  if (sinPermisoPrecios(req, res)) return
  if (!(precio > 0)) return res.status(400).json({ error: "El precio tiene que ser mayor a 0" })
  try {
    const miembros = await miembrosDe(grupo)
    if (!miembros.length) return res.status(404).json({ error: "Ese grupo no tiene productos" })
    const hechos = [], sinPresentacion = []
    for (const p of miembros) {
      const r = await aplicarPrecio(p, { presId, presLabel, mayoreo, precio, por: quienCambia(req) })
      if (r) hechos.push({ sku: String(p.Codigo).padStart(4, "0"), antes: r.antes, preciosActualizados: r.marcas })
      else sinPresentacion.push(p.Descripcion)
    }
    res.json({ ok: true, precio, actualizados: hechos, sinPresentacion })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Medida nueva dentro de un grupo (las que no tenían código): se copia un
// producto del grupo —tipo, presentaciones y precios— con su propio código e
// inventario, que arranca en 100 por sucursal como lo registrado desde Ventas.
app.post("/api/grupos/medida", exigeNivel("gerente"), async (req, res) => {
  const grupo = nombreGrupo(req.body?.grupo)
  const nombre = String(req.body?.nombre ?? "").replace(/\s+/g, " ").trim()
  if (!grupo || nombre.length < 2) return res.status(400).json({ error: "Falta el grupo o el nombre" })
  try {
    const miembros = await miembrosDe(grupo)
    const base = miembros.find(p => String(p.Codigo) === String(parseInt(req.body?.basadoEn, 10))) ?? miembros[0]
    if (!base) return res.status(404).json({ error: "Ese grupo no tiene productos para copiar" })
    if (miembros.some(p => String(p.Descripcion).trim().toLowerCase() === nombre.toLowerCase())) {
      return res.status(409).json({ error: "Ya hay un producto con ese nombre en el grupo" })
    }
    const todos = await nocoGet(T.productos)
    const codigo = todos.reduce((m, p) => Math.max(m, parseInt(p.Codigo, 10) || 0), 0) + 1
    const prod = await nocoPost(T.productos, {
      Descripcion: nombre, Tipo: base.Tipo ?? "", Unidad: base.Unidad ?? "", Marca: base.Marca ?? "",
      Stock_Minimo: base.Stock_Minimo || 5, Costo: base.Costo || 0, Precio: base.Precio || 0,
      Facturable: base.Facturable !== false, PiezasPorUnidad: base.PiezasPorUnidad || 1,
      Presentaciones: JSON.stringify(presDe(base).map(x => ({ ...x, codigoBarras: "" }))),
    })
    await nocoPatch(T.productos, {
      Id: prod.Id, Codigo: codigo, CodigoBarras: String(codigo).padStart(4, "0"),
      Proveedor: base.Proveedor || "", PrecioMayoreo: base.PrecioMayoreo || 0,
    })
    if (await asegurarColGrupo()) await nocoPatch(T.productos, { Id: prod.Id, [COL_GRUPO]: nombreGrupo(base[COL_GRUPO]) })
    // El inventario va en la unidad base: piezas, o gramos en lo que se vende por
    // peso (bolsas), donde "100" son 100 kg para que no salga sin existencia
    const porPeso = presDe(base).some(x => x.nivel === "gramo" || x.nivel === "kilo")
    const ini = porPeso ? 100000 : 100
    const stockRow = await nocoPost(T.stock, { Descripcion: nombre, Centro: ini, Repostero: ini, Bodega: ini, Total: ini * 3 })
    await nocoPatch(T.stock, { Id: stockRow.Id, Producto_Codigo: codigo })
    res.json({ ok: true, id: prod.Id, sku: String(codigo).padStart(4, "0"), stockInicial: ini, porPeso })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Vendidos sin registrar ─────────────────────────────
// En la nota se puede agregar un producto que no está en el catálogo (nombre,
// precio y cantidad) para no detener la venta. Esas líneas quedan como
// pendientes hasta que alguien las da de alta o las descarta; la marca se
// guarda en la misma línea de la nota (registrado: código | "descartado").
const claveLibre = (nombre) => String(nombre ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim()
const itemsDe = (n) => { try { return JSON.parse(n.Items_JSON || "[]") } catch { return [] } }

// Línea de producto sin código. Las notas viejas llegaron sin "tipo" (Ventas
// no lo mandaba), pero sí con presId "libre": se reconocen por las dos.
const esLibre = (it) => it?.tipo === "libre" || it?.presId === "libre"

async function notasConLibres() {
  const notas = await nocoGet(T.ventas, "&fields=Id,Folio,Fecha,EstadoNota,Sucursal,Vendedor,Items_JSON")
  return notas.filter(n => ["en_caja", "pagada"].includes(n.EstadoNota) && itemsDe(n).some(esLibre))
}

async function pendientesLibres() {
    const grupos = new Map()
    for (const n of await notasConLibres()) {
      for (const it of itemsDe(n)) {
        if (!esLibre(it) || it.registrado) continue
        const clave = claveLibre(it.name)
        if (!clave) continue
        const g = grupos.get(clave) ?? { clave, nombre: String(it.name).trim(), veces: 0, cantidad: 0, ultimoPrecio: 0, ultimaFecha: "", folios: [], sucursales: [] }
        g.veces++
        g.cantidad += Number(it.qty) || 0
        if (String(n.Fecha) >= g.ultimaFecha) { g.ultimaFecha = String(n.Fecha ?? ""); g.ultimoPrecio = Number(it.precio) || 0; g.nombre = String(it.name).trim() }
        if (!g.folios.includes(n.Folio)) g.folios.push(n.Folio)
        if (n.Sucursal && !g.sucursales.includes(n.Sucursal)) g.sucursales.push(n.Sucursal)
        grupos.set(clave, g)
      }
    }
    return [...grupos.values()].sort((a, b) => b.veces - a.veces || a.nombre.localeCompare(b.nombre))
}

app.get("/api/productos-pendientes", exigeNivel("gerente"), async (req, res) => {
  try { res.json(await pendientesLibres()) }
  catch (err) { res.status(500).json({ error: err.message }) }
})

// Cerrar un pendiente: ya se registró (sku) o no vale la pena (descartar).
// Al registrar, el inventario arranca en 100 por sucursal para que no salga
// "sin stock" mientras se hace el conteo real; solo si todavía está en 0.
app.post("/api/productos-pendientes/resolver", exigeNivel("gerente"), async (req, res) => {
  const clave = claveLibre(req.body?.clave)
  const sku = parseInt(req.body?.sku, 10)
  const descartar = req.body?.descartar === true
  if (!clave) return res.status(400).json({ error: "Falta cuál pendiente" })
  if (!descartar && !sku) return res.status(400).json({ error: "Falta el código del producto" })
  try {
    let notas = 0
    for (const n of await notasConLibres()) {
      let cambio = false
      const items = itemsDe(n).map(it => {
        if (!esLibre(it) || it.registrado || claveLibre(it.name) !== clave) return it
        cambio = true
        return { ...it, registrado: descartar ? "descartado" : String(sku).padStart(4, "0") }
      })
      if (cambio) { await nocoPatch(T.ventas, { Id: n.Id, Items_JSON: JSON.stringify(items) }); notas++ }
    }
    let stockInicial = false
    if (!descartar && req.body?.stockInicial !== false) {
      const [row] = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${sku})`)
      if (row && !(row.Centro || row.Repostero || row.Bodega)) {
        await nocoPatch(T.stock, { Id: row.Id, Centro: 100, Repostero: 100, Bodega: 100, Total: 300 })
        stockInicial = true
      }
    }
    res.json({ ok: true, notas, stockInicial })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/catalogo", async (req, res) => {
  const { sku, nombre, tipo, unidad, marca, min, costo, precio, facturable, piezasPorUnidad, presentaciones, codigoBarras, proveedor, invMaximo } = req.body
  try {
    const codigo = parseInt(sku, 10)

    // NocoDB ignora algunos campos en POST — creamos primero, luego fijamos con PATCH
    const prod = await nocoPost(T.productos, {
      Descripcion: nombre,
      Tipo: tipo ?? "", Unidad: unidad ?? "", Marca: marca ?? "",
      Stock_Minimo: Number(min) || 5, Costo: Number(costo) || 0, Precio: Number(precio) || 0,
      Facturable: facturable !== false,
      PiezasPorUnidad: Number(piezasPorUnidad) || 1,
      Presentaciones: presentaciones ? JSON.stringify(presentaciones) : null,
    })
    // PATCH para campos que NocoDB ignora en POST
    await nocoPatch(T.productos, {
      Id: prod.Id,
      Codigo: codigo,
      CodigoBarras: codigoBarras?.trim() || "",
      Proveedor: proveedor || "",
      InvMaximo: Number(invMaximo) || 0,
    })
    if (nombreGrupo(req.body.grupo) && await asegurarColGrupo()) {
      await nocoPatch(T.productos, { Id: prod.Id, [COL_GRUPO]: nombreGrupo(req.body.grupo) })
    }
    await guardarUnidadBase(prod.Id, req.body.unidadBase)
    await guardarBascula(prod.Id, req.body.bascula)

    const stockRow = await nocoPost(T.stock, {
      Descripcion: nombre,
      Centro: 0, Repostero: 0, Bodega: 0, Total: 0,
    })
    await nocoPatch(T.stock, { Id: stockRow.Id, Producto_Codigo: codigo })

    res.json({ ok: true, id: prod.Id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete("/api/catalogo/:id", async (req, res) => {
  try {
    const res2 = await fetch(`${NOCO_URL}/api/v2/tables/${T.productos}/records`, {
      method: "DELETE",
      headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ Id: parseInt(req.params.id) }),
    })
    if (!res2.ok) throw new Error(`NocoDB error ${res2.status}`)
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Ventas ─────────────────────────────────────────────
app.get("/api/ventas", exigeNivel("directivo"), async (req, res) => {
  try {
    res.json(await nocoGet(T.ventas, "&sort=-Fecha"))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post("/api/ventas", exigeSucursal(), async (req, res) => {
  const { folio, fecha, cliente, metodoPago, sucursal, items, subtotal, iva, total } = req.body
  try {
    await nocoPost(T.ventas, {
      Folio: folio, Fecha: fecha, Cliente: cliente,
      MetodoPago: metodoPago, Sucursal: sucursal,
      Subtotal: subtotal, IVA: iva, Total: total,
      Items_JSON: JSON.stringify(items), Estado: "pagada",
    })
    const campo = sucursal === "centro" ? "Centro" : sucursal === "repostero" ? "Repostero" : "Bodega"
    for (const item of items) {
      if (esLibre(item) || item?.tipo === "descuento") continue
      await descontarNiveles({ ...item, sku: item.sku }, campo)
    }
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.patch("/api/ventas/:id", async (req, res) => {
  try {
    await nocoPatch(T.ventas, { Id: parseInt(req.params.id), ...req.body })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Movimientos ────────────────────────────────────────
app.get("/api/movimientos", async (req, res) => {
  try {
    res.json(await nocoGet(T.movimientos, "&sort=-Fecha"))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Traspaso entre sucursales. Antes era un tipo de movimiento más: restaba de
// la sucursal elegida y no sumaba en ninguna otra, o sea que la mercancía
// desaparecía. Ahora pide las dos puntas y mueve de verdad.
app.post("/api/traspasos", async (req, res) => {
  const { producto_codigo, origen, destino, cantidad, nivel, factor, observaciones } = req.body ?? {}
  const org = columnaSucursal(origen)
  const dst = columnaSucursal(destino)
  if (!normalizaSucursal(origen) || !normalizaSucursal(destino)) {
    return res.status(400).json({ error: "Falta decir de dónde sale y a dónde va" })
  }
  if (org === dst) return res.status(400).json({ error: "El origen y el destino son la misma sucursal" })

  const qty = Number(cantidad) || 0
  if (qty <= 0) return res.status(400).json({ error: "La cantidad debe ser mayor a cero" })

  // Un traspaso toca las dos sucursales, así que hay que poder operar en las
  // dos: quien tiene su sucursal fija no mueve mercancía ajena.
  if (req.usuario && !(puedeOperarEn(req.usuario, origen) && puedeOperarEn(req.usuario, destino))) {
    return res.status(403).json({ error: "Tu cuenta no puede mover mercancía entre esas sucursales" })
  }

  try {
    const codigo = parseInt(producto_codigo, 10)
    const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${codigo})`)
    if (!rows.length) return res.status(404).json({ error: "Producto no encontrado en stock" })
    const row = rows[0]
    const f = Number(factor) || 1
    const base = qty * f
    const hay = row[org] ?? 0
    if (base > hay) {
      return res.status(409).json({
        error: `${org} solo tiene ${Math.floor(hay / f)} de esa presentación`,
        hay: Math.floor(hay / f), pide: qty,
      })
    }
    const prod = await nocoGet(T.productos, `&where=(Codigo,eq,${codigo})&limit=1`)
    await traspasarStock({
      row, origen: org, destino: dst, qty, factor: f,
      nivel: nivel || (f > 1 ? "paq" : "pieza"),
      nombre: prod[0]?.Descripcion ?? String(codigo), codigo,
      detalle: `Traspaso · ${qty}${observaciones ? ` · ${observaciones}` : ""}`,
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/movimientos", exigeSucursal(), async (req, res) => {
  const { tipo, producto_codigo, sucursal, cantidad, descripcion, observaciones, nivel, factor } = req.body
  // Un traspaso tiene dos puntas y aquí solo llega una: iba a restar de esta
  // sucursal sin sumar en ninguna otra.
  if (tipo === "Traspaso") {
    return res.status(400).json({ error: "Un traspaso se registra en /api/traspasos, con origen y destino" })
  }
  try {
    await nocoPost(T.movimientos, {
      Fecha: fechaNegocio(),
      Tipo: tipo, Producto_Codigo: producto_codigo,
      Descripcion: descripcion ?? "", Sucursal: sucursal,
      Cantidad: Math.abs(cantidad), Observaciones: observaciones ?? "",
    })
    const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${producto_codigo})`)
    if (!rows.length) return res.status(404).json({ error: "Producto no encontrado en stock" })
    const row        = rows[0]
    const campo      = sucursal.toLowerCase() === "centro" ? "Centro" : sucursal.toLowerCase() === "repostero" ? "Repostero" : "Bodega"
    const factorN    = parseFloat(factor) || 1
    const nivelDelta = tipo === "Entrada" ? Math.abs(cantidad) : -Math.abs(cantidad)
    const baseDelta  = nivelDelta * factorN   // stock base siempre en piezas

    // Actualizar StockNiveles si se especifica nivel
    const update = {
      Id: row.Id,
      [campo]: (row[campo] ?? 0) + baseDelta,
      Total:   (row.Total ?? 0) + baseDelta,
    }
    if (nivel) {
      const suc = campo.toLowerCase()
      let niveles = { centro: {}, repostero: {}, bodega: {} }
      try { if (row.StockNiveles) niveles = JSON.parse(row.StockNiveles) } catch {}
      const nivelSuc = niveles[suc] ?? {}
      nivelSuc[nivel] = Math.max(0, (nivelSuc[nivel] ?? 0) + nivelDelta)  // en unidades del nivel
      niveles[suc] = nivelSuc
      update.StockNiveles = JSON.stringify(niveles)
    }
    await nocoPatch(T.stock, update)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Abrir caja: -1 caja + N paquetes en StockNiveles
app.post("/api/abrir-caja", exigeSucursal(), async (req, res) => {
  const { producto_codigo, sucursal, cajaFactor, paqFactor } = req.body
  try {
    const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${producto_codigo})`)
    if (!rows.length) return res.status(404).json({ error: "Producto no encontrado" })
    const row   = rows[0]
    const campo = sucursal.toLowerCase() === "centro" ? "Centro" : sucursal.toLowerCase() === "repostero" ? "Repostero" : "Bodega"
    const suc   = campo.toLowerCase()

    let niveles = { centro: {}, repostero: {}, bodega: {} }
    try { if (row.StockNiveles) niveles = JSON.parse(row.StockNiveles) } catch {}
    const n = niveles[suc] ?? {}

    const cajasActuales = n.caja ?? 0
    if (cajasActuales <= 0) return res.status(400).json({ error: "Sin cajas disponibles" })

    const paqsNuevos = paqFactor ? Math.floor(cajaFactor / paqFactor) : 0

    n.caja = cajasActuales - 1
    n.paq  = (n.paq ?? 0) + paqsNuevos
    niveles[suc] = n

    await nocoPatch(T.stock, {
      Id: row.Id,
      StockNiveles: JSON.stringify(niveles),
    })

    await nocoPost(T.movimientos, {
      Fecha: fechaNegocio(),
      Tipo: "Apertura de caja",
      Producto_Codigo: producto_codigo,
      Descripcion: `Apertura de caja → ${paqsNuevos} paquetes`,
      Sucursal: campo,
      Cantidad: cajaFactor,
      Observaciones: `${cajasActuales - 1} cajas restantes`,
    })

    res.json({ ok: true, cajasRestantes: cajasActuales - 1, paqsNuevos })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Pedidos de clientes ────────────────────────────────
app.get("/api/pedidos-clientes", async (req, res) => {
  try {
    res.json(await nocoGet(T.pedidosClientes, "&sort=-Fecha"))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post("/api/pedidos-clientes", exigeSucursal(), async (req, res) => {
  const { folio, fecha, cliente, sucursal, estado, fechaEntrega, horaEntrega, total, items, observaciones } = req.body
  try {
    await nocoPost(T.pedidosClientes, {
      Folio: folio, Fecha: fecha, Cliente: cliente, Sucursal: sucursal,
      Estado: estado ?? "preparando", FechaEntrega: fechaEntrega ?? null,
      Total: total, Items_JSON: JSON.stringify(items ?? []),
      Observaciones: observaciones ?? "",
      Meta_JSON: JSON.stringify({ ts_creado: Date.now(), ...(horaEntrega ? { hora_entrega: String(horaEntrega).slice(0, 5) } : {}) }),
    })
    const campo = sucursal === "Repostero" ? "Repostero" : sucursal === "Bodega" ? "Bodega" : "Centro"
    for (const item of (items ?? [])) {
      if (!parseInt(item?.sku, 10)) continue   // sin código: no hay inventario
      const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${parseInt(item.sku, 10)})`)
      if (!rows.length) continue
      const row   = rows[0]
      const delta = item.qty * (item.factor ?? item.piezasPorUnidad ?? 1)
      await nocoPatch(T.stock, { Id: row.Id, [campo]: (row[campo] ?? 0) - delta, Total: (row.Total ?? 0) - delta })
    }
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.patch("/api/pedidos-clientes/:id", async (req, res) => {
  try {
    await nocoPatch(T.pedidosClientes, { Id: parseInt(req.params.id), ...req.body })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── Pedidos de mercancía ───────────────────────────────
app.get("/api/pedidos-mercancia", async (req, res) => {
  try {
    res.json(await nocoGet(T.pedidosMercancia, "&sort=-Id"))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Siguiente folio para pedido de mercancía (PM-XXXX)
app.get("/api/pedidos-mercancia/next-folio", async (req, res) => {
  try {
    const rows = await nocoGet(T.pedidosMercancia, "&fields=Folio")
    const nums = rows
      .map(r => r.Folio?.match(/PM-(\d+)/i)?.[1])
      .filter(Boolean)
      .map(Number)
    const next = nums.length ? Math.max(...nums) + 1 : 1
    res.json({ folio: `PM-${String(next).padStart(4, "0")}` })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post("/api/pedidos-mercancia", exigeSucursal("destino"), async (req, res) => {
  const { folio, fecha, proveedor, destino, estado, fechaEntrega, total, items, observaciones } = req.body
  try {
    await nocoPost(T.pedidosMercancia, {
      Folio: folio, Fecha: fecha, Proveedor: proveedor, Destino: destino,
      Estado: estado ?? "en tránsito", FechaEntrega: fechaEntrega ?? null,
      Total: total, Items_JSON: JSON.stringify(items ?? []),
      Observaciones: observaciones ?? "",
      Meta_JSON: JSON.stringify({ ts_creado: Date.now() }),
    })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Envío que arma bodega por su cuenta (sin que la sucursal lo pida): lo que
// se escaneó al subirlo al camión, quién lo manda y quién lo lleva. Nace en
// "preparando" con la lista ya palomeada (lo escaneado es lo que va arriba),
// listo para "Iniciar envío". De ahí sigue el mismo camino que un pedido.
// Uno o varios repartidores: llega una lista (o el nombre suelto de antes) y
// se guarda la lista más un texto "Ana y Luis" para lo que ya leía "chofer".
const listaChoferes = (choferes, chofer) => {
  const l = (Array.isArray(choferes) ? choferes : [chofer])
    .map(x => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean)
  return [...new Set(l)].slice(0, 8)
}
const textoChoferes = (l) => l.length <= 1 ? (l[0] ?? "") : `${l.slice(0, -1).join(", ")} y ${l[l.length - 1]}`

app.post("/api/pedidos-mercancia/envio", async (req, res) => {
  const { destino, items, envia, chofer, choferes, vehiculo, observaciones } = req.body ?? {}
  const reparten = listaChoferes(choferes, chofer)
  const dest = normalizaSucursal(destino)
  if (!dest || dest === "bodega") return res.status(400).json({ error: "Elige a qué sucursal va" })
  const lineas = (Array.isArray(items) ? items : [])
    .map(it => ({
      sku: String(it.sku ?? ""), name: String(it.name ?? it.nombre ?? ""),
      presId: it.presId ?? "pieza", presLabel: it.presLabel ?? "Pieza",
      factor: Number(it.factor) || 1, nivel: it.nivel ?? "pieza", qty: Math.max(0, parseInt(it.qty, 10) || 0),
    }))
    .filter(it => it.sku && it.qty > 0)
  if (!lineas.length) return res.status(400).json({ error: "Escanea al menos un producto" })
  if (!reparten.length) return res.status(400).json({ error: "Falta quién lo lleva" })
  try {
    const rows = await nocoGet(T.pedidosMercancia, "&fields=Folio")
    const nums = rows.map(r => Number(r.Folio?.match(/PM-(\d+)/i)?.[1])).filter(Boolean)
    const folio = `PM-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(4, "0")}`
    const nombreDest = SUCURSALES_NOMBRE[dest] ?? dest
    const quien = String(envia || req.usuario?.nombre || "").trim()
    await nocoPost(T.pedidosMercancia, {
      Folio: folio, Fecha: fechaNegocio(), Proveedor: "Bodega", Destino: nombreDest,
      Estado: "preparando", FechaEntrega: null, Total: 0,
      Items_JSON: JSON.stringify(lineas),
      Observaciones: String(observaciones ?? ""),
      Meta_JSON: JSON.stringify({
        ts_creado: Date.now(), origen: "bodega", envio: true,
        envia: quien, chofer: textoChoferes(reparten), choferes: reparten, vehiculo: String(vehiculo ?? "").trim(),
        cargado: { hora: horaNegocio(), fecha: fechaNegocio(), por: quien },
        checklist: lineas.map((it, i) => ({
          id: `${it.sku}__${i}`, sku: it.sku, nombre: it.name, qty: it.qty, unidad: it.presLabel,
          preparado: true, pendiente: false, nota: "escaneado al cargar",
        })),
      }),
    })
    res.json({ ok: true, folio })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Ruta con paradas: un viaje del camión que deja unas cosas en una sucursal y
// otras en la siguiente (p. ej. primero Repostero, luego Centro). Se guarda
// como un envío por parada, ligados por meta.ruta; cada sucursal recibe y
// cuenta lo suyo como siempre, y al «Iniciar envío» salen todas juntas.
const limpiaLineasEnvio = (items) => (Array.isArray(items) ? items : [])
  .map(it => ({
    sku: String(it.sku ?? ""), name: String(it.name ?? it.nombre ?? ""),
    presId: it.presId ?? "pieza", presLabel: it.presLabel ?? "Pieza",
    factor: Number(it.factor) || 1, nivel: it.nivel ?? "pieza", qty: Math.max(0, parseInt(it.qty, 10) || 0),
  }))
  .filter(it => it.sku && it.qty > 0)

app.post("/api/pedidos-mercancia/ruta", async (req, res) => {
  const { paradas, envia, chofer, choferes, vehiculo, observaciones } = req.body ?? {}
  const reparten = listaChoferes(choferes, chofer)
  const lista = (Array.isArray(paradas) ? paradas : []).map(p => ({ dest: normalizaSucursal(p?.destino), lineas: limpiaLineasEnvio(p?.items) }))
  if (lista.length < 2) return res.status(400).json({ error: "Una ruta lleva al menos dos paradas" })
  if (lista.some(p => !p.dest || p.dest === "bodega")) return res.status(400).json({ error: "Cada parada tiene que ser una sucursal" })
  if (new Set(lista.map(p => p.dest)).size !== lista.length) return res.status(400).json({ error: "Una sucursal aparece dos veces en la ruta" })
  const vacia = lista.find(p => !p.lineas.length)
  if (vacia) return res.status(400).json({ error: `La parada ${SUCURSALES_NOMBRE[vacia.dest] ?? vacia.dest} no lleva nada` })
  if (!reparten.length) return res.status(400).json({ error: "Falta quién lo lleva" })
  try {
    const rows = await nocoGet(T.pedidosMercancia, "&fields=Folio")
    const nums = rows.map(r => Number(r.Folio?.match(/PM-(\d+)/i)?.[1])).filter(Boolean)
    const base = (nums.length ? Math.max(...nums) : 0) + 1
    const folios = lista.map((_, i) => `PM-${String(base + i).padStart(4, "0")}`)
    const quien = String(envia || req.usuario?.nombre || "").trim()
    const rutaId = `R-${folios[0]}`
    const resumen = lista.map((p, i) => ({ destino: SUCURSALES_NOMBRE[p.dest] ?? p.dest, folio: folios[i] }))
    const filas = lista.map((p, i) => ({
      Folio: folios[i], Fecha: fechaNegocio(), Proveedor: "Bodega", Destino: SUCURSALES_NOMBRE[p.dest] ?? p.dest,
      Estado: "preparando", FechaEntrega: null, Total: 0,
      Items_JSON: JSON.stringify(p.lineas),
      Observaciones: String(observaciones ?? ""),
      Meta_JSON: JSON.stringify({
        ts_creado: Date.now(), origen: "bodega", envio: true,
        envia: quien, chofer: textoChoferes(reparten), choferes: reparten, vehiculo: String(vehiculo ?? "").trim(),
        cargado: { hora: horaNegocio(), fecha: fechaNegocio(), por: quien },
        ruta: { id: rutaId, parada: i + 1, total: lista.length, paradas: resumen },
        checklist: p.lineas.map((it, j) => ({
          id: `${it.sku}__${j}`, sku: it.sku, nombre: it.name, qty: it.qty, unidad: it.presLabel,
          preparado: true, pendiente: false, nota: "escaneado al cargar",
        })),
      }),
    }))
    await nocoPost(T.pedidosMercancia, filas)
    res.json({ ok: true, ruta: rutaId, folios })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/pedidos-mercancia/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    // Aquí vivía un segundo traspaso de stock, el que se disparaba al marcar
    // el pedido como "recibido": SUMABA en la sucursal destino sin restar en
    // bodega, o sea inventario salido de la nada. Ninguna pantalla lo usa (el
    // traspaso bueno lo hace "confirmar_entrega"), pero la ruta estaba abierta
    // y bastaba un PATCH con Estado "recibido" para inflar el inventario.
    await nocoPatch(T.pedidosMercancia, { Id: id, ...req.body })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Lista de equipo activo (para confirmaciones de entrega)
app.get("/api/equipo/lista", async (req, res) => {
  try {
    const rows = await nocoGet(T.equipo, "&sort=Nombre")
    res.json(rows
      .filter(u => u.Activo !== false && u.Activo !== 0)
      .map(u => ({ nombre: u.Nombre, sucursal: u.Sucursal, rol: u.Rol,
        autorizaDevoluciones: puedeAutorizarDevoluciones({ rol: u.Rol, autorizaDevoluciones: u.AutorizaDevoluciones === true || u.AutorizaDevoluciones === 1 }) }))
    )
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Equipo completo, para que dirección vea quién es quién y le asigne sucursal.
// El rol se sigue tocando en NocoDB a propósito: desde aquí cualquiera con
// nivel de dirección podría ascenderse solo.
app.get("/api/equipo", exigeNivel("directivo"), async (req, res) => {
  try {
    const rows = await nocoGet(T.equipo, "&sort=Nombre")
    res.json(rows.map(u => ({
      id: u.Id, nombre: u.Nombre ?? "", correo: u.Gmail ?? "",
      rol: u.Rol ?? "", puesto: u.Puesto ?? "", sucursal: u.Sucursal ?? "",
      sucursalFija: u.SucursalFija === true || u.SucursalFija === 1,
      editaPrecios: u.EditaPrecios === true || u.EditaPrecios === 1,
      autorizaDevoluciones: u.AutorizaDevoluciones === true || u.AutorizaDevoluciones === 1,
      activo: u.Activo !== false && u.Activo !== 0,
    })))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Mueve mercancía de una sucursal a otra: el stock base, el conteo por
// presentación y los dos renglones del historial. La usan los pedidos y los
// traspasos a mano, para que las dos formas de mover cuadren igual y ninguna
// se quede sin dejar rastro.
async function traspasarStock({ row, origen, destino, qty, factor, nivel, nombre, codigo, detalle }) {
  const base = qty * factor
  const patch = { Id: row.Id }
  const saldo = { Centro: row.Centro ?? 0, Repostero: row.Repostero ?? 0, Bodega: row.Bodega ?? 0 }
  if (origen)  saldo[origen]  -= base
  if (destino) saldo[destino] += base
  patch.Centro = saldo.Centro
  patch.Repostero = saldo.Repostero
  patch.Bodega = saldo.Bodega
  patch.Total = saldo.Centro + saldo.Repostero + saldo.Bodega

  // El conteo por presentación también se mueve: si no, la pantalla de ventas
  // sigue creyendo que las cajas están donde ya no están.
  let niveles = { centro: {}, repostero: {}, bodega: {} }
  try { if (row.StockNiveles) niveles = JSON.parse(row.StockNiveles) } catch {}
  const mueveNivel = (campo, delta) => {
    if (!campo) return
    const k = campo.toLowerCase()
    niveles[k] = { ...(niveles[k] ?? {}) }
    niveles[k][nivel] = Math.max(0, (niveles[k][nivel] ?? 0) + delta)
  }
  mueveNivel(origen, -qty)
  mueveNivel(destino, qty)
  patch.StockNiveles = JSON.stringify(niveles)
  await nocoPatch(T.stock, patch)

  if (origen) {
    await nocoPost(T.movimientos, {
      Fecha: fechaNegocio(), Tipo: "Salida", Producto_Codigo: codigo,
      Descripcion: nombre, Sucursal: origen.toLowerCase(), Cantidad: base,
      Observaciones: `${detalle}${destino ? ` → ${destino}` : ""}`,
    })
  }
  if (destino) {
    await nocoPost(T.movimientos, {
      Fecha: fechaNegocio(), Tipo: "Entrada", Producto_Codigo: codigo,
      Descripcion: nombre, Sucursal: destino.toLowerCase(), Cantidad: base,
      Observaciones: `${detalle}${origen ? ` ← ${origen}` : ""}`,
    })
  }
}

// "Tianguis Repostero" → la columna Repostero de la tabla de stock.
const columnaSucursal = (v) => {
  const n = normalizaSucursal(v)
  return n === "repostero" ? "Repostero" : n === "bodega" ? "Bodega" : "Centro"
}

const SUCURSALES_VALIDAS = ["centro", "repostero", "bodega"]
const SUCURSALES_NOMBRE = { centro: "Tianguis Centro", repostero: "Tianguis Repostero", bodega: "Bodega" }

app.patch("/api/equipo/:id", exigeNivel("directivo"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Falta el id" })
  const campos = { Id: id }
  if (req.body?.sucursal !== undefined) {
    const suc = String(req.body.sucursal ?? "").trim().toLowerCase()
    if (suc && !SUCURSALES_VALIDAS.includes(suc)) {
      return res.status(400).json({ error: "Esa sucursal no existe" })
    }
    campos.Sucursal = suc
  }
  if (req.body?.sucursalFija !== undefined) campos.SucursalFija = req.body.sucursalFija === true
  if (req.body?.editaPrecios !== undefined) {
    if (!(await asegurarColumna(T.equipo, "EditaPrecios", "Checkbox"))) {
      return res.status(500).json({ error: "No se pudo preparar el permiso de precios en NocoDB (falta la columna EditaPrecios)" })
    }
    campos.EditaPrecios = req.body.editaPrecios === true
  }
  if (req.body?.autorizaDevoluciones !== undefined) {
    if (!(await asegurarColumna(T.equipo, "AutorizaDevoluciones", "Checkbox"))) {
      return res.status(500).json({ error: "No se pudo preparar el permiso de devoluciones en NocoDB (falta la columna AutorizaDevoluciones)" })
    }
    campos.AutorizaDevoluciones = req.body.autorizaDevoluciones === true
  }

  // Un candado sin sucursal deja a esa persona sin poder entrar: o se fija a
  // una sucursal concreta, o no se fija.
  if (campos.SucursalFija === true) {
    const actual = campos.Sucursal ?? (await nocoGet(T.equipo, `&where=(Id,eq,${id})&limit=1`))[0]?.Sucursal
    if (!actual) return res.status(400).json({ error: "Para fijar la sucursal hay que elegir cuál" })
  }
  try {
    await nocoPatch(T.equipo, campos)
    // La sesión recuerda el rol y la sucursal un minuto: se olvida ya, para
    // que el cambio se note al recargar y no diez llamadas después.
    sesiones.clear()
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Avanzar estado de pedido de mercancía
app.post("/api/pedidos-mercancia/:id/avanzar", async (req, res) => {
  const id = parseInt(req.params.id)
  const { accion, nombre, contrasena, checklist } = req.body
  try {
    const rows = await nocoGet(T.pedidosMercancia, `&where=(Id,eq,${id})`)
    if (!rows.length) return res.status(404).json({ error: "Pedido no encontrado" })
    const pedido = rows[0]
    const estado = pedido.Estado ?? "solicitado"
    const items  = (() => { try { return JSON.parse(pedido.Items_JSON || "[]") } catch { return [] } })()
    let meta = (() => { try { return JSON.parse(pedido.Meta_JSON || "{}") } catch { return {} } })()

    let nuevoEstado = estado

    if (accion === "aceptar") {
      // solicitado → preparando: inicializa checklist desde items
      if (!["solicitado", "en tránsito"].includes(estado))
        return res.status(400).json({ error: "El pedido no está en estado solicitado" })
      nuevoEstado = "preparando"
      meta.checklist = items.map((it, i) => ({
        id: `${it.sku}__${i}`,
        sku: it.sku,
        nombre: it.name ?? it.nombre ?? "",
        qty: it.qty,
        unidad: it.presLabel ?? it.unidad ?? "pza",
        preparado: false,
        pendiente: false,
        nota: "",
      }))

    } else if (accion === "iniciar") {
      // preparando → en_curso
      if (estado !== "preparando")
        return res.status(400).json({ error: "El pedido no está en preparación" })
      nuevoEstado = "en_curso"
      meta.timers = { ...(meta.timers ?? {}), inicio_curso: Date.now() }
      // Pedido de sucursal: al salir se dice quién(es) lo llevan
      const reparten = listaChoferes(req.body?.choferes, req.body?.chofer)
      if (reparten.length) { meta.choferes = reparten; meta.chofer = textoChoferes(reparten) }
      if (req.body?.vehiculo !== undefined) meta.vehiculo = String(req.body.vehiculo ?? "").trim().slice(0, 80)

    } else if (accion === "confirmar_entrega") {
      // en_curso → entregado (requiere verificación de usuario)
      if (estado !== "en_curso")
        return res.status(400).json({ error: "El pedido no está en camino" })
      if (!nombre || !contrasena)
        return res.status(400).json({ error: "Se requiere nombre y contraseña" })
      const usu = await verificarPersona(nombre, contrasena)
      if (!usu.ok) return rechazoDeVerificacion(res, usu)
      nuevoEstado = "entregado"
      meta.timers = { ...(meta.timers ?? {}), fin_curso: Date.now() }
      meta.confirmacion_entrega = {
        nombre,
        // En una sucursal sin sistema confirma quien llevó la mercancía y se
        // anota a quién se la dejó.
        recibio: String(req.body?.recibio ?? "").trim() || undefined,
        hora: horaNegocio(),
        fecha: fechaNegocio(),
      }
      // Traspaso bodega → sucursal destino.
      //
      // La cantidad del pedido viene en unidades de SU presentación ("3
      // cajas"), y el stock se guarda en unidades base: hay que multiplicar
      // por el factor. Antes se movían 3 piezas cuando se habían pedido 3
      // cajas, y el inventario quedaba mal en las dos sucursales.
      // Quien recibe cuenta lo que llegó (recibidos[i] por renglón). Al
      // inventario entra lo contado, no lo que decía la hoja; lo que no
      // llegó se queda en bodega y la diferencia queda anotada.
      const recibidos = Array.isArray(req.body?.recibidos) ? req.body.recibidos : null
      const llegó = (i) => {
        const env = Number(items[i]?.qty) || 0
        if (!recibidos) return env
        const v = parseInt(recibidos[i], 10)
        return Number.isFinite(v) ? Math.max(0, v) : env
      }
      meta.recepcion = items.map((it, i) => ({
        sku: it.sku, nombre: it.name ?? it.nombre ?? "", unidad: it.presLabel ?? it.unidad ?? "pza",
        enviado: Number(it.qty) || 0, recibido: llegó(i),
      }))
      meta.diferencias = meta.recepcion.filter(r => r.recibido !== r.enviado).length
      const campoDest = columnaSucursal(pedido.Destino)
      const plan = []
      const faltantes = []
      for (const [i, itemOrig] of items.entries()) {
        const item = { ...itemOrig, qty: llegó(i) }
        const codigo = parseInt(item.sku, 10)
        if (!codigo) continue
        const stockRows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${codigo})`)
        const nombreIt  = item.name ?? item.nombre ?? String(item.sku)
        if (!stockRows.length) {
          faltantes.push({ sku: item.sku, nombre: nombreIt, pide: 0, hay: 0, unidad: "", motivo: "sin registro de stock" })
          continue
        }
        const row    = stockRows[0]
        const factor = Number(item.factor) || 1
        const base   = (Number(item.qty) || 0) * factor
        if (base <= 0) continue
        // Restar de bodega solo si el destino no es la propia bodega
        const deBodega = campoDest !== "Bodega"
        if (deBodega && base > (row.Bodega ?? 0)) {
          faltantes.push({
            sku: item.sku, nombre: nombreIt,
            pide: Number(item.qty) || 0, unidad: item.presLabel ?? item.unidad ?? "",
            hay: Math.floor((row.Bodega ?? 0) / factor), base, enBodega: row.Bodega ?? 0,
          })
        }
        plan.push({ row, item, factor, base, deBodega, nombreIt })
      }

      // Si bodega no alcanza no se inventa inventario: se avisa qué falta y
      // quien recibe decide si la mercancía llegó de todos modos.
      if (faltantes.length && req.body?.forzar !== true) {
        return res.status(409).json({ error: "Bodega no tiene todo lo que trae el pedido", faltantes })
      }

      for (const { row, item, factor, deBodega, nombreIt } of plan) {
        await traspasarStock({
          row,
          origen:  deBodega ? "Bodega" : null,
          destino: campoDest,
          qty:     Number(item.qty) || 0,
          factor,
          nivel:   item.nivel ?? (factor > 1 ? "paq" : "pieza"),
          nombre:  nombreIt,
          codigo:  parseInt(item.sku, 10),
          detalle: `Pedido ${pedido.Folio ?? id} · ${item.qty} ${item.presLabel ?? "pza"}${recibidos && item.qty !== (Number(items.find(x => x.sku === item.sku && x.presId === item.presId)?.qty) || 0) ? " (llegó distinto a lo enviado)" : ""}`,
        })
      }

    } else if (accion === "iniciar_regreso") {
      // entregado → regresando
      if (estado !== "entregado")
        return res.status(400).json({ error: "El pedido no ha sido entregado" })
      nuevoEstado = "regresando"
      meta.timers = { ...(meta.timers ?? {}), inicio_regreso: Date.now() }

    } else if (accion === "confirmar_llegada") {
      // regresando → finalizado (requiere verificación de usuario)
      if (estado !== "regresando")
        return res.status(400).json({ error: "El pedido no está en camino de regreso" })
      if (!nombre || !contrasena)
        return res.status(400).json({ error: "Se requiere nombre y contraseña" })
      const usu = await verificarPersona(nombre, contrasena)
      if (!usu.ok) return rechazoDeVerificacion(res, usu)
      nuevoEstado = "finalizado"
      meta.timers = { ...(meta.timers ?? {}), fin_regreso: Date.now() }
      meta.confirmacion_regreso = {
        nombre,
        hora: horaNegocio(),
        fecha: fechaNegocio(),
      }

    } else if (accion === "checklist") {
      // actualizar checklist sin cambiar estado
      if (estado !== "preparando")
        return res.status(400).json({ error: "Solo se puede actualizar checklist en preparación" })
      meta.checklist = checklist

    } else {
      return res.status(400).json({ error: `Acción desconocida: ${accion}` })
    }

    await nocoPatch(T.pedidosMercancia, {
      Id: id,
      Estado: nuevoEstado,
      Meta_JSON: JSON.stringify(meta),
    })
    // Ruta: el camión es uno solo; al salir, salen también las demás paradas
    if (accion === "iniciar" && meta.ruta?.id) {
      const hermanas = (await nocoGet(T.pedidosMercancia, "&where=(Estado,eq,preparando)"))
        .filter(p => p.Id !== id)
        .map(p => { try { return { p, m: JSON.parse(p.Meta_JSON || "{}") } } catch { return { p, m: {} } } })
        .filter(({ m }) => m.ruta?.id === meta.ruta.id)
      for (const { p, m } of hermanas) {
        m.timers = { ...(m.timers ?? {}), inicio_curso: meta.timers?.inicio_curso ?? Date.now() }
        await nocoPatch(T.pedidosMercancia, { Id: p.Id, Estado: "en_curso", Meta_JSON: JSON.stringify(m) })
      }
    }
    res.json({ ok: true, estado: nuevoEstado, meta })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Recepción masiva de mercancía ─────────────────────
// POST { items: [{sku, qty, factor}] } → suma qty × factor (la caja, el bulto
// en unidades base) a Bodega de cada producto
app.post("/api/inventarios/recepcion-masiva", async (req, res) => {
  const { items } = req.body
  if (!Array.isArray(items) || items.length === 0)
    return res.status(400).json({ error: "items requerido" })
  const results = []
  for (const { sku, qty, factor } of items) {
    const f = Number(factor) > 0 ? Number(factor) : 1
    const n = Math.round((parseInt(qty, 10) || 0) * f)
    if (!sku || n <= 0) { results.push({ sku, ok: false, error: "qty inválido" }); continue }
    const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${parseInt(sku, 10)})`)
    if (!rows.length) { results.push({ sku, ok: false, error: "Producto no encontrado" }); continue }
    const row       = rows[0]
    const nuevaBodega = (row.Bodega ?? 0) + n
    const total       = (row.Centro ?? 0) + (row.Repostero ?? 0) + nuevaBodega
    await nocoPatch(T.stock, { Id: row.Id, Bodega: nuevaBodega, Total: total })
    results.push({ sku, ok: true, nuevaBodega })
  }
  res.json({ ok: true, results })
})

// ── Clientes ───────────────────────────────────────────
app.get("/api/clientes", async (req, res) => {
  try { res.json(await nocoGet(T.clientes, "&sort=Nombre")) }
  catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/clientes", async (req, res) => {
  const { nombre, rfc, tipo, telefono, email, direccion, limiteCredito, saldo, notas } = req.body
  try {
    const r = await nocoPost(T.clientes, {
      Nombre: nombre, RFC: rfc ?? "", Tipo: tipo ?? "General",
      Telefono: telefono ?? "", Email: email ?? "", Direccion: direccion ?? "",
      LimiteCredito: Number(limiteCredito) || 0, Saldo: Number(saldo) || 0,
      Notas: notas ?? "",
    })
    res.json({ ok: true, id: r.Id })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Precios especiales de un cliente: por producto y presentación. Cuando el
// cliente está en la nota (Ventas, Venta rápida, Cotizaciones) esos productos
// salen a su precio y la nota muestra cuánto vale normalmente.
const COL_PRECIOS_CLIENTE = "PreciosEspeciales"
function limpiaPreciosCliente(lista) {
  const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n)
  const vistos = new Set()
  return (Array.isArray(lista) ? lista : []).map(r => ({
    sku: txt(r?.sku, 12), presId: txt(r?.presId, 40) || "base", presLabel: txt(r?.presLabel, 60),
    nombre: txt(r?.nombre, 120), precio: dinero(r?.precio), precioNormal: dinero(r?.precioNormal),
    nota: txt(r?.nota, 140), fecha: txt(r?.fecha, 10) || fechaNegocio(), por: txt(r?.por, 60),
  })).filter(r => {
    const k = r.sku + "|" + r.presId
    if (!r.sku || !(r.precio > 0) || vistos.has(k)) return false
    vistos.add(k); return true
  }).slice(0, 300)
}
app.put("/api/clientes/:id/precios", exigeNivel("gerente"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Cliente no válido" })
  try {
    if (!(await asegurarColumna(T.clientes, COL_PRECIOS_CLIENTE, "LongText"))) {
      return res.status(500).json({ error: "No se pudo preparar la columna PreciosEspeciales en NocoDB" })
    }
    const precios = limpiaPreciosCliente(req.body?.precios)
    await nocoPatch(T.clientes, { Id: id, [COL_PRECIOS_CLIENTE]: JSON.stringify(precios) })
    res.json({ ok: true, precios })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/clientes/:id", async (req, res) => {
  try {
    await nocoPatch(T.clientes, { Id: parseInt(req.params.id), ...req.body })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.delete("/api/clientes/:id", async (req, res) => {
  try {
    const res2 = await fetch(`${NOCO_URL}/api/v2/tables/${T.clientes}/records`, {
      method: "DELETE",
      headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ Id: parseInt(req.params.id) }),
    })
    if (!res2.ok) throw new Error(`NocoDB error ${res2.status}`)
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Proveedores ────────────────────────────────────────
// Los campos se nombran uno por uno (no se pasa el cuerpo tal cual a NocoDB):
// aquí viven la cuenta bancaria y la CLABE de cada proveedor.
const proveedorDe = (f) => ({
  id: f.Id,
  nombre: f.Nombre ?? "", contacto: f.Contacto ?? "", telefono: f.Telefono ?? "",
  correo: f.Correo ?? "", rfc: f.RFC ?? "", banco: f.Banco ?? "", cuenta: f.Cuenta ?? "",
  notas: f.Notas ?? "", activo: f.Activo !== false && f.Activo !== 0,
})
const camposProveedor = (b) => {
  const out = {}
  const mapa = { nombre: "Nombre", contacto: "Contacto", telefono: "Telefono", correo: "Correo",
                 rfc: "RFC", banco: "Banco", cuenta: "Cuenta", notas: "Notas" }
  for (const [k, col] of Object.entries(mapa)) if (b[k] !== undefined) out[col] = String(b[k] ?? "").trim()
  if (b.activo !== undefined) out.Activo = b.activo !== false
  return out
}

app.get("/api/proveedores", exigeNivel("gerente"), async (req, res) => {
  try {
    const todos = (await nocoGet(T.proveedores, "&sort=Nombre")).map(proveedorDe)
    // Gerencia no entra a Proveedores, pero sí necesita la lista de nombres
    // para registrar un depósito: se le manda eso y nada más. El banco, la
    // cuenta y el RFC son de dirección.
    if (req.usuario && nivelDe(req.usuario.rol) < NIVEL_ROL.directivo) {
      return res.json(todos.map(p => ({ id: p.id, nombre: p.nombre, activo: p.activo })))
    }
    res.json(todos)
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/proveedores", exigeNivel("directivo"), async (req, res) => {
  const campos = camposProveedor(req.body ?? {})
  if (!campos.Nombre) return res.status(400).json({ error: "El nombre del proveedor es obligatorio" })
  try {
    const r = await nocoPost(T.proveedores, { Activo: true, ...campos })
    res.json({ ok: true, id: r.Id })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/proveedores/:id", exigeNivel("directivo"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const campos = camposProveedor(req.body ?? {})
  if (!id) return res.status(400).json({ error: "Proveedor no válido" })
  if (campos.Nombre === "") return res.status(400).json({ error: "El nombre del proveedor es obligatorio" })
  try {
    await nocoPatch(T.proveedores, { Id: id, ...campos })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Los depósitos guardan el nombre del proveedor al momento de registrarse,
// así que borrar un proveedor no deja su historial sin nombre
app.delete("/api/proveedores/:id", exigeNivel("directivo"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Proveedor no válido" })
  try { await nocoDelete(T.proveedores, id); res.json({ ok: true }) }
  catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Depósitos a proveedores ────────────────────────────
const depositoDe = (f) => ({
  id: f.Id,
  fecha: (f.Fecha ?? "").slice(0, 10),
  proveedorId: f.ProveedorId ?? null,
  proveedor: f.Proveedor ?? "",
  monto: Number(f.Monto) || 0,
  llevo: f.Llevo ?? "", referencia: f.Referencia ?? "",
  notas: f.Notas ?? "", registro: f.Registro ?? "",
  creado: f.CreatedAt ?? null,
})

// Valida y arma el registro. El nombre del proveedor se toma de su tabla y
// no del cliente, para que quede escrito como está dado de alta.
async function camposDeposito(b, parcial = false) {
  const out = {}
  if (!parcial || b.fecha !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha ?? "")) throw new Error("La fecha no es válida")
    out.Fecha = b.fecha
  }
  if (!parcial || b.monto !== undefined) {
    const monto = Math.round(Number(b.monto) * 100) / 100
    if (!(monto > 0)) throw new Error("El monto debe ser mayor a cero")
    out.Monto = monto
  }
  if (!parcial || b.proveedorId !== undefined) {
    const pid = parseInt(b.proveedorId, 10)
    const filas = pid ? await nocoGet(T.proveedores, `&where=(Id,eq,${pid})`) : []
    if (!filas.length) throw new Error("Elige un proveedor de la lista")
    out.ProveedorId = pid
    out.Proveedor = filas[0].Nombre ?? ""
  }
  if (!parcial || b.llevo !== undefined) {
    out.Llevo = String(b.llevo ?? "").trim()
    if (!out.Llevo) throw new Error("Anota quién llevó el depósito")
  }
  if (b.referencia !== undefined) out.Referencia = String(b.referencia ?? "").trim()
  if (b.notas !== undefined) out.Notas = String(b.notas ?? "").trim()
  if (!parcial && b.registro !== undefined) out.Registro = String(b.registro ?? "").trim()
  return out
}

// Dinero que sale del negocio: dirección lo ve todo, de gerente para abajo
// cada quien ve solo los depósitos que registró. Se recorta aquí y no solo en
// la pantalla, para que pedirlo a mano a la API tampoco los muestre.
app.get("/api/depositos", exigeNivel("gerente"), async (req, res) => {
  try {
    const todos = (await nocoGet(T.depositos, "&sort=-Fecha,-Id")).map(depositoDe)
    const quien = req.usuario
    if (!quien) return res.json(todos)
    res.json(todos.filter(d => depositoVisible(d, quien)))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/depositos", exigeNivel("gerente"), async (req, res) => {
  let campos
  try { campos = await camposDeposito(req.body ?? {}) }
  catch (err) { return res.status(400).json({ error: err.message }) }
  try {
    const r = await nocoPost(T.depositos, campos)
    res.json({ ok: true, id: r.Id })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/depositos/:id", exigeNivel("gerente"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Depósito no válido" })
  let campos
  try { campos = await camposDeposito(req.body ?? {}, true) }
  catch (err) { return res.status(400).json({ error: err.message }) }
  try {
    await nocoPatch(T.depositos, { Id: id, ...campos })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.delete("/api/depositos/:id", exigeNivel("gerente"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  if (!id) return res.status(400).json({ error: "Depósito no válido" })
  try { await nocoDelete(T.depositos, id); res.json({ ok: true }) }
  catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Notas (POS → Caja) ────────────────────────────────

// Crear borrador — reserva folio único; reutiliza cancelados del año actual
app.post("/api/notas/borrador", exigeSucursal(), async (req, res) => {
  const { sucursal, vendedor } = req.body
  try {
    const anio   = new Date().getFullYear()
    const prefijo = `F-${anio}-`
    // Intentar reusar el folio cancelado más bajo del año
    const canceladas = await nocoGet(T.ventas,
      `&where=(EstadoNota,eq,cancelada)&where=(Folio,like,${prefijo}%)&sort=Folio&limit=1`)
    if (canceladas.length) {
      const nota = canceladas[0]
      await nocoPatch(T.ventas, {
        Id: nota.Id, EstadoNota: "borrador", Estado: "borrador",
        Sucursal: sucursal, Vendedor: vendedor ?? "",
        Fecha: fechaNegocio(),
        Cliente: "Mostrador", Observaciones: "",
        Items_JSON: "[]", Pagos_JSON: "[]",
        Subtotal: 0, IVA: 0, Total: 0,
      })
      return res.json({ ok: true, id: nota.Id, folio: nota.Folio })
    }
    // Sin cancelados — crear nuevo
    const nota   = await nocoPost(T.ventas, {
      Fecha: fechaNegocio(),
      Sucursal: sucursal, Vendedor: vendedor ?? "",
      EstadoNota: "borrador", Estado: "borrador",
      Subtotal: 0, IVA: 0, Total: 0, Items_JSON: "[]", Pagos_JSON: "[]",
    })
    const notaId = nota.Id ?? nota.id
    const folio  = `${prefijo}${String(notaId).padStart(4, "0")}`
    await nocoPatch(T.ventas, { Id: notaId, Folio: folio })
    res.json({ ok: true, id: notaId, folio })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Guardar lo que el vendedor lleva capturado, sin cambiar de estado.
// Sin esto el borrador existe pero vacío: nadie más se entera de que esa
// mercancía ya está apartada, y dos vendedores venden la misma pieza.
app.patch("/api/notas/:id/items", async (req, res) => {
  try {
    await nocoPatch(T.ventas, {
      Id: parseInt(req.params.id),
      Items_JSON: JSON.stringify(req.body?.items ?? []),
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Mercancía apartada en notas que todavía no se cobran: borradores que alguien
// está capturando ahora mismo y notas esperando en caja. El stock real no baja
// hasta el cobro, así que esto es lo que separa el stock que hay del que queda.
// Un borrador que alguien dejó abierto y olvidó no puede apartar para siempre:
// pasados estos minutos sin tocarlo, deja de contar.
const MINUTOS_BORRADOR_VIVO = 30

app.get("/api/stock-comprometido", async (req, res) => {
  const { sucursal, excluir } = req.query
  try {
    const [borradores, enCaja] = await Promise.all([
      nocoGet(T.ventas, "&where=(EstadoNota,eq,borrador)"),
      nocoGet(T.ventas, "&where=(EstadoNota,eq,en_caja)"),
    ])
    const corte  = Date.now() - MINUTOS_BORRADOR_VIVO * 60000
    const hoy    = fechaNegocio()
    const porSku = {}

    for (const n of [...borradores, ...enCaja]) {
      if (excluir && String(n.Id) === String(excluir)) continue
      if (sucursal && String(n.Sucursal ?? "").toLowerCase() !== String(sucursal).toLowerCase()) continue
      if (n.EstadoNota === "borrador") {
        const tocado = Date.parse(n.UpdatedAt ?? n.CreatedAt ?? "")
        if (!tocado || tocado < corte) continue
      } else {
        // Una nota que se quedó en caja de un día anterior (nadie la cobró ni
        // la canceló) apartaba su mercancía para siempre: Inventarios mostraba
        // existencia y Ventas "Sin stock". Solo aparta lo que está en caja hoy;
        // al cobrarla, faltantesDe() vuelve a revisar que alcance.
        const dia = String(n.Fecha ?? "").slice(0, 10)
        if (dia && dia < hoy) continue
      }
      let items = []
      try { items = JSON.parse(n.Items_JSON || "[]") } catch {}
      for (const it of items) {
        if (!it || it.tipo === "descuento" || esLibre(it) || !it.sku) continue
        // Mismo factor que usa descontarNiveles() al cobrar, para que lo
        // apartado y lo que se descuenta estén en la misma unidad.
        const base = (Number(it.qty) || 0) * (Number(it.factor ?? it.piezasPorUnidad) || 1)
        if (base > 0) porSku[it.sku] = (porSku[it.sku] ?? 0) + base
      }
    }
    res.json(porSku)
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Confirmar borrador → pasa a en_caja con items y totales finales
// ── Entrega a domicilio desde Ventas / Venta rápida ──────
// Si la nota es de un cliente y "se le lleva", la nota guarda de qué sucursal
// sale, cuándo y a dónde. Al cobrarla se crea el pedido en Pedidos Clientes
// (ligado por folio) sin volver a descontar: el inventario ya lo bajó el cobro.
function limpiaDomicilio(d) {
  if (!d || typeof d !== "object" || d.seLeLleva === false) return null
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(d.fechaEntrega ?? "")) ? d.fechaEntrega : null
  const hora  = /^\d{2}:\d{2}/.test(String(d.horaEntrega ?? "")) ? String(d.horaEntrega).slice(0, 5) : null
  const txt = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n)
  return { surte: normalizaSucursal(d.surte) || null, fechaEntrega: fecha, horaEntrega: hora,
    direccion: txt(d.direccion, 200), notas: txt(d.notas, 300) }
}
// Campo para la nota: solo si la columna existe (se crea sola la primera vez)
async function campoDomicilio(domicilio, siempre = false) {
  const d = limpiaDomicilio(domicilio)
  if (!d && !siempre) return {}
  if (!(await asegurarColumna(T.ventas, "Domicilio", "LongText"))) return {}
  return { Domicilio: d ? JSON.stringify(d) : null }
}
async function pedidoDesdeNota(nota, dom, sucCobro, sucSurte, extra = {}) {
  if (!T.pedidosClientes || !nota?.Folio) return null
  const ya = await nocoGet(T.pedidosClientes, `&where=(Folio,eq,${nota.Folio})&limit=1`)
  if (ya.length) return ya[0]
  const items = jsonDe(nota.Items_JSON, []).filter(i => i && i.tipo !== "descuento").map(i => ({
    sku: i.sku, nombre: i.name ?? i.nombre, presId: i.presId, presLabel: i.presLabel ?? "",
    factor: i.factor, precio: Number(i.precio) || 0, qty: i.qty,
  }))
  const r = await nocoPost(T.pedidosClientes, {
    Folio: nota.Folio, Fecha: fechaNegocio(), Cliente: nota.Cliente,
    Sucursal: columnaSucursal(sucSurte), Estado: "preparando",
    FechaEntrega: dom.fechaEntrega ?? fechaNegocio(), Total: Number(nota.Total) || 0,
    Items_JSON: JSON.stringify(items),
    Observaciones: [dom.direccion && `Entregar en: ${dom.direccion}`, dom.notas].filter(Boolean).join(" · "),
    Meta_JSON: JSON.stringify({ ts_creado: Date.now(), nota_id: nota.Id, nota_folio: nota.Folio,
      cobrada_en: normalizaSucursal(sucCobro), pagado: true, desde_venta: true, ...extra, ...(dom.horaEntrega ? { hora_entrega: dom.horaEntrega } : {}) }),
  })
  return r
}

app.patch("/api/notas/:id/confirmar", async (req, res) => {
  const { cliente, vendedor, items, pagos, subtotal, iva, total, observaciones, domicilio } = req.body
  try {
    await nocoPatch(T.ventas, {
      ...(await campoDomicilio(domicilio, true)),
      Id: parseInt(req.params.id),
      Cliente: cliente ?? "Mostrador", Vendedor: vendedor ?? "",
      Items_JSON: JSON.stringify(items ?? []),
      Pagos_JSON: JSON.stringify(pagos ?? []),
      MetodoPago: (pagos?.[0]?.metodo) ?? "Efectivo",
      Subtotal: subtotal, IVA: iva, Total: total,
      EstadoNota: "en_caja", Estado: "pendiente",
      Observaciones: observaciones ?? "",
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Cancelar borrador — folio queda disponible para reutilizar
app.patch("/api/notas/:id/cancelar-borrador", async (req, res) => {
  try {
    await nocoPatch(T.ventas, {
      Id: parseInt(req.params.id),
      EstadoNota: "cancelada", Estado: "cancelada",
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Crear nota con estado en_caja — folio = F-YYYY-{Id}
app.post("/api/notas", exigeSucursal(), async (req, res) => {
  const { fecha, cliente, vendedor, sucursal, items, pagos, subtotal, iva, total, observaciones, domicilio } = req.body
  try {
    const nota = await nocoPost(T.ventas, {
      ...(await campoDomicilio(domicilio)),
      Fecha: fecha, Cliente: cliente ?? "Mostrador",
      Vendedor: vendedor ?? "", Sucursal: sucursal,
      MetodoPago: (pagos?.[0]?.metodo) ?? "Efectivo",
      Subtotal: subtotal, IVA: iva, Total: total,
      Items_JSON: JSON.stringify(items ?? []),
      Pagos_JSON: JSON.stringify(pagos ?? []),
      EstadoNota: "en_caja", Estado: "pendiente",
      Observaciones: observaciones ?? "",
    })
    const notaId = nota.Id ?? nota.id ?? nota.rowId ?? Object.values(nota ?? {})[0]
    const folio = `F-${new Date().getFullYear()}-${String(notaId).padStart(4, "0")}`
    await nocoPatch(T.ventas, { Id: notaId, Folio: folio })
    res.json({ ok: true, id: notaId, folio })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Listar notas en caja (estado en_caja)
app.get("/api/caja", async (req, res) => {
  try {
    const [notas, llevadas] = await Promise.all([
      nocoGet(T.ventas, "&where=(EstadoNota,eq,en_caja)&sort=-Fecha"),
      nocoGet(T.ventas, "&where=(EstadoNota,eq,por_cobrar)&sort=-Fecha"),
    ])
    res.json([...notas, ...llevadas.map(n => ({ ...n, PorCobrar: jsonDe(n[COL_POR_COBRAR], {}) }))])
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Historial de notas.
// Gerencia y dirección: cualquier rango de fechas y sucursal, cobradas y
// canceladas. Cajero y vendedor: solo lo cobrado hoy (en su sucursal si la
// tiene fija). Se fecha por el momento del cobro (FechaPago); las canceladas
// no tienen, y van por su última modificación.
// NocoDB no filtra bien rangos de fecha-hora: se filtra en Node.
const fechaValida = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f ?? ""))
// Cobradas y canceladas en dos consultas: más sencillo que un filtro "o"
const notasPorEstado = async (estados, campos = "") =>
  (await Promise.all(estados.map(e => nocoGet(T.ventas, `&where=(EstadoNota,eq,${e})${campos}`)))).flat()
const momentoNota = (n) => Date.parse(n.FechaPago || n.UpdatedAt || n.CreatedAt || 0) || 0
app.get("/api/caja/historial", async (req, res) => {
  const todo = veEsperadoReq(req)
  const hoy = fechaNegocio()
  let desdeMs, hastaMs = Infinity
  if (fechaValida(req.query.desde) || !todo) {
    const d = todo ? req.query.desde : hoy
    const h = todo && fechaValida(req.query.hasta) ? req.query.hasta : d
    desdeMs = Date.parse(inicioDelDia(d < h ? d : h)); hastaMs = Date.parse(finDelDia(d < h ? h : d))
  } else {
    const mins = { "1h": 60, "8h": 480, "1d": 1440, "7d": 10080, "30d": 43200 }
    desdeMs = Date.now() - (mins[req.query.rango] ?? 1440) * 60000
  }
  let sucursal = normalizaSucursal(req.query.sucursal)
  if (!todo && req.usuario?.sucursalFija) sucursal = normalizaSucursal(req.usuario.sucursal) || sucursal
  const estado = todo && ["cancelada", "todas"].includes(req.query.estado) ? req.query.estado : "pagada"
  try {
    const notas = await notasPorEstado(estado === "todas" ? ["pagada", "cancelada"] : [estado])
    const filtradas = notas
      .filter(n => { const t = momentoNota(n); return t >= desdeMs && t < hastaMs })
      .filter(n => !sucursal || normalizaSucursal(n.Sucursal) === sucursal)
      .sort((a, b) => momentoNota(b) - momentoNota(a))
    res.json(filtradas)
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Resumen por día para dirección: ventas, formas de pago, gastos y cortes de
// cada sucursal en un rango de fechas (máximo 93 días por consulta).
const diaDeNegocio = (ms) => new Date(ms - 6 * 3600e3).toISOString().slice(0, 10)
app.get("/api/reportes/dias", exigeNivel("directivo"), async (req, res) => {
  const hoy = fechaNegocio()
  const hasta = fechaValida(req.query.hasta) ? req.query.hasta : hoy
  let desde = fechaValida(req.query.desde) ? req.query.desde : hasta.slice(0, 8) + "01"
  if (desde > hasta) desde = hasta
  if ((Date.parse(hasta) - Date.parse(desde)) / 86400e3 > 93) return res.status(400).json({ error: "Elige un rango de máximo 3 meses" })
  const sucursal = normalizaSucursal(req.query.sucursal)
  try {
    const [tid, gid] = await Promise.all([tablaCaja("turnos"), tablaCaja("gastos")])
    const [notas, turnos, gastos] = await Promise.all([
      notasPorEstado(["pagada", "cancelada"], "&fields=Id,Folio,Sucursal,Total,Pagos_JSON,FechaPago,UpdatedAt,CreatedAt,EstadoNota"),
      nocoGet(tid, `&where=(Fecha,gte,exactDate,${desde})~and(Fecha,lte,exactDate,${hasta})`).catch(() => nocoGet(tid, "")),
      nocoGet(gid, `&where=(Fecha,gte,exactDate,${desde})~and(Fecha,lte,exactDate,${hasta})`).catch(() => nocoGet(gid, "")),
    ])
    const dias = new Map()
    const celda = (fecha, suc) => {
      const k = fecha + "|" + suc
      if (!dias.has(k)) dias.set(k, { fecha, sucursal: suc, notas: 0, total: 0, canceladas: 0, metodos: {}, efectivo: 0, gastos: 0, turnos: [] })
      return dias.get(k)
    }
    const enRango = (f) => f >= desde && f <= hasta
    const desdeMs = Date.parse(inicioDelDia(desde)), hastaMs = Date.parse(finDelDia(hasta))
    for (const n of notas) {
      const suc = normalizaSucursal(n.Sucursal)
      if (!suc || (sucursal && suc !== sucursal)) continue
      const t = momentoNota(n)
      if (!(t >= desdeMs && t < hastaMs)) continue
      const c = celda(diaDeNegocio(t), suc)
      if (n.EstadoNota === "cancelada") { c.canceladas++; continue }
      const total = Number(n.Total) || 0
      c.notas++; c.total += total
      // Lo cobrado por forma de pago, sin el cambio (el cambio sale del efectivo)
      const pagos = jsonDe(n.Pagos_JSON, [])
      const ef = efectivoDeNota(n)
      c.efectivo += ef
      let resto = total - ef
      for (const p of pagos) {
        const m = String(p?.metodo || "Efectivo")
        if (m.toLowerCase() === "efectivo") continue
        const monto = Math.min(Number(p.monto) || 0, Math.max(0, resto))
        resto -= monto
        c.metodos[m] = (c.metodos[m] || 0) + monto
      }
      if (ef > 0) c.metodos.Efectivo = (c.metodos.Efectivo || 0) + ef
    }
    for (const g of gastos) {
      const suc = normalizaSucursal(g.Sucursal)
      if (g.Anulado || !suc || (sucursal && suc !== sucursal) || !enRango(String(g.Fecha))) continue
      celda(String(g.Fecha), suc).gastos += Number(g.Monto) || 0
    }
    for (const t of turnos) {
      const suc = normalizaSucursal(t.Sucursal)
      if (!suc || (sucursal && suc !== sucursal) || !enRango(String(t.Fecha))) continue
      const p = turnoPublico(t)
      celda(String(t.Fecha), suc).turnos.push({
        id: p.id, estado: p.estado, tipo: p.tipoCierre, abrioPor: p.abrioPor, abrioHora: p.abrioHora,
        cerroPor: p.cerroPor, recibioPor: p.recibioPor, cerroHora: p.cerroHora, fondoInicial: p.fondoInicial,
        retirado: p.retirado, totalDejado: p.totalDejado, totalGastos: p.totalGastos,
        efectivoEsperado: p.efectivoEsperado, diferencia: p.diferencia,
      })
    }
    const lista = [...dias.values()].map(c => ({
      ...c, total: dinero(c.total), efectivo: dinero(c.efectivo), gastos: dinero(c.gastos),
      metodos: Object.fromEntries(Object.entries(c.metodos).map(([k, v]) => [k, dinero(v)])),
      turnos: c.turnos.sort((a, b) => String(a.abrioHora).localeCompare(String(b.abrioHora))),
    })).sort((a, b) => b.fecha.localeCompare(a.fecha) || a.sucursal.localeCompare(b.sucursal))
    res.json({ desde, hasta, sucursal: sucursal ?? "todas", dias: lista })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Buscar nota por folio
app.get("/api/caja/:folio", async (req, res) => {
  try {
    const notas = await nocoGet(T.ventas, `&where=(Folio,eq,${req.params.folio})`)
    if (!notas.length) return res.status(404).json({ error: "Nota no encontrada" })
    res.json(notas[0])
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Editar items de nota pendiente en caja
app.patch("/api/caja/:id/editar", async (req, res) => {
  const { items, subtotal, iva, total, pagos } = req.body
  try {
    const [actual] = await nocoGet(T.ventas, `&where=(Id,eq,${parseInt(req.params.id)})&limit=1`)
    if (actual && actual.EstadoNota !== "en_caja" && actual.EstadoNota !== "borrador") {
      return res.status(409).json({ error: actual.EstadoNota === "por_cobrar"
        ? "Esta mercancía ya salió: no se edita. Si cambió algo, cancélala (regresa el inventario) y haz otra"
        : "Esta nota ya no está en caja" })
    }
    await nocoPatch(T.ventas, {
      Id: parseInt(req.params.id),
      Items_JSON: JSON.stringify(items ?? []),
      Pagos_JSON: JSON.stringify(pagos ?? []),
      Subtotal: subtotal, IVA: iva, Total: total,
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Cobrar nota: marcar como pagada y decrementar stock
app.patch("/api/caja/:id/cobrar", exigeSucursal(), async (req, res) => {
  const { pagos, sucursal, forzar, forzadoPor, surte } = req.body
  try {
    // Fetch the nota to get items
    const notas = await nocoGet(T.ventas, `&where=(Id,eq,${parseInt(req.params.id)})`)
    if (!notas.length) return res.status(404).json({ error: "Nota no encontrada" })
    const nota  = notas[0]
    // Cobrar dos veces la misma nota descontaba el inventario dos veces
    if (nota.EstadoNota === "pagada") return res.status(409).json({ error: `${nota.Folio} ya está cobrada` })
    if (nota.EstadoNota === "cancelada") return res.status(409).json({ error: `${nota.Folio} está cancelada` })
    // "Se lo llevó, paga después": la mercancía ya salió y ya se descontó
    if (nota.EstadoNota === "por_cobrar") return cobrarLlevada(req, res, nota)
    const items = JSON.parse(nota.Items_JSON || "[]")
    const suc   = (sucursal ?? nota.Sucursal ?? "centro").toLowerCase()
    // "Sale de": se cobra aquí (el dinero entra a esta caja) pero la mercancía
    // la surte otra sucursal, que la tiene más a la mano. El inventario se
    // descuenta allá y allá le aparece como entrega pendiente.
    const dom = limpiaDomicilio(jsonDe(nota.Domicilio, null))
    const sucSurte = normalizaSucursal(surte) || dom?.surte || normalizaSucursal(suc) || "centro"
    const otraSurte = sucSurte !== (normalizaSucursal(suc) || "centro")
    const campo = columnaSucursal(sucSurte)

    // Vales de cambio: se revisan antes de tocar nada
    const vales = (Array.isArray(pagos) ? pagos : []).filter(p => String(p?.metodo) === "Vale")
    const usoVales = []
    for (const p of vales) {
      const r = await revisarVale(p.vale, Number(p.monto) || 0)
      if (r.error) return res.status(400).json({ error: r.error })
      usoVales.push(r)
    }
    const totalVales = vales.reduce((s, p) => s + (Number(p.monto) || 0), 0)
    if (totalVales > (Number(nota.Total) || 0) + 0.005) {
      return res.status(400).json({ error: "El vale de cambio no puede ser mayor que la nueva compra: no se da cambio de un vale" })
    }

    // Las líneas de descuento viajan en el mismo array pero no son productos.
    // Las líneas de producto sin código ("libre") se cobran, pero no son del
    // catálogo: no tienen inventario que revisar ni descontar.
    const productos = items.filter(i => i && i.tipo !== "descuento" && !esLibre(i))

    // Se revisa antes de descontar nada. Si no alcanza se devuelve qué falta,
    // para que en caja se decida: no siempre el sistema tiene la razón contra
    // lo que hay en el anaquel, y bloquear la venta con el cliente enfrente
    // sería peor que el negativo. Por eso se puede seguir dejando constancia.
    const faltan = await faltantesDe(productos, campo)
    if (faltan.length && !forzar) {
      return res.status(409).json({ error: "No alcanza el stock", faltantes: faltan })
    }

    for (const item of productos) {
      await descontarNiveles(item, campo)
    }
    for (const u of usoVales) await marcarValeUsado(u, nota.Folio)
    // Con entrega a domicilio el seguimiento es el pedido del cliente (abajo):
    // no se duplica como "entrega pendiente" en la otra sucursal.
    if (otraSurte && await asegurarColumna(T.ventas, "SurteDesde", "SingleLineText") && await asegurarColumna(T.ventas, "Entrega", "LongText")) {
      await nocoPatch(T.ventas, { Id: nota.Id, SurteDesde: sucSurte,
        ...(dom ? {} : { Entrega: JSON.stringify({ estado: "pendiente", cobradaEn: normalizaSucursal(suc), desde: new Date().toISOString() }) }) })
    }

    // Cobrar con faltante no se pierde: queda escrito en la nota quién lo
    // autorizó y de qué producto, que es lo que después se revisa.
    const marca = faltan.length
      ? `[Sin stock, cobrado por ${forzadoPor || "sin identificar"}: ` +
        faltan.map(x => `${x.nombre} pedía ${x.pide}, había ${x.hay}`).join("; ") + "]"
      : ""

    await nocoPatch(T.ventas, {
      Id: parseInt(req.params.id),
      EstadoNota: "pagada",
      Estado: "pagada",
      Pagos_JSON: JSON.stringify(pagos ?? []),
      MetodoPago: pagos?.[0]?.metodo ?? nota.MetodoPago,
      FechaPago: new Date().toISOString(),
      ...(marca ? { Observaciones: [nota.Observaciones, marca].filter(Boolean).join(" ") } : {}),
    })
    // Se le lleva: queda en Pedidos Clientes. Si falla, el cobro ya está hecho
    // y se avisa para capturarlo a mano.
    let pedido = null
    if (dom) {
      try { pedido = Boolean(await pedidoDesdeNota(nota, dom, suc, sucSurte)) }
      catch (e) { console.warn("No se creó el pedido del cliente:", e.message); pedido = false }
    }
    res.json({ ok: true, faltantes: faltan, ...(dom ? { pedido } : {}) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Devoluciones y cambios ────────────────────────────
// Un ticket cobrado se puede devolver hasta 15 días después, por producto y
// cantidad. Siempre lo autoriza con su contraseña alguien de gerencia para
// arriba o a quien dirección le dio el permiso. Dos formas:
//   · dinero: regresa la mercancía y el efectivo sale de la caja de la
//     sucursal donde se devuelve (queda como gasto del turno, así cuadra el
//     corte). Con tarjeta o transferencia se anota y se devuelve por fuera.
//   · cambio: regresa la mercancía y queda un vale por ese monto para pagar
//     otros productos del mismo precio o mayor (de un vale no se da cambio).
// Todo queda en la columna Devoluciones de la nota, que nunca se borra.
const DIAS_DEVOLUCION = 15
const devolucionesDe = (n) => { const v = jsonDe(n?.Devoluciones, []); return Array.isArray(v) ? v : [] }
const lineasProducto = (items) => items.map((it, idx) => ({ it, idx })).filter(({ it }) => it && it.tipo !== "descuento")
// Lo que ya se devolvió de cada línea
const devueltoPorLinea = (n) => {
  const m = {}
  for (const d of devolucionesDe(n)) for (const l of d.lineas ?? []) m[l.idx] = (m[l.idx] ?? 0) + (Number(l.qty) || 0)
  return m
}
// El total cobrado ya trae descuentos e IVA: lo que se regresa de una línea
// es su parte proporcional del total, no su precio de lista.
function valorPorLinea(nota, items) {
  const lineas = lineasProducto(items)
  const bruto = lineas.reduce((s, { it }) => s + (Number(it.precio) || 0) * (Number(it.qty) || 0), 0)
  const factor = bruto > 0 ? (Number(nota.Total) || 0) / bruto : 0
  return (it) => (Number(it.precio) || 0) * factor
}
const diasDesde = (iso) => Math.floor((Date.now() - Date.parse(iso || 0)) / 86400e3)

async function regresarStock(item, qty, campo, detalle) {
  const sku = parseInt(item?.sku, 10)
  if (!sku || esLibre(item)) return
  const rows = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${sku})`)
  if (!rows.length) return
  const row = rows[0]
  const base = qty * (Number(item.factor ?? item.piezasPorUnidad) || 1)
  let niveles = { centro: {}, repostero: {}, bodega: {} }
  try { if (row.StockNiveles) niveles = JSON.parse(row.StockNiveles) } catch {}
  const k = campo.toLowerCase()
  const NIVEL_KEY = { paquete: "paq", bulto: "caja", caja: "caja", pieza: "pieza" }
  const nivelId = NIVEL_KEY[item.nivel] ?? item.nivel ?? "pieza"
  niveles[k] = { ...(niveles[k] ?? {}) }
  niveles[k][nivelId] = (niveles[k][nivelId] ?? 0) + qty
  await nocoPatch(T.stock, { Id: row.Id, [campo]: (row[campo] ?? 0) + base, Total: (row.Total ?? 0) + base, StockNiveles: JSON.stringify(niveles) })
  await nocoPost(T.movimientos, {
    Fecha: fechaNegocio(), Tipo: "Entrada", Producto_Codigo: sku, Descripcion: item.name ?? item.nombre ?? "",
    Sucursal: k, Cantidad: base, Observaciones: detalle,
  }).catch(() => {})
}

// Un vale es "V-<folio>-<n>": la n-ésima devolución de esa nota
const partesVale = (codigo) => {
  const m = String(codigo ?? "").trim().toUpperCase().match(/^V-(.+)-(\d+)$/)
  return m ? { folio: m[1], n: parseInt(m[2], 10) } : null
}
async function revisarVale(codigo, monto) {
  const p = partesVale(codigo)
  if (!p) return { error: "Escribe el código del vale (por ejemplo V-F-2026-0120-1)" }
  const [n] = await nocoGet(T.ventas, `&where=(Folio,eq,${p.folio})&limit=1`)
  const d = n && devolucionesDe(n)[p.n - 1]
  if (!d || d.modo !== "cambio" || !d.vale) return { error: `No encontré el vale ${codigo}` }
  if (d.vale.usadoEn) return { error: `El vale ${codigo} ya se usó en ${d.vale.usadoEn}` }
  if (diasDesde(d.momento) > DIAS_DEVOLUCION) return { error: `El vale ${codigo} ya venció (${DIAS_DEVOLUCION} días)` }
  if (Math.abs((Number(d.vale.monto) || 0) - monto) > 0.005) {
    return { error: `El vale ${codigo} es por ${pesos(d.vale.monto)}: se usa completo, en una compra del mismo precio o mayor` }
  }
  return { nota: n, idx: p.n - 1 }
}
async function marcarValeUsado({ nota, idx }, folioNuevo) {
  const lista = devolucionesDe(nota)
  lista[idx] = { ...lista[idx], vale: { ...lista[idx].vale, usadoEn: folioNuevo, usadoMomento: new Date().toISOString() } }
  await nocoPatch(T.ventas, { Id: nota.Id, Devoluciones: JSON.stringify(lista) })
}

// Buscar el ticket por folio (o escaneando su código)
app.get("/api/devoluciones/nota", exigeNivel("cajero"), async (req, res) => {
  const folio = String(req.query.folio ?? "").trim().toUpperCase()
  if (!folio) return res.status(400).json({ error: "Escribe o escanea el folio del ticket" })
  try {
    const [n] = await nocoGet(T.ventas, `&where=(Folio,eq,${folio})&limit=1`)
    if (!n) return res.status(404).json({ error: `No encontré el ticket ${folio}` })
    if (n.EstadoNota !== "pagada") return res.status(400).json({ error: `El ticket ${folio} no está cobrado (${n.EstadoNota})` })
    const items = jsonDe(n.Items_JSON, [])
    const valor = valorPorLinea(n, items)
    const devuelto = devueltoPorLinea(n)
    const dias = diasDesde(n.FechaPago || n.CreatedAt)
    res.json({
      id: n.Id, folio: n.Folio, sucursal: n.Sucursal, cliente: n.Cliente, vendedor: n.Vendedor,
      fechaPago: n.FechaPago || n.CreatedAt, dias, vencido: dias > DIAS_DEVOLUCION, diasMax: DIAS_DEVOLUCION,
      total: Number(n.Total) || 0, pagos: jsonDe(n.Pagos_JSON, []),
      lineas: lineasProducto(items).map(({ it, idx }) => ({
        idx, sku: it.sku, nombre: it.name ?? it.nombre, presLabel: it.presLabel ?? "",
        qty: Number(it.qty) || 0, devuelto: devuelto[idx] ?? 0, precio: dinero(valor(it)),
      })),
      devoluciones: devolucionesDe(n),
    })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/devoluciones", exigeNivel("cajero"), exigeSucursal(), async (req, res) => {
  const { notaId, lineas, modo, metodo, motivo, autoriza } = req.body ?? {}
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Elige en qué sucursal se recibe la devolución" })
  if (!["dinero", "cambio"].includes(modo)) return res.status(400).json({ error: "Elige si se regresa el dinero o es un cambio" })
  const razon = String(motivo ?? "").replace(/\s+/g, " ").trim().slice(0, 160)
  if (razon.length < 3) return res.status(400).json({ error: "Escribe el motivo de la devolución" })
  try {
    // Autorización: contraseña de alguien que puede autorizar
    const v = await verificarPersona(autoriza?.nombre, autoriza?.contrasena)
    if (!v.ok) return rechazoDeVerificacion(res, v)
    const puede = puedeAutorizarDevoluciones({ rol: v.fila.Rol, autorizaDevoluciones: v.fila.AutorizaDevoluciones === true || v.fila.AutorizaDevoluciones === 1 })
    if (!puede) return res.status(403).json({ error: `${v.fila.Nombre} no puede autorizar devoluciones: lo hace gerencia, dirección o quien tenga el permiso` })

    const [n] = await nocoGet(T.ventas, `&where=(Id,eq,${parseInt(notaId, 10)})&limit=1`)
    if (!n) return res.status(404).json({ error: "No encontré el ticket" })
    if (n.EstadoNota !== "pagada") return res.status(400).json({ error: "Ese ticket no está cobrado" })
    const dias = diasDesde(n.FechaPago || n.CreatedAt)
    if (dias > DIAS_DEVOLUCION) return res.status(400).json({ error: `Ese ticket tiene ${dias} días: las devoluciones son hasta ${DIAS_DEVOLUCION}` })

    const items = jsonDe(n.Items_JSON, [])
    const valor = valorPorLinea(n, items)
    const devuelto = devueltoPorLinea(n)
    const elegidas = []
    for (const l of Array.isArray(lineas) ? lineas : []) {
      const idx = parseInt(l?.idx, 10), qty = Math.round((Number(l?.qty) || 0) * 1000) / 1000
      const it = items[idx]
      if (!it || it.tipo === "descuento" || !(qty > 0)) continue
      const queda = (Number(it.qty) || 0) - (devuelto[idx] ?? 0)
      if (qty > queda + 1e-9) return res.status(400).json({ error: `De «${it.name ?? it.nombre}» solo quedan ${queda} por devolver` })
      elegidas.push({ idx, it, qty })
    }
    if (!elegidas.length) return res.status(400).json({ error: "Elige qué productos se devuelven" })

    const monto = dinero(elegidas.reduce((s, { it, qty }) => s + valor(it) * qty, 0))
    const lista = devolucionesDe(n)
    const numero = lista.length + 1
    const campo = columnaSucursal(sucursal)
    // Todo lo que puede decir que no, antes de mover inventario o dinero
    const metodoDev = ["Efectivo", "Tarjeta", "Transferencia"].includes(metodo) ? metodo : "Efectivo"
    const turno = modo === "dinero" && metodoDev === "Efectivo" ? await turnoActual(sucursal) : null
    if (modo === "dinero" && metodoDev === "Efectivo" && !turno) {
      return res.status(400).json({ error: "Para regresar efectivo la caja de esta sucursal tiene que estar abierta" })
    }
    if (!(await asegurarColumna(T.ventas, "Devoluciones", "LongText"))) {
      return res.status(500).json({ error: "No se pudo preparar la columna Devoluciones en NocoDB" })
    }
    for (const { it, qty } of elegidas) await regresarStock(it, qty, campo, `Devolución ${n.Folio}`)

    const quien = quienEsCaja(req)
    const registro = {
      numero, momento: new Date().toISOString(), fecha: fechaNegocio(), hora: horaNegocio(),
      sucursal, por: quien.nombre, autorizo: v.fila.Nombre, motivo: razon, modo, monto,
      lineas: elegidas.map(({ idx, it, qty }) => ({ idx, sku: it.sku, nombre: it.name ?? it.nombre, presLabel: it.presLabel ?? "", qty, monto: dinero(valor(it) * qty) })),
    }
    if (modo === "dinero") {
      registro.metodo = metodoDev
      if (metodoDev === "Efectivo") {
        // Sale del cajón de esta sucursal: como gasto del turno abierto
        const id = await tablaCaja("gastos")
        const g = await nocoPost(id, {
          TurnoId: turno.Id, Sucursal: sucursal, Fecha: fechaNegocio(), Hora: new Date().toISOString(),
          Concepto: `Devolución ${n.Folio}`, Detalle: `${razon} · autorizó ${v.fila.Nombre}`.slice(0, 140),
          Monto: monto, Por: quien.nombre, PorEmail: quien.email, Anulado: false,
        })
        registro.gastoId = g.Id
      }
    } else {
      registro.vale = { codigo: `V-${n.Folio}-${numero}`, monto }
    }
    lista.push(registro)
    await nocoPatch(T.ventas, { Id: n.Id, Devoluciones: JSON.stringify(lista) })
    console.log(`Devolución ${n.Folio} #${numero} · ${modo} ${pesos(monto)} · ${sucursal} · autorizó ${v.fila.Nombre}`)
    res.json({ ok: true, devolucion: registro })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Entregas desde otra sucursal ──────────────────────
// Se cobró en una sucursal y la mercancía sale de otra: a la que surte le
// aparece aquí hasta que marca que ya se entregó.
app.get("/api/entregas", exigeNivel("vendedor"), async (req, res) => {
  const sucursal = normalizaSucursal(req.query.sucursal)
  try {
    if (!(await asegurarColumna(T.ventas, "SurteDesde", "SingleLineText"))) return res.json([])
    const filas = await nocoGet(T.ventas, sucursal ? `&where=(SurteDesde,eq,${sucursal})&sort=-Id&limit=200` : "&where=(SurteDesde,isnotblank)&sort=-Id&limit=200")
    const todas = req.query.todas === "1"
    res.json(filas
      .map(n => ({ id: n.Id, folio: n.Folio, cliente: n.Cliente, cobradaEn: n.Sucursal, surte: n.SurteDesde,
        total: Number(n.Total) || 0, fechaPago: n.FechaPago, observaciones: n.Observaciones ?? "",
        items: jsonDe(n.Items_JSON, []).filter(i => i && i.tipo !== "descuento").map(i => ({ nombre: i.name ?? i.nombre, presLabel: i.presLabel ?? "", qty: i.qty })),
        entrega: jsonDe(n.Entrega, {}) }))
      .filter(e => todas || e.entrega?.estado === "pendiente"))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/entregas/:id", exigeNivel("vendedor"), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  try {
    const [n] = await nocoGet(T.ventas, `&where=(Id,eq,${id})&limit=1`)
    if (!n) return res.status(404).json({ error: "No encontré la nota" })
    const e = jsonDe(n.Entrega, {})
    if (e.estado === "entregada") return res.json({ ok: true, entrega: e })
    const quien = quienEsCaja(req)
    const lleva = String(req.body?.lleva ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
    const nueva = { ...e, estado: "entregada", entrego: quien.nombre, lleva, hasta: new Date().toISOString(), hora: horaNegocio(), fecha: fechaNegocio() }
    await nocoPatch(T.ventas, { Id: id, Entrega: JSON.stringify(nueva) })
    res.json({ ok: true, entrega: nueva })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Flujo de efectivo: turnos de caja y gastos ─────────
// Cada sucursal abre su caja al empezar el día (fondo inicial), hace cortes
// al cambiar de personal y cierra al final. Todo queda guardado: es la
// bitácora que dirección consulta sin límite de tiempo.
//   Turnos de caja: un renglón por turno (apertura → corte o cierre).
//   Gastos de caja: efectivo que sale del cajón (comida, limpieza…); se
//   descuenta solo en el siguiente corte.
// Las tablas se crean solas en la misma base de NocoDB si no existen.
const TABLAS_CAJA = {
  turnos: {
    titulo: "TurnosCaja", env: "NOCO_TABLE_TURNOS_CAJA",
    columnas: [
      ["Sucursal", "SingleLineText"], ["Fecha", "SingleLineText"], ["Estado", "SingleLineText"],
      ["AbrioPor", "SingleLineText"], ["AbrioEmail", "SingleLineText"], ["AbrioHora", "SingleLineText"],
      ["FondoInicial", "Decimal"], ["FondoDetalle", "LongText"],
      ["Corte", "LongText"], ["TipoCierre", "SingleLineText"],
      ["CerroPor", "SingleLineText"], ["CerroEmail", "SingleLineText"], ["RecibioPor", "SingleLineText"], ["CerroHora", "SingleLineText"],
      ["Retirado", "Decimal"], ["MonedasCaja", "Decimal"], ["MonedasCajon", "Decimal"],
      ["BilletesDejados", "LongText"], ["TotalDejado", "Decimal"], ["TotalGastos", "Decimal"],
      ["EfectivoCobrado", "Decimal"], ["EfectivoEsperado", "Decimal"], ["Diferencia", "Decimal"],
      ["EntroDespues", "Decimal"], ["Notas", "LongText"],
    ],
  },
  gastos: {
    titulo: "GastosCaja", env: "NOCO_TABLE_GASTOS_CAJA",
    columnas: [
      ["TurnoId", "Number"], ["Sucursal", "SingleLineText"], ["Fecha", "SingleLineText"], ["Hora", "SingleLineText"],
      ["Concepto", "SingleLineText"], ["Detalle", "SingleLineText"], ["Monto", "Decimal"],
      ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"], ["Anulado", "Checkbox"], ["AnuladoPor", "SingleLineText"],
    ],
  },
}
const tablaCajaLista = new Map()   // clave → id de tabla (o promesa en curso)

const nocoMeta = async (ruta, opciones = {}) => {
  const r = await fetch(`${NOCO_URL}/api/v2/meta/${ruta}`, {
    ...opciones, headers: { "xc-token": NOCO_TOKEN, "Content-Type": "application/json", ...(opciones.headers ?? {}) },
  })
  const texto = await r.text()
  let datos = null
  try { datos = texto ? JSON.parse(texto) : null } catch { datos = texto }
  if (!r.ok) throw new Error(`NocoDB meta ${r.status}: ${typeof datos === "string" ? datos : JSON.stringify(datos)}`.slice(0, 300))
  return datos
}

async function tablaCaja(clave) {
  if (tablaCajaLista.has(clave)) return tablaCajaLista.get(clave)
  const def = TABLAS_CAJA[clave]
  const tarea = (async () => {
    let id = process.env[def.env]
    if (!id) {
      const { base_id } = await nocoMeta(`tables/${T.ventas}`)
      const lista = (await nocoMeta(`bases/${base_id}/tables`))?.list ?? []
      id = lista.find(t => t.title === def.titulo || t.table_name === def.titulo)?.id
      if (!id) {
        const columnas = def.columnas.map(([title, uidt]) => ({ title, column_name: title, uidt }))
        let creada
        try {
          creada = await nocoMeta(`bases/${base_id}/tables`, { method: "POST", body: JSON.stringify({ table_name: def.titulo, title: def.titulo, columns: columnas }) })
        } catch (err) {
          // Algunas versiones piden la llave primaria explícita
          console.warn(`Reintentando crear ${def.titulo} con Id: ${err.message}`)
          creada = await nocoMeta(`bases/${base_id}/tables`, { method: "POST", body: JSON.stringify({ table_name: def.titulo, title: def.titulo, columns: [{ title: "Id", column_name: "id", uidt: "ID" }, ...columnas] }) })
        }
        id = creada.id
        console.log(`Tabla ${def.titulo} creada en NocoDB (${id})`)
      }
    }
    // Si la tabla ya existía, que no le falte ninguna columna
    for (const [titulo, uidt] of def.columnas) await asegurarColumna(id, titulo, uidt)
    return id
  })()
  tablaCajaLista.set(clave, tarea)
  try { return await tarea } catch (err) { tablaCajaLista.delete(clave); throw err }
}

const BILLETES = [1000, 500, 200, 100, 50, 20]
const dinero = (n) => Math.round((Number(n) || 0) * 100) / 100
const jsonDe = (v, def) => { if (v && typeof v === "object") return v; try { return v ? JSON.parse(v) : def } catch { return def } }
// { "1000": 2, "200": 3 } → solo denominaciones válidas y cantidades enteras ≥ 0
const limpiarBilletes = (b) => Object.fromEntries(BILLETES.map(d => [String(d), Math.max(0, parseInt(b?.[d] ?? b?.[String(d)], 10) || 0)]).filter(([, n]) => n > 0))
const sumaBilletes = (b) => Object.entries(limpiarBilletes(b)).reduce((s, [d, n]) => s + Number(d) * n, 0)

// Efectivo que de verdad entró por una nota: lo pagado en efectivo menos el
// cambio. Si se combinó con tarjeta o transferencia, lo demás cubre primero.
function efectivoDeNota(n) {
  const pagos = jsonDe(n.Pagos_JSON, [])
  const total = Number(n.Total) || 0
  const ef = pagos.filter(p => String(p?.metodo ?? "").toLowerCase() === "efectivo").reduce((s, p) => s + (Number(p.monto) || 0), 0)
  const otros = pagos.filter(p => String(p?.metodo ?? "").toLowerCase() !== "efectivo").reduce((s, p) => s + (Number(p.monto) || 0), 0)
  return dinero(Math.max(0, Math.min(ef, total - otros)))
}

// Efectivo cobrado en una sucursal entre dos momentos (ISO)
async function efectivoCobrado(sucursal, desde, hasta = null) {
  const notas = await nocoGet(T.ventas, `&where=(EstadoNota,eq,pagada)&fields=Id,Folio,Sucursal,Total,Pagos_JSON,FechaPago`)
  const d = desde ? new Date(desde).getTime() : 0
  const h = hasta ? new Date(hasta).getTime() : Infinity
  let total = 0, notasN = 0
  for (const n of notas) {
    if (normalizaSucursal(n.Sucursal) !== sucursal || !n.FechaPago) continue
    const t = new Date(n.FechaPago).getTime()
    if (!(t >= d && t < h)) continue
    const e = efectivoDeNota(n)
    if (e > 0) { total += e; notasN++ }
  }
  return { total: dinero(total), notas: notasN }
}

const turnoPublico = (t) => t && ({
  id: t.Id, sucursal: t.Sucursal, fecha: t.Fecha, estado: t.Estado,
  abrioPor: t.AbrioPor, abrioHora: t.AbrioHora, fondoInicial: dinero(t.FondoInicial), fondoDetalle: jsonDe(t.FondoDetalle, {}),
  corte: jsonDe(t.Corte, null), tipoCierre: t.TipoCierre || null,
  cerroPor: t.CerroPor || null, recibioPor: t.RecibioPor || null, cerroHora: t.CerroHora || null,
  retirado: dinero(t.Retirado), monedasCaja: dinero(t.MonedasCaja), monedasCajon: dinero(t.MonedasCajon),
  billetesDejados: jsonDe(t.BilletesDejados, {}), totalDejado: dinero(t.TotalDejado), totalGastos: dinero(t.TotalGastos),
  efectivoCobrado: dinero(t.EfectivoCobrado), efectivoEsperado: dinero(t.EfectivoEsperado), diferencia: dinero(t.Diferencia),
  entroDespues: dinero(t.EntroDespues),
})
const gastoPublico = (g) => ({
  id: g.Id, turnoId: g.TurnoId || null, sucursal: g.Sucursal, fecha: g.Fecha, hora: g.Hora,
  concepto: g.Concepto, detalle: g.Detalle || "", monto: dinero(g.Monto), por: g.Por || "", anulado: !!g.Anulado, anuladoPor: g.AnuladoPor || "",
})

const sucursalDe = (req) => normalizaSucursal(req.query?.sucursal ?? req.body?.sucursal)
const quienEsCaja = (req) => ({ nombre: req.usuario?.nombre || req.body?.por || "", email: req.usuario?.email || "" })

// Turno abierto (o en corte) de la sucursal; el más reciente si hubiera dos
async function turnoActual(sucursal) {
  const id = await tablaCaja("turnos")
  const filas = await nocoGet(id, `&where=(Sucursal,eq,${sucursal})`)
  return filas.filter(t => t.Estado === "abierto" || t.Estado === "en_corte")
    .sort((a, b) => String(b.AbrioHora).localeCompare(String(a.AbrioHora)))[0] ?? null
}
async function ultimoCerrado(sucursal) {
  const id = await tablaCaja("turnos")
  const filas = await nocoGet(id, `&where=(Sucursal,eq,${sucursal})~and(Estado,eq,cerrado)`)
  return filas.sort((a, b) => String(b.CerroHora).localeCompare(String(a.CerroHora)))[0] ?? null
}
async function gastosEntre(sucursal, desde, hasta = null) {
  const id = await tablaCaja("gastos")
  const filas = await nocoGet(id, `&where=(Sucursal,eq,${sucursal})`)
  const d = desde ? new Date(desde).getTime() : 0
  const h = hasta ? new Date(hasta).getTime() : Infinity
  return filas.filter(g => { const t = new Date(g.Hora).getTime(); return t >= d && t < h })
    .sort((a, b) => String(a.Hora).localeCompare(String(b.Hora)))
}

const inicioDelDia = (fecha) => new Date(`${fecha}T00:00:00${HAY_HUSOS ? "-06:00" : "Z"}`).toISOString()
const finDelDia = (fecha) => new Date(new Date(inicioDelDia(fecha)).getTime() + 86_400_000).toISOString()

// Lo que debería haber en el cajón ahora: fondo + efectivo cobrado − gastos
async function resumenTurno(sucursal, turno, hasta = null) {
  const desde = turno?.AbrioHora ?? inicioDelDia(fechaNegocio())
  const corte = turno?.Estado === "en_corte" ? corteDe(turno) : null
  const hastaCobro = hasta ?? corte?.desde ?? null
  const [cobrado, gastos] = await Promise.all([efectivoCobrado(sucursal, desde, hastaCobro), gastosDeTurno(sucursal, turno, desde, hasta)])
  const vivos = gastos.filter(g => !g.Anulado)
  const totalGastos = dinero(vivos.reduce((s, g) => s + (Number(g.Monto) || 0), 0))
  const fondo = dinero(turno?.FondoInicial)
  const r = {
    desde, fondoInicial: fondo,
    efectivoCobrado: cobrado.total, notasEfectivo: cobrado.notas,
    totalGastos, gastos: gastos.map(gastoPublico),
    efectivoEsperado: dinero(fondo + cobrado.total - totalGastos),
  }
  if (corte) {
    r.entroDespues = (await efectivoCobrado(sucursal, corte.desde)).total
    r.dejado = dejadoDe(corte)
    r.contado = dinero(r.dejado + (Number(corte.retirado) || 0))
    r.diferencia = dinero(r.contado - r.efectivoEsperado)
  }
  return r
}

// Los gastos van con el turno en que se registraron (un gasto anotado durante
// el corte es del turno que se está entregando). Los que no tienen turno
// (antes de abrir) se toman por hora.
async function gastosDeTurno(sucursal, turno, desde, hasta = null) {
  const id = await tablaCaja("gastos")
  const filas = await nocoGet(id, `&where=(Sucursal,eq,${sucursal})`)
  const d = desde ? new Date(desde).getTime() : 0
  const h = hasta ? new Date(hasta).getTime() : Infinity
  const enVentana = (g) => { const t = new Date(g.Hora).getTime(); return t >= d && t < h }
  return filas
    .filter(g => turno && g.TurnoId ? Number(g.TurnoId) === Number(turno.Id) : enVentana(g))
    .sort((a, b) => String(a.Hora).localeCompare(String(b.Hora)))
}

// Estado de la caja de una sucursal: turno en curso, resumen y lo que dejó
// el último cierre (lo que verá la bienvenida del día). El esperado solo lo
// ven gerencia y dirección; al cajero no se le muestra.
app.get("/api/efectivo/turno", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  try {
    const [turno, anterior] = await Promise.all([turnoActual(sucursal), ultimoCerrado(sucursal)])
    const resumen = await resumenTurno(sucursal, turno)
    const veEsperado = !req.usuario || nivelDe(req.usuario.rol) >= NIVEL_ROL.gerente
    if (!veEsperado) { delete resumen.efectivoCobrado; delete resumen.efectivoEsperado; delete resumen.notasEfectivo; delete resumen.diferencia }
    const hoy = fechaNegocio()
    res.json({
      sucursal, hoy,
      turno: turnoPublico(turno), resumen, veEsperado,
      // abierta: hay caja de hoy · pendiente: quedó abierta la de otro día ·
      // cerradaHoy: ya se abrió y se cerró hoy (no se vuelve a dar la bienvenida)
      abierta: Boolean(turno && turno.Fecha === hoy),
      pendiente: Boolean(turno && turno.Fecha !== hoy),
      cerradaHoy: Boolean(!turno && anterior?.Fecha === hoy),
      ultimoCierre: anterior ? { fecha: anterior.Fecha, hora: anterior.CerroHora, por: anterior.CerroPor, totalDejado: dinero(anterior.TotalDejado), tipo: anterior.TipoCierre } : null,
    })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Gastos: efectivo que sale del cajón. Se ligan al turno abierto si hay uno;
// el corte los toma por sucursal y hora, así que también cuentan sin turno.
app.get("/api/efectivo/gastos", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  const fecha = String(req.query.fecha || fechaNegocio())
  try {
    const id = await tablaCaja("gastos")
    const filas = await nocoGet(id, `&where=(Sucursal,eq,${sucursal})~and(Fecha,eq,${fecha})`)
    res.json(filas.sort((a, b) => String(a.Hora).localeCompare(String(b.Hora))).map(gastoPublico))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/efectivo/gastos", exigeNivel("cajero"), exigeSucursal(), async (req, res) => {
  const sucursal = sucursalDe(req)
  const concepto = String(req.body?.concepto ?? "").replace(/\s+/g, " ").trim().slice(0, 60)
  const detalle = String(req.body?.detalle ?? "").replace(/\s+/g, " ").trim().slice(0, 140)
  const monto = dinero(req.body?.monto)
  if (!sucursal) return res.status(400).json({ error: "Elige la sucursal" })
  if (concepto.length < 2) return res.status(400).json({ error: "Escribe en qué se gastó" })
  if (!(monto > 0)) return res.status(400).json({ error: "El monto tiene que ser mayor a 0" })
  if (monto > 50000) return res.status(400).json({ error: "Ese monto parece un error; revísalo" })
  try {
    const id = await tablaCaja("gastos")
    const turno = await turnoActual(sucursal)
    const quien = quienEsCaja(req)
    const fila = await nocoPost(id, {
      TurnoId: turno?.Id ?? null, Sucursal: sucursal, Fecha: fechaNegocio(), Hora: new Date().toISOString(),
      Concepto: concepto, Detalle: detalle, Monto: monto, Por: quien.nombre, PorEmail: quien.email, Anulado: false,
    })
    const [g] = await nocoGet(id, `&where=(Id,eq,${fila.Id})`)
    res.json(gastoPublico(g ?? { Id: fila.Id, Sucursal: sucursal, Concepto: concepto, Detalle: detalle, Monto: monto, Por: quien.nombre }))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Anular (no borrar): gerencia, o quien lo registró el mismo día
app.patch("/api/efectivo/gastos/:id/anular", exigeNivel("cajero"), async (req, res) => {
  try {
    const id = await tablaCaja("gastos")
    const [g] = await nocoGet(id, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!g) return res.status(404).json({ error: "No encontré ese gasto" })
    const esGerencia = !req.usuario || nivelDe(req.usuario.rol) >= NIVEL_ROL.gerente
    const esSuyo = req.usuario?.email && g.PorEmail === req.usuario.email && g.Fecha === fechaNegocio()
    if (!esGerencia && !esSuyo) return res.status(403).json({ error: "Solo gerencia o quien lo registró (el mismo día) puede anularlo" })
    await nocoPatch(id, { Id: g.Id, Anulado: true, AnuladoPor: quienEsCaja(req).nombre })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Apertura del día ───────────────────────────────────
// Con cuánto empieza la caja. Puede venir solo el total o el conteo por
// billete; si viene el conteo, manda el conteo (el total se calcula aquí).
function fondoDe(body) {
  const det = body?.detalle
  if (det && typeof det === "object") {
    const billetes = limpiarBilletes(det.billetes)
    const monedas = Math.max(0, dinero(det.monedas))
    return { total: dinero(sumaBilletes(billetes) + monedas), detalle: { billetes, monedas } }
  }
  return { total: dinero(body?.fondoInicial), detalle: null }
}

app.post("/api/efectivo/abrir", exigeNivel("cajero"), exigeSucursal(), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Elige la sucursal" })
  const { total, detalle } = fondoDe(req.body)
  if (!(total >= 0) || total > 200000) return res.status(400).json({ error: "Revisa con cuánto empiezas" })
  try {
    const id = await tablaCaja("turnos")
    const hoy = fechaNegocio()
    const actual = await turnoActual(sucursal)
    if (actual && actual.Fecha === hoy) {
      return res.status(409).json({ error: `La caja ya la abrió ${actual.AbrioPor || "alguien"} hoy`, turno: turnoPublico(actual) })
    }
    if (actual) {
      return res.status(409).json({ error: `La caja del ${actual.Fecha} no se cerró. Gerencia tiene que cerrarla primero.`, pendiente: turnoPublico(actual) })
    }
    const quien = quienEsCaja(req)
    const fila = await nocoPost(id, {
      Sucursal: sucursal, Fecha: hoy, Estado: "abierto",
      AbrioPor: quien.nombre, AbrioEmail: quien.email, AbrioHora: new Date().toISOString(),
      FondoInicial: total, FondoDetalle: detalle ? JSON.stringify(detalle) : "",
    })
    const [t] = await nocoGet(id, `&where=(Id,eq,${fila.Id})`)
    res.json({ ok: true, turno: turnoPublico(t ?? { Id: fila.Id, Sucursal: sucursal, Fecha: hoy, Estado: "abierto", AbrioPor: quien.nombre, FondoInicial: total }) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// La caja de un día anterior quedó abierta: antes de abrir la de hoy, alguien
// de gerencia o dirección la cierra con su contraseña. Se cierra sin contar
// (no hay quién cuente el efectivo de ayer); queda anotado para la bitácora.
app.post("/api/efectivo/cerrar-pendiente", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Elige la sucursal" })
  const { nombre, contrasena } = req.body ?? {}
  try {
    const v = await verificarPersona(nombre, contrasena)
    if (!v.ok) return rechazoDeVerificacion(res, v)
    if (nivelDe(v.fila.Rol) < NIVEL_ROL.gerente) return res.status(403).json({ error: "Lo tiene que autorizar gerencia o dirección" })
    const id = await tablaCaja("turnos")
    const actual = await turnoActual(sucursal)
    if (!actual || actual.Fecha === fechaNegocio()) return res.json({ ok: true, nada: true })
    const r = await resumenTurno(sucursal, actual, finDelDia(actual.Fecha))
    await nocoPatch(id, {
      Id: actual.Id, Estado: "cerrado", TipoCierre: "sin_cierre",
      CerroPor: v.fila.Nombre, CerroEmail: (v.fila.Gmail ?? "").toLowerCase(), CerroHora: new Date().toISOString(),
      TotalGastos: r.totalGastos, EfectivoCobrado: r.efectivoCobrado, EfectivoEsperado: r.efectivoEsperado,
      Notas: `No se cerró el ${actual.Fecha}. Lo cerró ${v.fila.Nombre} al abrir el día siguiente, sin contar el efectivo.`,
    })
    res.json({ ok: true, cerrado: actual.Fecha, por: v.fila.Nombre })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Corte de turno y cierre del día ────────────────────
// El corte vive en el turno (columna Corte, JSON) desde que alguien pulsa
// "Hacer corte": se guarda en el servidor con cada cambio, así que sobrevive
// a recargas y a cambiar de pantalla. Solo se termina con la contraseña de
// quien recibe (corte) o de quien cierra (cierre del día).
//
// Lo que se cobra después de empezar a contar ya no está en lo contado: es
// del turno siguiente ("entró después de contar"). Los gastos se quedan con
// el turno en que se anotaron.
const corteDe = (t) => jsonDe(t?.Corte, null)
const vacioOMonto = (v) => (v === "" || v === null || v === undefined) ? "" : Math.max(0, dinero(v))
const dejadoDe = (c) => dinero(sumaBilletes(c?.billetes) + (Number(c?.monedasCaja) || 0) + (Number(c?.monedasCajon) || 0))

function mezclarCorte(prev, body) {
  const c = { ...(prev ?? {}) }
  if (body.tipo !== undefined) c.tipo = body.tipo === "cierre" ? "cierre" : "corte"
  if (body.quien !== undefined) c.quien = String(body.quien ?? "").trim().slice(0, 80)
  for (const k of ["retirado", "monedasCaja", "monedasCajon"]) if (body[k] !== undefined) c[k] = vacioOMonto(body[k])
  if (body.billetes !== undefined) {
    c.billetes = Object.fromEntries(BILLETES.map(d => {
      const v = body.billetes?.[d] ?? body.billetes?.[String(d)]
      return [String(d), v === "" || v == null ? "" : Math.max(0, parseInt(v, 10) || 0)]
    }))
  }
  // Opcional: desglose de los billetes que se lleva (el total sigue en "retirado")
  if (body.billetesLlevados !== undefined) {
    c.billetesLlevados = body.billetesLlevados ? Object.fromEntries(BILLETES.map(d => {
      const v = body.billetesLlevados?.[d] ?? body.billetesLlevados?.[String(d)]
      return [String(d), v === "" || v == null ? "" : Math.max(0, parseInt(v, 10) || 0)]
    })) : null
  }
  if (body.notas !== undefined) c.notas = String(body.notas ?? "").slice(0, 300)
  c.actualizado = new Date().toISOString()
  return c
}

function faltaEnCorte(c) {
  if (!c?.quien) return "Elige quién hace el corte"
  if (c.retirado === "" || c.retirado == null) return "Escribe cuánto en billetes te llevas (0 si nada)"
  if (c.monedasCaja === "" || c.monedasCaja == null) return "Escribe las monedas en caja (0 si no hay)"
  if (c.monedasCajon === "" || c.monedasCajon == null) return "Escribe las monedas en cajón (0 si no hay)"
  // Basta con una denominación: las que se dejan vacías cuentan como 0
  // (a veces solo se dejan de $50 y $100)
  const contados = BILLETES.filter(d => c.billetes?.[d] !== "" && c.billetes?.[d] != null)
  if (!contados.length) return "Cuenta los billetes que se quedan (al menos una denominación; 0 si no se deja ninguno)"
  return null
}

const veEsperadoReq = (req) => !req.usuario || nivelDe(req.usuario.rol) >= NIVEL_ROL.gerente

async function estadoCorte(req, sucursal, turno) {
  const resumen = await resumenTurno(sucursal, turno)
  const ve = veEsperadoReq(req)
  if (!ve) { delete resumen.efectivoCobrado; delete resumen.efectivoEsperado; delete resumen.notasEfectivo; delete resumen.diferencia }
  return { sucursal, turno: turnoPublico(turno), corte: corteDe(turno), resumen, veEsperado: ve }
}

app.get("/api/efectivo/corte", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  try {
    const turno = await turnoActual(sucursal)
    if (!turno || turno.Estado !== "en_corte") return res.json({ sucursal, turno: turnoPublico(turno), corte: null })
    res.json(await estadoCorte(req, sucursal, turno))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/efectivo/corte/iniciar", exigeNivel("cajero"), exigeSucursal(), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Elige la sucursal" })
  try {
    const id = await tablaCaja("turnos")
    const turno = await turnoActual(sucursal)
    if (!turno) return res.status(400).json({ error: "La caja no está abierta" })
    if (turno.Estado === "en_corte") return res.json(await estadoCorte(req, sucursal, turno))
    const quien = quienEsCaja(req)
    const corte = mezclarCorte({
      desde: new Date().toISOString(), iniciadoPor: quien.nombre, iniciadoEmail: quien.email,
      retirado: "", monedasCaja: "", monedasCajon: "", billetes: Object.fromEntries(BILLETES.map(d => [String(d), ""])),
    }, { tipo: req.body?.tipo ?? "corte", quien: quien.nombre })
    await nocoPatch(id, { Id: turno.Id, Estado: "en_corte", Corte: JSON.stringify(corte) })
    const [t] = await nocoGet(id, `&where=(Id,eq,${turno.Id})`)
    res.json(await estadoCorte(req, sucursal, t))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Guardado automático mientras se cuenta
app.patch("/api/efectivo/corte", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  try {
    const id = await tablaCaja("turnos")
    const turno = await turnoActual(sucursal)
    if (!turno || turno.Estado !== "en_corte") return res.status(409).json({ error: "No hay un corte en curso" })
    const corte = mezclarCorte(corteDe(turno), req.body ?? {})
    await nocoPatch(id, { Id: turno.Id, Corte: JSON.stringify(corte) })
    res.json(await estadoCorte(req, sucursal, { ...turno, Corte: JSON.stringify(corte) }))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Cancelar un corte empezado: solo gerencia o dirección (si no, el corte se
// queda hasta que alguien lo reciba)
app.post("/api/efectivo/corte/cancelar", exigeNivel("gerente"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  try {
    const id = await tablaCaja("turnos")
    const turno = await turnoActual(sucursal)
    if (!turno || turno.Estado !== "en_corte") return res.json({ ok: true })
    await nocoPatch(id, { Id: turno.Id, Estado: "abierto", Corte: "" })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Terminar: corte (con la contraseña de quien recibe; se abre su turno y la
// sesión pasa a esa persona) o cierre del día (con la de quien cierra).
app.post("/api/efectivo/corte/finalizar", exigeNivel("cajero"), async (req, res) => {
  const sucursal = sucursalDe(req)
  if (!sucursal) return res.status(400).json({ error: "Falta la sucursal" })
  try {
    const id = await tablaCaja("turnos")
    const turno = await turnoActual(sucursal)
    if (!turno || turno.Estado !== "en_corte") return res.status(409).json({ error: "No hay un corte en curso" })
    const corte = corteDe(turno)
    const falta = faltaEnCorte(corte)
    if (falta) return res.status(400).json({ error: falta })
    const esCierre = corte.tipo === "cierre"

    const firmante = esCierre ? corte.quien : String(req.body?.recibe ?? "").trim()
    if (!firmante) return res.status(400).json({ error: "Elige quién recibe la caja" })
    const v = await verificarPersona(firmante, req.body?.contrasena)
    if (!v.ok) return rechazoDeVerificacion(res, v)
    if (!esCierre && nivelDe(v.fila.Rol) < NIVEL_ROL.cajero) return res.status(403).json({ error: `${v.fila.Nombre} no tiene acceso a caja` })

    const ahora = new Date().toISOString()
    const r = await resumenTurno(sucursal, turno)
    const entro = r.entroDespues ?? 0
    const dejado = r.dejado
    const retirado = dinero(corte.retirado)
    const final = { ...corte, terminado: ahora, firmo: v.fila.Nombre }
    await nocoPatch(id, {
      Id: turno.Id, Estado: "cerrado", TipoCierre: esCierre ? "cierre" : "corte",
      CerroPor: corte.quien, CerroEmail: quienEsCaja(req).email, RecibioPor: esCierre ? "" : v.fila.Nombre, CerroHora: ahora,
      Retirado: retirado, MonedasCaja: dinero(corte.monedasCaja), MonedasCajon: dinero(corte.monedasCajon),
      BilletesDejados: JSON.stringify(limpiarBilletes(corte.billetes)),
      // En el cierre lo que entró después también se queda en el cajón para mañana
      TotalDejado: esCierre ? dinero(dejado + entro) : dejado,
      TotalGastos: r.totalGastos, EfectivoCobrado: r.efectivoCobrado, EfectivoEsperado: r.efectivoEsperado,
      Diferencia: r.diferencia, EntroDespues: entro, Corte: JSON.stringify(final),
    })

    let nuevo = null
    if (!esCierre) {
      // El turno de quien recibe empieza cuando se empezó a contar: lo que se
      // cobró desde entonces ya es suyo
      const fila = await nocoPost(id, {
        Sucursal: sucursal, Fecha: fechaNegocio(), Estado: "abierto",
        AbrioPor: v.fila.Nombre, AbrioEmail: (v.fila.Gmail ?? "").toLowerCase(), AbrioHora: corte.desde,
        FondoInicial: dejado,
        FondoDetalle: JSON.stringify({ billetes: limpiarBilletes(corte.billetes), monedas: dinero((Number(corte.monedasCaja) || 0) + (Number(corte.monedasCajon) || 0)), deTurno: turno.Id, recibioDe: corte.quien }),
        Notas: `Recibió de ${corte.quien} en corte`,
      })
      ;[nuevo] = await nocoGet(id, `&where=(Id,eq,${fila.Id})`)
    }
    const [cerrado] = await nocoGet(id, `&where=(Id,eq,${turno.Id})`)
    const salida = turnoPublico(cerrado)
    // El esperado y la diferencia solo van al ticket del cierre del día
    if (!esCierre && !veEsperadoReq(req)) { delete salida.efectivoEsperado; delete salida.diferencia; delete salida.efectivoCobrado }
    const correo = (v.fila.Gmail ?? "").trim().toLowerCase()
    res.json({
      ok: true, tipo: esCierre ? "cierre" : "corte",
      cerrado: salida, corte: final, gastos: r.gastos.filter(g => !g.anulado),
      nuevo: turnoPublico(nuevo),
      // El relevo: la caja queda con la sesión de quien la recibió
      relevo: esCierre ? null : { sesion: v.sesion, user: usuarioPublico(v.fila, correo) },
    })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Bitácora de caja ───────────────────────────────────
// Quién abrió, quién hizo cortes, quién cerró. Caja ve el día de hoy de su
// sucursal; gerencia y dirección, cualquier fecha y sucursal (o todas).
app.get("/api/efectivo/bitacora", exigeNivel("cajero"), async (req, res) => {
  const ve = veEsperadoReq(req)
  const hoy = fechaNegocio()
  const fecha = ve ? String(req.query.fecha || hoy).slice(0, 10) : hoy
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: "Fecha inválida" })
  const pedida = String(req.query.sucursal ?? "").toLowerCase()
  const sucursal = ve && (!pedida || pedida === "todas") ? null : normalizaSucursal(pedida)
  if (!sucursal && !ve) return res.status(400).json({ error: "Elige la sucursal" })
  try {
    const [tid, gid] = await Promise.all([tablaCaja("turnos"), tablaCaja("gastos")])
    const filtroSuc = sucursal ? `~and(Sucursal,eq,${sucursal})` : ""
    const [turnos, gastos] = await Promise.all([
      nocoGet(tid, `&where=(Fecha,eq,${fecha})${filtroSuc}`),
      nocoGet(gid, `&where=(Fecha,eq,${fecha})${filtroSuc}`),
    ])
    const lista = turnos
      .sort((a, b) => String(a.AbrioHora).localeCompare(String(b.AbrioHora)))
      .map(t => {
        const p = turnoPublico(t)
        if (!ve) { delete p.efectivoEsperado; delete p.diferencia; delete p.efectivoCobrado }
        p.gastos = gastos.filter(g => Number(g.TurnoId) === Number(t.Id))
          .sort((a, b) => String(a.Hora).localeCompare(String(b.Hora))).map(gastoPublico)
        p.notas = t.Notas || ""
        return p
      })
    // Gastos anotados sin caja abierta (antes de abrir)
    const sueltos = gastos.filter(g => !g.TurnoId).map(gastoPublico)
    res.json({ fecha, hoy, sucursal: sucursal ?? "todas", veEsperado: ve, turnos: lista, gastosSinTurno: sueltos })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Sueldos: fichas, bonos/descuentos/adelantos, pagos y bitácora ─────────
// Solo dirección. Nada se borra: un empleado se da de baja, un movimiento o
// un pago se anulan con motivo, y todo lo que se hace queda en la bitácora con
// quién, cuándo y cómo estaba antes y después.
//   Sueldos:            una ficha por persona (sueldo por periodo, cada cuánto).
//   MovimientosSueldo:  bonos, descuentos y adelantos; quedan pendientes hasta
//                       que un pago los incluye (PagoId).
//   PagosSueldo:        lo que se le pagó a cada quien por un periodo.
//   BitacoraSueldos:    cada alta, cambio, baja, movimiento, pago y anulación.
Object.assign(TABLAS_CAJA, {
  sueldos: {
    titulo: "Sueldos", env: "NOCO_TABLE_SUELDOS",
    columnas: [
      ["Nombre", "SingleLineText"], ["EquipoId", "Number"], ["Puesto", "SingleLineText"], ["Sucursal", "SingleLineText"],
      ["Periodicidad", "SingleLineText"], ["Sueldo", "Decimal"], ["MetodoPago", "SingleLineText"],
      ["FechaIngreso", "SingleLineText"], ["Activo", "Checkbox"], ["FechaBaja", "SingleLineText"], ["MotivoBaja", "SingleLineText"],
      ["Notas", "LongText"],
    ],
  },
  movsSueldo: {
    titulo: "MovimientosSueldo", env: "NOCO_TABLE_MOVIMIENTOS_SUELDO",
    columnas: [
      ["EmpleadoId", "Number"], ["Empleado", "SingleLineText"], ["Tipo", "SingleLineText"], ["Concepto", "SingleLineText"],
      ["Monto", "Decimal"], ["Fecha", "SingleLineText"], ["PagoId", "Number"],
      ["Anulado", "Checkbox"], ["AnuladoPor", "SingleLineText"], ["MotivoAnulado", "SingleLineText"],
      ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
  pagosSueldo: {
    titulo: "PagosSueldo", env: "NOCO_TABLE_PAGOS_SUELDO",
    columnas: [
      ["Folio", "SingleLineText"], ["EmpleadoId", "Number"], ["Empleado", "SingleLineText"], ["Puesto", "SingleLineText"], ["Sucursal", "SingleLineText"],
      ["Desde", "SingleLineText"], ["Hasta", "SingleLineText"], ["Periodicidad", "SingleLineText"],
      ["Sueldo", "Decimal"], ["Bonos", "Decimal"], ["Descuentos", "Decimal"], ["Adelantos", "Decimal"], ["Total", "Decimal"],
      ["Metodo", "SingleLineText"], ["Referencia", "SingleLineText"], ["FechaPago", "SingleLineText"], ["Hora", "SingleLineText"],
      ["Detalle", "LongText"], ["Notas", "LongText"], ["GastoCajaId", "Number"], ["CajaSucursal", "SingleLineText"],
      ["Estado", "SingleLineText"], ["AnuladoPor", "SingleLineText"], ["MotivoAnulado", "SingleLineText"],
      ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
  bitacoraSueldos: {
    titulo: "BitacoraSueldos", env: "NOCO_TABLE_BITACORA_SUELDOS",
    columnas: [
      ["Momento", "SingleLineText"], ["Fecha", "SingleLineText"], ["Accion", "SingleLineText"],
      ["EmpleadoId", "Number"], ["Empleado", "SingleLineText"], ["Resumen", "LongText"],
      ["Antes", "LongText"], ["Despues", "LongText"], ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
})

const PERIODICIDADES = ["semanal", "quincenal", "mensual"]
const TIPOS_MOV = ["bono", "descuento", "adelanto"]
const METODOS_SUELDO = ["Efectivo", "Transferencia"]
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ""))
const texto = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n)

// Sueldos es lo más delicado del sistema: con sesión verificada solo entra
// dirección. Con el login viejo (sin Supabase) el servidor no sabe de quién es
// la sesión y deja pasar como en lo demás, pero la bitácora lo marca.
const exigeDireccionSueldos = (req, res, next) => {
  if (req.usuario) {
    if (nivelDe(req.usuario.rol) >= NIVEL_ROL.directivo) return next()
    return res.status(403).json({ error: "Solo dirección puede ver y mover sueldos" })
  }
  if (conSupabase()) return res.status(401).json({ error: "No autorizado" })
  next()
}
const autorSueldos = (req) => req.usuario
  ? { Por: req.usuario.nombre || req.usuario.email, PorEmail: req.usuario.email }
  : { Por: `${texto(req.body?.por, 60) || "Sin nombre"} (sesión sin verificar)`, PorEmail: "" }

const empleadoPublico = (e) => ({
  id: e.Id, nombre: e.Nombre ?? "", equipoId: Number(e.EquipoId) || null, puesto: e.Puesto ?? "",
  sucursal: e.Sucursal ?? "", periodicidad: e.Periodicidad || "semanal", sueldo: dinero(e.Sueldo),
  metodoPago: e.MetodoPago || "Efectivo", fechaIngreso: e.FechaIngreso ?? "",
  activo: e.Activo !== false && e.Activo !== 0, fechaBaja: e.FechaBaja ?? "", motivoBaja: e.MotivoBaja ?? "",
  notas: e.Notas ?? "", creado: e.CreatedAt ?? null,
})
const movPublico = (m) => ({
  id: m.Id, empleadoId: Number(m.EmpleadoId), empleado: m.Empleado ?? "", tipo: m.Tipo, concepto: m.Concepto ?? "",
  monto: dinero(m.Monto), fecha: m.Fecha ?? "", pagoId: Number(m.PagoId) || null,
  anulado: m.Anulado === true || m.Anulado === 1, anuladoPor: m.AnuladoPor ?? "", motivoAnulado: m.MotivoAnulado ?? "",
  por: m.Por ?? "", creado: m.CreatedAt ?? null,
})
const pagoPublico = (p) => ({
  id: p.Id, folio: p.Folio || `N-${String(p.Id).padStart(4, "0")}`, empleadoId: Number(p.EmpleadoId), empleado: p.Empleado ?? "",
  puesto: p.Puesto ?? "", sucursal: p.Sucursal ?? "", desde: p.Desde ?? "", hasta: p.Hasta ?? "", periodicidad: p.Periodicidad ?? "",
  sueldo: dinero(p.Sueldo), bonos: dinero(p.Bonos), descuentos: dinero(p.Descuentos), adelantos: dinero(p.Adelantos), total: dinero(p.Total),
  metodo: p.Metodo ?? "", referencia: p.Referencia ?? "", fechaPago: p.FechaPago ?? "", hora: p.Hora ?? "",
  detalle: jsonDe(p.Detalle, []), notas: p.Notas ?? "", gastoCajaId: Number(p.GastoCajaId) || null, cajaSucursal: p.CajaSucursal ?? "",
  estado: p.Estado || "pagado", anuladoPor: p.AnuladoPor ?? "", motivoAnulado: p.MotivoAnulado ?? "",
  por: p.Por ?? "", creado: p.CreatedAt ?? null,
})
const bitacoraPublica = (b) => ({
  id: b.Id, momento: b.Momento ?? b.CreatedAt ?? "", fecha: b.Fecha ?? "", accion: b.Accion ?? "",
  empleadoId: Number(b.EmpleadoId) || null, empleado: b.Empleado ?? "", resumen: b.Resumen ?? "",
  antes: jsonDe(b.Antes, null), despues: jsonDe(b.Despues, null), por: b.Por ?? "", porEmail: b.PorEmail ?? "",
})

// Una línea en la bitácora. Si no se pudo escribir, la petición responde con
// error para que se note: un cambio de sueldo sin rastro no puede pasar callado.
async function anotarSueldos(req, { accion, empleado, resumen, antes = null, despues = null }) {
  const id = await tablaCaja("bitacoraSueldos")
  await nocoPost(id, {
    Momento: new Date().toISOString(), Fecha: fechaNegocio(), Accion: accion,
    EmpleadoId: empleado?.Id ?? empleado?.id ?? null, Empleado: empleado?.Nombre ?? empleado?.nombre ?? "",
    Resumen: resumen, Antes: antes ? JSON.stringify(antes) : "", Despues: despues ? JSON.stringify(despues) : "",
    ...autorSueldos(req),
  })
}

// Solo lo que cambió, con nombres que se entienden en la bitácora
const CAMPOS_FICHA = { nombre: "Nombre", puesto: "Puesto", sucursal: "Sucursal", periodicidad: "Cada cuándo",
  sueldo: "Sueldo", metodoPago: "Forma de pago", fechaIngreso: "Ingreso", notas: "Notas", activo: "Activo", equipoId: "Cuenta en Equipo" }
const diferencias = (a, b) => {
  const antes = {}, despues = {}
  // Solo lo que trae la ficha nueva: "activo" va por baja/reactivación
  for (const k of Object.keys(CAMPOS_FICHA)) if (k in b && JSON.stringify(a[k] ?? "") !== JSON.stringify(b[k] ?? "")) { antes[k] = a[k]; despues[k] = b[k] }
  return { antes, despues, campos: Object.keys(antes).map(k => CAMPOS_FICHA[k]) }
}

function fichaDesdeBody(b, previa = {}) {
  const f = {
    nombre: texto(b.nombre ?? previa.nombre, 80), puesto: texto(b.puesto ?? previa.puesto, 60),
    sucursal: normalizaSucursal(b.sucursal ?? previa.sucursal) || "",
    periodicidad: PERIODICIDADES.includes(b.periodicidad) ? b.periodicidad : (previa.periodicidad || "semanal"),
    sueldo: b.sueldo !== undefined ? dinero(b.sueldo) : dinero(previa.sueldo),
    metodoPago: METODOS_SUELDO.includes(b.metodoPago) ? b.metodoPago : (previa.metodoPago || "Efectivo"),
    fechaIngreso: esFecha(b.fechaIngreso) ? b.fechaIngreso : (b.fechaIngreso === "" ? "" : (previa.fechaIngreso || "")),
    notas: String(b.notas ?? previa.notas ?? "").trim().slice(0, 600),
    equipoId: b.equipoId !== undefined ? (Number(b.equipoId) || null) : (previa.equipoId ?? null),
  }
  if (f.nombre.length < 2) throw Object.assign(new Error("Escribe el nombre del empleado"), { status: 400 })
  if (!(f.sueldo >= 0) || f.sueldo > 200000) throw Object.assign(new Error("Revisa el sueldo: tiene que ser un monto válido"), { status: 400 })
  return f
}
const filaFicha = (f) => ({
  Nombre: f.nombre, Puesto: f.puesto, Sucursal: f.sucursal, Periodicidad: f.periodicidad, Sueldo: f.sueldo,
  MetodoPago: f.metodoPago, FechaIngreso: f.fechaIngreso, Notas: f.notas, EquipoId: f.equipoId,
})
const fallaSueldos = (res, err) => res.status(err.status || 500).json({ error: err.message })

app.get("/api/sueldos", exigeDireccionSueldos, async (req, res) => {
  try {
    const [te, tm, tp] = await Promise.all([tablaCaja("sueldos"), tablaCaja("movsSueldo"), tablaCaja("pagosSueldo")])
    const [e, m, p] = await Promise.all([nocoGet(te, "&sort=Nombre"), nocoGet(tm, "&sort=-Id"), nocoGet(tp, "&sort=-Id")])
    res.json({ hoy: fechaNegocio(), empleados: e.map(empleadoPublico), movimientos: m.map(movPublico), pagos: p.map(pagoPublico) })
  } catch (err) { fallaSueldos(res, err) }
})

app.post("/api/sueldos/empleados", exigeDireccionSueldos, async (req, res) => {
  try {
    const f = fichaDesdeBody(req.body ?? {})
    const id = await tablaCaja("sueldos")
    const todas = (await nocoGet(id, "")).map(empleadoPublico)
    if (f.equipoId && todas.some(x => x.equipoId === f.equipoId && x.activo))
      return res.status(409).json({ error: "Esa persona ya tiene su ficha de sueldo" })
    if (!f.equipoId && todas.some(x => x.activo && x.nombre.toLowerCase() === f.nombre.toLowerCase()))
      return res.status(409).json({ error: `Ya hay una ficha activa a nombre de ${f.nombre}` })
    const r = await nocoPost(id, { ...filaFicha(f), Activo: true })
    const nuevo = { ...f, activo: true }
    await anotarSueldos(req, { accion: "alta", empleado: { Id: r.Id, Nombre: f.nombre },
      resumen: `Alta con sueldo ${f.periodicidad} de $${f.sueldo.toFixed(2)}`, despues: nuevo })
    res.json({ ok: true, id: r.Id })
  } catch (err) { fallaSueldos(res, err) }
})

app.patch("/api/sueldos/empleados/:id", exigeDireccionSueldos, async (req, res) => {
  try {
    const id = await tablaCaja("sueldos")
    const [fila] = await nocoGet(id, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!fila) return res.status(404).json({ error: "No encontré esa ficha" })
    const previa = empleadoPublico(fila)
    const b = req.body ?? {}
    // Baja y reactivación van aparte: llevan motivo y fecha
    if (b.activo === false || b.activo === true) {
      if (b.activo === previa.activo) return res.json({ ok: true })
      const motivo = texto(b.motivo, 140)
      if (!b.activo && motivo.length < 3) return res.status(400).json({ error: "Escribe el motivo de la baja" })
      await nocoPatch(id, { Id: fila.Id, Activo: b.activo, FechaBaja: b.activo ? "" : fechaNegocio(), MotivoBaja: b.activo ? "" : motivo })
      await anotarSueldos(req, { accion: b.activo ? "reactivacion" : "baja", empleado: fila,
        resumen: b.activo ? "Se reactivó la ficha" : `Baja: ${motivo}`,
        antes: { activo: previa.activo }, despues: { activo: b.activo, ...(b.activo ? {} : { motivoBaja: motivo }) } })
      return res.json({ ok: true })
    }
    const f = fichaDesdeBody(b, previa)
    const d = diferencias(previa, f)
    if (!d.campos.length) return res.json({ ok: true, sinCambios: true })
    await nocoPatch(id, { Id: fila.Id, ...filaFicha(f) })
    const resumen = d.antes.sueldo !== undefined
      ? `Sueldo de $${previa.sueldo.toFixed(2)} a $${f.sueldo.toFixed(2)}${d.campos.length > 1 ? ` · también: ${d.campos.filter(c => c !== "Sueldo").join(", ")}` : ""}`
      : `Cambió: ${d.campos.join(", ")}`
    await anotarSueldos(req, { accion: "edicion", empleado: fila, resumen, antes: d.antes, despues: d.despues })
    res.json({ ok: true })
  } catch (err) { fallaSueldos(res, err) }
})

app.post("/api/sueldos/movimientos", exigeDireccionSueldos, async (req, res) => {
  try {
    const b = req.body ?? {}
    const tipo = TIPOS_MOV.includes(b.tipo) ? b.tipo : null
    const monto = dinero(b.monto)
    const concepto = texto(b.concepto, 100)
    const fecha = esFecha(b.fecha) ? b.fecha : fechaNegocio()
    if (!tipo) return res.status(400).json({ error: "Elige si es bono, descuento o adelanto" })
    if (!(monto > 0) || monto > 200000) return res.status(400).json({ error: "El monto tiene que ser mayor a 0" })
    if (concepto.length < 2) return res.status(400).json({ error: "Escribe el concepto (p. ej. «falta del lunes», «bono de ventas»)" })
    const te = await tablaCaja("sueldos")
    const [emp] = await nocoGet(te, `&where=(Id,eq,${parseInt(b.empleadoId, 10)})`)
    if (!emp) return res.status(404).json({ error: "No encontré a ese empleado" })
    if (emp.Activo === false || emp.Activo === 0) return res.status(400).json({ error: "Ese empleado está dado de baja" })
    const tm = await tablaCaja("movsSueldo")
    const r = await nocoPost(tm, { EmpleadoId: emp.Id, Empleado: emp.Nombre, Tipo: tipo, Concepto: concepto, Monto: monto,
      Fecha: fecha, PagoId: 0, Anulado: false, ...autorSueldos(req) })
    await anotarSueldos(req, { accion: "movimiento", empleado: emp,
      resumen: `${tipo[0].toUpperCase() + tipo.slice(1)} de $${monto.toFixed(2)}: ${concepto}`,
      despues: { id: r.Id, tipo, monto, concepto, fecha } })
    res.json({ ok: true, id: r.Id })
  } catch (err) { fallaSueldos(res, err) }
})

app.patch("/api/sueldos/movimientos/:id/anular", exigeDireccionSueldos, async (req, res) => {
  try {
    const motivo = texto(req.body?.motivo, 140)
    if (motivo.length < 3) return res.status(400).json({ error: "Escribe por qué se anula" })
    const tm = await tablaCaja("movsSueldo")
    const [m] = await nocoGet(tm, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!m) return res.status(404).json({ error: "No encontré ese movimiento" })
    const mv = movPublico(m)
    if (mv.anulado) return res.json({ ok: true })
    if (mv.pagoId) return res.status(400).json({ error: "Ya entró en un pago: anula primero ese pago" })
    await nocoPatch(tm, { Id: m.Id, Anulado: true, AnuladoPor: autorSueldos(req).Por, MotivoAnulado: motivo })
    await anotarSueldos(req, { accion: "movimiento_anulado", empleado: { Id: mv.empleadoId, Nombre: mv.empleado },
      resumen: `Anulado ${mv.tipo} de $${mv.monto.toFixed(2)} (${mv.concepto}): ${motivo}`, antes: mv, despues: { anulado: true, motivo } })
    res.json({ ok: true })
  } catch (err) { fallaSueldos(res, err) }
})

// El pago lo calcula el servidor con los movimientos que la pantalla mostró:
// si alguno ya no está pendiente (otro lo pagó o lo anuló), no se paga a ciegas.
app.post("/api/sueldos/pagos", exigeDireccionSueldos, async (req, res) => {
  try {
    const b = req.body ?? {}
    if (!esFecha(b.desde) || !esFecha(b.hasta) || b.desde > b.hasta) return res.status(400).json({ error: "Revisa el periodo" })
    const metodo = METODOS_SUELDO.includes(b.metodo) ? b.metodo : "Efectivo"
    const sueldo = dinero(b.sueldo)
    if (!(sueldo >= 0) || sueldo > 200000) return res.status(400).json({ error: "Revisa el sueldo del periodo" })
    const [te, tm, tp] = await Promise.all([tablaCaja("sueldos"), tablaCaja("movsSueldo"), tablaCaja("pagosSueldo")])
    const [emp] = await nocoGet(te, `&where=(Id,eq,${parseInt(b.empleadoId, 10)})`)
    if (!emp) return res.status(404).json({ error: "No encontré a ese empleado" })
    const e = empleadoPublico(emp)
    const pagos = (await nocoGet(tp, `&where=(EmpleadoId,eq,${emp.Id})`)).map(pagoPublico)
    const choca = pagos.find(p => p.estado !== "anulado" && p.desde <= b.hasta && p.hasta >= b.desde)
    if (choca) return res.status(409).json({ error: `Ya se le pagó ese periodo (${choca.folio}, del ${choca.desde} al ${choca.hasta})` })
    const pedidos = new Set((Array.isArray(b.movimientoIds) ? b.movimientoIds : []).map(Number))
    const movs = (await nocoGet(tm, `&where=(EmpleadoId,eq,${emp.Id})`)).map(movPublico).filter(m => pedidos.has(m.id))
    if (movs.length !== pedidos.size || movs.some(m => m.anulado || m.pagoId))
      return res.status(409).json({ error: "Los bonos o descuentos cambiaron mientras tanto. Actualiza y vuelve a revisar el pago." })
    const suma = (t) => dinero(movs.filter(m => m.tipo === t).reduce((s, m) => s + m.monto, 0))
    const bonos = suma("bono"), descuentos = suma("descuento"), adelantos = suma("adelanto")
    const total = dinero(sueldo + bonos - descuentos - adelantos)
    if (total < 0) return res.status(400).json({ error: `Los descuentos y adelantos ($${(descuentos + adelantos).toFixed(2)}) pasan lo que se paga. Quita alguno para el siguiente periodo.` })
    // Si sale del efectivo de una caja, queda como gasto de esa caja y el corte lo descuenta
    const cajaSuc = metodo === "Efectivo" ? normalizaSucursal(b.cajaSucursal) : ""
    const autor = autorSueldos(req)
    const r = await nocoPost(tp, {
      EmpleadoId: emp.Id, Empleado: e.nombre, Puesto: e.puesto, Sucursal: e.sucursal,
      Desde: b.desde, Hasta: b.hasta, Periodicidad: e.periodicidad,
      Sueldo: sueldo, Bonos: bonos, Descuentos: descuentos, Adelantos: adelantos, Total: total,
      Metodo: metodo, Referencia: texto(b.referencia, 60), FechaPago: fechaNegocio(), Hora: horaNegocio(),
      Detalle: JSON.stringify(movs.map(m => ({ id: m.id, tipo: m.tipo, concepto: m.concepto, monto: m.monto, fecha: m.fecha }))),
      Notas: String(b.notas ?? "").trim().slice(0, 400), Estado: "pagado", ...autor,
    })
    const folio = `N-${String(r.Id).padStart(4, "0")}`
    let gastoId = null
    if (cajaSuc && total > 0) {
      const tg = await tablaCaja("gastos")
      const turno = await turnoActual(cajaSuc)
      const g = await nocoPost(tg, {
        TurnoId: turno?.Id ?? null, Sucursal: cajaSuc, Fecha: fechaNegocio(), Hora: new Date().toISOString(),
        Concepto: "Sueldo", Detalle: `${e.nombre} · ${folio}`, Monto: total, Por: autor.Por, PorEmail: autor.PorEmail, Anulado: false,
      })
      gastoId = g.Id
    }
    await nocoPatch(tp, { Id: r.Id, Folio: folio, ...(gastoId ? { GastoCajaId: gastoId, CajaSucursal: cajaSuc } : {}) })
    for (const m of movs) await nocoPatch(tm, { Id: m.id, PagoId: r.Id })
    await anotarSueldos(req, { accion: "pago", empleado: emp,
      resumen: `Pago ${folio} del ${b.desde} al ${b.hasta}: $${total.toFixed(2)} en ${metodo.toLowerCase()}${gastoId ? ` (salió de la caja de ${cajaSuc})` : ""}`,
      despues: { folio, desde: b.desde, hasta: b.hasta, sueldo, bonos, descuentos, adelantos, total, metodo, movimientos: movs.map(m => m.id), ...(gastoId ? { cajaSucursal: cajaSuc } : {}) } })
    const [hecho] = await nocoGet(tp, `&where=(Id,eq,${r.Id})`)
    res.json({ ok: true, pago: pagoPublico(hecho ?? { Id: r.Id, Folio: folio }) })
  } catch (err) { fallaSueldos(res, err) }
})

app.patch("/api/sueldos/pagos/:id/anular", exigeDireccionSueldos, async (req, res) => {
  try {
    const motivo = texto(req.body?.motivo, 140)
    if (motivo.length < 3) return res.status(400).json({ error: "Escribe por qué se anula el pago" })
    const [tp, tm] = await Promise.all([tablaCaja("pagosSueldo"), tablaCaja("movsSueldo")])
    const [fila] = await nocoGet(tp, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!fila) return res.status(404).json({ error: "No encontré ese pago" })
    const p = pagoPublico(fila)
    if (p.estado === "anulado") return res.json({ ok: true })
    const autor = autorSueldos(req)
    await nocoPatch(tp, { Id: fila.Id, Estado: "anulado", AnuladoPor: autor.Por, MotivoAnulado: motivo })
    // Lo que entró en este pago vuelve a quedar pendiente para el siguiente
    const movs = (await nocoGet(tm, `&where=(EmpleadoId,eq,${p.empleadoId})`)).filter(m => Number(m.PagoId) === fila.Id)
    for (const m of movs) await nocoPatch(tm, { Id: m.Id, PagoId: 0 })
    if (p.gastoCajaId) {
      const tg = await tablaCaja("gastos")
      await nocoPatch(tg, { Id: p.gastoCajaId, Anulado: true, AnuladoPor: autor.Por })
    }
    await anotarSueldos(req, { accion: "pago_anulado", empleado: { Id: p.empleadoId, Nombre: p.empleado },
      resumen: `Anulado ${p.folio} ($${p.total.toFixed(2)}): ${motivo}${movs.length ? ` · ${movs.length} movimiento(s) vuelven a pendientes` : ""}${p.gastoCajaId ? ` · se anuló el gasto en la caja de ${p.cajaSucursal}` : ""}`,
      antes: { estado: p.estado, total: p.total }, despues: { estado: "anulado", motivo } })
    res.json({ ok: true })
  } catch (err) { fallaSueldos(res, err) }
})

app.get("/api/sueldos/bitacora", exigeDireccionSueldos, async (req, res) => {
  try {
    const id = await tablaCaja("bitacoraSueldos")
    const { desde, hasta, empleadoId, accion } = req.query
    let filas = (await nocoGet(id, "&sort=-Id")).map(bitacoraPublica)
    if (esFecha(desde)) filas = filas.filter(b => b.fecha >= desde)
    if (esFecha(hasta)) filas = filas.filter(b => b.fecha <= hasta)
    if (empleadoId) filas = filas.filter(b => String(b.empleadoId) === String(empleadoId))
    if (accion) filas = filas.filter(b => b.accion === accion)
    res.json(filas)
  } catch (err) { fallaSueldos(res, err) }
})

// ── Se lo lleva y paga después ─────────────────────────
// Un cliente se lleva la mercancía y trae el dinero luego (p. ej. Omnilimpia).
// La nota pasa a "por_cobrar": el inventario se descuenta en ese momento (la
// mercancía ya salió) y la nota se queda en la cola de Caja, marcada, hasta
// que se cobre. Al cobrarla ya no se vuelve a descontar. Si no paga y regresa
// la mercancía, se cancela y el inventario vuelve.
const COL_POR_COBRAR = "PorCobrar"
app.patch("/api/caja/:id/llevar", exigeNivel("vendedor"), exigeSucursal(), async (req, res) => {
  const id = parseInt(req.params.id, 10)
  const { sucursal, forzar, forzadoPor, surte } = req.body ?? {}
  try {
    const [nota] = await nocoGet(T.ventas, `&where=(Id,eq,${id})&limit=1`)
    if (!nota) return res.status(404).json({ error: "Nota no encontrada" })
    if (nota.EstadoNota !== "en_caja" && nota.EstadoNota !== "borrador") {
      return res.status(409).json({ error: nota.EstadoNota === "por_cobrar" ? `${nota.Folio} ya está como llevada` : `${nota.Folio} ya no está esperando cobro` })
    }
    const quien = texto(req.body?.quien, 80) || (nota.Cliente !== "Mostrador" ? nota.Cliente : "")
    if (!quien) return res.status(400).json({ error: "¿Quién se la lleva? La nota queda a su nombre hasta que pague" })
    if (!(await asegurarColumna(T.ventas, COL_POR_COBRAR, "LongText"))) return res.status(500).json({ error: "No se pudo preparar la columna PorCobrar en NocoDB" })
    const items = jsonDe(nota.Items_JSON, [])
    const suc = normalizaSucursal(sucursal ?? nota.Sucursal) || "centro"
    const dom = limpiaDomicilio(jsonDe(nota.Domicilio, null))
    const sucSurte = normalizaSucursal(surte) || dom?.surte || suc
    const campo = columnaSucursal(sucSurte)
    const productos = items.filter(i => i && i.tipo !== "descuento" && !esLibre(i))
    const faltan = await faltantesDe(productos, campo)
    if (faltan.length && !forzar) return res.status(409).json({ error: "No alcanza el stock", faltantes: faltan })
    const marca = faltan.length
      ? `[Sin stock, entregado por ${forzadoPor || "sin identificar"}: ` + faltan.map(x => `${x.nombre} pedía ${x.pide}, había ${x.hay}`).join("; ") + "]"
      : ""
    const info = {
      desde: new Date().toISOString(), fecha: fechaNegocio(), hora: horaNegocio(), por: quienEsCaja(req).nombre,
      quien, sucursal: suc, surte: sucSurte, compromiso: texto(req.body?.compromiso, 140),
    }
    // Primero el estado: si algo falla a la mitad, reintentar no descuenta dos veces
    const otra = sucSurte !== suc && await asegurarColumna(T.ventas, "SurteDesde", "SingleLineText")
    await nocoPatch(T.ventas, {
      Id: id, EstadoNota: "por_cobrar", Estado: "por_cobrar", Cliente: quien, [COL_POR_COBRAR]: JSON.stringify(info),
      ...(otra ? { SurteDesde: sucSurte } : {}),
      ...(marca ? { Observaciones: [nota.Observaciones, marca].filter(Boolean).join(" ") } : {}),
    })
    for (const item of productos) await descontarNiveles(item, campo)
    let pedido = null
    if (dom) {
      try { pedido = Boolean(await pedidoDesdeNota({ ...nota, Cliente: quien }, dom, suc, sucSurte, { pagado: false, por_cobrar: true })) }
      catch (e) { console.warn("No se creó el pedido del cliente:", e.message); pedido = false }
    }
    res.json({ ok: true, folio: nota.Folio, faltantes: faltan, ...(dom ? { pedido } : {}) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

async function cobrarLlevada(req, res, nota) {
  const { pagos } = req.body ?? {}
  try {
    const vales = (Array.isArray(pagos) ? pagos : []).filter(p => String(p?.metodo) === "Vale")
    const usoVales = []
    for (const p of vales) {
      const r = await revisarVale(p.vale, Number(p.monto) || 0)
      if (r.error) return res.status(400).json({ error: r.error })
      usoVales.push(r)
    }
    const info = jsonDe(nota[COL_POR_COBRAR], {})
    await nocoPatch(T.ventas, {
      Id: nota.Id, EstadoNota: "pagada", Estado: "pagada",
      Pagos_JSON: JSON.stringify(pagos ?? []), MetodoPago: pagos?.[0]?.metodo ?? nota.MetodoPago,
      FechaPago: new Date().toISOString(),
      [COL_POR_COBRAR]: JSON.stringify({ ...info, cobrada: new Date().toISOString(), cobradaPor: quienEsCaja(req).nombre, cobradaEn: normalizaSucursal(req.body?.sucursal) || "" }),
    })
    for (const u of usoVales) await marcarValeUsado(u, nota.Folio)
    if (T.pedidosClientes && nota.Folio) {
      const [pc] = await nocoGet(T.pedidosClientes, `&where=(Folio,eq,${nota.Folio})&limit=1`).catch(() => [])
      if (pc) await nocoPatch(T.pedidosClientes, { Id: pc.Id, Meta_JSON: JSON.stringify({ ...jsonDe(pc.Meta_JSON, {}), pagado: true, por_cobrar: false }) }).catch(() => {})
    }
    res.json({ ok: true, faltantes: [], llevada: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
}

// ── Préstamos ──────────────────────────────────────────
// Dinero que se le presta a un empleado o a alguien de fuera. Si sale del
// cajón queda como gasto "Préstamo" (el corte lo descuenta) y el préstamo se
// queda pendiente hasta que lo paguen. Los abonos pueden entrar a la caja
// (cuentan como efectivo que regresa al cajón), descontarse del sueldo (se
// manda como adelanto a Sueldos) o pagarse por fuera. Nada se borra.
Object.assign(TABLAS_CAJA, {
  prestamos: {
    titulo: "Prestamos", env: "NOCO_TABLE_PRESTAMOS",
    columnas: [
      ["Folio", "SingleLineText"], ["Fecha", "SingleLineText"], ["Hora", "SingleLineText"], ["Sucursal", "SingleLineText"],
      ["Persona", "SingleLineText"], ["TipoPersona", "SingleLineText"], ["EmpleadoId", "Number"],
      ["Monto", "Decimal"], ["Motivo", "SingleLineText"], ["Compromiso", "SingleLineText"],
      ["SalioDeCaja", "Checkbox"], ["GastoId", "Number"], ["Abonos", "LongText"], ["Estado", "SingleLineText"],
      ["AnuladoPor", "SingleLineText"], ["MotivoAnulado", "SingleLineText"], ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
  cotizaciones: {
    titulo: "Cotizaciones", env: "NOCO_TABLE_COTIZACIONES",
    columnas: [
      ["Folio", "SingleLineText"], ["Fecha", "SingleLineText"], ["Hora", "SingleLineText"], ["Vigencia", "SingleLineText"],
      ["Cliente", "SingleLineText"], ["ClienteId", "Number"], ["Telefono", "SingleLineText"], ["Sucursal", "SingleLineText"],
      ["Items", "LongText"], ["Total", "Decimal"], ["Notas", "LongText"], ["Estado", "SingleLineText"],
      ["ConvertidaEn", "SingleLineText"], ["ConvertidaPor", "SingleLineText"], ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
})

const prestamoPublico = (p) => {
  const abonos = jsonDe(p.Abonos, [])
  const lista = Array.isArray(abonos) ? abonos : []
  const pagado = dinero(lista.filter(a => !a.anulado).reduce((s, a) => s + (Number(a.monto) || 0), 0))
  const monto = dinero(p.Monto)
  return {
    id: p.Id, folio: p.Folio || `P-${String(p.Id).padStart(4, "0")}`, fecha: p.Fecha, hora: p.Hora, sucursal: p.Sucursal,
    persona: p.Persona ?? "", tipoPersona: p.TipoPersona === "empleado" ? "empleado" : "tercero", empleadoId: Number(p.EmpleadoId) || null,
    monto, motivo: p.Motivo ?? "", compromiso: p.Compromiso ?? "", salioDeCaja: !!p.SalioDeCaja, gastoId: Number(p.GastoId) || null,
    abonos: lista, pagado, saldo: dinero(Math.max(0, monto - pagado)),
    estado: p.Estado === "anulado" ? "anulado" : (monto - pagado <= 0.005 ? "pagado" : "pendiente"),
    anuladoPor: p.AnuladoPor ?? "", motivoAnulado: p.MotivoAnulado ?? "", por: p.Por ?? "",
  }
}
async function gastoDeCaja(sucursal, concepto, detalle, monto, quien) {
  const tg = await tablaCaja("gastos")
  const turno = await turnoActual(sucursal)
  const g = await nocoPost(tg, {
    TurnoId: turno?.Id ?? null, Sucursal: sucursal, Fecha: fechaNegocio(), Hora: new Date().toISOString(),
    Concepto: concepto, Detalle: detalle, Monto: monto, Por: quien.nombre, PorEmail: quien.email, Anulado: false,
  })
  return g.Id
}

app.get("/api/prestamos", exigeNivel("cajero"), async (req, res) => {
  try {
    const id = await tablaCaja("prestamos")
    const lista = (await nocoGet(id)).map(prestamoPublico).sort((a, b) => String(b.fecha + b.hora).localeCompare(String(a.fecha + a.hora)))
    res.json(req.query.estado === "todos" ? lista : lista.filter(p => p.estado === "pendiente"))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// A quién se le puede prestar: los empleados con ficha en Sueldos (para poder
// descontárselo de su pago) y las personas a las que ya se les prestó.
app.get("/api/prestamos/personas", exigeNivel("cajero"), async (req, res) => {
  try {
    const [te, tp] = await Promise.all([tablaCaja("sueldos"), tablaCaja("prestamos")])
    const [emps, prest] = await Promise.all([nocoGet(te), nocoGet(tp)])
    const empleados = emps.filter(e => e.Activo !== false).map(e => ({ id: e.Id, nombre: e.Nombre, puesto: e.Puesto ?? "" }))
    const terceros = [...new Set(prest.filter(p => p.TipoPersona !== "empleado").map(p => p.Persona).filter(Boolean))]
    res.json({ empleados, terceros })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/prestamos", exigeNivel("cajero"), exigeSucursal(), async (req, res) => {
  const b = req.body ?? {}
  const sucursal = sucursalDe(req)
  const monto = dinero(b.monto)
  const persona = texto(b.persona, 80)
  const tipoPersona = b.tipoPersona === "empleado" ? "empleado" : "tercero"
  if (!sucursal) return res.status(400).json({ error: "Elige la sucursal" })
  if (persona.length < 2) return res.status(400).json({ error: "¿A quién se le presta?" })
  if (!(monto > 0)) return res.status(400).json({ error: "El monto tiene que ser mayor a 0" })
  if (monto > 50000) return res.status(400).json({ error: "Ese monto parece un error; revísalo" })
  try {
    const id = await tablaCaja("prestamos")
    const quien = quienEsCaja(req)
    let empleadoId = null
    if (tipoPersona === "empleado" && b.empleadoId) {
      const [e] = await nocoGet(await tablaCaja("sueldos"), `&where=(Id,eq,${parseInt(b.empleadoId, 10)})`)
      if (!e) return res.status(404).json({ error: "No encontré a ese empleado en Sueldos" })
      empleadoId = e.Id
    }
    const salio = b.salioDeCaja !== false
    const r = await nocoPost(id, {
      Fecha: fechaNegocio(), Hora: horaNegocio(), Sucursal: sucursal, Persona: persona, TipoPersona: tipoPersona,
      EmpleadoId: empleadoId, Monto: monto, Motivo: texto(b.motivo, 140), Compromiso: esFecha(b.compromiso) ? b.compromiso : "",
      SalioDeCaja: salio, Abonos: "[]", Estado: "pendiente", Por: quien.nombre, PorEmail: quien.email,
    })
    const folio = `P-${String(r.Id).padStart(4, "0")}`
    const gastoId = salio ? await gastoDeCaja(sucursal, "Préstamo", `${persona} · ${folio}`, monto, quien) : null
    await nocoPatch(id, { Id: r.Id, Folio: folio, ...(gastoId ? { GastoId: gastoId } : {}) })
    const [p] = await nocoGet(id, `&where=(Id,eq,${r.Id})`)
    res.json({ ok: true, prestamo: prestamoPublico(p) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Abono: caja (el efectivo regresa al cajón: queda como gasto en negativo, así
// el corte lo suma), nómina (adelanto en Sueldos, se descuenta en su próximo
// pago) o fuera (transferencia, se lo pagó a dirección…).
app.post("/api/prestamos/:id/abono", exigeNivel("cajero"), async (req, res) => {
  const b = req.body ?? {}
  const como = ["caja", "nomina", "fuera"].includes(b.como) ? b.como : "caja"
  const monto = dinero(b.monto)
  try {
    const id = await tablaCaja("prestamos")
    const [fila] = await nocoGet(id, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!fila) return res.status(404).json({ error: "No encontré ese préstamo" })
    const p = prestamoPublico(fila)
    if (p.estado !== "pendiente") return res.status(409).json({ error: `${p.folio} ya está ${p.estado}` })
    if (!(monto > 0)) return res.status(400).json({ error: "El abono tiene que ser mayor a 0" })
    if (monto > p.saldo + 0.005) return res.status(400).json({ error: `Solo debe ${pesos(p.saldo)}` })
    const quien = quienEsCaja(req)
    const abono = { fecha: fechaNegocio(), hora: horaNegocio(), monto, como, por: quien.nombre, nota: texto(b.nota, 140) }
    if (como === "caja") {
      const suc = sucursalDe(req)
      if (!suc) return res.status(400).json({ error: "¿A qué caja entra el dinero?" })
      abono.sucursal = suc
      abono.gastoId = await gastoDeCaja(suc, "Abono de préstamo", `${p.persona} · ${p.folio}`, -monto, quien)
    } else if (como === "nomina") {
      if (!p.empleadoId) return res.status(400).json({ error: "Este préstamo no está ligado a un empleado de Sueldos" })
      const tm = await tablaCaja("movsSueldo")
      const [e] = await nocoGet(await tablaCaja("sueldos"), `&where=(Id,eq,${p.empleadoId})`)
      const m = await nocoPost(tm, {
        EmpleadoId: p.empleadoId, Empleado: e?.Nombre ?? p.persona, Tipo: "adelanto", Concepto: `Préstamo ${p.folio}`,
        Monto: monto, Fecha: fechaNegocio(), PagoId: 0, Anulado: false, Por: quien.nombre, PorEmail: quien.email,
      })
      abono.movimientoId = m.Id
      await anotarSueldos(req, { accion: "movimiento", empleado: e ?? { Id: p.empleadoId, Nombre: p.persona },
        resumen: `Préstamo ${p.folio}: ${pesos(monto)} a descontar en su próximo pago`, despues: { tipo: "adelanto", monto, prestamo: p.folio } }).catch(() => {})
    }
    const abonos = [...p.abonos, abono]
    const pagado = abonos.reduce((s, a) => s + (a.anulado ? 0 : Number(a.monto) || 0), 0)
    await nocoPatch(id, { Id: p.id, Abonos: JSON.stringify(abonos), Estado: p.monto - pagado <= 0.005 ? "pagado" : "pendiente" })
    const [hecho] = await nocoGet(id, `&where=(Id,eq,${p.id})`)
    res.json({ ok: true, prestamo: prestamoPublico(hecho) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/prestamos/:id/anular", exigeNivel("gerente"), async (req, res) => {
  const motivo = texto(req.body?.motivo, 140)
  if (motivo.length < 3) return res.status(400).json({ error: "Escribe por qué se anula" })
  try {
    const id = await tablaCaja("prestamos")
    const [fila] = await nocoGet(id, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!fila) return res.status(404).json({ error: "No encontré ese préstamo" })
    const p = prestamoPublico(fila)
    if (p.estado === "anulado") return res.json({ ok: true })
    const tg = await tablaCaja("gastos")
    const quien = quienEsCaja(req)
    for (const gid of [p.gastoId, ...p.abonos.map(a => a.gastoId)].filter(Boolean)) {
      await nocoPatch(tg, { Id: gid, Anulado: true, AnuladoPor: quien.nombre }).catch(() => {})
    }
    const tm = await tablaCaja("movsSueldo")
    for (const a of p.abonos.filter(a => a.movimientoId)) {
      const [m] = await nocoGet(tm, `&where=(Id,eq,${a.movimientoId})`)
      if (m && !Number(m.PagoId)) await nocoPatch(tm, { Id: m.Id, Anulado: true, AnuladoPor: quien.nombre, MotivoAnulado: `Préstamo ${p.folio} anulado` })
    }
    await nocoPatch(id, { Id: p.id, Estado: "anulado", AnuladoPor: quien.nombre, MotivoAnulado: motivo })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Cotizaciones ───────────────────────────────────────
// Lo que se le cotiza a un cliente (o a alguien nuevo, que puede quedar como
// cliente). Se guarda con los precios del momento y se puede pasar a una nota
// en espera de Ventas o Venta rápida para cobrarla.
const ESTADOS_COT = ["abierta", "convertida", "cancelada"]
function limpiaItemsCot(items) {
  return (Array.isArray(items) ? items : []).slice(0, 200).map(it => ({
    key: texto(it?.key, 80), sku: texto(it?.sku, 20), name: texto(it?.name, 160), tipo: it?.tipo === "libre" ? "libre" : undefined,
    presId: texto(it?.presId, 40), presLabel: texto(it?.presLabel, 60),
    precio: dinero(it?.precio), factor: Number(it?.factor) || 1, nivel: texto(it?.nivel, 12) || "pieza",
    precioRef: it?.precioRef != null ? dinero(it.precioRef) : null, facturable: it?.facturable !== false,
    esMayoreo: !!it?.esMayoreo, precioCliente: !!it?.precioCliente, precioLista: it?.precioLista != null ? dinero(it.precioLista) : undefined,
    qty: Math.max(1, Math.round(Number(it?.qty) || 1)),
  })).filter(it => it.name && it.precio >= 0)
}
const cotPublica = (c) => ({
  id: c.Id, folio: c.Folio || `C-${String(c.Id).padStart(4, "0")}`, fecha: c.Fecha, hora: c.Hora, vigencia: c.Vigencia ?? "",
  cliente: c.Cliente ?? "", clienteId: Number(c.ClienteId) || null, telefono: c.Telefono ?? "", sucursal: c.Sucursal ?? "",
  items: (() => { const v = jsonDe(c.Items, []); return Array.isArray(v) ? v : [] })(), total: dinero(c.Total),
  notas: c.Notas ?? "", estado: ESTADOS_COT.includes(c.Estado) ? c.Estado : "abierta",
  convertidaEn: c.ConvertidaEn ?? "", convertidaPor: c.ConvertidaPor ?? "", por: c.Por ?? "",
})
const totalCot = (items) => dinero(items.reduce((s, it) => s + it.precio * it.qty, 0))

app.get("/api/cotizaciones", exigeNivel("vendedor"), async (req, res) => {
  try {
    const id = await tablaCaja("cotizaciones")
    res.json((await nocoGet(id)).map(cotPublica).sort((a, b) => b.id - a.id))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/cotizaciones", exigeNivel("vendedor"), async (req, res) => {
  const b = req.body ?? {}
  const cliente = texto(b.cliente, 120)
  const items = limpiaItemsCot(b.items)
  if (cliente.length < 2) return res.status(400).json({ error: "¿Para quién es la cotización?" })
  if (!items.length) return res.status(400).json({ error: "Agrega al menos un producto" })
  try {
    const id = await tablaCaja("cotizaciones")
    const quien = quienEsCaja(req)
    const r = await nocoPost(id, {
      Fecha: fechaNegocio(), Hora: horaNegocio(), Vigencia: esFecha(b.vigencia) ? b.vigencia : "",
      Cliente: cliente, ClienteId: Number(b.clienteId) || null, Telefono: texto(b.telefono, 30),
      Sucursal: normalizaSucursal(b.sucursal) || "", Items: JSON.stringify(items), Total: totalCot(items),
      Notas: String(b.notas ?? "").trim().slice(0, 1000), Estado: "abierta", Por: quien.nombre, PorEmail: quien.email,
    })
    const folio = `C-${String(r.Id).padStart(4, "0")}`
    await nocoPatch(id, { Id: r.Id, Folio: folio })
    const [c] = await nocoGet(id, `&where=(Id,eq,${r.Id})`)
    res.json({ ok: true, cotizacion: cotPublica(c) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/cotizaciones/:id", exigeNivel("vendedor"), async (req, res) => {
  const b = req.body ?? {}
  try {
    const id = await tablaCaja("cotizaciones")
    const [c] = await nocoGet(id, `&where=(Id,eq,${parseInt(req.params.id, 10)})`)
    if (!c) return res.status(404).json({ error: "No encontré esa cotización" })
    const actual = cotPublica(c)
    const cambio = { Id: c.Id }
    if (b.items !== undefined || b.cliente !== undefined) {
      if (actual.estado !== "abierta") return res.status(409).json({ error: `La ${actual.folio} ya está ${actual.estado}: no se edita` })
      if (b.items !== undefined) {
        const items = limpiaItemsCot(b.items)
        if (!items.length) return res.status(400).json({ error: "Agrega al menos un producto" })
        cambio.Items = JSON.stringify(items); cambio.Total = totalCot(items)
      }
      if (b.cliente !== undefined) {
        if (texto(b.cliente, 120).length < 2) return res.status(400).json({ error: "¿Para quién es la cotización?" })
        cambio.Cliente = texto(b.cliente, 120)
      }
    }
    if (b.clienteId !== undefined) cambio.ClienteId = Number(b.clienteId) || null
    if (b.telefono !== undefined) cambio.Telefono = texto(b.telefono, 30)
    if (b.vigencia !== undefined) cambio.Vigencia = esFecha(b.vigencia) ? b.vigencia : ""
    if (b.notas !== undefined) cambio.Notas = String(b.notas ?? "").trim().slice(0, 1000)
    if (b.estado !== undefined) {
      if (!ESTADOS_COT.includes(b.estado)) return res.status(400).json({ error: "Estado no válido" })
      cambio.Estado = b.estado
      if (b.estado === "convertida") { cambio.ConvertidaEn = `${fechaNegocio()} ${horaNegocio()}`; cambio.ConvertidaPor = quienEsCaja(req).nombre }
    }
    await nocoPatch(id, cambio)
    const [hecho] = await nocoGet(id, `&where=(Id,eq,${c.Id})`)
    res.json({ ok: true, cotizacion: cotPublica(hecho) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Favoritos de Venta rápida (por sucursal, iguales en todas las compus) ──
Object.assign(TABLAS_CAJA, {
  favoritos: {
    titulo: "FavoritosVenta", env: "NOCO_TABLE_FAVORITOS",
    columnas: [["Sucursal", "SingleLineText"], ["Skus", "LongText"], ["Por", "SingleLineText"], ["Fecha", "SingleLineText"]],
  },
  recepciones: {
    titulo: "Recepciones", env: "NOCO_TABLE_RECEPCIONES",
    columnas: [
      ["Folio", "SingleLineText"], ["Fecha", "SingleLineText"], ["Hora", "SingleLineText"], ["Sucursal", "SingleLineText"],
      ["Proveedor", "SingleLineText"], ["NotaProveedor", "SingleLineText"], ["Items", "LongText"], ["Total", "Decimal"],
      ["Renglones", "Number"], ["Origen", "SingleLineText"], ["Por", "SingleLineText"], ["PorEmail", "SingleLineText"],
    ],
  },
})

const skuLimpio = (v) => String(v ?? "").replace(/\D/g, "").padStart(4, "0").slice(-6)

app.get("/api/favoritos", async (req, res) => {
  const suc = normalizaSucursal(req.query.sucursal) || "centro"
  try {
    const id = await tablaCaja("favoritos")
    const [fila] = await nocoGet(id, `&where=(Sucursal,eq,${suc})`)
    res.json({ sucursal: suc, skus: jsonDe(fila?.Skus, []) })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.put("/api/favoritos", exigeNivel("vendedor"), async (req, res) => {
  const suc = normalizaSucursal(req.body?.sucursal)
  if (!suc) return res.status(400).json({ error: "¿De qué sucursal son los favoritos?" })
  const skus = [...new Set((Array.isArray(req.body?.skus) ? req.body.skus : []).filter(v => /\d/.test(String(v ?? "")) && Number(String(v).replace(/\D/g, "")) > 0).map(skuLimpio))].slice(0, 60)
  try {
    const id = await tablaCaja("favoritos")
    const [fila] = await nocoGet(id, `&where=(Sucursal,eq,${suc})`)
    const datos = { Sucursal: suc, Skus: JSON.stringify(skus), Por: quienEsCaja(req).nombre, Fecha: `${fechaNegocio()} ${horaNegocio()}` }
    if (fila) await nocoPatch(id, { Id: fila.Id, ...datos })
    else await nocoPost(id, datos)
    res.json({ ok: true, skus })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Pendientes del equipo ───────────────────────────────
// Tareas que le tocan al negocio (poner precios, decir cuántas piezas trae
// una caja…). Cada una puede llevar productos: desde la tarjeta se abre la
// ventana de editar ese producto, y cada producto se palomea al quedar.
Object.assign(TABLAS_CAJA, {
  pendientes: {
    titulo: "PendientesEquipo", env: "NOCO_TABLE_PENDIENTES_EQUIPO",
    columnas: [
      ["Titulo", "SingleLineText"], ["Detalle", "LongText"], ["Productos", "LongText"],
      ["Estado", "SingleLineText"], ["Orden", "Number"],
      ["CreadoPor", "SingleLineText"], ["Fecha", "SingleLineText"],
      ["HechoPor", "SingleLineText"], ["HechoFecha", "SingleLineText"], ["Nota", "LongText"],
    ],
  },
})

// Productos: [{ sku: "0193", hecho: false, que: "piezas por caja" }]
const limpiaProdsPendiente = (lista) => (Array.isArray(lista) ? lista : [])
  .filter(x => /\d/.test(String(x?.sku ?? x ?? "")))
  .map(x => typeof x === "object"
    ? { sku: skuLimpio(x.sku), hecho: x.hecho === true, ...(x.que ? { que: String(x.que).slice(0, 120) } : {}) }
    : { sku: skuLimpio(x), hecho: false })
  .filter((x, i, a) => a.findIndex(y => y.sku === x.sku) === i)
  .slice(0, 80)

const pendientePublico = (f, porSku) => {
  const productos = limpiaProdsPendiente(jsonDe(f.Productos, [])).map(x => {
    const p = porSku.get(x.sku)
    return { ...x, nombre: p ? String(p.Descripcion ?? "").trim() : "(ya no está en el catálogo)", existe: !!p }
  })
  return {
    id: f.Id, titulo: f.Titulo ?? "", detalle: f.Detalle ?? "", productos,
    estado: f.Estado === "hecho" ? "hecho" : "abierto", orden: Number(f.Orden) || 0,
    creadoPor: f.CreadoPor ?? "", fecha: f.Fecha ?? "",
    hechoPor: f.HechoPor ?? "", hechoFecha: f.HechoFecha ?? "", nota: f.Nota ?? "",
  }
}

async function listaPendientes() {
  const [id, prods] = await Promise.all([tablaCaja("pendientes"), nocoGet(T.productos).then(soloActivos)])
  const porSku = new Map(prods.map(p => [skuLimpio(p.Codigo), p]))
  const filas = await nocoGet(id)
  return filas.map(f => pendientePublico(f, porSku))
    .sort((a, b) => (a.estado === b.estado ? 0 : a.estado === "abierto" ? -1 : 1) || a.orden - b.orden || a.id - b.id)
}

app.get("/api/pendientes-equipo", async (req, res) => {
  try { res.json(await listaPendientes()) }
  catch (err) { res.status(500).json({ error: err.message }) }
})

app.post("/api/pendientes-equipo", exigeNivel("gerente"), async (req, res) => {
  const titulo = String(req.body?.titulo ?? "").trim().slice(0, 140)
  if (!titulo) return res.status(400).json({ error: "Ponle un título al pendiente" })
  try {
    const id = await tablaCaja("pendientes")
    const datos = {
      Titulo: titulo, Detalle: String(req.body?.detalle ?? "").slice(0, 2000),
      Productos: JSON.stringify(limpiaProdsPendiente(req.body?.productos)),
      Estado: "abierto", Orden: Number(req.body?.orden) || 0,
      CreadoPor: quienEsCaja(req).nombre, Fecha: `${fechaNegocio()} ${horaNegocio()}`,
    }
    await nocoPost(id, datos)
    res.json({ ok: true, pendientes: await listaPendientes() })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// Palomear un producto, terminar / reabrir el pendiente o dejar una nota.
// Cambiar título, detalle o la lista de productos es de gerencia.
app.patch("/api/pendientes-equipo/:id", exigeNivel("vendedor"), async (req, res) => {
  const pid = parseInt(req.params.id, 10)
  if (!pid) return res.status(400).json({ error: "¿Cuál pendiente?" })
  try {
    const id = await tablaCaja("pendientes")
    const [fila] = await nocoGet(id, `&where=(Id,eq,${pid})`)
    if (!fila) return res.status(404).json({ error: "Ese pendiente ya no existe" })
    const b = req.body ?? {}
    const cambio = { Id: pid }
    const quien = quienEsCaja(req).nombre
    if (b.sku !== undefined) {
      const sku = skuLimpio(b.sku)
      const lista = limpiaProdsPendiente(jsonDe(fila.Productos, []))
      const x = lista.find(y => y.sku === sku)
      if (!x) return res.status(400).json({ error: "Ese producto no es de este pendiente" })
      x.hecho = b.hecho !== false
      cambio.Productos = JSON.stringify(lista)
    }
    if (b.estado === "hecho" || b.estado === "abierto") {
      cambio.Estado = b.estado
      cambio.HechoPor = b.estado === "hecho" ? quien : ""
      cambio.HechoFecha = b.estado === "hecho" ? `${fechaNegocio()} ${horaNegocio()}` : ""
    }
    if (b.nota !== undefined) cambio.Nota = String(b.nota ?? "").slice(0, 2000)
    const editaTodo = b.titulo !== undefined || b.detalle !== undefined || b.productos !== undefined
    if (editaTodo) {
      if (req.usuario && nivelDe(req.usuario.rol) < NIVEL_ROL.gerente) return res.status(403).json({ error: "Solo gerencia cambia el pendiente" })
      if (b.titulo !== undefined) cambio.Titulo = String(b.titulo).trim().slice(0, 140) || fila.Titulo
      if (b.detalle !== undefined) cambio.Detalle = String(b.detalle).slice(0, 2000)
      if (b.productos !== undefined) cambio.Productos = JSON.stringify(limpiaProdsPendiente(b.productos))
    }
    await nocoPatch(id, cambio)
    res.json({ ok: true, pendientes: await listaPendientes() })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Recepción de mercancía con foto ─────────────────────
// 1) /leer: la IA lee la foto de la nota del proveedor y devuelve renglones
//    (cantidad, descripción, empaque, precio). Si la foto no se entiende, lo
//    dice para pedir otra. Aquí mismo se buscan los productos del catálogo que
//    más se parecen a cada renglón.
// 2) /api/recepciones: con lo que se confirmó, suma al inventario, deja el
//    movimiento "Entrada" (historial), guarda el costo y crea los nuevos.

const PROMPT_RECEPCION = `Lees fotos de notas o facturas de proveedores de una tienda de desechables en Yucatán (vasos, tapas, bolsas, contenedores, etc.).
Devuelve SOLO un JSON con esta forma:
{"legible": true|false, "motivo": "si no es legible, por qué y qué hacer (ej. 'la foto está borrosa: tómala de frente y con luz')",
 "proveedor": "", "folio": "", "fecha": "", "total": número|null,
 "renglones": [{"cantidad": número, "descripcion": "tal cual viene", "precioUnitario": número|null, "importe": número|null,
   "enKilos": true|false, "empaque": "caja|bulto|paquete|plancha|rollo|pieza|kg",
   "paquetesPorEmpaque": número|null, "piezasPorPaquete": número|null, "piezasPorEmpaque": número|null, "kgPorEmpaque": número|null,
   "nombreLimpio": ""}]}
Reglas:
- Ignora la columna de clave del proveedor.
- "20/50 PZAS" = caja de 20 paquetes de 50 piezas → paquetesPorEmpaque 20, piezasPorPaquete 50, piezasPorEmpaque 1000.
- "C/250" o "C/250 PZAS" = caja de 250 piezas → piezasPorEmpaque 250. "C/5 KG" = paquete de 5 kg → kgPorEmpaque 5, enKilos true.
- Las bolsas (camiseta, rollo, natural, kileada, polipapel, poliseda) se venden por kilo: la cantidad son kilos → enKilos true, empaque "kg".
- nombreLimpio: el nombre del producto con la nomenclatura del proveedor pero limpio: Tipo + número o medida + línea + marca, en tipo título, SIN el empaque (sin 20/50, C/250, PZAS). Ej: "VASO N° 12 EU 20/50 PZAS REYMA" → "Vaso #12 EU Reyma"; "BOLSA CAMISETA POLIPAPEL #1 (25 X 40) RE" → "Bolsa Camiseta Polipapel #1 (25x40) Reyma"; "CONTENEDOR 7X7 LISO S/C C/200PZ REYMA" → "Contenedor 7x7 Liso S/C Reyma".
- Si un renglón aparece tachado o marcado como devuelto, no lo incluyas.
- legible = false si no se alcanzan a leer cantidades o descripciones de varios renglones, si la foto está cortada o no es una nota.
- No inventes renglones: solo lo que se ve.`

// Palabras que describen el empaque, no el producto
const RUIDO_RECEPCION = new Set(["pzas", "pza", "pzs", "pz", "piezas", "pieza", "c", "kg", "de", "del", "la", "el", "para", "p", "con", "s", "re", "rey", "reym", "n", "no", "paq", "paquete", "caja", "bulto", "y"])
const tokensRecepcion = (s) => String(s ?? "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/n°|nº|#/g, " ")
  .replace(/(\d+)\s*x\s*(\d+)/g, "$1x$2")          // 25 x 40 → 25x40
  .replace(/\b\d+\/\d+\s*(pzas?|pzs?|piezas)\b/g, " ")  // 20/50 pzas
  .replace(/\bc\/\s*\d+\s*(pzas?|pzs?|kg)?\b/g, " ")   // c/250, c/5 kg
  .replace(/[^a-z0-9\/]+/g, " ")
  .replace(/\bdivision\b/g, "div")
  .split(" ").filter(t => t && !RUIDO_RECEPCION.has(t))

const TIPOS_RECEPCION = new Set(["vaso", "vasos", "tapa", "tapas", "contenedor", "contenedores", "bisagra", "bolsa", "bolsas", "lamina", "charola", "charolas", "plato", "platos", "popote", "popotes", "cuchara", "cucharas", "tenedor", "tenedores", "servilleta", "servilletas", "envase", "envases", "taza", "copa", "copas", "domo", "film", "papel", "aluminio", "rollo"])
const SINONIMOS_TIPO = { vasos: "vaso", tapas: "tapa", contenedores: "contenedor", bisagra: "contenedor", envase: "contenedor", envases: "contenedor", bolsas: "bolsa", charolas: "charola", platos: "plato", popotes: "popote", cucharas: "cuchara", tenedores: "tenedor", servilletas: "servilleta", copas: "copa" }
const mismoTipo = (t) => SINONIMOS_TIPO[t] || t
const EXCLUYENTES_RECEPCION = [
  new Set(["polipapel", "poliseda", "natural"]),
  new Set(["termico", "plastico", "bicolor", "cristal", "unicel", "carton"]),
  new Set(["reyma", "jaguar", "jagua", "inix", "convermex", "polpusa", "dart", "primo", "anguiplast", "deiman", "darnel"]),
  new Set(["liso", "div"]),
]

function candidatosRecepcion(descripcion, prods) {
  const q = tokensRecepcion(descripcion)
  if (!q.length) return []
  const medidas = q.filter(t => /\d/.test(t))     // 12, 25x40, 4ch/6: tienen que coincidir
  return prods.map(p => {
    const nt = new Set(tokensRecepcion(p.Descripcion))
    const nombre = [...nt].join(" ")
    let pts = 0
    for (const t of q) if (nt.has(t)) pts += /\d/.test(t) ? 2 : 1
    else if (t.length > 3 && nombre.includes(t.slice(0, 4))) pts += 0.5   // reyma / reym
    const faltan = medidas.filter(m => !nt.has(m)).length
    const max = q.reduce((s, t) => s + (/\d/.test(t) ? 2 : 1), 0)
    let score = Math.max(0, (pts - faltan * 1.5) / max)
    // El tipo de producto manda: una tapa no es un vaso aunque diga "vaso"
    const tipoQ = q.find(t => TIPOS_RECEPCION.has(t)), tipoP = [...nt].find(t => TIPOS_RECEPCION.has(t))
    if (tipoQ && tipoP && mismoTipo(tipoQ) !== mismoTipo(tipoP)) score *= 0.35
    // Líneas y marcas que se excluyen: polipapel ≠ poliseda, Reyma ≠ Jaguar
    for (const grupo of EXCLUYENTES_RECEPCION) {
      const a = q.filter(t => grupo.has(t)), b = [...nt].filter(t => grupo.has(t))
      if (a.length && b.length && !a.some(t => b.includes(t))) score *= 0.5
    }
    return { p, score }
  }).filter(x => x.score >= 0.35).sort((a, b) => b.score - a.score).slice(0, 5)
}

app.post("/api/recepciones/leer", exigeNivel("vendedor"), express.json({ limit: "8mb" }), async (req, res) => {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(req.body?.dataUrl ?? "")
  if (!m) return res.status(400).json({ error: "Manda una foto de la nota" })
  const ia = clienteIA()
  if (!ia) return res.status(503).json({ error: "Falta configurar OPENAI_API_KEY en el servidor" })
  try {
    const r = await ia.chat.completions.create({
      model: process.env.IA_MODELO_VISION || process.env.IA_MODELO || "gpt-4.1-mini",
      max_tokens: 4000,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: PROMPT_RECEPCION },
        { role: "user", content: [
          { type: "text", text: "Lee esta nota de mercancía recibida." },
          { type: "image_url", image_url: { url: req.body.dataUrl, detail: "high" } },
        ] },
      ],
    })
    let leido
    try { leido = JSON.parse(r.choices[0]?.message?.content || "{}") } catch { leido = {} }
    const renglones = (Array.isArray(leido.renglones) ? leido.renglones : [])
      .filter(x => Number(x?.cantidad) > 0 && texto(x?.descripcion, 200).length > 2)
    if (!leido.legible || !renglones.length) {
      return res.status(422).json({ error: texto(leido.motivo, 300) || "No se alcanzó a leer la nota. Toma otra foto: de frente, con buena luz y que se vea la hoja completa." })
    }
    const [prods, stocks] = await Promise.all([nocoGet(T.productos).then(soloActivos), nocoGet(T.stock)])
    const stockDe = Object.fromEntries(stocks.map(s => [s.Producto_Codigo, s]))
    const ficha = (p) => {
      let pres = []; try { pres = JSON.parse(p.Presentaciones || "[]") } catch {}
      const s = stockDe[p.Codigo] ?? {}
      return {
        sku: String(p.Codigo).padStart(4, "0"), name: p.Descripcion ?? "", tipo: p.Tipo ?? "", marca: p.Marca ?? "",
        unidadBase: p[COL_UNIDAD_BASE] || "", imagen: urlImagen(p), costo: p.Costo ?? 0,
        presentaciones: pres.filter(x => x.activo !== false).map(x => ({ label: x.label, factor: x.factor, nivel: x.nivel, precio: x.precio })),
        stock: { centro: s.Centro ?? 0, repostero: s.Repostero ?? 0, bodega: s.Bodega ?? 0 },
      }
    }
    res.json({
      proveedor: texto(leido.proveedor, 80), folio: texto(leido.folio, 40), fecha: texto(leido.fecha, 20), total: Number(leido.total) || null,
      renglones: renglones.map(x => ({
        cantidad: Number(x.cantidad), descripcion: texto(x.descripcion, 200),
        precioUnitario: Number(x.precioUnitario) || null, importe: Number(x.importe) || null,
        enKilos: !!x.enKilos, empaque: texto(x.empaque, 20),
        paquetesPorEmpaque: Number(x.paquetesPorEmpaque) || null, piezasPorPaquete: Number(x.piezasPorPaquete) || null,
        piezasPorEmpaque: Number(x.piezasPorEmpaque) || null, kgPorEmpaque: Number(x.kgPorEmpaque) || null,
        nombreLimpio: texto(x.nombreLimpio, 120),
        candidatos: candidatosRecepcion(x.descripcion, prods).map(c => ({ ...ficha(c.p), score: Math.round(c.score * 100) / 100 })),
      })),
    })
  } catch (err) {
    console.warn("Recepción con foto:", err.message)
    res.status(500).json({ error: "No se pudo leer la foto: " + err.message })
  }
})

app.get("/api/recepciones", exigeNivel("vendedor"), async (req, res) => {
  try {
    const id = await tablaCaja("recepciones")
    res.json((await nocoGet(id)).map(r => ({ ...r, Items: jsonDe(r.Items, []) })).sort((a, b) => b.Id - a.Id))
  } catch (err) { res.status(500).json({ error: err.message }) }
})

const TIPO_POR_PALABRA = [[/^vaso/, "vasos"], [/^tapa/, "tapas"], [/^bolsa|^lamina/, "bolsas"], [/^contenedor/, "contenedores"],
  [/^plato/, "platos"], [/^charola/, "charolas"], [/^domo/, "domos"], [/^bisagra/, "bisagras"], [/^cubierto|^cuchara|^tenedor/, "cubiertos"]]

app.post("/api/recepciones", exigeNivel("vendedor"), exigeSucursal(), async (req, res) => {
  const b = req.body ?? {}
  const suc = normalizaSucursal(b.sucursal) || "bodega"
  const campo = suc === "centro" ? "Centro" : suc === "repostero" ? "Repostero" : "Bodega"
  const renglones = (Array.isArray(b.renglones) ? b.renglones : []).filter(r => Number(r?.entra) > 0 && (r.sku || r.nuevo?.nombre))
  if (!renglones.length) return res.status(400).json({ error: "No hay nada que recibir" })
  const quien = quienEsCaja(req)
  try {
    const idRec = await tablaCaja("recepciones")
    const previas = await nocoGet(idRec)
    const folio = `R-${String(previas.length + 1).padStart(4, "0")}`
    const proveedor = texto(b.proveedor, 80), notaProv = texto(b.folio, 40)
    let siguiente = null
    const hechos = []
    for (const r of renglones) {
      const entra = Math.round(Number(r.entra))
      const costo = Number(r.costo) > 0 ? Number(Number(r.costo).toFixed(4)) : 0
      let codigo, nombre
      if (r.sku) {
        codigo = parseInt(r.sku, 10)
        const [p] = await nocoGet(T.productos, `&where=(Codigo,eq,${codigo})`)
        if (!p) { hechos.push({ sku: r.sku, ok: false, error: "No existe" }); continue }
        nombre = p.Descripcion
        if (costo) await nocoPatch(T.productos, { Id: p.Id, Costo: costo })
        const [s] = await nocoGet(T.stock, `&where=(Producto_Codigo,eq,${codigo})`)
        if (s) {
          const nuevo = (s[campo] ?? 0) + entra
          const otros = ["Centro", "Repostero", "Bodega"].filter(c => c !== campo).reduce((t, c) => t + (s[c] ?? 0), 0)
          await nocoPatch(T.stock, { Id: s.Id, [campo]: nuevo, Total: otros + nuevo })
        } else {
          const st = await nocoPost(T.stock, { Descripcion: nombre, Centro: 0, Repostero: 0, Bodega: 0, [campo]: entra, Total: entra })
          await nocoPatch(T.stock, { Id: st.Id, Producto_Codigo: codigo })
        }
      } else {
        // Producto nuevo con el nombre limpio
        if (siguiente == null) siguiente = (await nocoGet(T.productos)).reduce((m, p) => Math.max(m, parseInt(p.Codigo, 10) || 0), 0) + 1
        codigo = siguiente++
        nombre = texto(r.nuevo.nombre, 120)
        const min = nombre.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        const tipo = TIPO_POR_PALABRA.find(([re]) => re.test(min))?.[1] ?? "otro"
        const gramo = !!r.nuevo.enKilos
        const pres = gramo
          ? [{ id: "detalle", label: "Al detalle", factor: null, nivel: "gramo", precio: 0, activo: true },
             ...(Number(r.nuevo.kgPorEmpaque) > 1 ? [{ id: "paq_kg", label: `Paquete ${r.nuevo.kgPorEmpaque} kg`, factor: Number(r.nuevo.kgPorEmpaque) * 1000, nivel: "paquete", precio: 0, activo: true }]
               : [{ id: "kilo", label: "1 kg", factor: 1000, nivel: "paquete", precio: 0, activo: true }])]
          : [
             ...(Number(r.nuevo.piezasPorPaquete) > 1 ? [{ id: `paq_${r.nuevo.piezasPorPaquete}`, label: `Paquete ${r.nuevo.piezasPorPaquete} pzs`, factor: Number(r.nuevo.piezasPorPaquete), nivel: "paquete", precio: 0, activo: true }] : []),
             ...(Number(r.nuevo.piezasPorEmpaque) > 1 ? [{ id: "caja", label: `Caja ${r.nuevo.paquetesPorEmpaque && r.nuevo.piezasPorPaquete ? `${r.nuevo.paquetesPorEmpaque}/${r.nuevo.piezasPorPaquete}` : `c/${r.nuevo.piezasPorEmpaque}`}`, factor: Number(r.nuevo.piezasPorEmpaque), nivel: "caja", precio: 0, activo: true }] : []),
            ]
        const prod = await nocoPost(T.productos, {
          Descripcion: nombre, Tipo: tipo, Marca: texto(r.nuevo.marca, 40), Stock_Minimo: 5, Costo: costo, Precio: 0,
          Facturable: true, PiezasPorUnidad: 1, Presentaciones: JSON.stringify(pres.map(x => ({ descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0, ...x }))),
        })
        await nocoPatch(T.productos, { Id: prod.Id, Codigo: codigo, CodigoBarras: String(codigo).padStart(4, "0"), Proveedor: proveedor })
        if (gramo) { await guardarUnidadBase(prod.Id, "gramo"); await guardarBascula(prod.Id, "si") }
        const st = await nocoPost(T.stock, { Descripcion: nombre, Centro: 0, Repostero: 0, Bodega: 0, [campo]: entra, Total: entra })
        await nocoPatch(T.stock, { Id: st.Id, Producto_Codigo: codigo })
      }
      await nocoPost(T.movimientos, {
        Fecha: fechaNegocio(), Tipo: "Entrada", Producto_Codigo: codigo, Descripcion: nombre, Sucursal: campo,
        Cantidad: entra, Observaciones: `Recepción ${folio}${notaProv ? ` · nota ${notaProv}` : ""}${proveedor ? ` · ${proveedor}` : ""}${costo ? ` · costo ${costo} c/u` : ""}`,
      })
      hechos.push({ ok: true, sku: String(codigo).padStart(4, "0"), nombre, entra, costo, nuevo: !r.sku, descripcion: texto(r.descripcion, 200), detalle: texto(r.detalle, 80) })
    }
    const total = dinero(renglones.reduce((t, r) => t + (Number(r.importe) || 0), 0))
    await nocoPost(idRec, {
      Folio: folio, Fecha: fechaNegocio(), Hora: horaNegocio(), Sucursal: suc, Proveedor: proveedor, NotaProveedor: notaProv,
      Items: JSON.stringify(hechos), Total: total, Renglones: hechos.filter(h => h.ok).length, Origen: texto(b.origen, 20) || "foto",
      Por: quien.nombre, PorEmail: quien.email,
    })
    res.json({ ok: true, folio, hechos })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Historial de mercancía ─────────────────────────────
// Todo lo que entró y salió en un rango: compras (recepciones y notas de
// proveedor), envíos entre sucursales, devoluciones, mermas, aperturas de caja
// (Movimientos) y lo vendido (notas cobradas o que se llevaron sin pagar).
// Las cantidades van en unidad base (piezas o gramos): el cliente las formatea.
const momentoNegocio = (ts) => {
  const ms = Date.parse(String(ts ?? "").replace(" ", "T"))
  if (!ms) return { fecha: "", hora: "" }
  const d = new Date(ms)
  if (!HAY_HUSOS) { const x = new Date(ms - 6 * 3600e3).toISOString(); return { fecha: x.slice(0, 10), hora: x.slice(11, 16) } }
  return {
    fecha: new Intl.DateTimeFormat("en-CA", { timeZone: TZ_NEGOCIO, year: "numeric", month: "2-digit", day: "2-digit" }).format(d),
    hora: new Intl.DateTimeFormat("es-MX", { timeZone: TZ_NEGOCIO, hour: "2-digit", minute: "2-digit", hour12: false }).format(d),
  }
}

function claseMovimiento(m) {
  const t = String(m.Tipo ?? "").toLowerCase(), o = String(m.Observaciones ?? "")
  if (t.startsWith("apertura")) return "apertura"
  if (t === "merma") return "merma"
  if (t === "ajuste") return "ajuste"
  if (/^(recepción r-|nota proveedor)/i.test(o)) return "compra"
  if (/^(devolución|cancelación)/i.test(o)) return "devolucion"
  if (/traspaso|pedido|env[ií]o|→|←/i.test(o)) return "envio"
  return t === "salida" ? "salida" : "entrada"
}

app.get("/api/historial-mercancia", exigeNivel("vendedor"), async (req, res) => {
  const hoy = fechaNegocio()
  const hasta = fechaValida(req.query.hasta) ? req.query.hasta : hoy
  let desde = fechaValida(req.query.desde) ? req.query.desde : hasta.slice(0, 8) + "01"
  if (desde > hasta) desde = hasta
  if ((Date.parse(hasta) - Date.parse(desde)) / 86400e3 > 93) return res.status(400).json({ error: "Elige un rango de máximo 3 meses" })
  const suc = normalizaSucursal(req.query.sucursal)
  const sku = parseInt(req.query.sku, 10) || null
  const rango = `(Fecha,gte,exactDate,${desde})~and(Fecha,lte,exactDate,${hasta})`
  try {
    const campos = "&fields=Id,Folio,Fecha,Sucursal,Cliente,Items_JSON,FechaPago,CreatedAt,EstadoNota"
    const [movs, ...ventasPorEstado] = await Promise.all([
      nocoGet(T.movimientos, `&where=${rango}${sku ? `~and(Producto_Codigo,eq,${sku})` : ""}&sort=-Id`),
      ...["pagada", "por_cobrar"].map(e => nocoGet(T.ventas, `&where=(EstadoNota,eq,${e})~and${rango}${campos}`)),
    ])
    // Fecha puede ser texto en NocoDB y entonces el filtro no aplica: se vuelve a filtrar aquí
    const enRango = (f) => { const x = String(f ?? "").slice(0, 10); return x >= desde && x <= hasta }
    const eventos = []
    for (const m of movs) {
      if (!enRango(m.Fecha)) continue
      const s = normalizaSucursal(m.Sucursal)
      if (suc && s !== suc) continue
      const clase = claseMovimiento(m)
      const obs = String(m.Observaciones ?? "")
      const t = String(m.Tipo ?? "").toLowerCase()
      // Los importados se crearon meses después: su hora de registro no es la del movimiento
      const cuando = momentoNegocio(m.CreatedAt)
      const hora = cuando.fecha === String(m.Fecha ?? "").slice(0, 10) ? cuando.hora : ""
      // Los registros importados traen el proveedor en la columna Sucursal
      const proveedor = !s && m.Sucursal ? String(m.Sucursal) : ""
      const grupo = clase === "compra" ? (obs.match(/^(Recepción R-\d+|Nota proveedor \S+)/i)?.[1] ?? obs.split(" · ")[0])
        : obs ? obs.split(" · ")[0] : `${m.Tipo}|${m.Sucursal ?? ""}`
      eventos.push({
        id: "m" + m.Id, fecha: m.Fecha, hora, clase,
        signo: clase === "apertura" ? 0 : (t === "entrada" ? 1 : -1),
        sucursal: s ?? "", proveedor,
        sku: m.Producto_Codigo ? String(m.Producto_Codigo).padStart(4, "0") : "",
        nombre: String(m.Descripcion ?? "").replace(/^\d+\s+/, ""),
        cantidad: Math.abs(Number(m.Cantidad) || 0),
        detalle: obs, responsable: m.Responsable ?? "", grupo,
      })
    }
    for (const n of ventasPorEstado.flat()) {
      if (!enRango(n.Fecha)) continue
      const s = normalizaSucursal(n.Sucursal)
      if (suc && s !== suc) continue
      let items = []; try { items = JSON.parse(n.Items_JSON || "[]") } catch {}
      const { hora } = momentoNegocio(n.FechaPago || n.CreatedAt)
      for (const it of items) {
        const k = parseInt(it?.sku, 10)
        if (!k || esLibre(it) || it?.tipo === "descuento") continue
        if (sku && k !== sku) continue
        const cantidad = (Number(it.qty) || 0) * (Number(it.factor ?? it.piezasPorUnidad) || 1)
        if (!cantidad) continue
        eventos.push({
          id: `v${n.Id}-${k}-${eventos.length}`, fecha: n.Fecha, hora, clase: "venta", signo: -1,
          sucursal: s ?? "", sku: String(k).padStart(4, "0"), nombre: it.name ?? it.nombre ?? "",
          cantidad, detalle: `${n.Folio ?? ""}${n.Cliente && n.Cliente !== "Mostrador" ? ` · ${n.Cliente}` : ""}${n.EstadoNota === "por_cobrar" ? " · se lo llevó sin pagar" : ""}`,
          folio: n.Folio ?? "", grupo: `ventas|${s ?? ""}`,
        })
      }
    }
    eventos.sort((a, b) => (b.fecha + b.hora).localeCompare(a.fecha + a.hora))
    res.json({ desde, hasta, sucursal: suc ?? "", sku: sku ? String(sku).padStart(4, "0") : "", eventos })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Imprimir folio ESC/POS
app.post("/api/print/folio", async (req, res) => {
  const { folio, printerName: bodyPrinter } = req.body
  if (!folio) return res.status(400).json({ error: "Falta folio" })
  if (!SERVIDOR_IMPRIME) return res.status(501).json({ error: "El servidor no manda a imprimir directo", motivo: "remoto" })
  const printerName = bodyPrinter || process.env.PRINTER_NAME
  if (!printerName) return res.status(400).json({ error: "No hay impresora configurada. Selecciónala en Ajustes.", motivo: "sin-impresora" })
  try {
    await rawPrint(printerName, buildFolioEscPos(folio))
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Cancelar nota
// Cancelar una nota. Las que siguen en la cola (sin cobrar) no han tocado el
// inventario: solo cambian de estado. Una ya cobrada sí lo descontó: se le
// regresa a la sucursal que surtió lo que no se haya devuelto antes, y su
// pedido de cliente (si se le llevaba) se cancela. Cancelar dos veces no
// regresa dos veces. Una cobrada solo la cancela gerencia o dirección.
app.patch("/api/caja/:id/cancelar", async (req, res) => {
  const id = parseInt(req.params.id, 10)
  try {
    const [n] = await nocoGet(T.ventas, `&where=(Id,eq,${id})&limit=1`)
    if (!n) return res.status(404).json({ error: "Nota no encontrada" })
    if (n.EstadoNota === "cancelada") return res.json({ ok: true, yaEstaba: true, regresado: 0 })
    const pagada = n.EstadoNota === "pagada" || n.EstadoNota === "por_cobrar"
    if (pagada && req.usuario && nivelDe(req.usuario.rol) < NIVEL_ROL.gerente) {
      return res.status(403).json({ error: "Una nota cobrada solo la cancela gerencia o dirección" })
    }
    // Primero se marca cancelada: si algo falla después, no queda una nota
    // cobrada con el inventario ya regresado (y no se puede regresar dos veces)
    const quien = quienEsCaja(req)
    const motivo = String(req.body?.motivo ?? "").replace(/\s+/g, " ").trim().slice(0, 200)
    await nocoPatch(T.ventas, { Id: id, EstadoNota: "cancelada", Estado: "cancelada",
      ...(n.EstadoNota === "por_cobrar" ? { [COL_POR_COBRAR]: JSON.stringify({ ...jsonDe(n[COL_POR_COBRAR], {}), cancelada: new Date().toISOString() }) } : {}),
      ...(pagada ? { Observaciones: [n.Observaciones, `[Cancelada ${fechaNegocio()} ${horaNegocio()} por ${quien.nombre}${motivo ? ": " + motivo : ""}; inventario regresado]`].filter(Boolean).join(" ") } : {}) })
    let regresado = 0
    if (pagada) {
      const campo = columnaSucursal(n.SurteDesde || n.Sucursal)
      const devuelto = devueltoPorLinea(n)
      for (const { it, idx } of lineasProducto(jsonDe(n.Items_JSON, []))) {
        const queda = (Number(it.qty) || 0) - (devuelto[idx] ?? 0)
        if (queda > 0) { await regresarStock(it, queda, campo, `Cancelación ${n.Folio}`); regresado++ }
      }
      if (T.pedidosClientes && n.Folio) {
        const [pc] = await nocoGet(T.pedidosClientes, `&where=(Folio,eq,${n.Folio})&limit=1`).catch(() => [])
        if (pc && pc.Estado !== "cancelado") await nocoPatch(T.pedidosClientes, { Id: pc.Id, Estado: "cancelado" }).catch(() => {})
      }
    }
    res.json({ ok: true, regresado })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

// ── Facturas CFDI ──────────────────────────────────────────
app.get("/api/facturas", exigeNivel("gerente"), async (req, res) => {
  try {
    const ventas = await nocoGet(T.ventas, "&where=(Estado,eq,pagada)&sort=-Fecha")
    res.json(ventas)
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/facturas/:id/solicitar", exigeNivel("gerente"), async (req, res) => {
  const { rfc, nombreFiscal, usoCfdi, regimenReceptor, email } = req.body
  try {
    await nocoPatch(T.ventas, {
      Id: parseInt(req.params.id),
      Factura_JSON: JSON.stringify({
        rfc, nombreFiscal, usoCfdi, regimenReceptor, email,
        estado: "solicitada",
        fechaSolicitud: new Date().toISOString(),
      }),
    })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.patch("/api/facturas/:id/cancelar", exigeNivel("gerente"), async (req, res) => {
  try {
    await nocoPatch(T.ventas, { Id: parseInt(req.params.id), Factura_JSON: "" })
    res.json({ ok: true })
  } catch (err) { res.status(500).json({ error: err.message }) }
})

app.get("/{*splat}", (req, res) => {
  res.sendFile(join(__dirname, "../dist/index.html"))
})

const PORT = process.env.PORT || 3001
app.listen(PORT, () => {
  console.log(`Servidor corriendo en :${PORT}`)
  console.log(`NocoDB:  ${NOCO_URL ? "OK" : "FALTA NOCO_URL"}`)
  console.log(`Supabase: ${conSupabase() ? "OK" : "sin configurar — login viejo y SIN candados de rol"}`)
  console.log(`OpenAI:  ${process.env.OPENAI_API_KEY ? "OK" : "sin llave — solo falla Tianguis IA"}`)
  if (SESSION_TOKEN === "dev-insecure-token") console.warn("SESSION_TOKEN sin definir: se está usando el de ejemplo, que es público")
})
