import { useState, useEffect, useRef } from "react"
import Icon from "./Icon"
import { fmtMoney } from "../utils"

// Precio por gramo: el "Al detalle" (precio del kilo al detalle); si no hay,
// el del kilo; si tampoco, cualquier presentación con factor y precio.
export const precioGramo = (p) => {
  if (!p) return 0
  const det = p.presentaciones?.find(x => x.id === "detalle")
  if (det?.precio > 0) return det.precio / 1000
  const kilo = p.presentaciones?.find(x => x.id === "kilo")
  if (kilo?.precio > 0) return kilo.precio / 1000
  const conFactor = p.presentaciones?.find(x => x.factor > 0 && x.precio > 0)
  return conFactor ? conFactor.precio / conFactor.factor : 0
}

// Se pesa todo lo que se lleva en gramos y tiene precio por peso, salvo que en
// Productos se haya dicho que ese producto no se pesa (Báscula: No se pesa)
export const sePesa = (p) => p?.bascula !== "no" && p?.unidadBase === "gramo" && precioGramo(p) > 0

// ── Báscula dentro de Ventas y Venta rápida ─────────────
// Se abre sobre la columna de productos (la nota sigue a la vista). Con la
// báscula conectada el peso llega solo; sin ella se captura en gramos o en
// pesos ("dame 10 pesos" → sale el peso). Enter agrega y cierra.
export default function BasculaPanel({ producto, suc, onAgregar, onCerrar }) {
  const [gramos, setGramos]         = useState(0)
  const [conectada, setConectada]   = useState(false)
  const [modo, setModo]             = useState("gramos")   // gramos | precio
  const [gramosManual, setGramosManual] = useState("")
  const [pesosManual, setPesosManual]   = useState("")
  const capturaRef = useRef(null)
  const agregarRef = useRef(null)

  useEffect(() => {
    const es = new EventSource("/api/balanza/stream")
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data)
        if (d.conectada !== undefined) setConectada(d.conectada)
        if (d.gramos !== undefined && d.conectada) setGramos(d.gramos)
      } catch {}
    }
    es.onerror = () => setConectada(false)
    return () => es.close()
  }, [])

  // El cursor entra listo: a la captura, o a "Agregar" si el peso llega solo
  useEffect(() => {
    const t = setTimeout(() => (capturaRef.current ?? agregarRef.current)?.focus(), 30)
    return () => clearTimeout(t)
  }, [conectada, modo])

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCerrar() } }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [onCerrar])

  const pg          = precioGramo(producto)
  const porPrecio   = !conectada && modo === "precio"
  const pesos       = parseFloat(String(pesosManual).replace(",", ".")) || 0
  const peso        = conectada ? gramos
    : porPrecio ? (pg > 0 ? Math.round(pesos / pg) : 0)
    : (parseFloat(String(gramosManual).replace(",", ".")) || 0)
  // Por precio se cobra exactamente lo que pidió el cliente
  const total       = Math.round((porPrecio ? pesos : pg * peso) * 100) / 100
  const stock       = producto.stock?.[suc] ?? 0
  const precioKilo  = pg * 1000
  const listo       = peso > 0 && total > 0

  const agregar = () => {
    if (!listo) return
    const ts = Date.now()
    onAgregar({
      key:       `${producto.sku}__detalle_${ts}`,
      sku:       producto.sku,
      name:      producto.name,
      presId:    `detalle_${ts}`,
      // Los gramos no se imprimen en la nota (van en factor para el stock)
      presLabel: "Al detalle",
      precio:    total,
      factor:    peso,
      precioRef: null,
      nivel:     "gramo",
      facturable: producto.facturable !== false,
      esMayoreo: false,
      pesada:    true,
      qty:       1,
    })
  }

  const kg = (g) => g >= 1000 ? `${(g / 1000).toLocaleString("es-MX", { maximumFractionDigits: 3 })} kg` : `${g.toLocaleString("es-MX")} g`

  return (
    <div className="bp" role="dialog" aria-label={`Báscula: ${producto.name}`} data-modal>
      <div className="bp-cab">
        <div className="bp-icono"><Icon name="scale" size={20} /></div>
        <div className="bp-titulos">
          <div className="bp-nombre">{producto.name}</div>
          <div className="bp-sub">
            {fmtMoney(precioKilo)}/kg al detalle · Stock {kg(stock)}
          </div>
        </div>
        <span className={"bp-estado" + (conectada ? " ok" : "")}>
          <span className="bp-punto" />{conectada ? "Báscula conectada" : "Captura manual"}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCerrar} title="Cerrar (Esc)">
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="bp-cuerpo">
        {conectada ? (
          <div className="peso-display">
            <div className="peso-num">{gramos.toLocaleString("es-MX")}</div>
            <div className="bp-unidad-grande">gramos</div>
            <div className="peso-live"><span className="peso-live-dot" />Leyendo la báscula</div>
          </div>
        ) : (
          <>
            <div className="range-toggle bal-modo" role="group" aria-label="Capturar por">
              <button type="button" className={modo === "gramos" ? "active" : ""} onClick={() => setModo("gramos")}>Por peso <kbd className="kbd">G</kbd></button>
              <button type="button" className={modo === "precio" ? "active" : ""} onClick={() => setModo("precio")}>Por precio <kbd className="kbd">$</kbd></button>
            </div>
            <div className="bp-captura">
              {porPrecio && <span className="bp-unidad">$</span>}
              <input
                key={modo}
                ref={capturaRef}
                type="number" min="0" step={porPrecio ? "0.5" : "1"} inputMode="decimal"
                className="bp-input"
                placeholder="0"
                value={porPrecio ? pesosManual : gramosManual}
                onChange={e => (porPrecio ? setPesosManual : setGramosManual)(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") { e.preventDefault(); agregar() }
                  else if (e.key === "$" || e.key === "p" || e.key === "P") { e.preventDefault(); setModo("precio") }
                  else if (e.key === "g" || e.key === "G") { e.preventDefault(); setModo("gramos") }
                }}
                aria-label={porPrecio ? "Cuánto en pesos" : "Peso en gramos"}
              />
              {!porPrecio && <span className="bp-unidad">g</span>}
            </div>
            <div className="bp-ayuda">
              {porPrecio
                ? (pesos > 0 ? <>Se entregan <strong>{kg(peso)}</strong></> : "Escribe cuánto quiere en pesos")
                : "Escribe el peso en gramos"}
            </div>
          </>
        )}

        <div className={"bp-total" + (listo ? " listo" : "")}>
          <span>Total</span>
          <strong>{listo ? fmtMoney(total) : "—"}</strong>
          {listo && !porPrecio && <small>{kg(peso)} × {fmtMoney(precioKilo)}/kg</small>}
        </div>
        {listo && stock < peso && (
          <div className="bp-aviso">Solo hay {kg(stock)} en inventario de esta sucursal</div>
        )}
      </div>

      <div className="bp-pie">
        <button type="button" className="btn btn-default" onClick={onCerrar}>Cancelar <kbd className="kbd">Esc</kbd></button>
        <button type="button" ref={agregarRef} className="btn btn-wine" data-primario disabled={!listo} onClick={agregar}>
          <Icon name="cart" size={15} /> Agregar a la nota <kbd className="kbd">Enter</kbd>
        </button>
      </div>
    </div>
  )
}
