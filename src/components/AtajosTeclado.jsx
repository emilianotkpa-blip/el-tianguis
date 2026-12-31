import { useState } from "react"
import { createPortal } from "react-dom"
import Modal from "./Modal"
import { ATAJOS } from "../atajos"
import { coincide } from "../buscar"

// Abrir desde cualquier lado sin pasar props: window.dispatchEvent(new Event("elt:atajos"))
export const abrirAtajos = () => window.dispatchEvent(new Event("elt:atajos"))

// Ventana con el glosario de teclas (F1). Se puede filtrar escribiendo.
export default function AtajosTeclado({ open, onClose }) {
  const [q, setQ] = useState("")
  const secciones = ATAJOS
    .map(s => ({ ...s, teclas: q.trim() ? s.teclas.filter(([k, d]) => coincide(q, d, s.titulo, k.join(" "))) : s.teclas }))
    .filter(s => s.teclas.length)

  if (!open) return null
  // En el body y por encima de todo: también se abre sobre Venta rápida
  return createPortal(<div className="atj-capa">
    <Modal open={open} onClose={() => { setQ(""); onClose() }} title="Atajos de teclado" large>
      <div className="atj">
        <input className="input atj-buscar" data-autofocus value={q} onChange={e => setQ(e.target.value)}
          placeholder="Buscar un atajo: cobrar, cliente, espera…" aria-label="Buscar atajo" />
        <div className="atj-grid">
          {secciones.map(s => (
            <section key={s.titulo} className="atj-sec">
              <h4>{s.titulo}</h4>
              {s.teclas.map(([k, d], i) => (
                <div key={i} className="atj-fila">
                  <span className="atj-teclas">{k.map((t, j) => <kbd key={j} className="kbd">{t}</kbd>)}</span>
                  <span className="atj-desc">{d}</span>
                </div>
              ))}
            </section>
          ))}
          {!secciones.length && <div className="muted">Ningún atajo con «{q}».</div>}
        </div>
        <div className="atj-pie muted">Abre esta ventana con <kbd className="kbd">F1</kbd> desde cualquier pantalla.</div>
      </div>
    </Modal>
  </div>, document.body)
}
