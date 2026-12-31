import { useMemo, useRef, useState } from "react"
import Icon from "./Icon"
import { coincide } from "../buscar"
import { fmtMoney } from "../utils"

// Lo que se puede vender de un producto, con su precio: sus presentaciones
// activas, la caja con su precio real y, si se pesa, "Al detalle" por kilo.
export function opcionesDe(p) {
  const pres = (p?.presentaciones ?? []).filter(x => x.activo !== false)
  if (!pres.length) return [{ id: "pieza", label: p?.unidad || "Pieza", precio: Number(p?.precio) || 0, factor: p?.piezasPorUnidad ?? 1, nivel: "pieza" }]
  return pres.map(x => ({ ...x, precio: Number(x.precio) || 0 }))
}

// Buscador de productos del catálogo: escribe, ↑ ↓ y Enter (o clic) para elegir.
export default function BuscarProducto({ productos, onElegir, placeholder = "Buscar producto por nombre o código…", autoFocus, onSinResultado }) {
  const [q, setQ] = useState("")
  const [i, setI] = useState(0)
  const ref = useRef(null)
  const lista = useMemo(() => {
    const t = q.trim()
    if (!t) return []
    return (productos ?? []).filter(p => coincide(t, p.name, p.sku, p.codigoBarras)).slice(0, 8)
  }, [productos, q])
  const elegir = (p) => { onElegir(p); setQ(""); setI(0); ref.current?.focus() }

  return (
    <div className="bq-buscar">
      <div className="search-input">
        <Icon name="search" size={14} className="icon" />
        <input ref={ref} autoFocus={autoFocus} value={q} placeholder={placeholder}
          onChange={e => { setQ(e.target.value); setI(0) }}
          onKeyDown={e => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI(n => Math.min(n + 1, lista.length - 1)) }
            else if (e.key === "ArrowUp") { e.preventDefault(); setI(n => Math.max(n - 1, 0)) }
            else if (e.key === "Enter") {
              e.preventDefault()
              if (lista[i]) elegir(lista[i])
              else if (q.trim() && onSinResultado) { onSinResultado(q.trim()); setQ("") }
            } else if (e.key === "Escape" && q) { e.stopPropagation(); setQ("") }
          }} />
      </div>
      {q.trim() && (
        <div className="bq-lista" role="listbox">
          {lista.map((p, k) => {
            const op = opcionesDe(p)
            return (
              <button key={p.sku} type="button" role="option" aria-selected={k === i} className={"bq-op" + (k === i ? " activo" : "")}
                onMouseEnter={() => setI(k)} onClick={() => elegir(p)}>
                <span className="bq-op-nom"><strong>{p.name}</strong> <span className="muted">{p.sku}</span></span>
                <span className="bq-op-pre muted">{op.filter(o => o.precio > 0).slice(0, 3).map(o => `${o.label} ${fmtMoney(o.precio)}`).join(" · ") || "sin precio"}</span>
              </button>
            )
          })}
          {!lista.length && (
            <div className="bq-vacio muted">
              Sin resultados.{onSinResultado && <> <button type="button" className="btn btn-ghost btn-sm" onClick={() => { onSinResultado(q.trim()); setQ("") }}>Agregar «{q.trim()}» sin código</button></>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
