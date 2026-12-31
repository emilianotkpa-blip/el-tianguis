/**
 * recepcion-nota-50761.mjs
 * Carga la nota 50761 del proveedor (31/dic/2026) a Bodega:
 *   · Suma al inventario de Bodega (en piezas o en gramos)
 *   · Deja registro en Movimientos (tipo Entrada) para el historial
 *   · Guarda el costo por pieza / por gramo según la nota (precio sin IVA)
 *   · Renombra con la nomenclatura del proveedor (empaque en presentaciones)
 *   · Crea los productos que no existían
 *
 *   node scripts/recepcion-nota-50761.mjs            → vista previa + respaldo
 *   node scripts/recepcion-nota-50761.mjs --aplicar  → respalda y aplica
 */
import "dotenv/config"
import { writeFileSync } from "fs"

const URL_ = process.env.NOCO_URL, TOK = process.env.NOCO_TOKEN
const TP = process.env.NOCO_TABLE_PRODUCTOS, TS = process.env.NOCO_TABLE_STOCK, TM = process.env.NOCO_TABLE_MOVIMIENTOS
const APLICAR = process.argv.includes("--aplicar")
const FECHA = "2026-12-31"
const NOTA = "Nota proveedor 50761"
const H = { "xc-token": TOK, "Content-Type": "application/json" }

const pq = (n, precio = 0) => ({ id: `paq_${n}`, label: `Paquete ${n} pzs`, factor: n, nivel: "paquete", precio, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 })
const cj = (lbl, n, precio = 0) => ({ id: "caja", label: `Caja ${lbl}`, factor: n, nivel: "caja", precio, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 })

// sku: existente · nuevo: datos para crearlo · entra: piezas o gramos · costo: por pieza o por gramo
const RENGLONES = [
  { sku: 878, nombre: "Vaso #12 EU Reyma", entra: 2000, costo: 956.8965 / 1000, nota: "2 cajas 20/50" },
  { nuevo: { tipo: "vasos", marca: "Reyma", pres: [pq(50, 68), cj("20/50", 1000, 1360)] }, nombre: "Vaso #14 EU Reyma", entra: 2000, costo: 956.8965 / 1000, nota: "2 cajas 20/50" },
  { sku: 824, nombre: "Vaso #16 EU Reyma", entra: 2000, costo: 1074.1379 / 1000, nota: "2 cajas 20/50" },
  { nuevo: { tipo: "vasos", marca: "Reyma", pres: [pq(25), cj("20/25", 500)] }, nombre: "Vaso #32 EU Reyma", entra: 1500, costo: 819.8275 / 500, nota: "3 cajas 20/25" },
  { sku: 800, nombre: "Tapa Térmica 60 oz Blanca Convermex", entra: 1800, costo: 668.9655 / 300, nota: "6 cajas 30/10" },
  { sku: 767, nombre: "Tapa Vaso Térmico 4CH/6 Reyma", entra: 2000, costo: 206.8965 / 1000, nota: "2 cajas 20/50" },
  { sku: 802, nombre: "Tapa Vaso Térmico 4A/12 Reyma", entra: 2000, costo: 294.8275 / 1000, nota: "2 cajas 20/50" },
  { nuevo: { tipo: "tapas", marca: "Reyma", pres: [pq(50), cj("20/50", 1000)] }, nombre: "Tapa Vaso Térmico #8 Reyma", entra: 2000, costo: 255.1724 / 1000, nota: "2 cajas 20/50" },
  // Vaso plástico #10: se devolvió en la factura (pidieron el térmico), no se cuenta
  { sku: 887, nombre: "Vaso Térmico #20 Reyma", entra: 600, costo: 312.9310 / 300, nota: "2 cajas 20/15" },
  { nuevo: { tipo: "vasos", marca: "Reyma", pres: [pq(15), cj("20/15", 300)] }, nombre: "Vaso Térmico 1 L Reyma", entra: 3600, costo: 408.6206 / 300, nota: "12 cajas 20/15" },
  { sku: 16, nombre: "Contenedor RB-100 Reyma", entra: 1250, costo: 298.2758 / 250, nota: "5 cajas c/250", cajaFactor: 250 },
  { sku: 80, nombre: "Bolsa Camiseta Polipapel #1 (25x40) Reyma", entra: 50000, costo: 31.0344 / 1000, nota: "50 kg" },
  { sku: 81, nombre: "Bolsa Camiseta Polipapel #2 (25x50) Reyma", entra: 50000, costo: 31.0344 / 1000, nota: "50 kg" },
  { sku: 82, nombre: "Bolsa Camiseta Polipapel #3 (30x60) Reyma", entra: 50000, costo: 31.0344 / 1000, nota: "50 kg" },
  { sku: 27, nombre: "Bolsa Camiseta Poliseda #1 (25x40) Reyma", entra: 50000, costo: 54.3103 / 1000, nota: "50 kg" },
  { sku: 60, nombre: "Bolsa Camiseta Poliseda #2 (25x50) Reyma", entra: 50000, costo: 54.3103 / 1000, nota: "50 kg" },
  { sku: 973, nombre: "Bolsa Rollo Poliseda 25x35 Reyma", entra: 38600, costo: 53.4482 / 1000, nota: "38.6 kg" },
  { sku: 43, nombre: "Bolsa Natural Kileada 6x22 Polpusa", entra: 50000, costo: 70.6896 / 1000, nota: "50 kg" },
  { sku: 45, nombre: "Bolsa Natural Kileada 7x22 Polpusa", entra: 50000, costo: 70.6896 / 1000, nota: "50 kg" },
  { sku: 968, nombre: "Bolsa Natural Kileada 25x35 Reyma", entra: 50000, costo: 50 / 1000, nota: "50 kg" },
  { sku: 969, nombre: "Bolsa Natural Kileada 15x25 Reyma", entra: 50000, costo: 50 / 1000, nota: "50 kg" },
  { nuevo: { tipo: "bolsas", marca: "Reyma", unidadBase: "gramo", bascula: "si", pres: [
      { id: "detalle", label: "Al detalle", factor: null, nivel: "gramo", precio: 0, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 },
      { id: "paq_5kg", label: "Paquete 5 kg", factor: 5000, nivel: "paquete", precio: 0, activo: true, descuento: false, codigoBarras: "", mayoreo: false, precioMayoreo: 0 },
    ] }, nombre: "Lámina Cortada 30x40 Reyma", entra: 20000, costo: 252.5862 / 5000, nota: "4 paquetes de 5 kg" },
  { sku: 305, nombre: "Contenedor 7x7 Liso S/C Reyma", entra: 2000, costo: 248.2758 / 200, nota: "10 bultos c/200" },
  { sku: 304, nombre: "Contenedor 7x7 División S/C Reyma", entra: 2000, costo: 248.2758 / 200, nota: "10 bultos c/200" },
]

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
async function llamar(method, t, body) {
  const r = await fetch(`${URL_}/api/v2/tables/${t}/records`, { method, headers: H, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${method} ${t}: ${r.status} ${await r.text()}`)
  return r.json()
}

const prods = await todos(TP)
const stocks = await todos(TS)
let siguiente = Math.max(...prods.map(p => Number(p.Codigo) || 0)) + 1
const fmt = (n) => n.toLocaleString("es-MX")

const plan = RENGLONES.map(r => {
  if (r.nuevo) return { ...r, codigo: siguiente++ }
  const p = prods.find(x => Number(x.Codigo) === r.sku)
  if (!p) throw new Error(`No existe el producto ${r.sku}`)
  const s = stocks.find(x => Number(x.Producto_Codigo) === r.sku)
  if (!s) throw new Error(`Sin renglón de inventario: ${r.sku}`)
  return { ...r, p, s, codigo: r.sku }
})

for (const x of plan) {
  const cod = String(x.codigo).padStart(4, "0")
  const unidad = x.entra >= 10000 && !x.nuevo?.tipo?.match(/vasos|tapas/) && (x.p?.UnidadBase === "gramo" || x.nuevo?.unidadBase === "gramo" || x.p?.Tipo === "bolsas") ? `${fmt(x.entra / 1000)} kg` : `${fmt(x.entra)} pzs`
  if (x.nuevo) console.log(`NUEVO ${cod}  ${x.nombre}  · entra ${unidad} · costo $${x.costo.toFixed(4)}`)
  else console.log(`${cod}  ${x.p.Descripcion.trim()}${x.p.Descripcion.trim() !== x.nombre ? `  →  ${x.nombre}` : ""}  · Bodega ${fmt(x.s.Bodega ?? 0)} + ${unidad} · costo $${(x.p.Costo ?? 0)} → $${x.costo.toFixed(4)}${x.cajaFactor ? ` · caja ×${x.cajaFactor}` : ""}`)
}

const archivo = `scripts/respaldo-nota-50761-${Date.now()}.json`
writeFileSync(archivo, JSON.stringify(plan.filter(x => x.p).map(x => ({ producto: x.p, stock: x.s })), null, 1))
console.log(`\nRespaldo: ${archivo}`)
if (!APLICAR) { console.log("Vista previa: no se cambió nada. Con --aplicar se guarda."); process.exit(0) }

for (const x of plan) {
  if (x.nuevo) {
    const prod = await llamar("POST", TP, {
      Descripcion: x.nombre, Tipo: x.nuevo.tipo, Marca: x.nuevo.marca, Stock_Minimo: 5,
      Costo: Number(x.costo.toFixed(4)), Precio: x.nuevo.pres.find(p => p.precio > 0)?.precio ?? 0,
      Facturable: true, PiezasPorUnidad: 1, Presentaciones: JSON.stringify(x.nuevo.pres),
    })
    await llamar("PATCH", TP, { Id: prod.Id, Codigo: x.codigo, CodigoBarras: String(x.codigo).padStart(4, "0"), Proveedor: "Reyma",
      ...(x.nuevo.unidadBase ? { UnidadBase: x.nuevo.unidadBase } : {}), ...(x.nuevo.bascula ? { Bascula: x.nuevo.bascula } : {}) })
    const st = await llamar("POST", TS, { Descripcion: x.nombre, Centro: 0, Repostero: 0, Bodega: x.entra, Total: x.entra })
    await llamar("PATCH", TS, { Id: st.Id, Producto_Codigo: x.codigo })
  } else {
    const upd = { Id: x.p.Id, Descripcion: x.nombre, Costo: Number(x.costo.toFixed(4)) }
    if (x.cajaFactor) {
      let pres = []; try { pres = JSON.parse(x.p.Presentaciones || "[]") } catch {}
      upd.Presentaciones = JSON.stringify(pres.map(p => p.nivel === "caja" || /^caja/i.test(p.label ?? "") ? { ...p, factor: x.cajaFactor, label: `Caja c/${x.cajaFactor}` } : p))
    }
    await llamar("PATCH", TP, upd)
    const bodega = (x.s.Bodega ?? 0) + x.entra
    await llamar("PATCH", TS, { Id: x.s.Id, Descripcion: x.nombre, Bodega: bodega, Total: (x.s.Centro ?? 0) + (x.s.Repostero ?? 0) + bodega })
  }
  await llamar("POST", TM, { Fecha: FECHA, Tipo: "Entrada", Producto_Codigo: x.codigo, Descripcion: x.nombre, Sucursal: "Bodega",
    Cantidad: x.entra, Observaciones: `${NOTA} · ${x.nota} · costo $${x.costo.toFixed(4)} c/u` })
  console.log("✓", String(x.codigo).padStart(4, "0"), x.nombre)
}
console.log(`Listo: ${plan.length} renglones cargados a Bodega`)
