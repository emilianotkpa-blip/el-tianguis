/**
 * bolsas-sin-cuarto-medio.mjs
 *
 * En las bolsas el 1/4 kg y el 1/2 kg se pesan en la báscula (precio "Al
 * detalle"); en Ventas solo quedan 1 kg, bulto y, si la tiene, la pieza.
 * Esas dos presentaciones no se borran: se desactivan (activo: false) para
 * conservar el precio y poder regresarlas desde Productos si hace falta.
 *
 * Uso:
 *   node scripts/bolsas-sin-cuarto-medio.mjs            → solo muestra (no escribe)
 *   node scripts/bolsas-sin-cuarto-medio.mjs --aplicar  → escribe en NocoDB y deja respaldo
 */
import "dotenv/config"
import fs from "fs"

const { NOCO_URL, NOCO_TOKEN, NOCO_TABLE_PRODUCTOS: T_PROD } = process.env
const APLICAR = process.argv.includes("--aplicar")
const H = { "xc-token": NOCO_TOKEN, "Content-Type": "application/json" }

const esCuartoMedio = (x) =>
  ["cuarto", "medio"].includes(String(x?.id)) || /^1\/[24]\s*kg/i.test(String(x?.label ?? "").trim())

async function todos() {
  const out = []
  for (let offset = 0; ; offset += 200) {
    const r = await fetch(`${NOCO_URL}/api/v2/tables/${T_PROD}/records?limit=200&offset=${offset}`, { headers: H })
    if (!r.ok) throw new Error(`NocoDB ${r.status}: ${await r.text()}`)
    const j = await r.json()
    out.push(...j.list)
    if (j.pageInfo?.isLastPage !== false || !j.list.length) break
  }
  return out
}

const presDe = (p) => {
  let v = p.Presentaciones
  if (typeof v === "string") { try { v = JSON.parse(v) } catch { v = [] } }
  if (v && !Array.isArray(v)) v = Object.values(v)
  return Array.isArray(v) ? v : []
}

const productos = (await todos()).filter(p => String(p.Tipo ?? "").toLowerCase() === "bolsas")
const cambios = []
for (const p of productos) {
  const pres = presDe(p)
  if (!pres.some(x => esCuartoMedio(x) && x.activo !== false)) continue
  const nuevas = pres.map(x => esCuartoMedio(x) ? { ...x, activo: false } : x)
  cambios.push({ p, antes: p.Presentaciones, nuevas })
}

console.log(`Bolsas: ${productos.length} · con 1/4 o 1/2 kg activos: ${cambios.length}`)
for (const c of cambios.slice(0, 15)) console.log(`  ${String(c.p.Codigo).padStart(4, "0")} ${c.p.Descripcion}`)
if (cambios.length > 15) console.log(`  … y ${cambios.length - 15} más`)

if (!APLICAR) { console.log("\nSolo vista previa. Agrega --aplicar para escribir."); process.exit(0) }

const respaldo = `scripts/respaldo-bolsas-cuarto-medio-${Date.now()}.json`
fs.writeFileSync(respaldo, JSON.stringify(cambios.map(c => ({ Id: c.p.Id, Codigo: c.p.Codigo, Presentaciones: c.antes })), null, 2))
console.log(`Respaldo: ${respaldo}`)

for (const c of cambios) {
  const r = await fetch(`${NOCO_URL}/api/v2/tables/${T_PROD}/records`, {
    method: "PATCH", headers: H, body: JSON.stringify({ Id: c.p.Id, Presentaciones: JSON.stringify(c.nuevas) }),
  })
  if (!r.ok) throw new Error(`Falló ${c.p.Codigo}: ${r.status} ${await r.text()}`)
}
console.log(`Listo: ${cambios.length} bolsas sin 1/4 ni 1/2 kg en Ventas.`)
