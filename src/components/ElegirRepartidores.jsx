import { useState } from "react"
import Icon from "./Icon"
import ElegirPersona from "./ElegirPersona"

// Uno o varios repartidores para un envío: se van agregando y cada uno se
// puede quitar. El buscador queda abierto solo mientras no hay nadie o se
// pulsa "Agregar otro".
export default function ElegirRepartidores({ value = [], onChange, personas = [], primeroDe = "bodega" }) {
  const [agregando, setAgregando] = useState(false)
  const quitar = (n) => onChange(value.filter(x => x !== n))
  const poner = (n) => {
    const nombre = String(n ?? "").trim()
    if (nombre && !value.includes(nombre)) onChange([...value, nombre])
    setAgregando(false)
  }
  const libres = personas.filter(p => !value.includes(p.nombre))
  return (
    <div className="er">
      {value.length > 0 && (
        <div className="er-lista">
          {value.map(n => (
            <span key={n} className="er-chip">
              <span className="er-av">{(n || "?")[0].toUpperCase()}</span>{n}
              <button type="button" onClick={() => quitar(n)} aria-label={`Quitar a ${n}`}><Icon name="x" size={11} /></button>
            </span>
          ))}
        </div>
      )}
      {(value.length === 0 || agregando) ? (
        <ElegirPersona key={value.length} value="" onChange={poner} personas={libres} primeroDe={primeroDe}
          placeholder={value.length ? "Busca a otro repartidor" : "Busca al chofer o repartidor"}
          ariaLabel="Agregar repartidor" abrirAlMontar={agregando} />
      ) : (
        <button type="button" className="btn btn-default btn-sm er-otro" onClick={() => setAgregando(true)}>
          <Icon name="plus" size={12} /> Agregar otro repartidor
        </button>
      )}
    </div>
  )
}
