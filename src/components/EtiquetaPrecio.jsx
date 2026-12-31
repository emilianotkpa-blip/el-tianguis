import { fmtMoney } from "../utils"

// Por qué una línea cuesta menos que lo normal: precio de cliente o caja con
// su precio real. Se ve en la nota que se arma (Ventas, Venta rápida,
// Cotizaciones) junto al precio normal tachado.
export default function EtiquetaPrecio({ it }) {
  if (!it) return null
  if (it.precioCliente) {
    const normal = Number(it.precioLista) || 0
    return (
      <span className="etp etp-cliente" title="Precio especial de este cliente (se cambia en Clientes)">
        Precio de cliente{normal > it.precio ? <> · <s>{fmtMoney(normal)}</s></> : null}
      </span>
    )
  }
  const ref = Number(it.precioRef) || 0
  if ((it.nivel === "caja" || it.nivel === "bulto") && it.esMayoreo && ref > it.precio) {
    return <span className="etp etp-caja" title="Precio real de la caja (el de mayoreo)">Caja con descuento · <s>{fmtMoney(ref)}</s> −{fmtMoney(ref - it.precio)}</span>
  }
  if (it.esMayoreo) return <span className="etp etp-may">MAYOREO</span>
  return null
}
