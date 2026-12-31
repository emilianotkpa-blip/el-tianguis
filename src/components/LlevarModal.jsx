import { useEffect, useState } from "react"
import Modal from "./Modal"
import Icon from "./Icon"
import { fmtMoney } from "../utils"

// "Se lo lleva y paga después": la mercancía sale ahora (se descuenta del
// inventario) y la nota se queda en Caja como Por cobrar, a nombre de quien
// se la llevó, hasta que traigan el dinero.
export default function LlevarModal({ open, cliente, total, folio, faltantes, guardando, onConfirmar, onClose }) {
  const [quien, setQuien] = useState("")
  const [compromiso, setCompromiso] = useState("")
  useEffect(() => {
    if (!open) return
    setQuien(cliente && cliente !== "Mostrador" ? cliente : "")
    setCompromiso("")
  }, [open, cliente])

  const valido = quien.trim().length >= 2
  const confirmar = (forzar = false) => { if (valido && !guardando) onConfirmar({ quien: quien.trim(), compromiso: compromiso.trim(), forzar }) }

  return (
    <Modal open={open} onClose={onClose} title="Se lo lleva · paga después"
      footer={<>
        <button className="btn btn-default" onClick={onClose}>Regresar</button>
        {faltantes?.length
          ? <button className="btn btn-wine" disabled={!valido || guardando} onClick={() => confirmar(true)}>Entregar de todos modos</button>
          : <button className="btn btn-wine" disabled={!valido || guardando} onClick={() => confirmar(false)}>
              <Icon name="truck" size={14} /> {guardando ? "Guardando…" : `Entregar sin cobrar ${fmtMoney(total)}`}
            </button>}
      </>}>
      <div className="llevar">
        <p className="llevar-txt">
          La mercancía <strong>sale del inventario ahora</strong>{folio ? ` (${folio})` : ""}. La nota se queda en <strong>Caja</strong> como
          {" "}<span className="badge badge-warn">Por cobrar</span> a su nombre hasta que traigan el dinero; ahí se cobra como cualquier nota.
          Si al final no se la quedan, se cancela y el inventario regresa.
        </p>
        <div className="form-row">
          <label>¿Quién se la lleva? *</label>
          <input value={quien} onChange={e => setQuien(e.target.value)} placeholder="Ej. Omnilimpia" maxLength={80}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); confirmar(!!faltantes?.length) } }} />
        </div>
        <div className="form-row">
          <label>¿Cuándo paga? <span className="muted">(opcional)</span></label>
          <input value={compromiso} onChange={e => setCompromiso(e.target.value)} placeholder="Ej. trae el efectivo mañana · al confirmar el cliente" maxLength={140}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); confirmar(!!faltantes?.length) } }} />
        </div>
        {faltantes?.length > 0 && (
          <div className="llevar-faltan" role="alert">
            <strong>No alcanza el inventario:</strong>
            <ul>{faltantes.map((f, i) => <li key={i}>{f.nombre}: pide {f.pide}, hay {f.hay}</li>)}</ul>
            Si de verdad está en el anaquel, entrégalo de todos modos: queda anotado en la nota.
          </div>
        )}
      </div>
    </Modal>
  )
}
