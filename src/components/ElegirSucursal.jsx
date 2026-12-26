import { useEffect, useRef } from "react"
import Icon from "./Icon"
import { SUCURSALES } from "../data"

// Dirección entra viendo "todas las sucursales", y eso es una vista, no un
// lugar: una nota o un cobro tienen que quedar en una sucursal concreta.
// Antes el panel tomaba Centro sin decir nada, y una venta hecha desde la
// bodega quedaba registrada en Centro. Ahora se pregunta.
//
// Elegir aquí cambia la sucursal de toda la sesión (la misma de la tarjeta
// del menú lateral), no solo la de esta pantalla.
//
// variante "pantalla": ocupa la pantalla (Ventas, donde no hay nada que hacer
// sin sucursal). variante "aviso": una franja arriba (Caja, que sí se puede
// revisar sin cobrar).
export default function ElegirSucursal({ variante = "aviso", accion, onElegir }) {
  const ref = useRef(null)
  // Pantalla completa: el primer botón queda marcado para elegir con
  // flechas y Enter sin tocar el mouse
  useEffect(() => {
    if (variante === "pantalla") ref.current?.querySelector("button")?.focus()
  }, [variante])

  const botones = (
    <div className="es-botones" ref={ref} data-flechas>
      {SUCURSALES.map(s => (
        <button key={s.id} type="button" className="btn btn-default" onClick={() => onElegir?.(s.id)}>
          {s.short ?? s.name}
        </button>
      ))}
    </div>
  )

  if (variante === "pantalla") {
    return (
      <div className="page">
        <div className="es-pantalla">
          <span className="es-icono"><Icon name="building" size={22} /></span>
          <h2>¿En qué sucursal vas a {accion}?</h2>
          <p>
            Estás viendo <strong>todas las sucursales</strong>. Para {accion} elige
            en cuál estás trabajando; la puedes volver a cambiar desde el menú lateral.
          </p>
          {botones}
        </div>
      </div>
    )
  }

  return (
    <div className="es-aviso" role="status">
      <Icon name="info" size={15} />
      <span className="es-texto">
        Estás viendo <strong>todas las sucursales</strong>: para {accion} elige en cuál trabajas.
      </span>
      {botones}
    </div>
  )
}
