import Icon from "./Icon"
import Select from "./Select"
import SaleDe from "./SaleDe"
import { todayISO } from "../utils"

// ¿A quién se le vende? Mostrador o un cliente de la lista. Con un cliente se
// puede marcar "¿Se le lleva?": entonces se elige de qué sucursal sale, cuándo
// y a dónde, y al cobrar la nota queda también en Pedidos Clientes.
//
// domicilio: null (no se le lleva) o { surte, fechaEntrega, horaEntrega, direccion, notas }
export const domicilioNuevo = (sucursal, cli) => ({
  surte: sucursal, fechaEntrega: todayISO(), horaEntrega: "", direccion: cli?.Direccion ?? "", notas: "",
})

export default function ClienteEntrega({ clientes = [], cliente, onCliente, domicilio, onDomicilio, sucursal, compacto }) {
  const esCliente = cliente && cliente !== "Mostrador"
  const cli = clientes.find(c => c.Nombre === cliente)
  const cambiar = (campo, v) => onDomicilio({ ...domicilio, [campo]: v })

  const elegir = (nombre) => {
    onCliente(nombre)
    // Otro cliente: la dirección es la suya; Mostrador no lleva entrega
    if (nombre === "Mostrador") onDomicilio(null)
    else if (domicilio) onDomicilio({ ...domicilio, direccion: clientes.find(c => c.Nombre === nombre)?.Direccion ?? "" })
  }

  return (
    <div className={"ce" + (compacto ? " ce-compacto" : "")}>
      <div className="ce-fila">
        <span className="ce-tit"><Icon name="user" size={13} /> Cliente</span>
        <Select
          value={cliente || "Mostrador"}
          onChange={e => elegir(e.target.value)}
          ariaLabel="Cliente de la nota"
          options={[
            { value: "Mostrador", label: "Mostrador" },
            ...clientes.filter(c => c.Nombre).map(c => ({ value: c.Nombre, label: c.Nombre, hint: c.Tipo || undefined })),
          ]}
        />
      </div>

      {esCliente && (
        <label className="ce-check">
          <input type="checkbox" checked={Boolean(domicilio)}
            onChange={e => onDomicilio(e.target.checked ? domicilioNuevo(sucursal, cli) : null)} />
          <span><strong>¿Se le lleva?</strong> Entrega a domicilio · queda en Pedidos Clientes</span>
        </label>
      )}

      {esCliente && domicilio && (
        <div className="ce-entrega">
          <SaleDe sucursal={sucursal} valor={domicilio.surte || sucursal} onChange={v => cambiar("surte", v)} domicilio />
          <div className="ce-grid">
            <label className="ce-campo">
              <span>Día de entrega</span>
              <input type="date" value={domicilio.fechaEntrega || ""} onChange={e => cambiar("fechaEntrega", e.target.value)} />
            </label>
            <label className="ce-campo">
              <span>Hora <small>(opcional)</small></span>
              <input type="time" value={domicilio.horaEntrega || ""} onChange={e => cambiar("horaEntrega", e.target.value)} />
            </label>
            <label className="ce-campo ce-ancho">
              <span>Dirección</span>
              <input value={domicilio.direccion || ""} placeholder="Calle, número, colonia…" onChange={e => cambiar("direccion", e.target.value)} />
            </label>
            <label className="ce-campo ce-ancho">
              <span>Notas para la entrega <small>(opcional)</small></span>
              <input value={domicilio.notas || ""} placeholder="Referencias, quién recibe…" onChange={e => cambiar("notas", e.target.value)} />
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
