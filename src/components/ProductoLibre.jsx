import { useState, useEffect, useRef } from "react"
import Modal from "./Modal"
import Icon from "./Icon"
import { fmtMoney } from "../utils"

// Producto que no está en el catálogo (sin código): se cobra para no detener
// la venta y queda en "Vendidos sin registrar" para darlo de alta después.
// No descuenta inventario porque todavía no existe en él.
export default function ProductoLibre({ open, nombreInicial = "", onAgregar, onClose }) {
  const [nombre, setNombre] = useState("")
  const [precio, setPrecio] = useState("")
  const [cantidad, setCantidad] = useState("1")
  const nombreRef = useRef(null)

  useEffect(() => {
    if (!open) return
    setNombre(nombreInicial)
    setPrecio("")
    setCantidad("1")
    setTimeout(() => (nombreInicial ? document.getElementById("libre-precio") : nombreRef.current)?.focus(), 30)
  }, [open, nombreInicial])

  const p = Math.round(parseFloat(String(precio).replace(",", ".")) * 100) / 100
  const q = parseFloat(String(cantidad).replace(",", "."))
  const valido = nombre.trim().length >= 2 && p > 0 && q > 0

  const agregar = () => {
    if (!valido) return
    onAgregar({ nombre: nombre.trim(), precio: p, qty: q })
    onClose()
  }
  const alEnter = (e) => { if (e.key === "Enter") { e.preventDefault(); agregar() } }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Producto sin código"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
        <button className="btn btn-wine" onClick={agregar} disabled={!valido}>
          <Icon name="plus" size={13} /> Agregar a la nota{valido ? ` · ${fmtMoney(p * q)}` : ""}
        </button>
      </>}
    >
      <p className="muted" style={{ fontSize: 12.5, marginTop: 0, lineHeight: 1.5 }}>
        Para lo que todavía no está en el catálogo. Se cobra normal y queda pendiente de registrar
        en <strong>Productos › Vendidos sin registrar</strong>. No descuenta inventario.
      </p>
      <div className="form-grid">
        <div className="form-row">
          <label>Nombre</label>
          <input ref={nombreRef} value={nombre} onChange={e => setNombre(e.target.value)} onKeyDown={alEnter}
            placeholder="Ej. Bolsa de basura 60x90 (pieza)" maxLength={120} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div className="form-row">
          <label>Precio por pieza</label>
            <input id="libre-precio" type="number" inputMode="decimal" min="0" step="0.5"
              value={precio} onChange={e => setPrecio(e.target.value)} onKeyDown={alEnter} placeholder="$0.00" />
          </div>
          <div className="form-row">
          <label>Cantidad</label>
            <input type="number" inputMode="decimal" min="0" step="1"
              value={cantidad} onChange={e => setCantidad(e.target.value)} onKeyDown={alEnter} />
          </div>
        </div>
      </div>
    </Modal>
  )
}
