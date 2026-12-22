/**
 * nocodb-sandbox.mjs — NocoDB de mentiras para probar en local sin tocar datos.
 *
 * Al arrancar copia (solo lectura) las tablas reales del .env y las sirve desde
 * memoria con la misma API v2 que usa el servidor. Todo lo que se escriba en
 * local (ventas, precios, productos) vive solo aquí y se pierde al cerrarlo.
 *
 * Agrega un usuario de prueba de dirección (solo en esta copia):
 *   correo: prueba@local   contraseña: la de SANDBOX_PASSWORD (o "prueba123")
 *
 * Uso (desde la carpeta del proyecto):
 *   NOCO_REAL_TOKEN=<token vigente> node scripts/nocodb-sandbox.mjs
 * Luego el servidor con NOCO_URL=http://localhost:4600 y NOCO_TOKEN=sandbox.
 */
import http from "http"
import "dotenv/config"

const REAL_URL = process.env.NOCO_URL
const REAL_TOKEN = process.env.NOCO_REAL_TOKEN
const PUERTO = Number(process.env.SANDBOX_PORT || 4600)
if (!REAL_TOKEN) { console.error("Falta NOCO_REAL_TOKEN (solo se usa para leer la copia)"); process.exit(1) }

const tablas = Object.fromEntries(Object.entries(process.env)
  .filter(([k, v]) => k.startsWith("NOCO_TABLE_") && v)
  .map(([k, v]) => [v, { nombre: k.replace("NOCO_TABLE_", ""), filas: [], columnas: new Set() }]))

async function copiar(id) {
  const t = tablas[id]
  for (let offset = 0; ; offset += 200) {
    const r = await fetch(`${REAL_URL}/api/v2/tables/${id}/records?limit=200&offset=${offset}`, { headers: { "xc-token": REAL_TOKEN } })
    if (!r.ok) throw new Error(`${t.nombre}: ${r.status}`)
    const d = await r.json()
    t.filas.push(...(d.list ?? []))
    if ((d.list ?? []).length < 200 || d.pageInfo?.isLastPage) break
  }
  for (const f of t.filas) Object.keys(f).forEach(k => t.columnas.add(k))
  console.log(`  ${t.nombre}: ${t.filas.length} filas`)
}
console.log("Copiando datos reales (solo lectura)…")
for (const id of Object.keys(tablas)) await copiar(id)

const equipo = Object.values(tablas).find(t => t.nombre === "EQUIPO")
if (equipo) equipo.filas.push({
  Id: 900000, Nombre: "Prueba Local", Gmail: "prueba@local", Rol: "directivo",
  Contrasena: process.env.SANDBOX_PASSWORD || "prueba123", Sucursal: "centro", Activo: true,
})

// ── Filtros: (Campo,op,valor)~and(...) tal como los manda el servidor ──
const norm = (v) => String(v ?? "").toLowerCase()
function cumple(fila, cond) {
  const m = /^\(?([^,]+),([a-z]+),?(.*?)\)?$/i.exec(cond.trim())
  if (!m) return true
  const [, campo, op, valorCrudo] = m
  const v = fila[campo], valor = valorCrudo
  switch (op) {
    case "eq":   return norm(v) === norm(valor) || (Number(v) === Number(valor) && valor !== "")
    case "neq":  return !(norm(v) === norm(valor))
    case "like": { const re = new RegExp("^" + norm(valor).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$"); return re.test(norm(v)) }
    case "in":   return valor.split(",").map(norm).includes(norm(v))
    case "gt":   return Number(v) > Number(valor)
    case "lt":   return Number(v) < Number(valor)
    default:     return true
  }
}
const filtrar = (filas, wheres) => filas.filter(f => wheres.every(w => w.split(/~and/).every(c => cumple(f, c))))

function ordenar(filas, sort) {
  if (!sort) return filas
  const desc = sort.startsWith("-"), campo = sort.replace(/^-/, "")
  return [...filas].sort((a, b) => {
    const x = a[campo], y = b[campo]
    const r = (typeof x === "number" && typeof y === "number") ? x - y : String(x ?? "").localeCompare(String(y ?? ""))
    return desc ? -r : r
  })
}

const enviar = (res, cod, obj) => { res.writeHead(cod, { "content-type": "application/json" }); res.end(JSON.stringify(obj)) }

http.createServer((req, res) => {
  let cuerpo = ""
  req.on("data", d => cuerpo += d)
  req.on("end", () => {
    const u = new URL(req.url, "http://x")
    // Tablas de la base: listar y crear (las crea el servidor, p. ej. TurnosCaja)
    const base = /^\/api\/v2\/meta\/bases\/([^/]+)\/tables$/.exec(u.pathname)
    if (base) {
      if (req.method === "POST") {
        const d = JSON.parse(cuerpo || "{}")
        const id = "sb_" + String(d.title || d.table_name).toLowerCase()
        tablas[id] = { nombre: d.title || d.table_name, filas: [], columnas: new Set(["Id", "CreatedAt", "UpdatedAt", ...(d.columns ?? []).map(x => x.title)]) }
        console.log("  tabla nueva:", tablas[id].nombre)
        return enviar(res, 200, { id, title: tablas[id].nombre })
      }
      return enviar(res, 200, { list: Object.entries(tablas).map(([id, t]) => ({ id, title: t.nombre, table_name: t.nombre })) })
    }
    const meta = /^\/api\/v2\/meta\/tables\/([^/]+)(\/columns)?$/.exec(u.pathname)
    if (meta) {
      const t = tablas[meta[1]]
      if (!t) return enviar(res, 404, { msg: "tabla" })
      if (req.method === "POST") { t.columnas.add(JSON.parse(cuerpo || "{}").title); return enviar(res, 200, {}) }
      return enviar(res, 200, { base_id: "sandbox", columns: [...t.columnas].map(title => ({ title, column_name: title })) })
    }
    if (u.pathname.startsWith("/api/v2/storage/upload")) return enviar(res, 200, [{ path: `sandbox/${Date.now()}.jpg`, mimetype: "image/jpeg" }])

    const rec = /^\/api\/v2\/tables\/([^/]+)\/records$/.exec(u.pathname)
    const t = rec && tablas[rec[1]]
    if (!t) return enviar(res, 404, { msg: "no existe" })
    const lista = (b) => Array.isArray(b) ? b : [b]

    if (req.method === "GET") {
      const filas = ordenar(filtrar(t.filas, u.searchParams.getAll("where")), u.searchParams.get("sort"))
      const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 25)
      const pag = filas.slice(off, off + lim)
      return enviar(res, 200, { list: pag, pageInfo: { totalRows: filas.length, isLastPage: off + lim >= filas.length } })
    }
    const datos = lista(JSON.parse(cuerpo || "{}"))
    if (req.method === "POST") {
      const hechos = datos.map(d => {
        const Id = Math.max(0, ...t.filas.map(f => Number(f.Id) || 0)) + 1
        const fila = { ...d, Id, CreatedAt: new Date().toISOString(), UpdatedAt: new Date().toISOString() }
        t.filas.push(fila); Object.keys(fila).forEach(k => t.columnas.add(k))
        return { Id }
      })
      return enviar(res, 200, Array.isArray(JSON.parse(cuerpo || "{}")) ? hechos : hechos[0])
    }
    if (req.method === "PATCH") {
      for (const d of datos) {
        const fila = t.filas.find(f => Number(f.Id) === Number(d.Id))
        if (fila) { Object.assign(fila, d, { UpdatedAt: new Date().toISOString() }); Object.keys(d).forEach(k => t.columnas.add(k)) }
      }
      return enviar(res, 200, datos.map(d => ({ Id: d.Id })))
    }
    if (req.method === "DELETE") {
      for (const d of datos) t.filas = t.filas.filter(f => Number(f.Id) !== Number(d.Id))
      return enviar(res, 200, {})
    }
    enviar(res, 405, {})
  })
}).listen(PUERTO, () => console.log(`NocoDB de prueba en http://localhost:${PUERTO} — nada se guarda en el real`))
