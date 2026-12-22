import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"

const EASE_OUT = [0.22, 1, 0.36, 1]

// Ventana de confirmación propia (en vez del aviso del navegador).
// Teclado: ← → cambian de botón, Enter confirma el que está marcado, Esc cierra.
// En acciones que borran algo, el foco empieza en "No" para que un Enter
// apresurado no destruya nada.
export default function Pregunta({
  open, titulo, mensaje, icono = "alert", si = "Sí", no = "No", peligro = false,
  onSi, onNo, ocupado = false,
}) {
  const [marcado, setMarcado] = useState(peligro ? 0 : 1)
  const botones = useRef([])

  useEffect(() => { if (open) setMarcado(peligro ? 0 : 1) }, [open, peligro])
  useEffect(() => { if (open) botones.current[marcado]?.focus() }, [open, marcado])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); onNo?.() }
      else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab"].includes(e.key)) {
        e.preventDefault(); setMarcado(m => 1 - m)
      }
      else if (e.key === "Enter") {
        e.preventDefault()
        if (ocupado) return
        if (marcado === 1) onSi?.(); else onNo?.()
      }
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [open, marcado, onSi, onNo, ocupado])

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="pq-fondo" onMouseDown={e => e.target === e.currentTarget && onNo?.()}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
          <motion.div className={"pq-caja" + (peligro ? " pq-peligro" : "")} role="alertdialog" aria-modal="true" aria-labelledby="pq-titulo"
            initial={{ opacity: 0, y: 14, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.24, ease: EASE_OUT }}>
            <div className="pq-icono"><Icon name={icono} size={22} /></div>
            <h3 id="pq-titulo" className="pq-titulo">{titulo}</h3>
            {mensaje && <p className="pq-mensaje">{mensaje}</p>}
            <div className="pq-botones">
              <button type="button" ref={el => (botones.current[0] = el)} className={"btn btn-default" + (marcado === 0 ? " pq-marcado" : "")}
                onClick={() => onNo?.()} onFocus={() => setMarcado(0)}>{no}</button>
              <button type="button" ref={el => (botones.current[1] = el)} disabled={ocupado}
                className={(peligro ? "btn btn-danger" : "btn btn-wine") + (marcado === 1 ? " pq-marcado" : "")}
                onClick={() => onSi?.()} onFocus={() => setMarcado(1)}>{ocupado ? "Un momento…" : si}</button>
            </div>
            <div className="pq-teclas"><kbd>←</kbd><kbd>→</kbd> elegir · <kbd>Enter</kbd> aceptar · <kbd>Esc</kbd> salir</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
