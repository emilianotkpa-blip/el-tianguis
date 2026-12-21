/**
 * comparar-inventario-excel.mjs — SOLO LECTURA, no escribe nada en NocoDB.
 *
 * Compara el saldo de Bodega del Excel de control (REYMA / INIX, en CAJAS)
 * contra el stock de Bodega del sistema, pasado a cajas.
 *
 * Entrada: la hoja de empate "Tianguis - empate inventario REYMA-INIX vs
 * sistema.xlsx" (pestaña "Empate Excel → sistema"). Si alguien llenó la
 * columna "Cód. sistema CORRECTO", se usa esa en lugar de la propuesta.
 *
 * Uso:
 *   node scripts/comparar-inventario-excel.mjs "<ruta empate.xlsx>" ["<ruta salida.xlsx>"]
 *
 * Necesita NOCO_URL, NOCO_TOKEN, NOCO_TABLE_PRODUCTOS y NOCO_TABLE_STOCK
 * vigentes en el .env (los mismos del servidor).
 */
import XLSX from "xlsx"
import "dotenv/config"

const { NOCO_URL, NOCO_TOKEN, NOCO_TABLE_PRODUCTOS: T_PRODS, NOCO_TABLE_STOCK: T_STOCK } = process.env
const [entrada, salida = entrada.replace(/\.xlsx$/i, "") + " - COMPARACION.xlsx"] = process.argv.slice(2)
if (!entrada) { console.error("Falta la ruta de la hoja de empate"); process.exit(1) }

async function nocoGet(tabla) {
  const todo = []
  for (let offset = 0; ; offset += 200) {
    const r = await fetch(`${NOCO_URL}/api/v2/tables/${tabla}/records?limit=200&offset=${offset}`, { headers: { "xc-token": NOCO_TOKEN } })
    if (!r.ok) throw new Error(`NocoDB ${r.status}: ${await r.text()}`)
    const d = await r.json()
    todo.push(...(d.list ?? []))
    if ((d.list ?? []).length < 200 || d.pageInfo?.isLastPage) break
  }
  return todo
}

// Piezas que trae una caja: la presentación caja/bulto más grande; si no
// hay, PiezasPorUnidad. Sin eso no se puede pasar a cajas.
function piezasPorCaja(p) {
  let pres = []
  // NocoDB a veces la entrega ya como objeto (campo JSON) y no como texto
  try { pres = typeof p.Presentaciones === "string" ? JSON.parse(p.Presentaciones) : (p.Presentaciones ?? []) } catch {}
  if (!Array.isArray(pres)) pres = Object.values(pres ?? {})
  const cajas = pres.filter(x => /caja|bul/i.test(`${x.id} ${x.nivel} ${x.label}`) && Number(x.factor) > 1)
  if (cajas.length) return Math.max(...cajas.map(x => Number(x.factor)))
  const ppu = Number(p.PiezasPorUnidad)
  return ppu > 1 ? ppu : null
}

const filas = XLSX.utils.sheet_to_json(XLSX.readFile(entrada).Sheets["Empate Excel → sistema"], { defval: "" })
const [prods, stock] = await Promise.all([nocoGet(T_PRODS), nocoGet(T_STOCK)])
const porCodigo = new Map(prods.map(p => [Number(p.Codigo), p]))
const stockDe = new Map(stock.map(s => [Number(s.Producto_Codigo), s]))

// Varios renglones del Excel pueden ser el mismo producto del sistema: se suman.
const grupos = new Map()
let sinCodigo = 0
for (const f of filas) {
  if (f["¿Con movimiento?"] !== "Sí") continue
  const cod = String(f["Cód. sistema CORRECTO (llenar si está mal)"] || f["Cód. sistema propuesto"] || "").trim()
  if (!cod) { sinCodigo++; continue }
  const g = grupos.get(Number(cod)) ?? { cod, renglones: [], saldo: 0, negativos: 0, revisar: false }
  g.renglones.push(`${f["Cód. Excel"]} ${f["Descripción Excel"]}`)
  g.saldo += Number(f["Saldo (Excel)"]) || 0
  if (Number(f["Saldo (Excel)"]) < 0) g.negativos++
  if (f["Empate"] !== "Seguro" && !f["Cód. sistema CORRECTO (llenar si está mal)"]) g.revisar = true
  grupos.set(Number(cod), g)
}

const salidaFilas = []
for (const [cod, g] of grupos) {
  const p = porCodigo.get(cod)
  const s = stockDe.get(cod) ?? {}
  const piezas = Number(s.Bodega ?? 0)
  const ppc = p ? piezasPorCaja(p) : null
  const cajasSis = ppc ? Math.round((piezas / ppc) * 100) / 100 : null
  const excel = Math.round(g.saldo * 100) / 100
  const dif = cajasSis === null ? null : Math.round((cajasSis - excel) * 100) / 100
  const estado = !p ? "Código no existe en el sistema"
    : g.negativos ? "Excel en negativo (sin inventario inicial)"
    : cajasSis === null ? "Sin piezas por caja en el sistema"
    : Math.abs(dif) < 0.01 ? "Igual"
    : dif > 0 ? "Sistema tiene más" : "Excel tiene más"
  salidaFilas.push({
    "Cód. sistema": String(cod).padStart(4, "0"), "Nombre en sistema": p?.Descripcion ?? "",
    "Renglones del Excel": g.renglones.join(" | "),
    "Empate a revisar": g.revisar ? "Sí" : "",
    "Bodega Excel (cajas)": excel,
    "Bodega sistema (piezas)": piezas, "Piezas por caja": ppc ?? "",
    "Bodega sistema (cajas)": cajasSis ?? "", "Diferencia (sistema − Excel)": dif ?? "",
    "Resultado": estado,
  })
}
const orden = ["Excel tiene más", "Sistema tiene más", "Excel en negativo (sin inventario inicial)", "Sin piezas por caja en el sistema", "Código no existe en el sistema", "Igual"]
salidaFilas.sort((a, b) => orden.indexOf(a.Resultado) - orden.indexOf(b.Resultado) || Math.abs(b["Diferencia (sistema − Excel)"] || 0) - Math.abs(a["Diferencia (sistema − Excel)"] || 0))

const wb = XLSX.utils.book_new()
const h = XLSX.utils.json_to_sheet(salidaFilas)
h["!cols"] = [10, 38, 50, 9, 12, 12, 10, 12, 14, 34].map(wch => ({ wch }))
h["!autofilter"] = { ref: h["!ref"] }
XLSX.utils.book_append_sheet(wb, h, "Comparación Bodega")
XLSX.writeFile(wb, salida)

const cuenta = {}
for (const f of salidaFilas) cuenta[f.Resultado] = (cuenta[f.Resultado] ?? 0) + 1
console.log(`Comparados: ${salidaFilas.length} productos del sistema (${sinCodigo} renglones del Excel sin pareja, fuera)`)
for (const k of orden) if (cuenta[k]) console.log(`  ${k}: ${cuenta[k]}`)
console.log(`Archivo: ${salida}`)
