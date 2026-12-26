import { useEffect, useRef } from "react"
import Icon from "./Icon"
import { enfocarPrimero } from "../teclasFormulario"

export default function Modal({ open, onClose, title, children, footer, large }) {
  // Al abrir, listo para escribir: el cursor en el primer campo
  const cajaRef = useRef(null)
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => enfocarPrimero(cajaRef.current), 40)
    return () => clearTimeout(t)
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={cajaRef} className={"modal" + (large ? " large" : "")} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="modal-header">
          <h3 className="modal-title">{title}</h3>
          <button className="modal-close" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  )
}
