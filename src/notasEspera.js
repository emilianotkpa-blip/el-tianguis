import { useEffect, useState } from "react"

// Notas en espera: el cliente se fue por algo que olvidó, o pidió que se le
// guarde la cuenta, y mientras tanto se atiende al siguiente. Se guardan en
// esta computadora (por sucursal) y se ven igual desde Ventas, Venta rápida y
// el Tablero, para retomarlas en cualquiera de los tres.
// No son notas del servidor: no ocupan folio, no llegan a Caja y no salen en
// reportes hasta que se retoman y se cobran.

const LLAVE = "elt_notas_espera"
const EVENTO = "elt-notas-espera"
const MAXIMO = 30

const leerTodas = () => {
  try {
    const v = JSON.parse(localStorage.getItem(LLAVE) || "[]")
    return Array.isArray(v) ? v.filter(n => n && n.id && Array.isArray(n.cart)) : []
  } catch { return [] }
}
const escribir = (lista) => {
  try { localStorage.setItem(LLAVE, JSON.stringify(lista.slice(0, MAXIMO))) } catch {}
  window.dispatchEvent(new Event(EVENTO))
}

export const totalDe = (cart) => (cart ?? []).reduce((s, it) => s + (Number(it.precio) || 0) * (Number(it.qty) || 0), 0)
export const piezasDe = (cart) => (cart ?? []).reduce((s, it) => s + (Number(it.qty) || 0), 0)

// Para reconocerla en la lista: el cliente, o lo primero que lleva
export const nombreDe = (n) => {
  if (n.cliente && n.cliente !== "Mostrador") return n.cliente
  const prim = n.cart?.[0]?.name ?? "Nota"
  return n.cart?.length > 1 ? `${prim} y ${n.cart.length - 1} más` : prim
}

export function notasEnEspera(suc) {
  const s = String(suc ?? "").toLowerCase()
  return leerTodas().filter(n => !s || n.sucursal === s).sort((a, b) => b.creada - a.creada)
}

// Guarda la nota y regresa la guardada. Sin productos no hay nada que guardar.
export function ponerEnEspera({ cart, cliente, domicilio, sucursal, vendedor, origen, etiqueta }) {
  if (!cart?.length) return null
  const n = {
    id: `E${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    creada: Date.now(),
    sucursal: String(sucursal ?? "centro").toLowerCase(),
    cliente: cliente || "Mostrador",
    domicilio: domicilio ?? null,
    vendedor: vendedor ?? "",
    origen: origen ?? "",
    // De dónde viene, para reconocerla (p. ej. "Cotización C-0003")
    etiqueta: etiqueta ?? "",
    cart,
  }
  escribir([n, ...leerTodas()])
  return n
}

// La saca de la lista (al retomarla o al descartarla) y la regresa
export function sacarDeEspera(id) {
  const todas = leerTodas()
  const n = todas.find(x => x.id === id) ?? null
  if (n) escribir(todas.filter(x => x.id !== id))
  return n
}

// Lista viva: se actualiza al guardar o retomar aquí o en otra pestaña
export function useNotasEspera(suc) {
  const [lista, setLista] = useState(() => notasEnEspera(suc))
  useEffect(() => {
    const leer = () => setLista(notasEnEspera(suc))
    leer()
    const onStorage = (e) => { if (!e.key || e.key === LLAVE) leer() }
    window.addEventListener(EVENTO, leer)
    window.addEventListener("storage", onStorage)
    return () => { window.removeEventListener(EVENTO, leer); window.removeEventListener("storage", onStorage) }
  }, [suc])
  return lista
}
