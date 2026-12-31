/**
 * polipapel-a-kilo.mjs
 * Pasa las "Bolsas camiseta polipapel" a kilaje con báscula, igual que las
 * bolsas en rollo Reyma:
 *   · UnidadBase = gramo, Bascula = si
 *   · "A detalle" (pieza) → "Al detalle" por gramo (el precio es el del kilo)
 *   · Paquete de 1 kg → factor 1000 g; Bulto de 25 kg → 25000 g
 *   · Inventario: cada kilo contado pasa a 1000 g (no cambia la cantidad real)
 *
 * Uso:
 *   node scripts/polipapel-a-kilo.mjs            → solo muestra qué haría y guarda respaldo
 *   node scripts/polipapel-a-kilo.mjs --aplicar  → respalda y aplica
 * Lee NOCO_URL / NOCO_TOKEN / NOCO_TABLE_PRODUCTOS / NOCO_TABLE_STOCK del entorno (.env).
 */
import "dotenv/config"
import { writeFileSync } from "fs"

const URL_ = process.env.NOCO_URL, TOK = process.env.NOCO_TOKEN
const TP = process.env.NOCO_TABLE_PRODUCTOS, TS = process.env.NOCO_TABLE_STOCK
const APLICAR = process.argv.includes("--aplicar")
const FILTRO = /polipapel|poli papel|poli-papel/i

const H = { "xc-token": TOK, "Content-Type": "application/json" }
async function todos(t) {
  const out = []
  for (let off = 0; ; off += 200) {
    const r = await fetch(`${URL_}/api/v2/tables/${t}/records?limit=200&offset=${off}`, { headers: H })
    if (!r.ok) throw new Error(`Lectura ${t}: ${r.status}`)
    const l = (await r.json()).list ?? []
    out.push(...l)
    if (l.length < 200) return out
  }
}
async function patch(t, body) {
  const r = await fetch(`${URL_}/api/v2/tables/${t}/records`, { method: "PATCH", headers: H, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`PATCH ${t}: ${r.status} ${await r.text()}`)
}

const prods = (await todos(TP)).filter(p => FILTRO.test(p.Descripcion ?? "") && p.Activo !== false)
const stocks = await todos(TS)
if (!prods.length) { console.log("No hay productos de polipapel"); process.exit(0) }
// Las columnas las crea la app al primer uso; aquí se revisan (y se crean solo al aplicar)
const meta = await (await fetch(`${URL_}/api/v2/meta/tables/${TP}`, { headers: H })).json()
for (const col of ["UnidadBase", "Bascula"]) {
  if ((meta.columns ?? []).some(c => c.title === col)) continue
  if (!APLICAR) { console.log(`(Al aplicar se crea la columna ${col})`); continue }
  const r = await fetch(`${URL_}/api/v2/meta/tables/${TP}/columns`, { method: "POST", headers: H, body: JSON.stringify({ title: col, column_name: col, uidt: "SingleLineText" }) })
  if (!r.ok) { console.error(`No se pudo crear la columna ${col}: ${r.status}`); process.exit(1) }
}

const plan = prods.map(p => {
  let pres = []
  try { pres = JSON.parse(p.Presentaciones || "[]") } catch {}
  const nuevas = []
  for (const x of pres) {
    const f = Number(x.factor) || 1
    if ((x.nivel === "pieza" || x.nivel === "gramo") && f === 1 && !nuevas.some(n => n.nivel === "gramo")) {
      nuevas.push({ ...x, id: "detalle", label: "Al detalle", factor: null, nivel: "gramo" })
    } else if (x.nivel === "pieza" && f === 1) {
      // Otra "pieza" suelta (ej. una bolsa a $2): no se sabe cuánto pesa. Se
      // apaga; en la báscula "por precio" se cobra igual y sale el peso.
      nuevas.push({ ...x, activo: false, nota: "Apagada al pasar a kilaje: vender por precio en la báscula" })
    } else if (x.nivel === "gramo" && x.factor == null) {
      nuevas.push(x)                                // ya estaba por gramo
    } else {
      nuevas.push({ ...x, factor: f * 1000 })       // 1 kg → 1000 g, bulto 25 → 25000 g
    }
  }
  const detalle = nuevas.find(n => n.nivel === "gramo" && n.factor == null)
  if (!detalle) nuevas.unshift({ id: "detalle", label: "Al detalle", factor: null, nivel: "gramo", precio: Number(p.Precio) || 0, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 })
  if (!nuevas.some(n => Number(n.factor) === 1000)) {
    const d = nuevas.find(n => n.factor == null)
    nuevas.push({ id: "kilo", label: "1 kg", factor: 1000, nivel: "paquete", precio: d.precio, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 })
  }
  const s = stocks.find(x => x.Producto_Codigo === p.Codigo)
  const yaGramo = p.UnidadBase === "gramo"
  const k = yaGramo ? 1 : 1000
  return {
    p, s, antes: { pres, UnidadBase: p.UnidadBase, Bascula: p.Bascula, stock: s && { Centro: s.Centro, Repostero: s.Repostero, Bodega: s.Bodega, Total: s.Total } },
    prod: { Id: p.Id, Presentaciones: JSON.stringify(nuevas), UnidadBase: "gramo", Bascula: "si" },
    stock: s && { Id: s.Id, Centro: (s.Centro ?? 0) * k, Repostero: (s.Repostero ?? 0) * k, Bodega: (s.Bodega ?? 0) * k, Total: (s.Total ?? 0) * k },
    nuevas,
  }
})

const kg = (g) => `${(g / 1000).toLocaleString("es-MX")} kg`
for (const x of plan) {
  console.log(`\n${String(x.p.Codigo).padStart(4, "0")} ${x.p.Descripcion}`)
  console.log("  antes:  " + x.antes.pres.map(a => `${a.label.trim()} $${a.precio} (×${a.factor ?? "g"})`).join(" · "))
  console.log("  después:" + x.nuevas.map(a => ` ${a.label.trim()} $${a.precio}${a.activo === false ? " [APAGADA]" : ""}${a.factor ? ` (${kg(a.factor)})` : " por kilo, se pesa"}`).join(" ·"))
  if (x.stock) console.log(`  inventario: centro ${kg(x.stock.Centro)} · repostero ${kg(x.stock.Repostero)} · bodega ${kg(x.stock.Bodega)}`)
}

const archivo = `scripts/respaldo-polipapel-${Date.now()}.json`
writeFileSync(archivo, JSON.stringify(plan.map(x => ({ producto: x.p, stock: x.s })), null, 1))
console.log(`\nRespaldo: ${archivo}`)
if (!APLICAR) { console.log("Vista previa: no se cambió nada. Con --aplicar se guarda."); process.exit(0) }

for (const x of plan) {
  await patch(TP, x.prod)
  if (x.stock) await patch(TS, x.stock)
  console.log("✓", x.p.Descripcion)
}
console.log(`Listo: ${plan.length} productos por kilo con báscula`)
