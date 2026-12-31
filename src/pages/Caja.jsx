import { useState, useEffect, useCallback, useRef } from "react"
import { useRejillaTeclado } from "../teclado"
import { createPortal } from "react-dom"
import Icon from "../components/Icon"
import { TableSkeleton } from "../components/Skeleton"
import VentaRapida from "./VentaRapida"
import ElegirSucursal from "../components/ElegirSucursal"
import Stepper from "../components/Stepper"
import NotaImpresa from "../components/NotaImpresa"
import GastosCaja from "../components/GastosCaja"
import BitacoraCaja from "../components/BitacoraCaja"
import HistorialVentas from "../components/HistorialVentas"
import { puedeVer } from "../../shared/roles"
import { getCaja, getCajaPorFolio, editarNotaCaja, cobrarNota, cancelarNota, getCatalogo, llevarNota } from "../api"
import LlevarModal from "../components/LlevarModal"
import { fmtMoney, todayISO, horaLocal, precioMenudeo } from "../utils"
import { soloProductos, soloDescuentos, sumaDescuentos } from "../promos"
import { SUCURSALES } from "../data"
import { coincide } from "../buscar"
import { imprimirNota as imprimirNotaRollo } from "../impresion"
import SaleDe from "../components/SaleDe"
import EntregasPendientes from "../components/EntregasPendientes"

// Más cambio que esto no se da en mostrador: es un error de captura
const CAMBIO_MAXIMO = 5000

const METODOS = ["Efectivo", "Tarjeta", "Transferencia", "Vale", "Crédito 8d", "Crédito 15d"]
// Cómo se ve cada forma de pago en el cobro. Las tres de todos los días van
// grandes; el crédito queda al final, más chico, porque casi no se usa.
const METODO_UI = {
  "Efectivo":      { icono: "money",    corto: "Efectivo" },
  "Tarjeta":       { icono: "card",     corto: "Tarjeta" },
  "Transferencia": { icono: "transfer", corto: "Transferencia" },
  "Vale":          { icono: "receipt",  corto: "Vale de cambio", chico: true },
  "Crédito 8d":    { icono: "credit",   corto: "Crédito 8 días", chico: true },
  "Crédito 15d":   { icono: "credit",   corto: "Crédito 15 días", chico: true },
}

function RelativeTime({ fecha }) {
  // Un guion y no nada: en la tarjeta del teléfono, una etiqueta "Hora" sin
  // nada al lado parece que la pantalla se rompió.
  if (!fecha) return <span className="muted">—</span>
  // NocoDB manda "2026-12-21 14:05:00+00:00": con el espacio, Safari en iPhone
  // no la entiende y salía "Hace NaN h". Con la "T" la leen todos.
  const ms = Date.parse(String(fecha).replace(" ", "T"))
  if (!ms) return <span className="muted">—</span>
  const diff = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (diff < 1)  return <span>Ahora</span>
  if (diff < 60) return <span>Hace {diff} min</span>
  if (diff < 1440) return <span>Hace {Math.floor(diff / 60)} h</span>
  return <span>Hace {Math.floor(diff / 1440)} d</span>
}

// ── Wizard de cobro (overlay pantalla completa) ─────────
function CobrarWizard({ nota, getItems, getDescuentos, calcTotals, onExito, onCancelar, addToast, user, catalogo = [] }) {
  const [step, setStep] = useState(0)
  // El folio se escaneó en el buscador de la cola, que queda detrás de esta
  // pantalla con el cursor adentro: sin soltarlo, el Enter de "Continuar"
  // se lo quedaba ese campo y el cobro no avanzaba con teclado.
  useEffect(() => { document.activeElement?.blur?.() }, [])
  // En "Revisar nota" el foco queda en Continuar: Enter avanza aunque algo
  // de la pantalla de atrás se haya quedado con el cursor.
  const continuarRef = useRef(null)
  // La tecla que abrió el cobro (Enter en la cola o en la nota encontrada)
  // no cuenta: sin esto saltaba "Revisar nota" sin que el cajero la viera.
  const abiertoEn = useRef(Date.now())
  const [pagos, setPagos] = useState(() => {
    try {
      const ps = JSON.parse(nota.Pagos_JSON || "[]")
      return ps.length ? ps.map(p => ({ ...p })) : [{ metodo: "Efectivo", monto: String(nota.Total ?? 0) }]
    } catch { return [{ metodo: "Efectivo", monto: String(nota.Total ?? 0) }] }
  })
  const [folioTerminal, setFolioTerminal] = useState("")
  const sucNota = String(nota.Sucursal ?? "centro").toLowerCase()
  // Se le lleva (lo marcó el vendedor): de ahí sale la mercancía y al cobrar
  // queda en Pedidos Clientes. De mostrador no hay "sale de".
  const domNota = (() => { try { const d = typeof nota.Domicilio === "string" ? JSON.parse(nota.Domicilio) : nota.Domicilio; return d && typeof d === "object" ? d : null } catch { return null } })()
  const [surte, setSurte] = useState(domNota?.surte || sucNota)
  const [saving, setSaving]   = useState(false)
  const [cobradaLocal, setCobradaLocal] = useState(null)
  const [notaImpresa, setNotaImpresa] = useState(false)

  // Las notas hechas antes de que se guardara el precio de referencia no traen
  // con qué comparar: se rescata del catálogo para que el ticket igual pueda
  // decirle al cliente cuánto se ahorró. Las más viejas tampoco guardaban el
  // factor, así que se busca por la presentación que se vendió.
  const refDeItem = (it) => {
    const prod = catalogo.find(p => p.sku === it.sku)
    if (!prod) return null
    const pres = (prod.presentaciones ?? []).find(x => x.id === it.presId || x.label === it.presLabel)
    return precioMenudeo(prod, Number(it.factor) || Number(pres?.factor) || 1)
  }
  const items = getItems(nota).map(it => it.precioRef != null ? it : { ...it, precioRef: refDeItem(it) })
  const descuentosNota = getDescuentos(nota)
  const totals = calcTotals(items, descuentosNota)
  const totalPagado = pagos.reduce((s, p) => s + (parseFloat(p.monto) || 0), 0)
  const cambio      = Math.max(0, totalPagado - totals.total)
  const pendiente   = Math.max(0, totals.total - totalPagado)
  const tieneTarjeta = pagos.some(p => p.metodo === "Tarjeta" && parseFloat(p.monto) > 0)
  const puedeAvanzarPago = pendiente === 0 && (!tieneTarjeta || folioTerminal.trim().length > 0)

  const setPagoField = (i, f, v) => setPagos(p => p.map((x, idx) => idx === i ? { ...x, [f]: v } : x))
  // La fila nueva ya trae lo que falta por cobrar y otro método: casi siempre
  // es "una parte en efectivo y el resto con tarjeta".
  const addPago      = () => {
    setPagos(p => {
      const usados = p.map(x => x.metodo)
      const metodo = METODOS.find(m => !usados.includes(m)) ?? "Efectivo"
      return [...p, { metodo, monto: pendiente > 0 ? String(Math.round(pendiente * 100) / 100) : "" }]
    })
    const n = pagos.length
    setFila(n)
    setTimeout(() => { const el = montoRefs.current[n]; el?.focus(); el?.select() }, 30)
  }
  const removePago   = (i) => { setPagos(p => p.filter((_, idx) => idx !== i)); setFila(f => Math.max(0, Math.min(f, pagos.length - 2))) }
  // Fila de pago activa: las flechas ← → cambian SU método.
  const [fila, setFila] = useState(0)
  const montoRefs = useRef([])
  const folioRef  = useRef(null)
  const moverMetodo = (i, paso) => setPagos(p => p.map((x, idx) => {
    if (idx !== i) return x
    const k = METODOS.indexOf(x.metodo)
    return { ...x, metodo: METODOS[(k + paso + METODOS.length) % METODOS.length] }
  }))

  // Cuando el servidor dice que no alcanza, no se falla: se muestra qué falta
  // y se decide aquí. El inventario puede estar desfasado del anaquel, y
  // plantar la venta con el cliente enfrente es peor que el faltante.
  const [faltantes, setFaltantes] = useState(null)
  const montoRef = useRef(null)
  // Aviso de inventario: ← → entre los dos botones, Enter el marcado, Esc cierra.
  const faltaBtns = useRef([])
  useEffect(() => {
    if (!faltantes) return
    const t = setTimeout(() => faltaBtns.current[1]?.focus(), 60)
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); setFaltantes(null); return }
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault()
        const k = faltaBtns.current.indexOf(document.activeElement)
        faltaBtns.current[k === 1 ? 0 : 1]?.focus()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey) }
  }, [faltantes])

  const imprimirNota = () => {
    imprimirNotaRollo()
    setNotaImpresa(true)
  }

  const ejecutarCobro = async (forzar = false) => {
    // Un código de barras escaneado en el campo de pago se lee como miles de
    // millones de pesos de cambio (pasó con F-2026-0122). Nadie da tanto cambio.
    if (cambio > CAMBIO_MAXIMO) {
      return addToast({ kind: "err", msg: `El cambio sería ${fmtMoney(cambio)}: revisa lo recibido, parece que se escaneó un código en el pago` })
    }
    if (pagos.some(p => p.metodo === "Vale" && !String(p.vale ?? "").trim())) {
      return addToast({ kind: "err", msg: "Escribe el código del vale (viene en la devolución, p. ej. V-F-2026-0120-1)" })
    }
    setSaving(true)
    try {
      const rc = await cobrarNota(nota.Id, {
        pagos: pagos.map(p => ({ metodo: p.metodo, monto: parseFloat(p.monto) || 0, ...(p.metodo === "Vale" ? { vale: String(p.vale ?? "").trim() } : {}) })),
        sucursal: nota.Sucursal,
        surte: surte !== sucNota ? surte : undefined,
        folioTerminal: folioTerminal || undefined,
        forzar,
        forzadoPor: forzar ? (user?.name ?? "sin identificar") : undefined,
      })
      setFaltantes(null)
      if (domNota) addToast(rc?.pedido === false
        ? { kind: "warn", msg: "Se cobró, pero no se creó el pedido del cliente: captúralo en Pedidos Clientes" }
        : { kind: "ok", msg: `Pedido de ${nota.Cliente} registrado en Pedidos Clientes` })
      setCobradaLocal({ pagos, cambio, totals, hora: horaLocal() })
      setStep(3)
    } catch (err) {
      if (err.status === 409 && err.datos?.faltantes?.length) {
        setFaltantes(err.datos.faltantes)
      } else {
        addToast({ kind: "err", msg: err.message })
      }
    } finally {
      setSaving(false)
    }
  }

  // ── Enter avanza el cobro, igual que en Ventas ─────────
  // Revisar → forma de pago → verificar → cobrar → imprimir → volver a Caja.
  // En "forma de pago" el Enter sí vale dentro del monto: es donde el cajero
  // acaba de escribir lo que le dieron.
  const avanzar = () => {
    if (saving || faltantes) return
    if (step === 0) return setStep(1)
    if (step === 1) {
      if (puedeAvanzarPago) setStep(2)
      else if (tieneTarjeta && pendiente === 0 && !folioTerminal.trim()) folioRef.current?.focus()
      return
    }
    if (step === 2) return ejecutarCobro()
    if (step === 3 && cobradaLocal) return notaImpresa ? onExito() : imprimirNota()
  }
  useEffect(() => {
    const onKey = (e) => {
      if (faltantes) return
      if (Date.now() - abiertoEn.current < 300) return
      // Esc regresa un paso (en el primero, vuelve a la cola; la nota no se toca).
      if (e.key === "Escape" && !document.querySelector(".select-menu")) {
        if (step === 3) return
        e.preventDefault()
        return step === 0 ? onCancelar() : setStep(step - 1)
      }
      // Forma de pago: ← → cambian el método, ↑ ↓ pasan de una fila a otra,
      // + agrega otra forma de pago. En el folio de la terminal las flechas
      // se quedan para el texto.
      if (step === 1 && e.target !== folioRef.current) {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault(); moverMetodo(fila, e.key === "ArrowRight" ? 1 : -1); return
        }
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault()
          const n = Math.max(0, Math.min(pagos.length - 1, fila + (e.key === "ArrowDown" ? 1 : -1)))
          setFila(n); const el = montoRefs.current[n]; el?.focus(); el?.select(); return
        }
        if (e.key === "+" && !e.repeat) { e.preventDefault(); addPago(); return }
      }
      if (e.key !== "Enter" || e.repeat) return
      const t = e.target, tag = t?.tagName
      if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return
      if (t?.closest?.(".select-wrap") || document.querySelector(".select-menu")) return
      if (tag === "INPUT" && step !== 1) return
      e.preventDefault()
      avanzar()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })
  useEffect(() => {
    if (step !== 0 || faltantes) return
    const t = setTimeout(() => continuarRef.current?.focus(), 80)
    return () => clearTimeout(t)
  }, [step, faltantes])
  // Al llegar a la forma de pago, el cursor queda en el monto y seleccionado:
  // se teclea lo que dio el cliente y Enter.
  // select() sola no pone el cursor (Edge/Chrome no enfocan con select): hay
  // que enfocar primero. Se repite un poco después por si la animación del
  // paso o el botón con que se llegó se quedan con el foco.
  useEffect(() => {
    if (step !== 1) return
    const el = montoRefs.current[fila]
    if (el && document.activeElement !== el && document.activeElement?.tagName !== "INPUT") { el.focus({ preventScroll: true }); el.select() }
  }, [fila, pagos.length, step])
  useEffect(() => {
    if (step !== 1) return
    const listo = () => { const el = montoRef.current; if (!el || document.activeElement === el) return; el.focus({ preventScroll: true }); el.select() }
    const t1 = setTimeout(listo, 30), t2 = setTimeout(listo, 200)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [step])

  const notaImpresaProps = cobradaLocal ? {
    folio: nota.Folio, fecha: nota.Fecha ?? todayISO(), hora: cobradaLocal.hora,
    cliente: nota.Cliente, vendedor: nota.Vendedor, sucursal: nota.Sucursal,
    items, pagos: cobradaLocal.pagos, totals: cobradaLocal.totals, cambio: cobradaLocal.cambio,
  } : null

  return (
    <div style={{ position: "fixed", inset: 0, background: "var(--bg)", zIndex: 200, display: "flex", flexDirection: "column" }}>

      {/* Portal para imprimir nota — directo en body */}
      {notaImpresaProps && createPortal(
        <div className="print-nota-wrapper">
          {/* Una sola copia: la del cliente */}
          <NotaImpresa {...notaImpresaProps} />
        </div>,
        document.body
      )}

      {/* Header */}
      <div style={{ background: "var(--header-bg)", borderBottom: "1px solid var(--border)", padding: "0 24px", height: 52, display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Cobrar nota</div>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 14, color: "var(--text-muted)" }}>{nota.Folio}</span>
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>— {nota.Cliente}</span>
        </div>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 22, fontWeight: 800, color: "var(--wine-700)" }}>
          {fmtMoney(totals.total)}
        </div>
      </div>

      {/* Stepper */}
      <div style={{ padding: "16px 24px 0", flexShrink: 0 }}>
        <Stepper steps={["Revisar nota", "Forma de pago", "Verificación", "Cobrar"]} current={step} />
      </div>

      {/* Contenido */}
      <div style={{ flex: 1, overflow: "auto", padding: "20px 24px 32px", display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 620 }}>

          {/* ── STEP 0: Revisar nota ── */}
          {step === 0 && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div style={{ fontWeight: 700 }}>Productos</div>
                  <span className="muted" style={{ fontSize: 12 }}>{items.length} líneas</span>
                </div>
                <div className="card-body">
                  {items.map((it, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: i < items.length - 1 ? "1px solid var(--border)" : "none" }}>
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 500 }}>{it.nombre ?? it.name}</div>
                        {it.presLabel && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{it.presLabel}</div>}
                      </div>
                      <div style={{ display: "flex", gap: 20, alignItems: "center" }}>
                        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{it.qty}×</span>
                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, minWidth: 80, textAlign: "right" }}>{fmtMoney((it.precio ?? 0) * it.qty)}</span>
                      </div>
                    </div>
                  ))}
                  <div style={{ borderTop: "1px solid var(--border)", marginTop: 12, paddingTop: 12 }}>
                    {totals.iva > 0 && totals.subtotalNoFact > 0 && <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)", marginBottom: 2 }}><span>Sin factura</span><span>{fmtMoney(totals.subtotalNoFact)}</span></div>}
                    {totals.iva > 0 && totals.subtotalFact > 0 && <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-muted)", marginBottom: 2 }}><span>Facturable</span><span>{fmtMoney(totals.subtotalFact)}</span></div>}
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 2 }}><span>Subtotal</span><span>{fmtMoney(totals.subtotal)}</span></div>
                    {totals.iva > 0 && <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 2 }}><span>IVA (16%)</span><span>{fmtMoney(totals.iva)}</span></div>}
                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 20, marginTop: 8 }}><span>Total</span><span style={{ color: "var(--wine-700)" }}>{fmtMoney(totals.total)}</span></div>
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 16, justifyContent: "space-between" }}>
                <button className="btn btn-ghost" style={{ color: "var(--err)" }} onClick={onCancelar}>Cancelar</button>
                <button className="btn btn-wine" ref={continuarRef} onClick={() => setStep(1)}>
                  Continuar <Icon name="chevronRight" size={13} /> <kbd className="kbd">Enter</kbd>
                </button>
              </div>
            </div>
          )}

          {/* ── STEP 1: Forma de pago ── */}
          {step === 1 && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div style={{ fontWeight: 700 }}>Forma de pago</div>
                  <div style={{ fontFamily: "var(--font-mono)", fontWeight: 800, fontSize: 20, color: "var(--wine-700)" }}>{fmtMoney(totals.total)}</div>
                </div>
                <div className="card-body">
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {pagos.map((p, i) => (
                      <div key={i} className={"cp-fila" + (fila === i ? " cp-activa" : "")} onMouseDown={() => setFila(i)}>
                        <div className="cp-metodos" role="radiogroup" aria-label={`Forma de pago ${i + 1}`}>
                          {METODOS.map(m => {
                            const ui = METODO_UI[m]
                            const sel = p.metodo === m
                            return (
                              <button key={m} type="button" role="radio" aria-checked={sel} tabIndex={-1}
                                className={"cp-metodo" + (sel ? " sel" : "") + (ui.chico ? " chico" : "")}
                                onClick={() => { setPagoField(i, "metodo", m); setFila(i); montoRefs.current[i]?.focus() }}>
                                <Icon name={ui.icono} size={ui.chico ? 16 : 24} />
                                <span>{ui.corto}</span>
                              </button>
                            )
                          })}
                        </div>
                        <div className="cp-monto">
                          <span className="cp-signo">$</span>
                          <input type="number" step="0.01" inputMode="decimal" value={p.monto}
                            ref={el => { montoRefs.current[i] = el; if (i === 0) montoRef.current = el }}
                            onFocus={() => setFila(i)}
                            onChange={e => setPagoField(i, "monto", e.target.value)}
                            aria-label={`Monto en ${p.metodo}`} />
                          {pagos.length > 1 && (
                            <button className="btn btn-ghost btn-sm" onClick={() => removePago(i)} style={{ color: "var(--err)" }} aria-label="Quitar esta forma de pago">
                              <Icon name="x" size={11} />
                            </button>
                          )}
                        </div>
                        {p.metodo === "Vale" && (
                          <input className="cp-vale" value={p.vale ?? ""} autoComplete="off" name={`vale-${i}`}
                            onChange={e => setPagoField(i, "vale", e.target.value.toUpperCase())}
                            placeholder="Código del vale (V-F-2026-0120-1) · se usa completo, sin cambio" aria-label="Código del vale de cambio" />
                        )}
                      </div>
                    ))}
                    {domNota && (
                      <div className="ce-resumen">
                        <div className="ce-resumen-tit"><Icon name="truck" size={13} /> Se le lleva a {nota.Cliente}</div>
                        <div className="ce-resumen-txt">
                          {[domNota.fechaEntrega && String(domNota.fechaEntrega).split("-").reverse().join("/"), domNota.horaEntrega, domNota.direccion, domNota.notas].filter(Boolean).join(" · ") || "Sin datos de entrega"}
                        </div>
                        <SaleDe sucursal={sucNota} valor={surte} onChange={setSurte} domicilio />
                      </div>
                    )}
                    <button className="btn btn-default btn-sm" onClick={addPago}>
                      <Icon name="plus" size={12} /> Agregar forma de pago <span className="kbd">+</span>
                    </button>
                    <div className="cp-ayuda"><Icon name="keyboard" size={13} /> <kbd>←</kbd><kbd>→</kbd> forma de pago · <kbd>↑</kbd><kbd>↓</kbd> cambiar renglón · <kbd>Enter</kbd> seguir · <kbd>Esc</kbd> regresar</div>
                  </div>

                  {/* Folio de terminal — obligatorio si hay tarjeta */}
                  {tieneTarjeta && (
                    <div style={{ marginTop: 16, padding: 16, background: "var(--warn-bg)", borderRadius: 8, border: "1px solid rgba(178,93,0,.35)" }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--warn)", marginBottom: 8 }}>
                        Pago con tarjeta — folio de terminal obligatorio
                      </div>
                      <input ref={folioRef}
                        placeholder="Ingresa el folio de la terminal"
                        value={folioTerminal}
                        onChange={e => setFolioTerminal(e.target.value)}
                        style={{ width: "100%", borderColor: folioTerminal.trim() ? "var(--border-strong)" : "var(--err)" }}
                      />
                      {!folioTerminal.trim() && (
                        <div style={{ fontSize: 11, color: "var(--err)", marginTop: 4 }}>Requerido para continuar</div>
                      )}
                    </div>
                  )}

                  <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}><span>Total a cobrar</span><span style={{ fontWeight: 600 }}>{fmtMoney(totals.total)}</span></div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}><span>Total recibido</span><span style={{ fontWeight: 600 }}>{fmtMoney(totalPagado)}</span></div>
                    {pendiente > 0 && <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, color: "var(--err)", fontWeight: 700 }}><span>Pendiente</span><span>{fmtMoney(pendiente)}</span></div>}
                    {cambio > 0 && <div style={{ display: "flex", justifyContent: "space-between", fontSize: 18, color: "var(--ok)", fontWeight: 700 }}><span>Cambio a devolver</span><span>{fmtMoney(cambio)}</span></div>}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 16, justifyContent: "space-between" }}>
                <button className="btn btn-default" onClick={() => setStep(0)}><Icon name="chevronLeft" size={13} /> Volver</button>
                <button className="btn btn-wine" disabled={!puedeAvanzarPago} onClick={() => setStep(2)}>
                  Verificar <Icon name="chevronRight" size={13} />
                </button>
              </div>
            </div>
          )}

          {/* ── STEP 2: Verificación ── */}
          {step === 2 && (
            <div>
              <div className="card">
                <div className="card-body" style={{ fontFamily: "var(--font-mono)", lineHeight: 1.8 }}>
                  <div style={{ textAlign: "center", marginBottom: 16 }}>
                    <div style={{ fontWeight: 800, fontSize: 18 }}>EL TIANGUIS</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{nota.Sucursal}</div>
                  </div>
                  <div style={{ borderTop: "1px dashed var(--border)", borderBottom: "1px dashed var(--border)", padding: "8px 0", marginBottom: 12, fontSize: 12 }}>
                    <div><strong>Folio:</strong> {nota.Folio}</div>
                    <div><strong>Fecha:</strong> {todayISO()}</div>
                    <div><strong>Cliente:</strong> {nota.Cliente}</div>
                    <div><strong>Vendedor:</strong> {nota.Vendedor}</div>
                  </div>
                  <table style={{ width: "100%", fontSize: 13, marginBottom: 12 }}>
                    <tbody>
                      {items.map((it, i) => (
                        <tr key={i}>
                          <td>{it.qty}× {it.nombre ?? it.name} {it.presLabel && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>({it.presLabel})</span>}</td>
                          <td style={{ textAlign: "right" }}>{fmtMoney((it.precio ?? 0) * it.qty)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div style={{ borderTop: "1px dashed var(--border)", paddingTop: 8, fontSize: 13 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span>Subtotal</span><span>{fmtMoney(totals.subtotal)}</span></div>
                    {totals.iva > 0 && <div style={{ display: "flex", justifyContent: "space-between" }}><span>IVA</span><span>{fmtMoney(totals.iva)}</span></div>}
                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 16, marginTop: 4 }}><span>TOTAL</span><span>{fmtMoney(totals.total)}</span></div>
                  </div>
                  <div style={{ borderTop: "1px dashed var(--border)", marginTop: 10, paddingTop: 8, fontSize: 12 }}>
                    {pagos.map((p, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>{p.metodo}:</span><span>{fmtMoney(parseFloat(p.monto) || 0)}</span>
                      </div>
                    ))}
                    {folioTerminal && <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>Folio terminal: {folioTerminal}</div>}
                    {cambio > 0 && <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ok)", fontWeight: 700, fontSize: 16, marginTop: 4 }}><span>Cambio:</span><span>{fmtMoney(cambio)}</span></div>}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 16, justifyContent: "space-between" }}>
                <button className="btn btn-default" onClick={() => setStep(1)}><Icon name="chevronLeft" size={13} /> Editar pago</button>
                <button className="btn btn-wine" onClick={() => ejecutarCobro()} disabled={saving}>
                  <Icon name="check" size={13} /> {saving ? "Procesando…" : "Confirmar y cobrar"}
                </button>
              </div>
            </div>
          )}

          {/* ── STEP 3: Cobrado ── */}
          {step === 3 && cobradaLocal && (
            <div style={{ textAlign: "center" }}>
              <div className="card">
                <div className="card-body" style={{ padding: 48 }}>
                  <div className="cobro-check"><span>✓</span></div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: "var(--ok)", marginBottom: 12 }}>¡Cobrado!</div>
                  <div style={{ fontSize: 28, fontFamily: "var(--font-mono)", fontWeight: 800, marginBottom: 4 }}>{nota.Folio}</div>
                  <div style={{ fontSize: 24, fontFamily: "var(--font-mono)", color: "var(--wine-700)", fontWeight: 700, marginBottom: 24 }}>{fmtMoney(totals.total)}</div>
                  {cobradaLocal.cambio > 0 && (
                    <div style={{ background: "var(--ok-bg)", borderRadius: 10, padding: "16px 28px", marginBottom: 24, fontSize: 26, fontWeight: 700, color: "var(--ok)" }}>
                      Cambio: {fmtMoney(cobradaLocal.cambio)}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
                    {!notaImpresa ? (
                      <button className="btn btn-wine" onClick={imprimirNota}><Icon name="print" size={13} /> Imprimir nota</button>
                    ) : (
                      <button className="btn btn-wine" onClick={onExito}>
                        <Icon name="chevronLeft" size={13} /> Volver a Caja
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

        </div>
      </div>

      {/* No alcanza el stock: se dice qué falta y se decide con el cliente
          enfrente. Seguir queda escrito en la nota. */}
      {faltantes && (
        <div className="falta-telon" onClick={e => { if (e.target === e.currentTarget) setFaltantes(null) }}>
          <div className="falta-caja">
            <div className="falta-cabeza">
              <Icon name="alert" size={16} />
              <div>
                <h3>No alcanza el inventario</h3>
                <p>El sistema tiene menos de lo que pide esta nota.</p>
              </div>
            </div>

            <div className="falta-lista">
              {faltantes.map(x => (
                <div className="falta-fila" key={x.sku}>
                  <span className="falta-nombre">{x.nombre}</span>
                  <span className="falta-num">
                    pide <strong>{x.pide}</strong> · hay <strong className="falta-hay">{x.hay}</strong>
                  </span>
                </div>
              ))}
            </div>

            <p className="falta-nota">
              Si la mercancía sí está en el anaquel, cobra y queda anotado en la nota
              para revisarlo después. Si no está, conviene ajustar la nota.
            </p>

            <div className="falta-acciones">
              <button className="btn btn-default" ref={el => (faltaBtns.current[0] = el)} onClick={() => setFaltantes(null)}>
                Revisar la nota
              </button>
              <button className="btn btn-wine" ref={el => (faltaBtns.current[1] = el)} disabled={saving} onClick={() => ejecutarCobro(true)}>
                <Icon name="check" size={13} /> {saving ? "Cobrando…" : "Cobrar y dejar constancia"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// "centro" se lee mal en una lista donde se mezclan las tres.
const nombreSucursal = (s) => SUCURSALES.find(x => x.id === String(s ?? "").toLowerCase())?.name ?? (s || "—")

export default function CajaPage({ addToast, sucursalActiva, onElegirSucursal, user, estadoCaja, onAbrirCaja, onIniciarCorte, onVerCorte }) {
  // Dirección en "todas las sucursales": revisa la caja, pero no cobra
  const sinSucursal = !sucursalActiva
  const porQueNo    = sinSucursal ? "Elige una sucursal para cobrar" : undefined
  const [notas, setNotas]         = useState([])
  const [loading, setLoading]     = useState(true)
  const [selected, setSelected]   = useState(null)
  const [folioInput, setFolioInput] = useState("")
  const folioRef = useRef(null)
  const [editando, setEditando]   = useState(false)
  const [catalogo, setCatalogo]   = useState([])
  const [addSearch, setAddSearch] = useState("")
  const [saving, setSaving]       = useState(false)
  const [confirmCancelar, setConfirmCancelar] = useState(false)
  const [wizardNota, setWizardNota]     = useState(null)
  const [previewNota, setPreviewNota]   = useState(null)
  const [ventaRapida, setVentaRapida] = useState(false)
  const [gastosAbierto, setGastosAbierto] = useState(false)
  const [bitacoraAbierta, setBitacoraAbierta] = useState(false)
  // "Se lo lleva y paga después" desde una nota que espera cobro
  const [llevarCaja, setLlevarCaja] = useState(null)   // null | { nota, faltantes }
  const [llevandoCaja, setLlevandoCaja] = useState(false)
  const confirmarLlevarCaja = async ({ quien, compromiso, forzar }) => {
    const nota = llevarCaja?.nota
    if (!nota) return
    setLlevandoCaja(true)
    try {
      await llevarNota(nota.Id, { sucursal: nota.Sucursal, quien, compromiso, forzar, forzadoPor: user?.name ?? "", por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `${nota.Folio}: ${quien} se lo lleva · queda por cobrar` })
      setLlevarCaja(null); setSelected(null)
      cargarCola()
    } catch (err) {
      if (err.status === 409 && err.datos?.faltantes?.length) setLlevarCaja(l => ({ ...l, faltantes: err.datos.faltantes }))
      else addToast({ kind: "err", msg: err.message })
    } finally { setLlevandoCaja(false) }
  }
  const esGerencia = puedeVer(user, "gerente")

  // Historial
  const [vista, setVista]         = useState("cola")

  const cargarCola = useCallback(async () => {
    try {
      const n = await getCaja()
      setNotas(n)
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setLoading(false) }
  }, [])

  useEffect(() => {
    cargarCola()
    getCatalogo().then(setCatalogo).catch(() => {})
    const timer = setInterval(cargarCola, 20000)
    return () => clearInterval(timer)
  }, [cargarCola])

  // Cola con teclado: ↓ desde el buscador baja a las notas, ↑ ↓ se mueven,
  // Enter abre la nota al lado y otro Enter sobre la misma la cobra.
  const colaRef = useRef(null)
  useRejillaTeclado({ ref: colaRef, selector: ".cola-fila", searchRef: folioRef, activo: vista === "cola" && !wizardNota && !previewNota && !editando })
  const teclaFila = (e, n) => {
    if (e.key !== "Enter" || e.repeat) return
    e.preventDefault()
    // Que este Enter no le llegue también al cobro que se abre con él
    e.stopPropagation()
    if (selected?.Id === n.Id) { if (!sinSucursal) setWizardNota(n) }
    else abrirNota(n)
  }

  const abrirNota = (nota) => {
    setSelected(nota)
    setEditando(false)
    setAddSearch("")
  }

  // El lector "teclea" el folio como si fuera un teclado. Antes, si no había
  // ningún campo enfocado, el folio se rearmaba tecla por tecla — y eso no es
  // lo mismo que escribirlo: según cómo esté configurado el lector, el guion
  // viaja como Alt + números del teclado numérico, y el navegador solo lo
  // convierte en "-" cuando cae dentro de un campo. Rearmándolo a mano
  // quedaban esos números sueltos y se buscaba un folio que no existe.
  // Ahora el escaneo SIEMPRE termina en el campo de búsqueda, que es el
  // camino que ya funcionaba: se mete la primera tecla y se le pasa el foco,
  // y el resto lo escribe el navegador.
  //
  // El cursor no se queda en un botón: al llegar con un clic en "Caja" del
  // menú, o tras dar clic en "Actualizar", el foco quedaba en ese botón. Los
  // lectores que mandan cada carácter como Alt + números no escriben en un
  // botón, y su Enter final lo "presionaba" (parecía que se elegía Caja otra
  // vez). Por eso el campo de folio recupera el cursor siempre que no esté en
  // otro campo, en una fila de la cola o en una ventana.
  const hayVentana = () => Boolean(document.querySelector(".modal, [role=dialog], .pres-backdrop, .vr-overlay, .cp-overlay"))
  const alCampoDeFolio = useCallback(() => {
    const a = document.activeElement
    if (hayVentana()) return
    if (a && a !== document.body && a !== document.documentElement) {
      if (a.closest("input, textarea, select, [contenteditable=true], .cola-fila, .select-wrap")) return
      if (!a.closest("button, a, [role=button], .sidebar")) return
    }
    folioRef.current?.focus()
  }, [])

  useEffect(() => {
    if (vista !== "cola" || wizardNota || previewNota || editando || ventaRapida) return
    let vivo = true          // un clic que abre otra cosa ya no regresa el cursor
    const ir = () => { if (vivo) alCampoDeFolio() }
    ir()
    const t = setTimeout(ir, 150)      // por si el menú retuvo el foco
    const alSalir = () => setTimeout(() => {
      const a = document.activeElement
      if (!a || a === document.body || a === document.documentElement) ir()
    }, 0)
    // Después de un clic (en un botón de la pantalla o del menú) el cursor regresa
    const alClic = () => setTimeout(ir, 0)
    document.addEventListener("focusout", alSalir)
    document.addEventListener("click", alClic)
    return () => { vivo = false; clearTimeout(t); document.removeEventListener("focusout", alSalir); document.removeEventListener("click", alClic) }
  }, [vista, wizardNota, previewNota, editando, ventaRapida, alCampoDeFolio])

  useEffect(() => {
    // Con el asistente de cobro o una nota abierta, lo que se teclea es de
    // esa pantalla: desviarlo al buscador dejaría al cajero escribiendo en
    // un campo que no ve.
    if (vista !== "cola" || wizardNota || previewNota || editando || ventaRapida) return
    const onKey = (e) => {
      const tag = document.activeElement?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
      // Lector en modo Alt + números: el carácter se arma al soltar Alt, así
      // que basta con que el campo ya tenga el cursor
      if (e.key === "Alt") { if (!hayVentana()) folioRef.current?.focus(); return }
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
      const campo = folioRef.current
      if (!campo) return
      e.preventDefault()
      // Se escribe por el camino del navegador para que React se entere.
      const ponerValor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set
      ponerValor.call(campo, e.key)
      campo.dispatchEvent(new Event("input", { bubbles: true }))
      campo.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [vista, wizardNota, previewNota, editando, ventaRapida])

  // F2: abrir Venta rápida desde la cola
  useEffect(() => {
    if (vista !== "cola" || wizardNota || previewNota || editando || ventaRapida) return
    const onKey = (e) => {
      if (e.key !== "F2" || hayVentana()) return
      e.preventDefault()
      if (!sinSucursal) setVentaRapida(true)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  // Nota encontrada: Enter = "Sí, cobrar esta nota", Esc = cancelar. El
  // Enter del lector que la buscó ya pasó (e.repeat / se suelta antes).
  useEffect(() => {
    if (!previewNota || wizardNota) return
    const onKey = (e) => {
      if (e.repeat) return
      if (e.key === "Escape") { setPreviewNota(null); return }
      if (e.key !== "Enter" || e.target?.tagName === "BUTTON") return
      e.preventDefault()
      if (sinSucursal) return
      setWizardNota(previewNota); setPreviewNota(null)
    }
    // Se escucha a partir del siguiente instante para no tomar el mismo
    // Enter con el que se buscó el folio.
    const t = setTimeout(() => document.addEventListener("keydown", onKey), 150)
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey) }
  }, [previewNota, wizardNota, sinSucursal])

  const buscarPorFolio = async () => {
    // El lector puede agregar espacios o mandar "/" en lugar del guion.
    const folio = folioInput.replace(/\s+/g, "").replace(/\//g, "-").toUpperCase()
    if (!folio) return
    try {
      const nota = await getCajaPorFolio(folio)
      setFolioInput("")
      setPreviewNota(nota)
    } catch {
      // Se limpia aunque falle: si no, el siguiente escaneo se pega al
      // anterior y se busca un folio doble que tampoco existe.
      setFolioInput("")
      addToast({ kind: "err", msg: `Folio ${folio} no encontrado` })
    }
  }

  // Los items de una nota traen productos y, al final, las líneas de
  // descuento que generaron las reglas de precio al vender.
  const getItems = (nota) => {
    try { return soloProductos(JSON.parse(nota?.Items_JSON || "[]")) } catch { return [] }
  }
  const getDescuentos = (nota) => {
    try { return soloDescuentos(JSON.parse(nota?.Items_JSON || "[]")) } catch { return [] }
  }

  // Los descuentos se cobran tal como se acordaron al vender; aquí no se
  // vuelven a evaluar las reglas (el carrito ya no existe y el cliente ya
  // vio su precio).
  const calcTotals = (items, descuentos = []) => {
    const subtotalFact   = items.filter(it => it.facturable !== false).reduce((s, it) => s + (it.precio ?? 0) * (it.qty ?? 1), 0)
    const subtotalNoFact = items.filter(it => it.facturable === false).reduce((s, it) => s + (it.precio ?? 0) * (it.qty ?? 1), 0)
    const subtotal = subtotalFact + subtotalNoFact
    // El IVA se decide AL VENDER y viaja marcado en cada línea. Recalcularlo
    // aquí volvería a sumar el 16% a una nota que se cobró sin él.
    // Las notas anteriores a este cambio no traen el campo: para esas se
    // conserva el comportamiento con el que se calcularon.
    const descTotal = sumaDescuentos(descuentos)
    const descFact   = sumaDescuentos(descuentos, true)
    const baseIva = Math.max(0, items
      .filter(it => it.facturable !== false && it.iva !== false)
      .reduce((s, it) => s + (it.precio ?? 0) * (it.qty ?? 1), 0) - descFact)
    const iva = baseIva * 0.16
    const subtotalNeto = subtotal - descTotal
    return {
      subtotalFact, subtotalNoFact,
      subtotal: subtotalNeto, descuentos, descTotal,
      iva, total: subtotalNeto + iva,
    }
  }

  // ── Edición de items ────────────────────────────────────
  const [editItems, setEditItems] = useState([])
  const [presCajaModal, setPresCajaModal] = useState(null)

  useEffect(() => {
    if (!editando || !selected) return
    const parsed = getItems(selected)
    const enriched = parsed.map(it => {
      const presId = it.presId ?? it.key?.split("__")[1]
      const prod   = catalogo.find(p => p.sku === it.sku)
      const pres   = prod ? (prod.presentaciones || []).find(p => p.id === presId) : null
      const precioNormal  = pres?.precio ?? it.precio
      const precioMayData = pres?.mayoreo && pres?.precioMayoreo > 0 ? pres.precioMayoreo : null
      const esMayoreo     = precioMayData ? Math.abs(it.precio - precioMayData) < 0.001 : false
      return {
        ...it, presId,
        precioNormal, precioMayoreo: precioMayData,
        mayoreoDisp: !!precioMayData, esMayoreo,
      }
    })
    setEditItems(enriched)
  }, [editando, selected])

  const setEditQty = (keyOrSku, qty) => {
    if (qty <= 0) setEditItems(it => it.filter(x => (x.key ?? x.sku) !== keyOrSku))
    else setEditItems(it => it.map(x => (x.key ?? x.sku) === keyOrSku ? { ...x, qty } : x))
  }

  const addProducto = (p) => {
    const pres = p.presentaciones || []
    if (pres.length > 1) { setPresCajaModal(p); return }
    addProductoConPres(p, pres[0] ?? null)
  }

  const addProductoConPres = (p, presElegida, usarMayoreo = false) => {
    const precioNormal  = presElegida ? (presElegida.precio ?? p.precio) : p.precio
    const precioMayData = presElegida?.mayoreo && presElegida?.precioMayoreo > 0 ? presElegida.precioMayoreo : null
    const precio        = usarMayoreo && precioMayData ? precioMayData : precioNormal
    const factor        = presElegida ? (presElegida.factor ?? 1) : (p.piezasPorUnidad ?? 1)
    const label         = presElegida ? presElegida.label : (p.unidad || "Pieza")
    const presId        = presElegida ? presElegida.id : "pieza"
    const key           = p.sku + "__" + presId
    setEditItems(it => {
      const ex = it.find(x => x.key === key)
      if (ex) return it.map(x => x.key === key ? { ...x, qty: x.qty + 1 } : x)
      return [...it, {
        key, sku: p.sku, nombre: p.name, name: p.name, presId,
        presLabel: label, precio, precioNormal, precioMayoreo: precioMayData,
        precioRef: precioMenudeo(p, factor),
        mayoreoDisp: !!precioMayData, esMayoreo: usarMayoreo && !!precioMayData,
        factor, facturable: p.facturable, qty: 1,
      }]
    })
    setAddSearch("")
    setPresCajaModal(null)
  }

  const toggleMayoreoItem = (key) => {
    setEditItems(it => it.map(x => {
      if ((x.key ?? x.sku) !== key || !x.mayoreoDisp) return x
      const next = !x.esMayoreo
      return { ...x, esMayoreo: next, precio: next ? x.precioMayoreo : x.precioNormal }
    }))
  }

  const guardarEdicion = async () => {
    const totals = calcTotals(editItems, selected ? getDescuentos(selected) : [])
    setSaving(true)
    try {
      await editarNotaCaja(selected.Id, {
        items: editItems, ...totals,
        pagos: [{ metodo: "Efectivo", monto: totals.total }],
      })
      const updated = { ...selected, Items_JSON: JSON.stringify(editItems), Total: totals.total, Subtotal: totals.subtotal, IVA: totals.iva }
      setSelected(updated)
      setNotas(n => n.map(x => x.Id === selected.Id ? updated : x))
      setEditando(false)
      addToast({ kind: "ok", msg: "Nota actualizada" })
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setSaving(false) }
  }

  const cancelar = async () => {
    if (!selected) return
    setSaving(true)
    try {
      await cancelarNota(selected.Id)
      setNotas(n => n.filter(x => x.Id !== selected.Id))
      setSelected(null)
      addToast({ kind: "ok", msg: "Nota cancelada" })
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setSaving(false) }
  }

  const items  = selected ? getItems(selected) : []
  const totals = calcTotals(items, selected ? getDescuentos(selected) : [])

  const filteredCatalogo = catalogo.filter(p =>
    addSearch && coincide(addSearch, p.name, p.sku)
  ).slice(0, 8)

  return (
    <>
      {/* Modal de previsualización de nota (al escanear/buscar folio) */}
      {previewNota && (() => {
        const pvItems  = getItems(previewNota)
        const pvTotals = calcTotals(pvItems, getDescuentos(previewNota))
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 150 }}
            onClick={() => setPreviewNota(null)}>
            <div style={{ background: "var(--bg-elev)", borderRadius: 12, padding: 28, maxWidth: 440, width: "90%", boxShadow: "0 12px 40px rgba(0,0,0,.4)" }}
              onClick={e => e.stopPropagation()}>
              <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 1, color: "var(--text-muted)", marginBottom: 4 }}>Nota encontrada</div>
              <div style={{ fontSize: 22, fontWeight: 800, fontFamily: "var(--font-mono)", marginBottom: 2 }}>{previewNota.Folio}</div>
              <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
                {previewNota.Cliente} · {previewNota.Vendedor} · {pvItems.length} prod.
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 12 }}>
                {pvItems.map((it, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <span>{it.qty}× {it.nombre ?? it.name}</span>
                    <span style={{ fontFamily: "var(--font-mono)", color: "var(--text-muted)" }}>{fmtMoney((it.precio ?? 0) * it.qty)}</span>
                  </div>
                ))}
              </div>
              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginBottom: 20, display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 20 }}>
                <span>Total</span>
                <span style={{ fontFamily: "var(--font-mono)", color: "var(--wine-700)" }}>{fmtMoney(pvTotals.total)}</span>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button className="btn btn-default" style={{ flex: 1 }} onClick={() => setPreviewNota(null)}>Cancelar</button>
                <button className="btn btn-wine" style={{ flex: 1 }} disabled={sinSucursal} title={porQueNo} onClick={() => { setWizardNota(previewNota); setPreviewNota(null) }}>
                  <Icon name="check" size={13} /> Sí, cobrar esta nota
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Wizard de cobro — overlay pantalla completa */}
      {wizardNota && (
        <CobrarWizard
          user={user}
          nota={wizardNota}
          catalogo={catalogo}
          getItems={getItems}
          getDescuentos={getDescuentos}
          calcTotals={calcTotals}
          addToast={addToast}
          onExito={() => {
            setNotas(n => n.filter(x => x.Id !== wizardNota.Id))
            setSelected(null)
            setWizardNota(null)
          }}
          onCancelar={() => setWizardNota(null)}
        />
      )}

      {ventaRapida && (
        <VentaRapida
          sucursal={sucursalActiva}
          user={user}
          addToast={addToast}
          onClose={() => setVentaRapida(false)}
          onCobrada={cargarCola}
        />
      )}

      <BitacoraCaja open={bitacoraAbierta} onClose={() => setBitacoraAbierta(false)} sucursal={sucursalActiva} puedeTodo={esGerencia} addToast={addToast} />
      <LlevarModal open={!!llevarCaja} cliente={llevarCaja?.nota?.Cliente} total={Number(llevarCaja?.nota?.Total) || 0}
        folio={llevarCaja?.nota?.Folio} faltantes={llevarCaja?.faltantes} guardando={llevandoCaja}
        onConfirmar={confirmarLlevarCaja} onClose={() => setLlevarCaja(null)} />
      <GastosCaja open={gastosAbierto} onClose={() => setGastosAbierto(false)} sucursal={sucursalActiva} user={user} addToast={addToast} />

      <div className="page">
        <div className="page-header">
          <div>
            <h1 className="page-title">Caja</h1>
            <p className="page-subtitle">
              {vista === "cola"
                ? `${notas.length} nota${notas.length !== 1 ? "s" : ""} pendiente${notas.length !== 1 ? "s" : ""}`
                : puedeVer(user, "gerente") ? "Historial de ventas · notas, reimpresión y resumen" : "Historial · lo cobrado hoy"}
            </p>
          </div>
          <div className="page-actions">
            {/* El cajero puede vender sin pasar por el flujo de tres pasos */}
            <button className="btn btn-wine" disabled={sinSucursal} title={porQueNo} onClick={() => setVentaRapida(true)}>
              <Icon name="cart" size={14} /> Venta rápida <kbd className="kbd kbd-atajo">F2</kbd>
            </button>
            {/* Efectivo que sale del cajón: se descuenta solo en el siguiente corte */}
            <button className="btn btn-default" disabled={sinSucursal} title={porQueNo} onClick={() => setGastosAbierto(true)}>
              <Icon name="money" size={14} /> Gastos
            </button>
            {/* Quién abrió, cortes y cierres (gerencia: cualquier día y sucursal) */}
            {puedeVer(user, "cajero") && (
              <button className="btn btn-default" disabled={sinSucursal && !esGerencia} title={sinSucursal && !esGerencia ? porQueNo : "Bitácora de caja"} onClick={() => setBitacoraAbierta(true)}>
                <Icon name="calendar" size={14} /> Bitácora
              </button>
            )}
            {/* Corte de turno y cierre del día: el panel se abre a un lado */}
            {estadoCaja?.turno?.estado === "abierto" && (
              <>
                <button className="btn btn-default" onClick={() => onIniciarCorte?.("corte")} title="Contar y entregar la caja a otra persona">
                  <Icon name="refresh" size={14} /> Hacer corte
                </button>
                <button className="btn btn-default" onClick={() => onIniciarCorte?.("cierre")} title="Contar y cerrar la caja del día">
                  <Icon name="lock" size={14} /> Cerrar día
                </button>
              </>
            )}
            {estadoCaja?.turno?.estado === "en_corte" && (
              <button className="btn btn-wine" onClick={onVerCorte}>
                <Icon name="refresh" size={14} /> Corte en curso
              </button>
            )}
            <div className="range-toggle">
              <button className={vista === "cola"      ? "active" : ""} onClick={() => { setVista("cola"); setSelected(null) }}>Cola</button>
              <button className={vista === "historial" ? "active" : ""} onClick={() => setVista("historial")}>Historial</button>
            </div>

            {vista === "cola" && (
              <button className="btn btn-default btn-sm" onClick={cargarCola}>
                <Icon name="refresh" size={13} /> Actualizar
              </button>
            )}

            {vista === "cola" && (
              <div style={{ display: "flex", gap: 6 }}>
                <input ref={folioRef} placeholder="Escanea o escribe el folio…" value={folioInput}
                  onChange={e => setFolioInput(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && (e.preventDefault(), buscarPorFolio())} style={{ width: 200 }} />
                <button className="btn btn-wine btn-sm" onClick={buscarPorFolio}><Icon name="search" size={13} /></button>
              </div>
            )}
          </div>
        </div>

        {sinSucursal && vista === "cola" && (
          <ElegirSucursal accion="cobrar o hacer una venta rápida" onElegir={onElegirSucursal} />
        )}

        {estadoCaja && !estadoCaja.abierta && !estadoCaja.cerradaHoy && (
          <div className="caja-sin-abrir" role="status">
            <Icon name="lock" size={16} />
            <span>{estadoCaja.pendiente
              ? "La caja de un día anterior quedó abierta. Hay que cerrarla para abrir la de hoy."
              : "La caja de hoy todavía no está abierta."}</span>
            <button className="btn btn-wine btn-sm" onClick={onAbrirCaja}><Icon name="lockOpen" size={14} /> Abrir caja</button>
          </div>
        )}

        {vista === "cola" && !sinSucursal && <EntregasPendientes sucursal={sucursalActiva} user={user} addToast={addToast} />}

        {/* ── Vista Historial ────────────────────────── */}
        {vista === "historial" && (
          <HistorialVentas user={user} sucursalActiva={sucursalActiva} addToast={addToast}
            getItems={getItems} getDescuentos={getDescuentos} calcTotals={calcTotals} />
        )}

        {/* ── Vista Cola ─────────────────────────────── */}
        {vista === "cola" && (
          <div style={{ display: "grid", gridTemplateColumns: selected ? "1fr 440px" : "1fr", gap: 16 }}>
            {/* Cola de notas */}
            <div className="card" ref={colaRef}>
              <div className="card-body flush">
                {loading
                  ? <div style={{ textAlign: "center", padding: 48, color: "var(--text-muted)" }}>Cargando…</div>
                  : notas.length === 0
                    ? <div style={{ textAlign: "center", padding: 48, color: "var(--text-muted)" }}>
                        <Icon name="check" size={32} />
                        <div style={{ marginTop: 8 }}>Sin notas pendientes</div>
                      </div>
                    : <table className="table tarjetas-movil">
                        <thead>
                          <tr><th>Cliente</th><th>Sucursal</th><th>Folio</th><th>Hora</th><th>Vendedor</th><th>Items</th><th className="num">Total</th><th></th></tr>
                        </thead>
                        <tbody>
                          {notas.map(n => {
                            const its = getItems(n)
                            return (
                              <tr key={n.Id} tabIndex={0} className={"cola-fila" + (selected?.Id === n.Id ? " selected" : "")} style={{ cursor: "pointer" }} onClick={() => abrirNota(n)} onKeyDown={e => teclaFila(e, n)}>
                                {/* En el teléfono la tarjeta la encabeza el CLIENTE, que es
                                    como se reconoce una nota, y lleva su sucursal: dirección
                                    ve las tres mezcladas y si no, no sabe de dónde es cuál. */}
                                <td className="td-titulo" data-label="Cliente">
                                  {n.Cliente}
                                  {n.EstadoNota === "por_cobrar" && (
                                    <span className="badge badge-warn por-cobrar-badge" title={`Se lo llevó el ${n.PorCobrar?.fecha ?? ""} ${n.PorCobrar?.hora ?? ""}${n.PorCobrar?.compromiso ? " · " + n.PorCobrar.compromiso : ""}`}>
                                      Se lo llevó · por cobrar
                                    </span>
                                  )}
                                </td>
                                <td data-label="Sucursal"><span className="badge badge-neutral">{nombreSucursal(n.Sucursal)}</span></td>
                                <td className="tnum" data-label="Folio" style={{ fontWeight: 700 }}>{n.Folio}</td>
                                <td className="muted" data-label="Hora" style={{ fontSize: 12 }}><RelativeTime fecha={n.UpdatedAt ?? n.CreatedAt} /></td>
                                <td data-label="Vendedor">{n.Vendedor || "—"}</td>
                                <td className="muted" data-label="Items">{its.length} prod.</td>
                                <td className="num td-importe" data-label="Total"><strong>{fmtMoney(n.Total ?? 0)}</strong></td>
                                <td className="actions-cell">
                                  <button className="btn btn-wine btn-sm" disabled={sinSucursal} title={porQueNo} onClick={e => { e.stopPropagation(); setWizardNota(n) }}>
                                    Cobrar
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                }
              </div>
            </div>

            {/* Panel de nota seleccionada */}
            {selected && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="card">
                  <div className="card-header">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>{selected.Folio}</div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{selected.Cliente} · {selected.Vendedor}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      {selected.EstadoNota !== "por_cobrar" && <button className="btn btn-default btn-sm" onClick={() => setEditando(!editando)}>
                        <Icon name="edit" size={12} /> {editando ? "Cancelar edición" : "Editar"}
                      </button>}
                      <button className="btn btn-ghost btn-sm" style={{ color: "var(--err)" }} onClick={() => setConfirmCancelar(true)} disabled={saving}>
                        <Icon name="x" size={12} />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="card">
                  <div className="card-body" style={{ padding: "12px 16px" }}>
                    <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 13 }}>Productos</div>
                    {(editando ? editItems : items).map((it, i) => (
                      <div key={it.key ?? i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <div style={{ flex: 1, fontSize: 13 }}>
                          <div>{it.nombre ?? it.name}</div>
                          {it.presLabel && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{it.presLabel}</div>}
                        </div>
                        {editando
                          ? <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              {it.mayoreoDisp && (
                                <button
                                  onClick={() => toggleMayoreoItem(it.key ?? it.sku)}
                                  style={{
                                    fontSize: 9, fontWeight: 700, padding: "2px 5px",
                                    borderRadius: 4, border: "1px solid",
                                    cursor: "pointer",
                                    background: it.esMayoreo ? "var(--gold-500)" : "transparent",
                                    color: it.esMayoreo ? "#000" : "var(--text-muted)",
                                    borderColor: it.esMayoreo ? "var(--gold-500)" : "var(--border)",
                                  }}
                                  title={it.esMayoreo
                                    ? `Mayoreo $${it.precioMayoreo} → Normal $${it.precioNormal}`
                                    : `Normal $${it.precioNormal} → Mayoreo $${it.precioMayoreo}`}
                                >MAY</button>
                              )}
                              <button className="btn btn-ghost btn-sm" style={{ padding: "0 6px" }} onClick={() => setEditQty(it.key ?? it.sku, it.qty - 1)}>−</button>
                              <span style={{ minWidth: 24, textAlign: "center" }}>{it.qty}</span>
                              <button className="btn btn-ghost btn-sm" style={{ padding: "0 6px" }} onClick={() => setEditQty(it.key ?? it.sku, it.qty + 1)}>+</button>
                            </div>
                          : <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{it.qty}×</span>
                        }
                        <div style={{ textAlign: "right", fontSize: 13, fontFamily: "var(--font-mono)" }}>
                          {editando && it.esMayoreo && (
                            <div style={{ fontSize: 9, color: "var(--gold-700)", fontWeight: 700 }}>MAY</div>
                          )}
                          {fmtMoney((it.precio ?? 0) * it.qty)}
                        </div>
                      </div>
                    ))}

                    {editando && (
                      <div style={{ marginTop: 12, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                        <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>Agregar producto</div>
                        <input placeholder="Buscar producto…" value={addSearch} onChange={e => setAddSearch(e.target.value)}
                          style={{ width: "100%", marginBottom: 6 }} />
                        {filteredCatalogo.map(p => (
                          <div key={p.sku} onClick={() => addProducto(p)}
                            style={{ display: "flex", justifyContent: "space-between", padding: "6px 8px", cursor: "pointer", borderRadius: 4, fontSize: 13 }}
                            className="hover-row">
                            <div>
                              <div>{p.name}</div>
                              {p.presentaciones?.length > 1 && <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{p.presentaciones.map(x => x.label).join(" · ")}</div>}
                            </div>
                            <span style={{ color: "var(--text-muted)" }}>
                              {p.presentaciones?.length > 0 ? `Desde ${fmtMoney(p.presentaciones.find(x => x.precio > 0)?.precio ?? 0)}` : fmtMoney(p.precio)}
                            </span>
                          </div>
                        ))}
                        {presCajaModal && (
                          <div style={{ border: "1px solid var(--border)", borderRadius: 6, padding: 10, marginTop: 8, background: "var(--bg-sunken)" }}>
                            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Elegir presentación: {presCajaModal.name}</div>
                            {(presCajaModal.presentaciones || []).map(pres => (
                              <div key={pres.id} style={{ marginBottom: 4 }}>
                                <div style={{ display: "flex", gap: 4 }}>
                                  <button
                                    onClick={() => addProductoConPres(presCajaModal, pres, false)}
                                    style={{ flex: 1, display: "flex", justifyContent: "space-between", padding: "6px 10px", border: "1px solid var(--border)", borderRadius: 4, cursor: "pointer", background: "var(--bg-card)", fontSize: 13 }}
                                    className="hover-row">
                                    <span>{pres.label}</span>
                                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>{fmtMoney(pres.precio)}</span>
                                  </button>
                                  {pres.mayoreo && pres.precioMayoreo > 0 && (
                                    <button
                                      onClick={() => addProductoConPres(presCajaModal, pres, true)}
                                      style={{ padding: "6px 8px", border: "1px solid var(--gold-500)", borderRadius: 4, cursor: "pointer", background: "rgba(240,191,46,.12)", fontSize: 11, fontWeight: 700, color: "var(--gold-700)", whiteSpace: "nowrap" }}
                                      title={`Precio mayoreo: ${fmtMoney(pres.precioMayoreo)}`}>
                                      MAY {fmtMoney(pres.precioMayoreo)}
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                            <button className="btn btn-ghost btn-sm" style={{ width: "100%", marginTop: 4 }} onClick={() => setPresCajaModal(null)}>Cancelar</button>
                          </div>
                        )}
                        <button className="btn btn-wine btn-sm" style={{ width: "100%", marginTop: 8 }} onClick={guardarEdicion} disabled={saving}>
                          <Icon name="check" size={12} /> Guardar cambios
                        </button>
                      </div>
                    )}

                    {!editando && (
                      <div style={{ borderTop: "1px solid var(--border)", marginTop: 10, paddingTop: 8, fontSize: 13 }}>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span className="muted">Subtotal</span><span>{fmtMoney(totals.subtotal)}</span></div>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span className="muted">IVA</span><span>{fmtMoney(totals.iva)}</span></div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 16, marginTop: 4 }}><span>Total</span><span style={{ color: "var(--wine-700)" }}>{fmtMoney(totals.total)}</span></div>
                      </div>
                    )}
                  </div>
                </div>

                {selected.EstadoNota === "por_cobrar" && (
                  <div className="por-cobrar-info">
                    <Icon name="truck" size={15} />
                    <div>
                      <strong>Se lo llevó {selected.PorCobrar?.quien || selected.Cliente}</strong> el {selected.PorCobrar?.fecha} {selected.PorCobrar?.hora}
                      {selected.PorCobrar?.compromiso ? <> · <em>{selected.PorCobrar.compromiso}</em></> : null}
                      <div className="muted">La mercancía ya salió del inventario. Al cobrar no se vuelve a descontar. Si no se la quedan, cancélala y el inventario regresa.</div>
                    </div>
                  </div>
                )}
                {!editando && (
                  <button
                    className="btn btn-wine"
                    style={{ fontSize: 16, padding: "14px 0", borderRadius: 8 }}
                    disabled={sinSucursal} title={porQueNo}
                    onClick={() => setWizardNota(selected)}
                  >
                    <Icon name="check" size={16} /> Cobrar {fmtMoney(totals.total)}
                  </button>
                )}
                {!editando && selected.EstadoNota !== "por_cobrar" && (
                  <button className="btn btn-default" disabled={sinSucursal} title="El cliente se lleva la mercancía y paga después: sale del inventario y la nota se queda aquí por cobrar"
                    onClick={() => setLlevarCaja({ nota: selected, faltantes: null })}>
                    <Icon name="truck" size={14} /> Se lo lleva · paga después
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Confirmación cancelar nota */}
      {confirmCancelar && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300 }}
          onClick={() => setConfirmCancelar(false)}>
          <div style={{ background: "var(--bg-elev)", borderRadius: 12, padding: 28, maxWidth: 360, width: "90%", boxShadow: "0 12px 40px rgba(0,0,0,.4)" }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>¿Cancelar nota?</div>
            <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 24 }}>
              La nota <strong style={{ fontFamily: "var(--font-mono)" }}>{selected?.Folio}</strong> quedará como cancelada y no se podrá cobrar.
              {selected?.EstadoNota === "por_cobrar" && " La mercancía que se llevaron regresa al inventario (solo gerencia o dirección)."}
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="btn btn-default" style={{ flex: 1 }} onClick={() => setConfirmCancelar(false)}>
                No, regresar
              </button>
              <button
                className="btn btn-wine"
                style={{ flex: 1 }}
                disabled={saving}
                onClick={async () => { setConfirmCancelar(false); await cancelar() }}
              >
                Sí, cancelar nota
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
