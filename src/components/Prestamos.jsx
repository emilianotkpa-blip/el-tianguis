import { useEffect, useRef, useState } from "react"
import Icon from "./Icon"
import { fmtMoney, fmtFecha } from "../utils"
import { getPrestamos, getPersonasPrestamo, postPrestamo, abonarPrestamo, anularPrestamo } from "../api"

// Préstamos desde la caja: a un empleado o a alguien de fuera. Sale el
// efectivo (gasto "Préstamo" del turno) y queda pendiente hasta que paguen.
// Los abonos regresan a la caja, se descuentan del sueldo o se pagan por fuera.
export function PrestamoForm({ sucursal, user, addToast, onHecho }) {
  const [tipo, setTipo] = useState("empleado")
  const [personas, setPersonas] = useState({ empleados: [], terceros: [] })
  const [empleadoId, setEmpleadoId] = useState("")
  const [persona, setPersona] = useState("")
  const [monto, setMonto] = useState("")
  const [motivo, setMotivo] = useState("")
  const [compromiso, setCompromiso] = useState("")
  const [salio, setSalio] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const montoRef = useRef(null)
  useEffect(() => { getPersonasPrestamo().then(setPersonas).catch(() => {}) }, [])

  const emp = personas.empleados.find(e => String(e.id) === String(empleadoId))
  const nombre = tipo === "empleado" ? (emp?.nombre ?? persona.trim()) : persona.trim()
  const m = Math.round(parseFloat(String(monto).replace(",", ".")) * 100) / 100
  const valido = m > 0 && nombre.length >= 2

  const guardar = async () => {
    if (!valido || guardando) return
    setGuardando(true)
    try {
      const r = await postPrestamo({ sucursal, tipoPersona: tipo, empleadoId: emp?.id ?? null, persona: nombre, monto: m, motivo, compromiso, salioDeCaja: salio, por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `Préstamo ${r.prestamo.folio}: ${fmtMoney(m)} a ${nombre}${salio ? " · salió de la caja" : ""}` })
      setMonto(""); setMotivo(""); setCompromiso(""); setPersona(""); setEmpleadoId("")
      onHecho?.()
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setGuardando(false) }
  }
  const enter = (e) => { if (e.key === "Enter") { e.preventDefault(); guardar() } }

  return (
    <div className="prestamo-form">
      <div className="unidad-seg" role="radiogroup" aria-label="¿A quién?">
        {[["empleado", "A un empleado"], ["tercero", "A otra persona"]].map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={tipo === v} className={"unidad-op" + (tipo === v ? " activa" : "")} onClick={() => setTipo(v)}>{l}</button>
        ))}
      </div>
      <div className="gastos-campos">
        {tipo === "empleado" && personas.empleados.length > 0 ? (
          <label>Empleado
            <select value={empleadoId} onChange={e => setEmpleadoId(e.target.value)}>
              <option value="">— Elige —</option>
              {personas.empleados.map(e => <option key={e.id} value={e.id}>{e.nombre}{e.puesto ? ` · ${e.puesto}` : ""}</option>)}
            </select>
          </label>
        ) : (
          <label>{tipo === "empleado" ? "Nombre del empleado" : "¿A quién?"}
            <input value={persona} onChange={e => setPersona(e.target.value)} list="prestamo-personas" placeholder={tipo === "empleado" ? "Nombre" : "Ej. Don Carlos (proveedor)"} maxLength={80} onKeyDown={enter} />
            <datalist id="prestamo-personas">{personas.terceros.map(t => <option key={t} value={t} />)}</datalist>
          </label>
        )}
        <label>Monto
          <input ref={montoRef} type="number" inputMode="decimal" min="0" step="0.5" value={monto} placeholder="$" onChange={e => setMonto(e.target.value)} onKeyDown={enter} />
        </label>
        <label>¿Para qué? <span className="muted">(opcional)</span>
          <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Ej. medicina, pasaje" maxLength={140} onKeyDown={enter} />
        </label>
        <label>¿Cuándo paga? <span className="muted">(opcional)</span>
          <input type="date" value={compromiso} onChange={e => setCompromiso(e.target.value)} />
        </label>
      </div>
      <label className="prestamo-check">
        <input type="checkbox" checked={salio} onChange={e => setSalio(e.target.checked)} />
        Sale del efectivo de esta caja <span className="muted">(se descuenta en el corte como “Préstamo”)</span>
      </label>
      {tipo === "empleado" && !emp && personas.empleados.length > 0 && (
        <p className="muted gastos-nota">Elige al empleado de la lista para poder descontárselo de su sueldo.</p>
      )}
      <button className="btn btn-wine" disabled={!valido || guardando} onClick={guardar}>
        <Icon name="plus" size={13} /> {guardando ? "Guardando…" : `Registrar préstamo${m > 0 ? " " + fmtMoney(m) : ""}`}
      </button>
    </div>
  )
}

const COMO = { caja: "Regresó a la caja", nomina: "Descontar del sueldo", fuera: "Pagó por fuera" }

export function PrestamosPendientes({ sucursal, user, addToast, recarga, esGerencia, onCambio }) {
  const [lista, setLista] = useState(null)
  const [verTodos, setVerTodos] = useState(false)
  const [abono, setAbono] = useState(null)   // { p, monto, como, nota }
  const [anulando, setAnulando] = useState(null)   // { p, motivo }
  const [ocupado, setOcupado] = useState(false)
  const cargar = () => getPrestamos(verTodos ? "todos" : "").then(setLista).catch(e => addToast({ kind: "err", msg: e.message }))
  useEffect(() => { cargar() }, [recarga, verTodos])  // eslint-disable-line react-hooks/exhaustive-deps

  const guardarAbono = async () => {
    const m = Math.round(parseFloat(String(abono.monto).replace(",", ".")) * 100) / 100
    if (!(m > 0) || ocupado) return
    setOcupado(true)
    try {
      await abonarPrestamo(abono.p.id, { monto: m, como: abono.como, sucursal, nota: abono.nota, por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `${abono.p.folio}: abono de ${fmtMoney(m)} · ${COMO[abono.como].toLowerCase()}` })
      setAbono(null); cargar(); onCambio?.()
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setOcupado(false) }
  }
  const guardarAnular = async () => {
    if (anulando.motivo.trim().length < 3 || ocupado) return
    setOcupado(true)
    try {
      await anularPrestamo(anulando.p.id, { motivo: anulando.motivo, por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `${anulando.p.folio} anulado` })
      setAnulando(null); cargar(); onCambio?.()
    } catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setOcupado(false) }
  }

  const pendientes = (lista ?? []).filter(p => p.estado === "pendiente")
  const debe = pendientes.reduce((s, p) => s + p.saldo, 0)

  return (
    <div className="prestamos">
      <div className="gastos-sub prestamos-cab">
        <span>Préstamos {verTodos ? "(todos)" : "pendientes"} {pendientes.length > 0 && <strong>· deben {fmtMoney(debe)}</strong>}</span>
        <label className="prestamo-check"><input type="checkbox" checked={verTodos} onChange={e => setVerTodos(e.target.checked)} /> Ver pagados y anulados</label>
      </div>
      {lista && lista.length === 0 && <p className="muted">{verTodos ? "Sin préstamos registrados." : "Nadie debe nada."}</p>}
      {(lista ?? []).map(p => (
        <div key={p.id} className={"prestamo-fila " + p.estado}>
          <div className="prestamo-quien">
            <strong>{p.persona}</strong> <span className="muted">{p.tipoPersona === "empleado" ? "empleado" : "externo"} · {p.folio} · {fmtFecha(p.fecha)} · {p.sucursal}</span>
            {(p.motivo || p.compromiso) && <div className="muted">{p.motivo}{p.motivo && p.compromiso ? " · " : ""}{p.compromiso ? `paga el ${fmtFecha(p.compromiso)}` : ""}</div>}
            {p.abonos.length > 0 && <div className="muted prestamo-abonos">{p.abonos.map((a, i) => <span key={i}>{fmtFecha(a.fecha)} {fmtMoney(a.monto)} ({COMO[a.como]?.toLowerCase()})</span>)}</div>}
            {p.estado === "anulado" && <div className="muted">Anulado por {p.anuladoPor}: {p.motivoAnulado}</div>}
          </div>
          <div className="prestamo-montos">
            <span>Prestó {fmtMoney(p.monto)}</span>
            {p.estado === "pendiente" ? <strong className="prestamo-saldo">Debe {fmtMoney(p.saldo)}</strong> : <span className={"badge " + (p.estado === "pagado" ? "badge-ok" : "badge-neutral")}>{p.estado}</span>}
          </div>
          <div className="prestamo-acciones">
            {p.estado === "pendiente" && <button className="btn btn-default btn-sm" onClick={() => setAbono({ p, monto: String(p.saldo), como: "caja", nota: "" })}>Abonar</button>}
            {p.estado !== "anulado" && esGerencia && <button className="btn btn-ghost btn-sm" onClick={() => setAnulando({ p, motivo: "" })}>Anular</button>}
          </div>
          {abono?.p.id === p.id && (
            <div className="prestamo-abono">
              <div className="unidad-seg" role="radiogroup" aria-label="¿Cómo paga?">
                {Object.entries(COMO).filter(([k]) => k !== "nomina" || p.empleadoId).map(([k, l]) => (
                  <button key={k} type="button" role="radio" aria-checked={abono.como === k} className={"unidad-op" + (abono.como === k ? " activa" : "")} onClick={() => setAbono(a => ({ ...a, como: k }))}>{l}</button>
                ))}
              </div>
              <input type="number" min="0" step="0.5" value={abono.monto} onChange={e => setAbono(a => ({ ...a, monto: e.target.value }))} aria-label="Monto del abono"
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); guardarAbono() } }} />
              <button className="btn btn-wine btn-sm" disabled={ocupado} onClick={guardarAbono}>Guardar abono</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setAbono(null)}>Cancelar</button>
              <div className="muted prestamo-ayuda">
                {abono.como === "caja" && `El efectivo entra a la caja de ${sucursal}: el corte lo suma.`}
                {abono.como === "nomina" && "Se manda a Sueldos como adelanto y se descuenta en su próximo pago."}
                {abono.como === "fuera" && "No toca la caja: solo se anota que ya pagó."}
              </div>
            </div>
          )}
          {anulando?.p.id === p.id && (
            <div className="prestamo-abono">
              <input value={anulando.motivo} onChange={e => setAnulando(a => ({ ...a, motivo: e.target.value }))} placeholder="¿Por qué se anula? (se registró por error…)" style={{ flex: 1 }} />
              <button className="btn btn-wine btn-sm" disabled={ocupado || anulando.motivo.trim().length < 3} onClick={guardarAnular}>Anular</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setAnulando(null)}>Cancelar</button>
              <div className="muted prestamo-ayuda">También se anulan su gasto en caja y los abonos que entraron a la caja.</div>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
