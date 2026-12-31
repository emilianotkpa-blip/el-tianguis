import { useEffect, useState } from "react"
import Modal from "./Modal"
import Icon from "./Icon"
import BuscarProducto, { opcionesDe } from "./BuscarProducto"
import { fmtMoney, fmtFecha, todayISO } from "../utils"
import { putPreciosCliente } from "../api"
import { reglasDeCliente } from "../preciosCliente"

// Precios especiales de un cliente frecuente: por producto y presentación.
// Cuando el cliente está en la nota, esos productos salen a este precio.
export default function PreciosCliente({ cliente, productos, user, addToast, onGuardado, onClose, puedeEditar }) {
  const [lista, setLista] = useState([])
  const [nuevo, setNuevo] = useState(null)   // { prod, presId, precio, nota }
  const [guardando, setGuardando] = useState(false)
  const [cambios, setCambios] = useState(false)
  useEffect(() => { setLista(reglasDeCliente(cliente)); setNuevo(null); setCambios(false) }, [cliente])

  const prodDe = (sku) => productos.find(p => String(p.sku) === String(sku))
  const normalDe = (r) => {
    const p = prodDe(r.sku)
    const o = opcionesDe(p).find(x => String(x.id) === String(r.presId))
    return o?.precio ?? r.precioNormal ?? 0
  }

  const elegir = (prod) => {
    const ops = opcionesDe(prod)
    const o = ops.find(x => x.precio > 0) ?? ops[0]
    setNuevo({ prod, presId: o?.id ?? "pieza", precio: "", nota: "" })
  }
  const opsNuevo = nuevo ? opcionesDe(nuevo.prod) : []
  const presNuevo = opsNuevo.find(x => String(x.id) === String(nuevo?.presId))
  const precioNuevo = parseFloat(String(nuevo?.precio ?? "").replace(",", ".")) || 0
  const yaEsta = nuevo && lista.some(r => String(r.sku) === String(nuevo.prod.sku) && r.presId === nuevo.presId)

  const agregar = () => {
    if (!nuevo || !(precioNuevo > 0)) return
    const regla = {
      sku: nuevo.prod.sku, presId: String(nuevo.presId), presLabel: presNuevo?.factor == null && presNuevo?.nivel === "gramo" ? `${presNuevo.label} (por kg)` : (presNuevo?.label ?? ""),
      nombre: nuevo.prod.name, precio: precioNuevo, precioNormal: presNuevo?.precio ?? 0,
      nota: nuevo.nota.trim(), fecha: todayISO(), por: user?.name ?? "",
    }
    setLista(l => [...l.filter(r => !(String(r.sku) === String(regla.sku) && r.presId === regla.presId)), regla])
    setNuevo(null); setCambios(true)
  }
  const quitar = (r) => { setLista(l => l.filter(x => x !== r)); setCambios(true) }
  const cambiarPrecio = (r, v) => { setLista(l => l.map(x => x === r ? { ...x, precio: parseFloat(v) || 0 } : x)); setCambios(true) }

  const guardar = async () => {
    if (lista.some(r => !(r.precio > 0))) return addToast({ kind: "err", msg: "Hay un precio en cero: escríbelo o quita ese producto" })
    setGuardando(true)
    try {
      const r = await putPreciosCliente(cliente.Id, lista)
      addToast({ kind: "ok", msg: `Precios de ${cliente.Nombre} guardados (${r.precios.length})` })
      onGuardado?.(r.precios)
      setCambios(false)
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setGuardando(false) }
  }

  return (
    <Modal open={!!cliente} onClose={onClose} large title={`Precios especiales · ${cliente?.Nombre ?? ""}`}
      footer={<>
        <button className="btn btn-default" onClick={onClose}>{cambios ? "Cerrar sin guardar" : "Cerrar"}</button>
        {puedeEditar && <button className="btn btn-wine" disabled={!cambios || guardando} onClick={guardar}><Icon name="check" size={13} /> {guardando ? "Guardando…" : "Guardar precios"}</button>}
      </>}>
      <div className="pce">
        <div className="pce-explica">
          <Icon name="tag" size={16} />
          <div>
            Cuando eliges a <strong>{cliente?.Nombre}</strong> en la nota (Ventas, Venta rápida o Cotizaciones), estos productos salen
            {" "}<strong>a su precio</strong> en lugar del normal. En la nota se ve «Precio de cliente» con el normal tachado, y el ticket le dice cuánto se ahorró.
            {!puedeEditar && <div className="muted">Solo gerencia o dirección los cambia.</div>}
          </div>
        </div>

        <table className="table pce-tabla">
          <thead><tr><th>Producto</th><th>Presentación</th><th className="num">Normal</th><th className="num">Su precio</th><th className="num">Diferencia</th><th>Nota</th><th></th></tr></thead>
          <tbody>
            {lista.map((r, k) => {
              const normal = normalDe(r)
              const dif = normal - r.precio
              return (
                <tr key={r.sku + r.presId + k}>
                  <td><strong>{r.nombre || prodDe(r.sku)?.name || r.sku}</strong> <span className="muted">{r.sku}</span>{!prodDe(r.sku) && productos.length > 0 && <div className="muted">Ya no está en el catálogo</div>}</td>
                  <td>{r.presLabel || r.presId}</td>
                  <td className="num muted">{normal > 0 ? fmtMoney(normal) : "—"}</td>
                  <td className="num">
                    {puedeEditar
                      ? <input type="number" min="0" step="0.5" value={r.precio} onChange={e => cambiarPrecio(r, e.target.value)} className="pce-precio" />
                      : <strong>{fmtMoney(r.precio)}</strong>}
                  </td>
                  <td className={"num " + (dif > 0 ? "pce-ahorro" : dif < 0 ? "pce-mas" : "")}>{normal > 0 ? (dif > 0 ? `−${fmtMoney(dif)}` : dif < 0 ? `+${fmtMoney(-dif)}` : "igual") : ""}</td>
                  <td className="muted">{r.nota}{r.fecha ? <div>{fmtFecha(r.fecha)}{r.por ? ` · ${r.por}` : ""}</div> : null}</td>
                  <td>{puedeEditar && <button className="btn btn-ghost btn-sm" title="Quitar" onClick={() => quitar(r)}><Icon name="x" size={12} /></button>}</td>
                </tr>
              )
            })}
            {lista.length === 0 && <tr><td colSpan={7} className="muted" style={{ textAlign: "center", padding: 18 }}>Este cliente paga los precios normales.</td></tr>}
          </tbody>
        </table>

        {puedeEditar && (
          <div className="pce-agregar">
            <div className="gastos-sub">Agregar un producto con precio especial</div>
            {!nuevo
              ? <BuscarProducto productos={productos} onElegir={elegir} />
              : (
                <div className="pce-nuevo">
                  <div className="pce-nuevo-nom"><strong>{nuevo.prod.name}</strong> <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNuevo(null)}>Cambiar</button></div>
                  <label>Presentación
                    <select value={nuevo.presId} onChange={e => setNuevo(n => ({ ...n, presId: e.target.value }))}>
                      {opsNuevo.map(o => <option key={o.id} value={o.id}>{o.label}{o.factor == null && o.nivel === "gramo" ? " (por kg)" : ""} · normal {fmtMoney(o.precio)}</option>)}
                    </select>
                  </label>
                  <label>Su precio
                    <input type="number" min="0" step="0.5" autoFocus value={nuevo.precio} placeholder={presNuevo?.precio ? String(presNuevo.precio) : "$"}
                      onChange={e => setNuevo(n => ({ ...n, precio: e.target.value }))} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); agregar() } }} />
                  </label>
                  <label className="pce-nota">Nota <span className="muted">(opcional)</span>
                    <input value={nuevo.nota} maxLength={140} placeholder="Ej. cliente de cada semana" onChange={e => setNuevo(n => ({ ...n, nota: e.target.value }))}
                      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); agregar() } }} />
                  </label>
                  <button className="btn btn-wine" disabled={!(precioNuevo > 0)} onClick={agregar}><Icon name="plus" size={13} /> {yaEsta ? "Cambiar su precio" : "Agregar"}</button>
                  {presNuevo?.precio > 0 && precioNuevo > 0 && (
                    <span className={precioNuevo < presNuevo.precio ? "pce-ahorro" : "pce-mas"}>
                      {precioNuevo < presNuevo.precio ? `${fmtMoney(presNuevo.precio - precioNuevo)} menos que el normal` : precioNuevo > presNuevo.precio ? "Más caro que el normal" : "Igual al normal"}
                    </span>
                  )}
                </div>
              )}
          </div>
        )}
      </div>
    </Modal>
  )
}
