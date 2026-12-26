import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"
import CampoFirma from "./CampoFirma"
import TicketCaja, { imprimirTicketCaja, filasBilletes } from "./TicketCaja"
import { Amanecer } from "./AperturaCaja"
import ElegirPersona from "./ElegirPersona"
import Pregunta from "./Pregunta"
import { fmtMoney } from "../utils"
import { sucursalPorId } from "../data"
import { nivelDe, NIVEL_ROL } from "../../shared/roles"
import { getCorte, guardarCorte, cancelarCorte, finalizarCorte, getEquipoLista, postGastoCaja } from "../api"

// Panel del corte de turno / cierre del día. Vive en el servidor (cada cambio
// se guarda solo), así que sigue ahí aunque se recargue o se cambie de
// pantalla, y se puede minimizar. Termina solo con contraseña: la de quien
// recibe la caja (corte) o la de quien cierra (cierre del día).

const EASE_OUT = [0.22, 1, 0.36, 1]
const EASE_IN_OUT = [0.65, 0, 0.35, 1]
const BILLETES = [1000, 500, 200, 100, 50, 20]
const TZ = "America/Merida"

const hora = (iso) => { try { return new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: TZ }) } catch { return "" } }
const str = (v) => (v === "" || v == null ? "" : String(v))
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : 0 }
const iniciales = (n) => String(n || "?").split(" ").filter(Boolean).map(p => p[0]).slice(0, 2).join("").toUpperCase()

export const aLocal = (corte) => ({
  tipo: corte?.tipo === "cierre" ? "cierre" : "corte",
  quien: corte?.quien ?? "",
  retirado: str(corte?.retirado), monedasCaja: str(corte?.monedasCaja), monedasCajon: str(corte?.monedasCajon),
  billetes: Object.fromEntries(BILLETES.map(d => [d, str(corte?.billetes?.[d])])),
  llevados: corte?.billetesLlevados ? Object.fromEntries(BILLETES.map(d => [d, str(corte.billetesLlevados[d])])) : null,
})
const aServidor = (c) => ({
  tipo: c.tipo, quien: c.quien,
  retirado: c.retirado === "" ? "" : num(c.retirado),
  monedasCaja: c.monedasCaja === "" ? "" : num(c.monedasCaja),
  monedasCajon: c.monedasCajon === "" ? "" : num(c.monedasCajon),
  billetes: Object.fromEntries(BILLETES.map(d => [d, c.billetes[d] === "" ? "" : parseInt(c.billetes[d], 10) || 0])),
  billetesLlevados: c.llevados ? Object.fromEntries(BILLETES.map(d => [d, c.llevados[d] === "" ? "" : parseInt(c.llevados[d], 10) || 0])) : null,
})
const sumaBilletesDe = (b) => BILLETES.reduce((s, d) => s + d * (parseInt(b?.[d], 10) || 0), 0)
const sumaLocal = (c) => BILLETES.reduce((s, d) => s + d * (parseInt(c.billetes[d], 10) || 0), 0)

// Ticket de 58 mm del corte o del cierre
export function armarTicket({ sucursal, c, gastos, entro, recibe, esperado, diferencia, preliminar, momento }) {
  const billetes = Object.fromEntries(BILLETES.map(d => [d, parseInt(c.billetes[d], 10) || 0]))
  const monCaja = num(c.monedasCaja), monCajon = num(c.monedasCajon)
  const dejado = sumaLocal(c) + monCaja + monCajon
  const vivos = (gastos ?? []).filter(g => !g.anulado)
  const totalGastos = vivos.reduce((s, g) => s + (Number(g.monto) || 0), 0)
  const cierre = c.tipo === "cierre"
  return {
    titulo: cierre ? "CIERRE DEL DÍA" : preliminar ? "CORTE · SIN ENTREGAR" : "CORTE DE CAJA",
    sucursal, momento,
    filas: [
      { l: cierre ? "Cerró" : "Hizo el corte", v: c.quien },
      ...(!cierre && recibe ? [{ l: "Recibe", v: recibe }] : []),
      { sep: true },
      { l: "Retirado (billetes)", v: num(c.retirado), fuerte: true },
      ...(c.llevados ? filasBilletes(Object.fromEntries(BILLETES.map(d => [d, parseInt(c.llevados[d], 10) || 0]))) : []),
      { sep: true },
      { titulo: "Monedas" },
      { l: "En caja", v: monCaja },
      { l: "En cajón", v: monCajon },
      { sep: true },
      { titulo: "Billetes que se quedan" },
      ...filasBilletes(billetes),
      { l: "SE QUEDA EN CAJA", v: dejado, fuerte: true },
      { sep: true },
      { titulo: `Gastos (${vivos.length})` },
      ...vivos.map(g => ({ l: g.detalle ? `${g.concepto} · ${g.detalle}` : g.concepto, v: Number(g.monto) || 0 })),
      { l: "Total gastos", v: totalGastos },
      ...(entro > 0 ? [{ sep: true }, { texto: `Entró después de contar: ${fmtMoney(entro)} ${cierre ? "(se queda en caja para mañana)" : "(es del siguiente turno)"}` }] : []),
      ...(cierre && esperado != null ? [
        { sep: true },
        { l: "Esperado", v: esperado },
        { l: "Contado", v: dejado + num(c.retirado) },
        { l: "Diferencia", v: `${diferencia >= 0 ? "+" : "−"}${fmtMoney(Math.abs(diferencia))}`, fuerte: true },
      ] : []),
    ],
    firmas: cierre ? [c.quien] : [c.quien, recibe || "Recibe"],
  }
}

export default function CortePanel({ user, sucursal, addToast, minimizado, onMinimizar, onTerminado, onRelevo }) {
  const [datos, setDatos] = useState(null)
  const [c, setC] = useState(null)
  const cRef = useRef(null)
  const timer = useRef(null)
  const pendiente = useRef(null)
  const [guardado, setGuardado] = useState("ok")       // ok · guardando · error
  const [equipo, setEquipo] = useState([])
  const [entregando, setEntregando] = useState(false)
  const [recibe, setRecibe] = useState("")
  const [pass, setPass] = useState("")
  // Una firma no se reutiliza: al cambiar quién firma o qué se hace, va vacía
  useEffect(() => { setPass("") }, [entregando, recibe, c?.tipo, c?.quien])
  const [err, setErr] = useState("")
  const [preguntaCancelar, setPreguntaCancelar] = useState(false)
  const [cancelando, setCancelando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [fin, setFin] = useState(null)
  const [ticket, setTicket] = useState(null)
  const [imprimir, setImprimir] = useState(0)
  const [gConcepto, setGConcepto] = useState("")
  const [gMonto, setGMonto] = useState("")
  const firmaRef = useRef(null)

  const suc = sucursalPorId(sucursal)
  const esGerencia = nivelDe(user?.rol) >= NIVEL_ROL.gerente

  const cargar = async () => {
    try {
      const d = await getCorte(sucursal)
      setDatos(d)
      if (d.corte) { const l = aLocal(d.corte); cRef.current = l; setC(l) }
    } catch (e) { addToast?.({ kind: "err", msg: e.message }) }
  }
  useEffect(() => { cargar() }, [sucursal])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    getEquipoLista().then(l => setEquipo((l ?? []).filter(u => nivelDe(u.rol) >= NIVEL_ROL.cajero))).catch(() => {})
  }, [])

  // Guardado automático: medio segundo después del último cambio
  const enviar = async (n) => {
    pendiente.current = null
    try { const d = await guardarCorte({ sucursal, ...aServidor(n), por: user?.name }); setDatos(d); setGuardado("ok") }
    catch { setGuardado("error") }
  }
  const cambiar = (campo, valor) => {
    const n = { ...cRef.current, [campo]: valor }
    cRef.current = n; setC(n); setErr("")
    setGuardado("guardando"); pendiente.current = n
    clearTimeout(timer.current)
    timer.current = setTimeout(() => enviar(n), 500)
  }
  const cambiarBillete = (d, v) => cambiar("billetes", { ...cRef.current.billetes, [d]: v })
  // Avanzado: los billetes que se lleva, por denominación. El total va solo a "retirado".
  const cambiarVarios = (campos) => {
    const n = { ...cRef.current, ...campos }
    cRef.current = n; setC(n); setErr("")
    setGuardado("guardando"); pendiente.current = n
    clearTimeout(timer.current)
    timer.current = setTimeout(() => enviar(n), 500)
  }
  const cambiarLlevado = (d, v) => {
    const llevados = { ...(cRef.current.llevados ?? {}), [d]: v }
    const todosVacios = BILLETES.every(x => (llevados[x] ?? "") === "")
    cambiarVarios({ llevados, retirado: todosVacios ? "" : String(sumaBilletesDe(llevados)) })
  }
  const desglosar = (si) => cambiarVarios(si
    ? { llevados: Object.fromEntries(BILLETES.map(d => [d, ""])), retirado: "" }
    : { llevados: null })
  const vaciar = async () => { clearTimeout(timer.current); if (pendiente.current) await enviar(pendiente.current) }
  useEffect(() => () => { clearTimeout(timer.current); if (pendiente.current) enviar(pendiente.current) }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // Al pasar a la firma, que quede a la vista (el panel es largo)
  useEffect(() => {
    if (!entregando && c?.tipo !== "cierre") return
    const t = setTimeout(() => { firmaRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); firmaRef.current?.querySelector("input[type=password]")?.focus({ preventScroll: true }) }, 320)
    return () => clearTimeout(t)
  }, [entregando, c?.tipo])

  useEffect(() => { if (imprimir) { const t = setTimeout(imprimirTicketCaja, 80); return () => clearTimeout(t) } }, [imprimir])

  const totales = useMemo(() => {
    if (!c) return null
    const billetes = sumaLocal(c)
    const monedas = num(c.monedasCaja) + num(c.monedasCajon)
    const dejado = billetes + monedas
    const contado = dejado + num(c.retirado)
    const esperado = datos?.resumen?.efectivoEsperado
    return { billetes, monedas, dejado, contado, esperado, diferencia: esperado != null ? contado - esperado : null }
  }, [c, datos])

  const faltan = c ? [
    !c.quien && "quién hace el corte",
    c.retirado === "" && "lo que te llevas",
    (c.monedasCaja === "" || c.monedasCajon === "") && "las monedas",
    BILLETES.every(d => c.billetes[d] === "") && "los billetes que se quedan (al menos uno)",
  ].filter(Boolean) : []

  const gastos = datos?.resumen?.gastos ?? []
  const totalGastos = gastos.filter(g => !g.anulado).reduce((s, g) => s + g.monto, 0)
  const entro = datos?.resumen?.entroDespues ?? 0

  const agregarGasto = async () => {
    if (gConcepto.trim().length < 2 || !(num(gMonto) > 0)) { setErr("Escribe el gasto y su monto"); return }
    try {
      await postGastoCaja({ sucursal, concepto: gConcepto.trim(), monto: num(gMonto), por: user?.name })
      setGConcepto(""); setGMonto(""); setErr("")
      await vaciar(); await cargar()
    } catch (e) { setErr(e.message) }
  }

  const imprimirPreliminar = () => {
    setTicket(armarTicket({ sucursal, c, gastos, entro, preliminar: true }))
    setImprimir(n => n + 1)
  }

  const terminar = async () => {
    if (faltan.length) { setErr(`Falta: ${faltan.join(", ")}`); return }
    if (c.tipo === "corte" && !recibe) { setErr("Elige quién recibe la caja"); return }
    if (!pass) { setErr(c.tipo === "corte" ? `Que ${recibe.split(" ")[0]} escriba su contraseña` : `Escribe la contraseña de ${c.quien}`); return }
    setErr(""); setEnviando(true)
    try {
      await vaciar()
      const r = await finalizarCorte({ sucursal, recibe: c.tipo === "corte" ? recibe : undefined, contrasena: pass, por: user?.name })
      const local = aLocal(r.corte)
      setTicket(armarTicket({
        sucursal, c: local, gastos: r.gastos, entro: r.cerrado?.entroDespues ?? 0,
        recibe: r.cerrado?.recibioPor, esperado: r.cerrado?.efectivoEsperado, diferencia: r.cerrado?.diferencia, momento: r.cerrado?.cerroHora,
      }))
      setFin({ ...r, local })
      setPass("")
    } catch (e) { setErr(e.message); setEnviando(false) }
  }

  const cancelar = async () => {
    setCancelando(true)
    try { await vaciar(); await cancelarCorte({ sucursal }); setPreguntaCancelar(false); onTerminado?.() }
    catch (e) { setErr(e.message); setPreguntaCancelar(false) }
    finally { setCancelando(false) }
  }

  // ── Terminado: animación de traspaso o de cierre ─────
  if (fin) {
    return (
      <div className="ct-telon">
        <TicketCaja ticket={ticket} />
        {fin.tipo === "corte"
          ? <Traspaso de={fin.cerrado?.cerroPor} para={fin.cerrado?.recibioPor} monto={fin.nuevo?.fondoInicial}
              onImprimir={() => setImprimir(n => n + 1)} onContinuar={() => onRelevo?.(fin.relevo)} />
          : <Cierre suc={suc?.short ?? sucursal} dejado={fin.cerrado?.totalDejado}
              onImprimir={() => setImprimir(n => n + 1)} onListo={() => onTerminado?.()} />}
      </div>
    )
  }

  if (minimizado) {
    return (
      <motion.button type="button" className="ct-pastilla" onClick={() => onMinimizar(false)}
        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE_OUT }}>
        <span className="ct-pastilla-punto" />
        {c?.tipo === "cierre" ? "Cierre del día" : "Corte"} en curso · {suc?.short ?? sucursal}
        {totales ? <strong>{fmtMoney(totales.contado)}</strong> : null}
        <Icon name="chevronLeft" size={14} />
      </motion.button>
    )
  }

  return (
    <motion.aside className="ct-panel" aria-label="Corte de caja"
      initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 0.35, ease: EASE_OUT }}>
      <TicketCaja ticket={ticket} />
      <header className="ct-cabeza">
        <div>
          <h3>{c?.tipo === "cierre" ? "Cierre del día" : "Corte de caja"} · {suc?.short ?? sucursal}</h3>
          <p>
            {datos?.corte ? <>Empezó {hora(datos.corte.desde)}{datos.corte.iniciadoPor ? ` · ${datos.corte.iniciadoPor}` : ""}</> : "Cargando…"}
            <span className={"ct-guardado ct-" + guardado}>
              {guardado === "guardando" ? "Guardando…" : guardado === "error" ? "Sin guardar · revisa la red" : "Guardado"}
            </span>
          </p>
        </div>
        <button type="button" className="header-icon-btn" onClick={() => onMinimizar(true)} title="Minimizar" aria-label="Minimizar">
          <Icon name="chevronRight" size={16} />
        </button>
      </header>

      {!c ? <div className="ct-cuerpo ct-cargando">Cargando el corte…</div> : (
        <div className="ct-cuerpo">
          <div className="ct-tipo" role="tablist">
            {[["corte", "Corte (entrego a alguien)"], ["cierre", "Cierre del día"]].map(([v, t]) => (
              <button key={v} type="button" role="tab" aria-selected={c.tipo === v} className={c.tipo === v ? "sel" : ""}
                onClick={() => { cambiar("tipo", v); setEntregando(false) }}>{t}</button>
            ))}
          </div>

          <div className="ct-campo">
            <span>¿Quién hace el {c.tipo === "cierre" ? "cierre" : "corte"}?</span>
            <ElegirPersona value={c.quien} onChange={v => cambiar("quien", v)} personas={equipo} primeroDe={sucursal}
              ariaLabel={`Quién hace el ${c.tipo === "cierre" ? "cierre" : "corte"}`} />
          </div>

          {c.llevados ? (
            <div className="ct-seccion ct-llevados">
              <div className="ct-sec-titulo"><span>Billetes que te llevas</span><strong>{fmtMoney(num(c.retirado))}</strong></div>
              <div className="ct-ayuda">
                Cuenta cuántos de cada uno; el total se calcula solo.{" "}
                <button type="button" className="ct-link" onClick={() => desglosar(false)}>Escribir solo el total</button>
              </div>
              <div className="ct-billetes">
                {BILLETES.map(d => {
                  const v = c.llevados[d] ?? ""; const n = parseInt(v, 10) || 0
                  return (
                    <div key={d} className={"ct-billete" + (v === "" ? " ct-vacio" : "")}>
                      <span className="ct-den">${d.toLocaleString("es-MX")}</span>
                      <div className="ct-stepper">
                        <button type="button" onClick={() => cambiarLlevado(d, String(Math.max(0, n - 1)))} disabled={v === "" || n <= 0} aria-label={`Quitar un billete de ${d} que te llevas`}>−</button>
                        <input inputMode="numeric" value={v} placeholder="—" onChange={e => cambiarLlevado(d, e.target.value.replace(/\D/g, ""))} aria-label={`Billetes de ${d} que te llevas`} />
                        <button type="button" onClick={() => cambiarLlevado(d, String(n + 1))} aria-label={`Agregar un billete de ${d} que te llevas`}>+</button>
                      </div>
                      <span className="ct-sub">{v === "" ? "—" : fmtMoney(n * d)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <>
              <Dinero etiqueta="Billetes que te llevas (corte)" valor={c.retirado} onCambio={v => cambiar("retirado", v)} grande />
              <button type="button" className="ct-link ct-avanzado" onClick={() => desglosar(true)}>
                <Icon name="plus" size={11} /> Avanzado: contar por billete ($1,000, $500, $200…)
              </button>
            </>
          )}

          <div className="ct-seccion">
            <div className="ct-sec-titulo"><span>Monedas</span><strong>{fmtMoney(totales.monedas)}</strong></div>
            <div className="ct-dos">
              <Dinero etiqueta="En caja" valor={c.monedasCaja} onCambio={v => cambiar("monedasCaja", v)} />
              <Dinero etiqueta="En cajón" valor={c.monedasCajon} onCambio={v => cambiar("monedasCajon", v)} />
            </div>
          </div>

          <div className="ct-seccion">
            <div className="ct-sec-titulo"><span>Billetes que se quedan</span><strong>{fmtMoney(totales.billetes)}</strong></div>
            <div className="ct-ayuda">Pon solo los que dejas; los vacíos cuentan como 0.</div>
            <div className="ct-billetes">
              {BILLETES.map(d => {
                const v = c.billetes[d]; const n = parseInt(v, 10) || 0
                const ninguno = BILLETES.every(x => c.billetes[x] === "")
                return (
                  <div key={d} className={"ct-billete" + (v === "" && ninguno ? " ct-falta" : "") + (v === "" && !ninguno ? " ct-vacio" : "")}>
                    <span className="ct-den">${d.toLocaleString("es-MX")}</span>
                    <div className="ct-stepper">
                      <button type="button" onClick={() => cambiarBillete(d, String(Math.max(0, n - 1)))} disabled={v === "" || n <= 0} aria-label={`Quitar un billete de ${d}`}>−</button>
                      <input inputMode="numeric" value={v} placeholder="—" onChange={e => cambiarBillete(d, e.target.value.replace(/\D/g, ""))} aria-label={`Billetes de ${d}`} />
                      <button type="button" onClick={() => cambiarBillete(d, String(n + 1))} aria-label={`Agregar un billete de ${d}`}>+</button>
                    </div>
                    <span className="ct-sub">{v === "" ? (ninguno ? "sin contar" : "—") : fmtMoney(n * d)}</span>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="ct-seccion">
            <div className="ct-sec-titulo"><span>Gastos del turno</span><strong>{fmtMoney(totalGastos)}</strong></div>
            {gastos.length === 0 && <div className="ct-vacio">Sin gastos en este turno.</div>}
            {gastos.map(g => (
              <div key={g.id} className={"ct-gasto" + (g.anulado ? " anulado" : "")}>
                <span>{hora(g.hora)}</span><span>{g.concepto}{g.detalle ? ` · ${g.detalle}` : ""}</span><strong>{fmtMoney(g.monto)}</strong>
              </div>
            ))}
            <div className="ct-gasto-nuevo">
              <input className="input" placeholder="Otro gasto (ej. agua)" value={gConcepto} onChange={e => setGConcepto(e.target.value)} />
              <input className="input" inputMode="decimal" placeholder="$" value={gMonto} onChange={e => setGMonto(e.target.value.replace(/[^0-9.]/g, ""))} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), agregarGasto())} />
              <button type="button" className="btn btn-default btn-sm" onClick={agregarGasto}><Icon name="plus" size={13} /></button>
            </div>
          </div>

          <div className="ct-resumen">
            <div><span>Se queda en caja</span><strong>{fmtMoney(totales.dejado)}</strong></div>
            <div><span>Te llevas</span><strong>{fmtMoney(num(c.retirado))}</strong></div>
            <div className="ct-total"><span>Total contado</span><strong>{fmtMoney(totales.contado)}</strong></div>
            {datos?.veEsperado && totales.esperado != null && (
              <>
                <div><span>Debería haber</span><strong>{fmtMoney(totales.esperado)}</strong></div>
                <div className={"ct-dif " + (Math.abs(totales.diferencia) < 0.5 ? "ok" : totales.diferencia > 0 ? "sobra" : "falta")}>
                  <span>{Math.abs(totales.diferencia) < 0.5 ? "Cuadra" : totales.diferencia > 0 ? "Sobra" : "Falta"}</span>
                  <strong>{fmtMoney(Math.abs(totales.diferencia))}</strong>
                </div>
              </>
            )}
            {entro > 0 && (
              <div className="ct-entro">
                <Icon name="info" size={13} /> Entró después de contar: <strong>{fmtMoney(entro)}</strong>
                {c.tipo === "cierre" ? " · se queda en caja para mañana" : " · es del siguiente turno"}
              </div>
            )}
          </div>

          <AnimatePresence initial={false}>
            {(entregando || c.tipo === "cierre") && (
              <motion.div className="ct-firma" key={c.tipo} ref={firmaRef}
                initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.3, ease: EASE_OUT }}>
                {c.tipo === "corte" ? (
                  <>
                    <div className="ct-sec-titulo"><span>¿Quién recibe la caja?</span></div>
                    <ElegirPersona value={recibe} onChange={v => { setRecibe(v); setErr(""); setTimeout(() => firmaRef.current?.querySelector("input[type=password]")?.focus(), 60) }} personas={equipo.filter(u => u.nombre !== c.quien)}
                      primeroDe={sucursal} placeholder="Busca a quien recibe" ariaLabel="Quién recibe la caja" abrirAlMontar />
                    <CampoFirma quien={recibe} placeholder={recibe ? `Contraseña de ${recibe.split(" ")[0]}` : "Contraseña de quien recibe"}
                      value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), terminar())} aria-label="Contraseña de quien recibe" />
                  </>
                ) : (
                  <CampoFirma quien={c.quien} placeholder={c.quien ? `Contraseña de ${c.quien.split(" ")[0]}` : "Contraseña de quien cierra"}
                    value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), terminar())} aria-label="Contraseña de quien cierra" />
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {err && <div className="ap-error"><Icon name="alert" size={14} /> {err}</div>}
        </div>
      )}

      <Pregunta open={preguntaCancelar} peligro icono="alert" ocupado={cancelando}
        titulo="¿Cancelar este corte?"
        mensaje="Lo que ya se contó se borra y la caja sigue abierta con el mismo turno."
        si="Sí, cancelar corte" no="No, seguir contando"
        onSi={cancelar} onNo={() => !cancelando && setPreguntaCancelar(false)} />

      {c && (
        <footer className="ct-pie">
          {esGerencia && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPreguntaCancelar(true)}>Cancelar corte</button>}
          <span className="ct-pie-espacio" />
          {c.tipo === "corte" && (
            <button type="button" className="btn btn-default" onClick={imprimirPreliminar} title="Imprimir lo contado antes de entregar">
              <Icon name="print" size={15} />
            </button>
          )}
          {c.tipo === "corte" && !entregando
            ? <button type="button" className="btn btn-wine" onClick={() => { if (faltan.length) { setErr(`Falta: ${faltan.join(", ")}`); return } setEntregando(true) }}>
                Entregar caja <Icon name="chevronRight" size={14} />
              </button>
            : <button type="button" className="btn btn-wine" onClick={terminar} disabled={enviando}>
                <Icon name="lock" size={15} /> {enviando ? "Comprobando…" : c.tipo === "corte" ? "Recibir caja" : "Cerrar el día"}
              </button>}
        </footer>
      )}
    </motion.aside>
  )
}

function Dinero({ etiqueta, valor, onCambio, grande }) {
  return (
    <label className={"ct-campo" + (valor === "" ? " ct-falta" : "")}>
      <span>{etiqueta}</span>
      <div className={"ct-dinero" + (grande ? " grande" : "")}>
        <span>$</span>
        <input inputMode="decimal" value={valor} placeholder="0" onChange={e => onCambio(e.target.value.replace(/[^0-9.]/g, ""))} />
      </div>
    </label>
  )
}

// La caja pasa de una persona a otra
function Traspaso({ de, para, monto, onImprimir, onContinuar }) {
  const [llego, setLlego] = useState(false)
  useEffect(() => { const t = setTimeout(() => setLlego(true), 2000); return () => clearTimeout(t) }, [])
  return (
    <motion.div className="ct-fin" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.35, ease: EASE_OUT }}>
      <div className="ct-traspaso">
        <svg className="ct-arco" viewBox="0 0 300 120" aria-hidden="true">
          <motion.path d="M40 84 Q150 -10 260 84" fill="none" strokeDasharray="5 7"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.3, duration: 0.8, ease: EASE_OUT }} />
        </svg>
        <motion.div className="ct-persona ct-de" animate={{ opacity: llego ? 0.45 : 1 }} transition={{ duration: 0.4 }}>
          <span className="ct-av">{iniciales(de)}</span><small>{de}</small>
        </motion.div>
        <motion.div className={"ct-persona ct-para" + (llego ? " llego" : "")}
          animate={llego ? { scale: [1, 1.12, 1] } : {}} transition={{ duration: 0.5, ease: EASE_OUT }}>
          <span className="ct-av">{iniciales(para)}</span><small>{para}</small>
        </motion.div>
        <motion.div className="ct-cajita"
          initial={{ x: 0, y: 0, rotate: 0, scale: 0.6, opacity: 0 }}
          animate={{ x: [0, 110, 220], y: [0, -62, 0], rotate: [0, -8, 0], scale: [0.9, 1.1, 0.6], opacity: [1, 1, 0] }}
          transition={{ delay: 0.6, duration: 1.4, ease: EASE_IN_OUT, times: [0, 0.5, 1] }}>
          <Icon name="money" size={22} />
        </motion.div>
      </div>
      <AnimatePresence>
        {llego && (
          <motion.div className="ct-fin-texto" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE_OUT }}>
            <h2>Ahora la caja es de {String(para || "").split(" ")[0]}</h2>
            <p>Recibe <strong>{fmtMoney(monto)}</strong> en caja</p>
            <div className="ap-listo-botones">
              <button type="button" className="btn btn-ghost" onClick={onImprimir}><Icon name="print" size={15} /> Imprimir ticket</button>
              <button type="button" className="btn btn-wine" onClick={onContinuar} autoFocus>Continuar como {String(para || "").split(" ")[0]}</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

// Cierre del día: el sol se mete
function Cierre({ suc, dejado, onImprimir, onListo }) {
  const [listo, setListo] = useState(false)
  useEffect(() => { const t = setTimeout(() => setListo(true), 2400); return () => clearTimeout(t) }, [])
  return (
    <motion.div className="ct-fin" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.35, ease: EASE_OUT }}>
      <Amanecer atardecer />
      <AnimatePresence>
        {listo && (
          <motion.div className="ct-fin-texto" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE_OUT }}>
            <h2>Caja cerrada · {suc}</h2>
            <p>Se quedan <strong>{fmtMoney(dejado)}</strong> para mañana</p>
            <div className="ap-listo-botones">
              <button type="button" className="btn btn-default" onClick={onImprimir}><Icon name="print" size={15} /> Imprimir ticket de cierre</button>
              <button type="button" className="btn btn-wine" onClick={onListo} autoFocus>Listo</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}
