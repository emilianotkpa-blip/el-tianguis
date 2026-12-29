import Icon from "./Icon"
import { SUCURSALES } from "../data"

// "Sale de": se cobra en esta sucursal, pero la mercancía la surte otra que la
// tiene más a la mano (se paga en Bodega y se lleva desde Centro, por ejemplo).
// El dinero entra a esta caja; el inventario se descuenta en la que surte y
// ahí aparece como entrega pendiente.
export default function SaleDe({ sucursal, valor, onChange, domicilio }) {
  const otra = valor && valor !== sucursal
  return (
    <div className={"sale-de" + (otra ? " otra" : "")}>
      <span className="sale-de-tit"><Icon name="truck" size={13} /> La mercancía sale de</span>
      <div className="range-toggle" role="radiogroup" aria-label="De qué sucursal sale la mercancía">
        {SUCURSALES.map(s => (
          <button key={s.id} type="button" role="radio" aria-checked={valor === s.id} tabIndex={-1}
            className={valor === s.id ? "active" : ""} onClick={() => onChange(s.id)}>
            {s.id === sucursal ? `${s.short} (aquí)` : s.short}
          </button>
        ))}
      </div>
      {otra && (
        <div className="sale-de-aviso">
          El dinero entra a esta caja. El inventario se descuenta en {SUCURSALES.find(s => s.id === valor)?.short}
          {domicilio ? ", y el pedido le aparece allá en Pedidos Clientes." : ", y allá le aparece para entregar."}
        </div>
      )}
    </div>
  )
}
