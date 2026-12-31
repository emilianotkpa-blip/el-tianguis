import { useState } from "react"
import Icon from "./Icon"
import Modal from "./Modal"
import { useNotasEspera, sacarDeEspera, nombreDe, totalDe, piezasDe } from "../notasEspera"
import { fmtMoney, todayISO } from "../utils"

const hora = (ts) => new Date(ts).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false })
const cuando = (ts) => {
  const d = new Date(ts)
  const dia = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  return dia === todayISO() ? hora(ts) : d.toLocaleDateString("es-MX", { day: "numeric", month: "short" }) + " " + hora(ts)
}

// Confirmación para tirar una nota en espera (no hay forma de recuperarla)
export function DescartarEspera({ nota, onClose }) {
  return (
    <Modal open={!!nota} onClose={onClose} title="¿Descartar la nota en espera?"
      footer={<>
        <button className="btn btn-default" onClick={onClose}>No</button>
        <button className="btn btn-wine" onClick={() => { sacarDeEspera(nota.id); onClose() }}>Sí, descartar</button>
      </>}>
      {nota && (
        <p style={{ margin: 0, fontSize: 13 }}>
          <strong>{nombreDe(nota)}</strong> · {piezasDe(nota.cart)} arts. · {fmtMoney(totalDe(nota.cart))}. Se borra de la lista y no se puede recuperar.
        </p>
      )}
    </Modal>
  )
}

// Fila de una nota en espera: un clic la retoma, la × la descarta
export function FilaEspera({ nota, onRetomar, onDescartar, compacta }) {
  return (
    <div className={"ne-fila" + (compacta ? " compacta" : "")}>
      <button type="button" className="ne-retomar" onClick={() => onRetomar(nota)} title="Retomar esta nota">
        <span className="ne-main">
          <span className="ne-nombre">{nombreDe(nota)}</span>
          <span className="ne-sub">
            {piezasDe(nota.cart)} arts. · {cuando(nota.creada)}{nota.vendedor ? ` · ${nota.vendedor}` : ""}
            {nota.domicilio ? " · se le lleva" : ""}
            {nota.etiqueta ? ` · ${nota.etiqueta}` : ""}
          </span>
        </span>
        <span className="ne-total">{fmtMoney(totalDe(nota.cart))}</span>
      </button>
      <button type="button" className="ne-quitar" onClick={() => onDescartar(nota)} aria-label={`Descartar ${nombreDe(nota)}`} title="Descartar">
        <Icon name="x" size={11} />
      </button>
    </div>
  )
}

// Barra de notas en espera junto al carrito (Ventas y Venta rápida):
// guardar la actual y retomar cualquiera de la lista.
export default function NotasEsperaBarra({ suc, hayNota, onGuardar, onRetomar }) {
  const lista = useNotasEspera(suc)
  const [abierta, setAbierta] = useState(false)
  const [descartar, setDescartar] = useState(null)
  return (
    <div className="ne-barra">
      <div className="ne-barra-cab">
        <button type="button" className="ne-toggle" onClick={() => setAbierta(v => !v)} disabled={!lista.length}
          aria-expanded={abierta && lista.length > 0}>
          <Icon name="pause" size={14} />
          <span>En espera</span>
          {lista.length > 0 && <span className="tb-cuenta">{lista.length}</span>}
          {lista.length > 0 && <Icon name="chevronDown" size={12} className={"ne-flecha" + (abierta ? " abierta" : "")} />}
        </button>
        <button type="button" className="btn btn-default btn-sm" onClick={onGuardar} disabled={!hayNota}
          title="Guarda esta nota para atender al siguiente cliente">
          <Icon name="pause" size={12} /> Poner en espera <kbd className="kbd">F8</kbd>
        </button>
      </div>
      {abierta && lista.length > 0 && (
        <div className="ne-lista">
          {lista.map(n => (
            <FilaEspera key={n.id} nota={n} compacta
              onRetomar={(x) => { setAbierta(false); onRetomar(x) }} onDescartar={setDescartar} />
          ))}
        </div>
      )}
      <DescartarEspera nota={descartar} onClose={() => setDescartar(null)} />
    </div>
  )
}
