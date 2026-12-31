import { useMemo } from "react"

// ── Precios especiales por cliente ─────────────────────
// En Clientes se le pone a un cliente su precio en ciertos productos (p. ej.
// el rollo que normalmente es $72 a él se le deja en $65). Cuando ese cliente
// está en la nota, esas líneas salen a su precio y guardan el normal para que
// el ticket diga cuánto se ahorró. Si se cambia a otro cliente, regresan.

export const reglasDeCliente = (cli) => {
  const v = cli?.PreciosEspeciales
  if (!v) return []
  try {
    const lista = typeof v === "string" ? JSON.parse(v) : v
    return Array.isArray(lista) ? lista.filter(r => r && r.sku && Number(r.precio) > 0) : []
  } catch { return [] }
}

// Las reglas del cliente que está en la nota (por nombre, como lo guarda la nota)
export function useReglasCliente(clientes, cliente) {
  return useMemo(() => {
    if (!cliente || cliente === "Mostrador") return []
    return reglasDeCliente((clientes ?? []).find(c => c.Nombre === cliente))
  }, [clientes, cliente])
}

// La presentación "de catálogo" de una línea: sin el _may del mayoreo y, si
// es una pesada de báscula (detalle_<hora>), "detalle".
export const presBase = (it) => {
  const id = String(it?.presId ?? "")
  if (it?.pesada || id.startsWith("detalle_")) return "detalle"
  return id.replace(/_may$/, "") || "base"
}

const reglaDe = (it, reglas) => {
  if (!reglas?.length || it?.tipo === "libre" || it?.tipo === "descuento" || it?.porMonto) return null
  const base = presBase(it)
  const mismas = reglas.filter(r => String(r.sku) === String(it.sku))
  if (!mismas.length) return null
  // Lo pesado se cobra por kilo: vale la regla del "Al detalle" o la del kilo
  if (base === "detalle") return mismas.find(r => r.presId === "detalle") ?? mismas.find(r => r.presId === "kilo") ?? null
  return mismas.find(r => r.presId === base) ?? (base === "pieza" ? mismas.find(r => r.presId === "base") : null) ?? null
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100

// Regresa el mismo arreglo si no cambia nada (para usarlo en un efecto sin ciclos)
export function aplicarPreciosCliente(cart, reglas) {
  let cambio = false
  const next = (cart ?? []).map(it => {
    const regla = reglaDe(it, reglas)
    if (regla) {
      const lista = it.precioCliente ? it.precioLista : it.precio
      const precio = presBase(it) === "detalle" ? r2((Number(it.factor) || 0) / 1000 * regla.precio) : r2(regla.precio)
      if (it.precioCliente && it.precio === precio) return it
      cambio = true
      return {
        ...it, precio, precioCliente: true, precioLista: lista,
        precioRefAntes: it.precioCliente ? it.precioRefAntes : (it.precioRef ?? null),
        precioRef: Math.max(Number(lista) || 0, Number(it.precioCliente ? it.precioRefAntes : it.precioRef) || 0) || null,
      }
    }
    if (!it.precioCliente) return it
    cambio = true
    const { precioCliente, precioLista, precioRefAntes, ...resto } = it
    return { ...resto, precio: precioLista, precioRef: precioRefAntes ?? null }
  })
  return cambio ? next : cart
}

// ── Caja con su precio real ────────────────────────────
// El precio de la caja es la suma de sus paquetes (20 × $25 = $500) y el de
// mayoreo es lo que de verdad se cobra por caja ($456). Al vender una caja
// sale ya con el precio real y el normal queda de referencia, para que la
// nota muestre el descuento.
export const esCajaConPrecioReal = (pres) =>
  Boolean(pres && (pres.nivel === "caja" || pres.nivel === "bulto") && pres.mayoreo && Number(pres.precioMayoreo) > 0 && !pres.esMayoreo)

export const conPrecioRealCaja = (pres) => esCajaConPrecioReal(pres)
  ? { ...pres, precio: Number(pres.precioMayoreo), esMayoreo: true, presLabel: pres.presLabel ?? pres.label, precioCaja: Number(pres.precio) || null }
  : pres
