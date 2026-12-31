import { useEffect, useRef, useState } from "react"
import Modal from "./Modal"
import Icon from "./Icon"
import { fmtMoney } from "../utils"
import { getTurnoCaja, postGastoCaja, anularGastoCaja } from "../api"
import { PrestamoForm, PrestamosPendientes } from "./Prestamos"
import { puedeVer } from "../../shared/roles"

// Gastos de caja: efectivo que sale del cajón (comida, limpieza…). Quedan
// ligados a la sucursal y a la hora, y el siguiente corte los descuenta solo.
// Gerencia y dirección ven además cuánto efectivo debería haber ahora.
const CONCEPTOS = ["Comida", "Limpieza", "Papelería", "Mantenimiento", "Flete", "Préstamo", "Otro"]

const hora = (iso) => {
  if (!iso) return ""
  try { return new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: "America/Merida" }) } catch { return "" }
}

export default function GastosCaja({ open, onClose, sucursal, user, addToast }) {
  const [datos, setDatos] = useState(null)
  const [cargando, setCargando] = useState(false)
  const [concepto, setConcepto] = useState("Comida")
  const [otro, setOtro] = useState("")
  const [detalle, setDetalle] = useState("")
  const [monto, setMonto] = useState("")
  const [guardando, setGuardando] = useState(false)
  const [recargaPrest, setRecargaPrest] = useState(0)
  const montoRef = useRef(null)
  const esPrestamo = concepto === "Préstamo"

  const cargar = async () => {
    if (!sucursal) return
    setCargando(true)
    try { setDatos(await getTurnoCaja(sucursal)) }
    catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setCargando(false) }
  }

  useEffect(() => {
    if (!open) return
    setConcepto("Comida"); setOtro(""); setDetalle(""); setMonto("")
    cargar()
    setTimeout(() => montoRef.current?.focus(), 80)
  }, [open, sucursal])  // eslint-disable-line react-hooks/exhaustive-deps

  const nombreConcepto = concepto === "Otro" ? otro.trim() : concepto
  const m = Math.round(parseFloat(String(monto).replace(",", ".")) * 100) / 100
  const valido = m > 0 && nombreConcepto.length >= 2

  const guardar = async () => {
    if (!valido || guardando) return
    setGuardando(true)
    try {
      await postGastoCaja({ sucursal, concepto: nombreConcepto, detalle, monto: m, por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `Gasto registrado: ${nombreConcepto} ${fmtMoney(m)}` })
      setMonto(""); setDetalle(""); setOtro("")
      await cargar()
      montoRef.current?.focus()
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setGuardando(false) }
  }

  const anular = async (g) => {
    try { await anularGastoCaja(g.id); addToast({ kind: "ok", msg: `Gasto anulado: ${g.concepto}` }); await cargar() }
    catch (e) { addToast({ kind: "err", msg: e.message }) }
  }

  const r = datos?.resumen
  const gastos = r?.gastos ?? []
  const vivos = gastos.filter(g => !g.anulado)

  return (
    <Modal open={open} onClose={onClose} title={`Gastos de caja · ${sucursal ?? ""}`} large
      footer={<button className="btn btn-default" onClick={onClose}>Cerrar</button>}>
      <div className="gastos-caja">
        <div className="gastos-form">
          <div className="gastos-sub">Registrar un gasto (sale efectivo del cajón)</div>
          <div className="gastos-chips" role="radiogroup" aria-label="Concepto">
            {CONCEPTOS.map(c => (
              <button key={c} type="button" role="radio" aria-checked={concepto === c}
                className={`gastos-chip ${concepto === c ? "activo" : ""}`} onClick={() => setConcepto(c)}>{c}</button>
            ))}
          </div>
          {esPrestamo ? (
            <PrestamoForm sucursal={sucursal} user={user} addToast={addToast} onHecho={() => { setRecargaPrest(n => n + 1); cargar() }} />
          ) : <>
          <div className="gastos-campos">
            {concepto === "Otro" && (
              <label>¿En qué?
                <input value={otro} onChange={e => setOtro(e.target.value)} placeholder="Ej. Garrafón de agua" maxLength={60} />
              </label>
            )}
            <label>Monto
              <input ref={montoRef} type="number" inputMode="decimal" min="0" step="0.5" value={monto} placeholder="$"
                onChange={e => setMonto(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); guardar() } }} />
            </label>
            <label className="gastos-detalle"><span>Detalle <span className="muted">(opcional)</span></span>
              <input value={detalle} onChange={e => setDetalle(e.target.value)} placeholder="Ej. comida de 3 personas" maxLength={140}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); guardar() } }} />
            </label>
            <button className="btn btn-wine" disabled={!valido || guardando} onClick={guardar}>
              <Icon name="plus" size={13} /> {guardando ? "Guardando…" : "Registrar gasto"}
            </button>
          </div>
          <p className="muted gastos-nota">Se descuenta solo en el siguiente corte. Si te equivocas, anúlalo (no se borra).</p>
          </>}
        </div>

        <PrestamosPendientes sucursal={sucursal} user={user} addToast={addToast} recarga={recargaPrest}
          esGerencia={puedeVer(user, "gerente")} onCambio={cargar} />

        {datos?.veEsperado && r && (
          <div className="gastos-esperado">
            <div className="gastos-sub">Efectivo que debería haber ahora</div>
            <div className="gastos-esperado-total">{fmtMoney(r.efectivoEsperado)}</div>
            <div className="gastos-esperado-desglose">
              <span>Fondo inicial {fmtMoney(r.fondoInicial)}</span>
              <span>+ Cobrado en efectivo {fmtMoney(r.efectivoCobrado)} <em className="muted">({r.notasEfectivo} notas)</em></span>
              <span>− Gastos {fmtMoney(r.totalGastos)}</span>
            </div>
            {!datos.turno && <p className="muted gastos-nota">Todavía no hay caja abierta hoy: se cuenta desde las 0:00 y sin fondo inicial.</p>}
          </div>
        )}

        <div className="gastos-lista">
          <div className="gastos-sub">
            Gastos {datos?.turno ? "del turno" : "de hoy"} {vivos.length > 0 && <strong>· {fmtMoney(r.totalGastos)}</strong>}
          </div>
          {cargando && !datos && <p className="muted">Cargando…</p>}
          {datos && gastos.length === 0 && <p className="muted">Sin gastos registrados.</p>}
          {gastos.map(g => (
            <div key={g.id} className={`gastos-fila ${g.anulado ? "anulado" : ""}`}>
              <span className="gastos-hora">{hora(g.hora)}</span>
              <span className="gastos-concepto">
                <strong>{g.concepto}</strong>{g.detalle ? ` · ${g.detalle}` : ""}
                <em className="muted"> · {g.por || "sin nombre"}{g.anulado ? ` · anulado${g.anuladoPor ? ` por ${g.anuladoPor}` : ""}` : ""}</em>
              </span>
              <span className="gastos-monto">{fmtMoney(g.monto)}</span>
              {!g.anulado
                ? <button className="btn btn-ghost btn-sm" onClick={() => anular(g)} title="Anular (queda registrado como anulado)">Anular</button>
                : <span />}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
