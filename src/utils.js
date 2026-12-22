export const fmtMoney = (n) =>
  (Number(n) < 0 ? "-$" : "$") + Math.abs(Number(n)).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const fmtMoneyShort = (n) => {
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M"
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K"
  return "$" + n.toFixed(0)
}

export const fmtNum = (n) => Number(n).toLocaleString("es-MX")

// Stock en la unidad con la que se habla del producto: las bolsas y los rollos
// se venden y se cuentan por kilo, no por gramo suelto. El stock se guarda en
// gramos, pero mostrarlo así ("71,100 g") no es como lo lee nadie del negocio.
export const fmtBase = (n, unidadBase) => {
  const v = Number(n) || 0
  if (unidadBase !== "gramo") return `${fmtNum(v)} pzs`
  return Math.abs(v) >= 1000
    ? `${fmtNum(Math.round(v / 100) / 10)} kg`
    : `${fmtNum(v)} g`
}

// Nombre legible de un tipo de producto: "rollos_ad" → "Rollos alta densidad".
// Si el tipo no está en el catálogo (productos viejos), al menos se limpia
// el id en vez de mostrarlo crudo.
export function tipoLabel(tipoId, TIPOS_CONFIG) {
  if (!tipoId) return "—"
  const cfg = TIPOS_CONFIG?.[tipoId]
  if (cfg?.label) return cfg.label
  const limpio = String(tipoId).replace(/_/g, " ")
  return limpio.charAt(0).toUpperCase() + limpio.slice(1)
}

// Lo que costaría esa misma mercancía comprada en la presentación más chica,
// que es la más cara por pieza. Es el punto de comparación honesto para decirle
// al cliente cuánto se ahorró por llevar paquete o caja: no se inventa un
// "precio de lista", se usa el que de verdad pagaría al menudeo en el mostrador.
export function precioMenudeo(producto, factor) {
  const f = Number(factor) || 1
  const pres = (producto?.presentaciones ?? [])
    // Solo presentaciones con piezas (o gramos) capturadas y más chicas que lo
    // que se vendió. "Al detalle" de las bolsas no trae factor (es precio por
    // kilo en báscula): tomarla como 1 gramo daba $104 el gramo y el ticket
    // decía que un 1/4 kg de $26 "valía" $26,000.
    .filter(x => x.activo !== false && Number(x.precio) > 0 && Number(x.factor) > 0 && Number(x.factor) <= f)
    .map(x => Number(x.precio) / Number(x.factor))
  if (!pres.length) return null
  return Math.max(...pres) * f
}

// Hora del reloj del equipo, para el ticket: "14:35".
export const horaLocal = (d = new Date()) =>
  d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false })

// Fecha de hoy según el reloj del equipo, no en UTC: con toISOString(), pasadas
// las 6 p. m. en México ya es "mañana".
export const hoyLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

// Mismo día, nombre viejo: lo usan varias pantallas. Antes salía de
// toISOString() y por eso las ventas de la tarde se fechaban al día siguiente.
export const todayISO = () => hoyLocal()

// "2026-09-18" → "18 sep 2026". Se arma con sus partes porque new Date("2026-09-18")
// lo toma como medianoche UTC y en México se muestra un día antes.
export const fmtFecha = (iso) => {
  if (!iso) return "—"
  const [a, m, d] = String(iso).slice(0, 10).split("-").map(Number)
  if (!a || !m || !d) return iso
  return new Date(a, m - 1, d).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" })
}

export const fmtDateTime = (ts) => {
  if (!ts) return null
  const d = new Date(ts)
  const date = d.toLocaleDateString("es-MX", { day: "2-digit", month: "short" })
  const time = d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false })
  return `${date} · ${time}`
}

export function exportCSV(rows, filename) {
  if (!rows.length) return
  const keys = Object.keys(rows[0])
  const escape = (v) => {
    const s = v == null ? "" : String(v)
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [keys.join(","), ...rows.map((r) => keys.map((k) => escape(r[k])).join(","))].join("\n")
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

export function stockStatus(p, suc) {
  const s = suc === "all"
    ? Object.values(p.stock).reduce((a, b) => a + b, 0)
    : p.stock[suc]
  if (s === 0) return { kind: "out", label: "Sin stock", value: s }
  if (s < p.min) return { kind: "low", label: "Stock bajo", value: s }
  return { kind: "ok", label: "Disponible", value: s }
}
