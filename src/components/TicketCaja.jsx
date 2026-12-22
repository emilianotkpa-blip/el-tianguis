import { createPortal } from "react-dom"
import { fmtMoney } from "../utils"
import { sucursalPorId } from "../data"

// Ticket de 58 mm para los movimientos de la caja (apertura, corte, cierre).
// Vive fuera de #root y solo aparece al imprimir con body.print-caja. Al
// salir por la impresora de tickets, el controlador abre el cajón solo.
//
// filas: [{ l: "Fondo inicial", v: 1500, fuerte?: true }, { sep: true },
//         { titulo: "Billetes" }, { l: "2 x $500", v: 1000 }, { texto: "…" }]
export default function TicketCaja({ ticket }) {
  if (!ticket) return null
  const suc = sucursalPorId(ticket.sucursal)
  const ahora = ticket.momento ? new Date(ticket.momento) : new Date()
  const fecha = ahora.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Merida" })
  const hora = ahora.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Merida" })
  return createPortal(
    <div className="ticket-caja" aria-hidden="true">
      <div className="tc-empresa">EL TIANGUIS</div>
      <div className="tc-suc">{suc?.name ?? ticket.sucursal}</div>
      <div className="tc-titulo">{ticket.titulo}</div>
      <div className="tc-fecha"><span>{fecha}</span><span>{hora}</span></div>
      <div className="tc-sep" />
      {(ticket.filas ?? []).map((f, i) => {
        if (f.sep) return <div key={i} className="tc-sep" />
        if (f.titulo) return <div key={i} className="tc-sub">{f.titulo}</div>
        if (f.texto) return <div key={i} className="tc-texto">{f.texto}</div>
        return (
          <div key={i} className={"tc-fila" + (f.fuerte ? " tc-fuerte" : "")}>
            <span>{f.l}</span>
            <span>{typeof f.v === "number" ? fmtMoney(f.v) : f.v}</span>
          </div>
        )
      })}
      {(ticket.firmas ?? []).map((nombre, i) => (
        <div key={i} className="tc-firma">
          <div className="tc-linea" />
          <div>{nombre}</div>
        </div>
      ))}
    </div>,
    document.body,
  )
}

// El ticket ya tiene que estar en pantalla (oculto) antes de llamar esto
export function imprimirTicketCaja() {
  document.body.classList.add("print-caja")
  try { window.print() } finally { document.body.classList.remove("print-caja") }
}

// Billetes { "500": 2 } → filas del ticket, de mayor a menor
export function filasBilletes(billetes = {}) {
  return Object.entries(billetes)
    .filter(([, n]) => Number(n) > 0)
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([d, n]) => ({ l: `${n} x $${Number(d).toLocaleString("es-MX")}`, v: Number(d) * Number(n) }))
}
