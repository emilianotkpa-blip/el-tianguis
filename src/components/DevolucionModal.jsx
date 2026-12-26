import { useEffect, useMemo, useRef, useState } from "react"
import Modal from "./Modal"
import Icon from "./Icon"
import ElegirPersona from "./ElegirPersona"
import CampoFirma from "./CampoFirma"
import { buscarNotaDevolucion, registrarDevolucion, getEquipoLista } from "../api"
import { fmtMoney, fmtFecha } from "../utils"
import { SUCURSALES } from "../data"

const nombreSuc = (s) => SUCURSALES.find(x => x.id === String(s ?? "").toLowerCase())?.short ?? (s || "—")
const TZ = "America/Merida"
const fechaDe = (iso) => iso ? new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso)) : ""

// Devolución o cambio de un ticket cobrado (hasta 15 días).
// 1. Se escanea o escribe el folio.
// 2. Se elige qué productos y cuántos regresan.
// 3. Dinero (sale de la caja de aquí) o cambio (queda un vale para otra compra
//    del mismo precio o mayor).
// 4. Lo autoriza con su contraseña alguien de gerencia, dirección o con permiso.
export default function DevolucionModal({ sucursal, user, onClose, addToast }) {
  const [folio, setFolio] = useState("")
  const [nota, setNota] = useState(null)
  const [buscando, setBuscando] = useState(false)
  const [cant, setCant] = useState({})          // idx → cuántas regresan
  const [modo, setModo] = useState("dinero")    // dinero | cambio
  const [metodo, setMetodo] = useState("Efectivo")
  const [motivo, setMotivo] = useState("")
  const [quien, setQuien] = useState("")
  const [pass, setPass] = useState("")
  const [personas, setPersonas] = useState([])
  const [guardando, setGuardando] = useState(false)
  const [hecho, setHecho] = useState(null)
  const folioRef = useRef(null)

  useEffect(() => {
    getEquipoLista().then(l => setPersonas((l ?? []).filter(p => p.autorizaDevoluciones))).catch(() => {})
    setTimeout(() => folioRef.current?.focus(), 50)
  }, [])

  const buscar = async () => {
    const f = folio.trim()
    if (!f) return
    setBuscando(true); setNota(null); setCant({})
    try {
      const n = await buscarNotaDevolucion(f)
      setNota(n)
      // Si sus pagos fueron con tarjeta o transferencia, se propone devolver por ahí
      const m = n.pagos?.[0]?.metodo
      if (["Tarjeta", "Transferencia"].includes(m)) setMetodo(m)
    } catch (e) { addToast?.({ kind: "err", msg: e.message }) }
    finally { setBuscando(false) }
  }

  const disponibles = nota?.lineas?.filter(l => l.qty - l.devuelto > 0) ?? []
  const monto = useMemo(() => Math.round((nota?.lineas ?? [])
    .reduce((s, l) => s + (cant[l.idx] || 0) * l.precio, 0) * 100) / 100, [nota, cant])
  const piezas = Object.values(cant).reduce((s, v) => s + (v || 0), 0)

  const mover = (l, d) => setCant(c => {
    const max = l.qty - l.devuelto
    const v = Math.max(0, Math.min(max, (c[l.idx] || 0) + d))
    return { ...c, [l.idx]: v }
  })
  const todo = () => setCant(Object.fromEntries(disponibles.map(l => [l.idx, l.qty - l.devuelto])))

  const listo = nota && !nota.vencido && piezas > 0 && motivo.trim().length >= 3 && quien && pass
  const confirmar = async () => {
    if (!listo) return
    setGuardando(true)
    try {
      const r = await registrarDevolucion({
        notaId: nota.id, sucursal, modo, por: user?.name ?? "", metodo: modo === "dinero" ? metodo : undefined,
        motivo: motivo.trim(), autoriza: { nombre: quien, contrasena: pass },
        lineas: Object.entries(cant).filter(([, q]) => q > 0).map(([idx, qty]) => ({ idx: Number(idx), qty })),
      })
      setHecho(r.devolucion)
      setPass("")
      addToast?.({ kind: "ok", msg: modo === "dinero"
        ? `Devolución de ${fmtMoney(r.devolucion.monto)} registrada`
        : `Vale ${r.devolucion.vale.codigo} por ${fmtMoney(r.devolucion.monto)}` })
    } catch (e) {
      addToast?.({ kind: "err", msg: e.message })
      setPass("")
    } finally { setGuardando(false) }
  }

  // ── Listo ──
  if (hecho) {
    return (
      <Modal open onClose={onClose} title="Devolución registrada">
        <div className="dev-hecho">
          <Icon name="check" size={28} />
          <div className="dev-hecho-monto">{fmtMoney(hecho.monto)}</div>
          {hecho.modo === "dinero" ? (
            <p>Regresa <strong>{fmtMoney(hecho.monto)}</strong> {hecho.metodo === "Efectivo"
              ? "en efectivo. Ya quedó como salida de esta caja: el corte lo descuenta solo."
              : `por ${hecho.metodo.toLowerCase()}. Hazlo desde la terminal o la banca; aquí solo queda anotado.`}</p>
          ) : (
            <>
              <p>Cambio por otros productos. Al cobrar la nueva nota elige <strong>Vale</strong> como forma de pago y escribe este código:</p>
              <div className="dev-vale">{hecho.vale.codigo}</div>
              <p className="muted">Se usa completo, en una compra del mismo precio o mayor (lo que falte se paga aparte). Vale {15} días.</p>
            </>
          )}
          <p className="muted">La mercancía regresó al inventario de {nombreSuc(hecho.sucursal)}. Autorizó {hecho.autorizo}.</p>
          <button className="btn btn-wine" onClick={onClose}>Listo</button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal open onClose={onClose} title="Devolución o cambio" large>
      <div className="dev">
        <div className="dev-buscar">
          <input ref={folioRef} value={folio} autoComplete="off" name="devolucion-folio"
            onChange={e => setFolio(e.target.value.toUpperCase())}
            onKeyDown={e => e.key === "Enter" && (e.preventDefault(), buscar())}
            placeholder="Escanea o escribe el folio del ticket (F-2026-0120)" />
          <button className="btn btn-wine" onClick={buscar} disabled={buscando || !folio.trim()}>
            <Icon name="search" size={13} /> {buscando ? "Buscando…" : "Buscar"}
          </button>
        </div>

        {nota && (
          <>
            <div className="dev-nota">
              <div><strong>{nota.folio}</strong> · {nota.cliente || "Mostrador"} · {nombreSuc(nota.sucursal)}</div>
              <div className="muted">{fmtFecha(fechaDe(nota.fechaPago))} · hace {nota.dias} día{nota.dias === 1 ? "" : "s"} · Total {fmtMoney(nota.total)} · {nota.pagos.map(p => p.metodo).join(" + ")}</div>
            </div>

            {nota.vencido ? (
              <div className="dev-aviso err"><Icon name="alert" size={14} /> Este ticket tiene {nota.dias} días: las devoluciones son hasta {nota.diasMax} días.</div>
            ) : disponibles.length === 0 ? (
              <div className="dev-aviso"><Icon name="alert" size={14} /> Todo lo de este ticket ya se devolvió.</div>
            ) : (
              <>
                <div className="dev-lineas-cab">
                  <span>¿Qué regresa?</span>
                  <button className="btn btn-ghost btn-sm" onClick={todo}>Devolver todo</button>
                </div>
                <div className="dev-lineas">
                  {nota.lineas.map(l => {
                    const max = l.qty - l.devuelto
                    const v = cant[l.idx] || 0
                    return (
                      <div key={l.idx} className={"dev-linea" + (max <= 0 ? " agotada" : "") + (v > 0 ? " elegida" : "")}>
                        <div className="dev-linea-nombre">
                          <strong>{l.nombre}</strong>
                          <small>{l.presLabel}{l.presLabel ? " · " : ""}{fmtMoney(l.precio)} c/u · compró {l.qty}{l.devuelto ? ` · ya devolvió ${l.devuelto}` : ""}</small>
                        </div>
                        {max > 0 ? (
                          <div className="dev-paso">
                            <button className="btn btn-default btn-sm" onClick={() => mover(l, -1)} disabled={v <= 0} aria-label="Uno menos">−</button>
                            <span className="tnum">{v}</span>
                            <button className="btn btn-default btn-sm" onClick={() => mover(l, 1)} disabled={v >= max} aria-label="Uno más">+</button>
                          </div>
                        ) : <span className="muted">Ya devuelto</span>}
                      </div>
                    )
                  })}
                </div>

                <div className="dev-modo" role="radiogroup" aria-label="Qué se hace">
                  <button role="radio" aria-checked={modo === "dinero"} className={"dev-op" + (modo === "dinero" ? " sel" : "")} onClick={() => setModo("dinero")}>
                    <Icon name="money" size={18} /><span><strong>Regresar el dinero</strong><small>Sale de la caja de {nombreSuc(sucursal)}</small></span>
                  </button>
                  <button role="radio" aria-checked={modo === "cambio"} className={"dev-op" + (modo === "cambio" ? " sel" : "")} onClick={() => setModo("cambio")}>
                    <Icon name="refresh" size={18} /><span><strong>Cambio por otros productos</strong><small>Queda un vale del mismo monto</small></span>
                  </button>
                </div>
                {modo === "dinero" && (
                  <div className="dev-metodos">
                    {["Efectivo", "Tarjeta", "Transferencia"].map(m => (
                      <button key={m} className={"btn btn-sm " + (metodo === m ? "btn-wine" : "btn-default")} onClick={() => setMetodo(m)}>{m}</button>
                    ))}
                  </div>
                )}

                <label className="dev-campo">
                  <span>Motivo</span>
                  <input value={motivo} onChange={e => setMotivo(e.target.value)} maxLength={160} placeholder="Ej. venía dañado, se equivocó de medida…" />
                </label>

                <div className="dev-autoriza">
                  <div className="dev-autoriza-tit"><Icon name="lock" size={13} /> Autoriza (gerencia, dirección o con permiso)</div>
                  <ElegirPersona value={quien} onChange={setQuien} personas={personas} primeroDe={sucursal}
                    placeholder="¿Quién autoriza?" ariaLabel="Quién autoriza la devolución" />
                  <CampoFirma value={pass} quien={quien} onChange={e => setPass(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && (e.preventDefault(), confirmar())}
                    placeholder="Contraseña de quien autoriza" aria-label="Contraseña de quien autoriza" />
                </div>

                <div className="dev-pie">
                  <div>
                    <div className="muted">{piezas} pieza{piezas === 1 ? "" : "s"} · {modo === "dinero" ? `se regresan en ${metodo.toLowerCase()}` : "vale para cambio"}</div>
                    <div className="dev-total">{fmtMoney(monto)}</div>
                  </div>
                  <button className="btn btn-wine" disabled={!listo || guardando} onClick={confirmar}>
                    <Icon name="check" size={14} /> {guardando ? "Registrando…" : modo === "dinero" ? "Registrar devolución" : "Generar vale"}
                  </button>
                </div>
              </>
            )}

            {nota.devoluciones?.length > 0 && (
              <div className="dev-previas">
                <div className="muted">Devoluciones anteriores de este ticket</div>
                {nota.devoluciones.map(d => (
                  <div key={d.numero} className="dev-previa">
                    {fmtFecha(d.fecha)} {d.hora} · {d.modo === "dinero" ? `Dinero (${d.metodo})` : `Vale ${d.vale?.codigo}${d.vale?.usadoEn ? ` · usado en ${d.vale.usadoEn}` : " · sin usar"}`} · <strong>{fmtMoney(d.monto)}</strong> · autorizó {d.autorizo}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
