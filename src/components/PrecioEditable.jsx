import { useState, useRef, useEffect } from "react"
import Icon from "./Icon"
import { fmtMoney } from "../utils"

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]

// "21 dic 14:05 · Ana · antes $12.00"
export function textoMarca(m) {
  if (!m) return ""
  const [, mes, dia] = String(m.fecha ?? "").split("-")
  const cuando = mes ? `${Number(dia)} ${MESES[Number(mes) - 1]}${m.hora ? ` ${m.hora}` : ""}` : ""
  return [
    "Precio actualizado",
    cuando,
    m.por,
    m.antes > 0 ? `antes ${fmtMoney(m.antes)}` : "antes sin precio",
  ].filter(Boolean).join(" · ")
}

// Nubecita con palomita: este precio ya se revisó y está al día.
export function NubeActualizado({ marca, size = 16 }) {
  if (!marca) return null
  return (
    <span className="nube-actualizado" title={textoMarca(marca)} aria-label={textoMarca(marca)}>
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5Z" fill="currentColor" />
        <path d="m9.2 13.4 2 2 3.8-3.9" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

// El precio de una línea de la nota: se toca y se corrige. Lo que se guarda es
// el precio nuevo del catálogo, no un descuento de esta venta.
// grupo = { nombre, total }: si el producto está en un grupo, se ofrece
// aplicar el precio a todo el grupo de una vez.
export default function PrecioEditable({ precio, marca, onGuardar, editable = true, grupo = null }) {
  const [editando, setEditando] = useState(false)
  const [todoGrupo, setTodoGrupo] = useState(false)
  const [valor, setValor] = useState("")
  const [guardando, setGuardando] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { if (editando) inputRef.current?.select() }, [editando])

  const abrir = (e) => {
    e.stopPropagation()
    setValor(precio > 0 ? String(precio) : "")
    setTodoGrupo(false)
    setEditando(true)
  }

  const guardar = async () => {
    const n = Math.round(parseFloat(String(valor).replace(",", ".")) * 100) / 100
    if (!(n > 0)) return
    if (n === precio && !todoGrupo) { setEditando(false); return }
    setGuardando(true)
    try {
      await onGuardar(n, { todoGrupo: !!(grupo && todoGrupo) })
      setEditando(false)
    } catch {
      // el aviso lo da quien guarda; el campo se queda abierto para reintentar
    } finally { setGuardando(false) }
  }

  // Sin permiso se ve el precio y la nube, pero no se puede tocar
  if (!editable) {
    return (
      <span className="precio-editable solo-lectura">
        <span className="price-line">{precio > 0 ? fmtMoney(precio) : "Sin precio"} c/u</span>
        <NubeActualizado marca={marca} size={15} />
      </span>
    )
  }

  if (!editando) {
    return (
      <button type="button" className="precio-editable" onClick={abrir} title="Tocar para corregir el precio">
        <span className="price-line">{precio > 0 ? fmtMoney(precio) : "Sin precio"} c/u</span>
        <Icon name="edit" size={11} />
        <NubeActualizado marca={marca} size={15} />
      </button>
    )
  }

  return (
    <span className="precio-editando" onClick={e => e.stopPropagation()}>
      <span className="precio-signo">$</span>
      <input
        ref={inputRef}
        type="number" inputMode="decimal" min="0" step="0.5"
        value={valor}
        disabled={guardando}
        onChange={e => setValor(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); guardar() }
          if (e.key === "Escape") setEditando(false)
        }}
        aria-label="Precio nuevo"
      />
      <button type="button" className="precio-ok" onClick={guardar} disabled={guardando || !(parseFloat(valor) > 0)} title="Guardar precio nuevo">
        <Icon name="check" size={13} />
      </button>
      <button type="button" className="precio-cancelar" onClick={() => setEditando(false)} disabled={guardando} title="Cancelar">
        <Icon name="x" size={12} />
      </button>
      {grupo && grupo.total > 1 && (
        <label className="precio-grupo" title={`Aplicar este precio a los ${grupo.total} productos de ${grupo.nombre}`}>
          <input type="checkbox" checked={todoGrupo} disabled={guardando} onChange={e => { setTodoGrupo(e.target.checked); inputRef.current?.focus() }} />
          Todo el grupo ({grupo.total})
        </label>
      )}
    </span>
  )
}
