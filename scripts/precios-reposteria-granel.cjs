// Captura la lista "PRECIOS" de repostería a granel (foto del 22-dic-2026):
// 1/4 kg, 1/2 kg y 1 kg. Actualiza los que ya existen y crea los que faltan.
// Uso: NOCO_TOKEN=... node scripts/precios-reposteria-granel.js
require("dotenv").config({ quiet: true })
const fs = require("fs")
const U = process.env.NOCO_URL, TP = process.env.NOCO_TABLE_PRODUCTOS, TS = process.env.NOCO_TABLE_STOCK
const H = { "xc-token": process.env.NOCO_TOKEN, "Content-Type": "application/json" }
const api = async (t, method, body, q = "") => {
  const r = await fetch(`${U}/api/v2/tables/${t}/records${q}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined })
  if (!r.ok) throw new Error(`${method} ${r.status} ${await r.text()}`)
  return r.json()
}
const pres = (id, label, factor, precio) => ({ id, label, factor, nivel: "gramo", precio, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 })
const kilos = (c, m, k) => [
  c != null && pres("cuarto", "1/4 kg (250 g)", 250, c),
  m != null && pres("medio", "1/2 kg (500 g)", 500, m),
  k != null && pres("kilo", "1 kg", 1000, k),
].filter(Boolean)

// Existentes (por Codigo): presentaciones nuevas
const ACTUALIZAR = {
  173: kilos(110, 220, 440),   // CMC 1kg
  220: kilos(70, 140, 280),    // Grenetina
  218: kilos(25, 50, 95),      // Granillo colores
  217: kilos(null, 40, 75),    // Granillo chocolate (1/4 ilegible en la foto)
  191: kilos(null, 100, 200),  // Coco rayado (1/4 ilegible en la foto)
  223: kilos(6, 12, 22),       // Harina de trigo El Abuelo
  176: kilos(null, null, 395), // Cacao Turín
  247: [pres("medio", "Paquete 500 g", 500, 68)], // Royal Icing 500 g
}
const NUEZ = 238
const CREAR = [
  ["Cocoa Hershey's a granel", 120, 220, 440],
  ["Bicarbonato a granel", null, 25, 45],
  ["Merengue en polvo a granel", 110, 210, 420],
  ["Royal (polvo para hornear) a granel", 15, 30, 55],
  ["Fécula de maíz a granel", 10, 20, 36],
  ["Azúcar glass a granel", 20, 35, 60],
  ["Cremola a granel", 110, 240, 480],
  ["Crémor tártaro a granel", 90, 180, 350],
  ["Grajea a granel", 15, 30, 60],
  ["Goma xantana a granel", 100, 200, 400],
  ["Base para helado a granel", 50, 95, 190],
  ["Canela molida a granel", 20, 40, 75],
  ["Canela en rajas a granel", 125, 250, 490],
  ["Manteca vegetal a granel", 25, 45, 85],
]

;(async () => {
  let todos = [], off = 0
  for (;;) { const r = await api(TP, "GET", null, `?limit=1000&offset=${off}`); todos.push(...r.list); if (r.pageInfo.isLastPage) break; off += 1000 }
  const porCod = new Map(todos.map(p => [Number(p.Codigo), p]))
  const tocados = [...Object.keys(ACTUALIZAR).map(Number), NUEZ].map(c => porCod.get(c))
  const resp = `scripts/respaldo-reposteria-granel-${Date.now()}.json`
  fs.writeFileSync(resp, JSON.stringify(tocados, null, 1))
  console.log("respaldo", resp)

  for (const [cod, nuevas] of Object.entries(ACTUALIZAR)) {
    const p = porCod.get(Number(cod))
    await api(TP, "PATCH", { Id: p.Id, Presentaciones: JSON.stringify(nuevas), Precio: nuevas[0].precio })
    console.log("✓", p.Descripcion, nuevas.map(x => `${x.label} $${x.precio}`).join(" · "))
  }

  // Nuez: precios de la lista; el "10 g a $37" salía de dividir $370 y no es real
  const n = porCod.get(NUEZ)
  let pn = JSON.parse(n.Presentaciones || "[]").map(x =>
    x.id === "granel" ? { ...x, precio: 350 } : x.id === "10g" ? { ...x, activo: false } :
    x.id === "cuarto" ? { ...x, precio: 90 } : x.id === "medio" ? { ...x, precio: 175 } : x)
  pn = [pres("50g", "50 g", 50, 25), pres("100g", "100 g", 100, 45), ...pn.filter(x => x.id !== "kilo"), pres("kilo", "1 kg", 1000, 350)]
  await api(TP, "PATCH", { Id: n.Id, Presentaciones: JSON.stringify(pn), Precio: 25 })
  console.log("✓", n.Descripcion, pn.filter(x => x.activo).map(x => `${x.label} $${x.precio}`).join(" · "))

  let codigo = Math.max(...todos.map(p => parseInt(p.Codigo, 10) || 0))
  const ya = new Set(todos.map(p => String(p.Descripcion).trim().toLowerCase()))
  for (const [nombre, c, m, k] of CREAR) {
    if (ya.has(nombre.toLowerCase())) { console.log("ya existe", nombre); continue }
    codigo++
    const pr = kilos(c, m, k)
    const prod = await api(TP, "POST", {
      Descripcion: nombre, Tipo: "comestibles", Unidad: "", Marca: "", Stock_Minimo: 5, Costo: 0,
      Precio: pr[0].precio, Facturable: false, PiezasPorUnidad: 1, Presentaciones: JSON.stringify(pr),
    })
    await api(TP, "PATCH", { Id: prod.Id, Codigo: codigo, CodigoBarras: "", Proveedor: "", InvMaximo: 0 })
    const ini = 100000, niv = JSON.stringify({ centro: { gramo: ini }, repostero: { gramo: ini }, bodega: { gramo: ini } })
    const s = await api(TS, "POST", { Descripcion: nombre, Centro: ini, Repostero: ini, Bodega: ini, Total: ini * 3 })
    await api(TS, "PATCH", { Id: s.Id, Producto_Codigo: codigo, StockNiveles: niv })
    console.log("+", String(codigo).padStart(4, "0"), nombre, pr.map(x => `${x.label} $${x.precio}`).join(" · "))
  }
})().catch(e => { console.error(e.message); process.exit(1) })
