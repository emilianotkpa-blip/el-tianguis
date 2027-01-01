import { useState, useEffect, useRef, useCallback } from "react"
import Icon from "../components/Icon"
import NuevoEnvio from "../components/NuevoEnvio"
import CampoFirma from "../components/CampoFirma"
import HojaMercancia from "../components/HojaMercancia"
import ElegirRepartidores from "../components/ElegirRepartidores"
import { imprimirEnCarta } from "../impresion"
import { SUCURSALES } from "../data"
import { getCatalogo, getPedidosMercancia, postPedidoMercancia } from "../api"
import { todayISO, fmtDateTime } from "../utils"
import { coincide } from "../buscar"
import { useRejillaTeclado } from "../teclado"

// ── ESTADOS ────────────────────────────────────────────
export const ESTADOS = {
  solicitado:      { label: "Solicitado",  color: "#9aa3b0" },
  preparando:      { label: "Preparando",  color: "#d4a017" },
  en_curso:        { label: "En camino",   color: "#a02340" },
  entregado:       { label: "Entregado",   color: "#2baa5e" },
  regresando:      { label: "Regresando",  color: "#a02340" },
  finalizado:      { label: "Finalizado",  color: "#2baa5e" },
  "en tránsito":   { label: "En tránsito", color: "#9aa3b0" },
  recibido:        { label: "Recibido",    color: "#2baa5e" },
}
const STEPS = ["solicitado", "preparando", "en_curso", "entregado", "regresando", "finalizado"]

export const normEst = (e) =>
  e === "en tránsito" ? "solicitado" : e === "recibido" ? "finalizado" : (e || "solicitado")

export const parseMeta  = (s) => { try { return JSON.parse(s || "{}") } catch { return {} } }
export const parseItems = (s) => { try { return JSON.parse(s || "[]") } catch { return [] } }

// ── API helpers ────────────────────────────────────────
const authHeaders = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${sessionStorage.getItem("elt_token")}`,
})

const avanzarPedido = (id, body) =>
  fetch(`/api/pedidos-mercancia/${id}/avanzar`, {
    method: "POST", headers: authHeaders(), body: JSON.stringify(body),
  }).then(async r => {
    const text = await r.text()
    try { return JSON.parse(text) }
    catch { return { error: `Error del servidor (${r.status}) — reinicia el servidor` } }
  })

const fetchEquipo = () =>
  fetch("/api/equipo/lista", { headers: authHeaders() })
    .then(r => r.json())
    .catch(() => [])

const fetchNextFolio = () =>
  fetch("/api/pedidos-mercancia/next-folio", { headers: authHeaders() })
    .then(async r => { const t = await r.text(); try { return JSON.parse(t) } catch { return {} } })
    .then(d => d.folio ?? ("PM-" + Date.now().toString(36).toUpperCase()))
    .catch(() => "PM-" + Date.now().toString(36).toUpperCase())

// ── TIMER ─────────────────────────────────────────────
function Timer({ startTs, endTs }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (endTs) return
    const t = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(t)
  }, [endTs])
  const ms = (endTs ?? Date.now()) - startTs
  const s  = Math.floor(ms / 1000) % 60
  const m  = Math.floor(ms / 60000) % 60
  const h  = Math.floor(ms / 3600000)
  return <span className="pm-timer-val">{h > 0 ? `${h}h ${m}m` : `${m}m ${String(s).padStart(2, "0")}s`}</span>
}

// ── TRUCK ROUTE ───────────────────────────────────────
const TRIP_MS = 25 * 60 * 1000   // 25 minutos en ms

function TruckRoute({ estado, destinoLabel, timers = {} }) {
  const est = normEst(estado)

  const calcPos = () => {
    if (est === "entregado") return 1
    if (est === "en_curso" && timers.inicio_curso)
      return Math.min(1, (Date.now() - timers.inicio_curso) / TRIP_MS)
    if (est === "regresando" && timers.inicio_regreso)
      return Math.min(1, (Date.now() - timers.inicio_regreso) / TRIP_MS)
    return 0
  }

  const [pos, setPos] = useState(calcPos)

  useEffect(() => {
    setPos(calcPos())
    if (est !== "en_curso" && est !== "regresando") return
    const id = setInterval(() => setPos(calcPos()), 1000)
    return () => clearInterval(id)
  }, [est, timers.inicio_curso, timers.inicio_regreso])

  const going    = est === "en_curso"
  const returning = est === "regresando"
  // going: 0→1 izq→der  |  returning: 1→0 der→izq
  const xPct = going ? pos : returning ? 1 - pos : est === "entregado" ? 1 : 0

  return (
    <div className="tr-route">
      <div className="tr-endpoint">
        <div className="tr-ep-icon"><Icon name="warehouse" size={11} /></div>
        <span>Bodega</span>
      </div>

      <div className="tr-road-wrap">
        <div className="tr-road">
          <div className="tr-road-line" />
          <div
            className="tr-truck-wrap"
            style={{
              left: `calc(${xPct} * (100% - 32px) + 4px)`,
              transform: returning ? "translateY(-50%) scaleX(-1)" : "translateY(-50%)",
            }}
          >
            <svg width="28" height="16" viewBox="0 0 28 16" fill="none">
              <rect x="0" y="3" width="16" height="9" rx="1.5" fill="var(--wine-600)" />
              <path d="M16 6h7l2 4.5V14H16V6z" fill="var(--wine-700)" />
              <rect x="2" y="4.5" width="5" height="3.5" rx="1" fill="rgba(255,255,255,.22)" />
              <circle cx="5"  cy="13.5" r="2.2" fill="#222" stroke="rgba(255,255,255,.45)" strokeWidth=".8" />
              <circle cx="20" cy="13.5" r="2.2" fill="#222" stroke="rgba(255,255,255,.45)" strokeWidth=".8" />
            </svg>
          </div>
        </div>
      </div>

      <div className="tr-endpoint" style={{ textAlign: "right" }}>
        <div className="tr-ep-icon"><Icon name="building" size={11} /></div>
        <span>{destinoLabel}</span>
      </div>
    </div>
  )
}

// ── STEP BAR ──────────────────────────────────────────
function StepBar({ estado }) {
  const cur = STEPS.indexOf(normEst(estado))
  return (
    <div className="pm-steps">
      {STEPS.map((s, i) => (
        <div key={s} className={`pm-step ${i < cur ? "past" : i === cur ? "active" : ""}`}>
          {i < STEPS.length - 1 && (
            <div
              className={`pm-step-line ${i < cur ? "done" : ""}`}
              style={i < cur ? { "--line-delay": `${i * 0.1}s` } : {}}
            />
          )}
          <div className="pm-step-dot">{i < cur ? <Icon name="check" size={9} /> : null}</div>
          <div className="pm-step-lbl">{ESTADOS[s]?.label}</div>
        </div>
      ))}
    </div>
  )
}

// ── CHECKLIST ─────────────────────────────────────────
export function checklistCompleto(checklist) {
  if (!checklist.length) return true
  return checklist.every(it => it.preparado || (it.noHay && it.nota?.trim()))
}

function ChecklistPanel({ checklist, onChange, readOnly }) {
  const total     = checklist.length
  const listos    = checklist.filter(i => i.preparado).length
  const sinStock  = checklist.filter(i => i.noHay).length
  const pendientes = total - listos - sinStock
  const pct       = total ? Math.round(((listos + sinStock) / total) * 100) : 0

  return (
    <div className="pm-checklist">
      <div className="pm-cl-head">
        <span className="pm-cl-title">Lista de empaque</span>
        <span className="pm-cl-prog">
          {listos + sinStock}/{total}
          {pendientes > 0 && <span className="pm-cl-issues"> · {pendientes} pendiente{pendientes > 1 ? "s" : ""}</span>}
          {sinStock > 0 && <span className="pm-cl-nohay-count"> · {sinStock} sin stock</span>}
        </span>
        <div className="pm-cl-bar">
          <div className="pm-cl-bar-fill" style={{ width: pct + "%" }} />
        </div>
      </div>

      <div className="pm-cl-items">
        {checklist.map((it, i) => {
          const notaRequerida = it.noHay && !it.nota?.trim()
          return (
            <div key={it.id} className={`pm-cl-item ${it.preparado ? "ready" : it.noHay ? "nohay" : ""}`}>
              <div className="pm-cl-btns">
                {/* ✓ hay */}
                <button
                  className={`pm-cl-chk ${it.preparado ? "on" : ""}`}
                  disabled={readOnly || it.noHay}
                  title="Hay / listo"
                  onClick={() => !readOnly && onChange(checklist.map((x, j) =>
                    j !== i ? x : { ...x, preparado: !x.preparado, noHay: false }
                  ))}
                >
                  {it.preparado ? <Icon name="check" size={10} /> : null}
                </button>
                {/* ✕ no hay */}
                <button
                  className={`pm-cl-x ${it.noHay ? "on" : ""}`}
                  disabled={readOnly || it.preparado}
                  title="No hay / sin stock"
                  onClick={() => !readOnly && onChange(checklist.map((x, j) =>
                    j !== i ? x : { ...x, noHay: !x.noHay, preparado: false }
                  ))}
                >
                  ✕
                </button>
              </div>

              <div className="pm-cl-info">
                <div className="pm-cl-name">{it.nombre}</div>
                <div className="pm-cl-qty">{it.qty} {it.unidad}</div>
                {/* Nota inline — requerida si noHay, opcional si preparado */}
                {!readOnly && (it.preparado || it.noHay) && (
                  <input
                    className={`pm-cl-nota${notaRequerida ? " required" : ""}`}
                    placeholder={it.noHay ? "Motivo obligatorio…" : "Nota (opcional)…"}
                    value={it.nota ?? ""}
                    onChange={e => onChange(checklist.map((x, j) =>
                      j !== i ? x : { ...x, nota: e.target.value }
                    ))}
                  />
                )}
                {readOnly && it.nota && (
                  <span className="pm-cl-nota-ro">{it.nota}</span>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {!readOnly && !checklistCompleto(checklist) && (
        <div className="pm-cl-warning">
          <Icon name="alert" size={12} />
          {checklist.some(it => it.noHay && !it.nota?.trim())
            ? "Agrega el motivo de los productos sin stock para continuar"
            : "Marca cada producto como listo o sin stock para continuar"}
        </div>
      )}
    </div>
  )
}

// ── CONFIRM MODAL ─────────────────────────────────────
function ConfirmModal({ titulo, descripcion, usuarios, onConfirm, onCancel, pedirRecibio, items }) {
  // Recepción: cuánto llegó de cada renglón (de inicio, lo que dice el envío)
  const [recibidos, setRecibidos] = useState(() => (items ?? []).map(it => String(Number(it.qty) || 0)))
  const ponerRecibido = (i, v) => setRecibidos(rs => rs.map((x, j) => j === i ? String(v).replace(/\D/g, "") : x))
  const diferencias = (items ?? []).filter((it, i) => (parseInt(recibidos[i], 10) || 0) !== (Number(it.qty) || 0)).length
  const [nombre,  setNombre]  = useState("")
  const [recibio, setRecibio] = useState("")
  const [pass,    setPass]    = useState("")
  const [err,     setErr]     = useState("")
  const [faltan,  setFaltan]  = useState(null)
  const [loading, setLoading] = useState(false)

  // Si bodega no tenía todo, el servidor no inventa inventario: devuelve qué
  // falta y quien recibe decide, porque la mercancía ya está en el mostrador.
  const submit = async (forzar = false) => {
    if (!nombre) { setErr("Selecciona quién confirma"); return }
    if (!pass)   { setErr("Ingresa tu contraseña"); return }
    setErr(""); setLoading(true)
    const res = await onConfirm({ nombre, contrasena: pass, forzar, ...(pedirRecibio ? { recibio } : {}), ...(items?.length ? { recibidos: recibidos.map(v => parseInt(v, 10) || 0) } : {}) })
    if (res?.faltantes?.length) {
      setFaltan(res.faltantes); setErr(res.error ?? ""); setLoading(false); return
    }
    if (res?.error) { setErr(res.error); setLoading(false) }
  }

  return (
    <div className="pm-overlay" onClick={e => e.target === e.currentTarget && onCancel()}>
      <div className="pm-modal">
        <h3 className="pm-modal-title">{titulo}</h3>
        {descripcion && <p className="pm-modal-desc">{descripcion}</p>}

        {items?.length > 0 && (
          <div className="pm-modal-field pm-recibir">
            <label>
              ¿Qué llegó? <span className="muted">· cuenta cada renglón; al inventario entra lo que pongas aquí</span>
            </label>
            <div className="pm-recibir-lista">
              {items.map((it, i) => {
                const env = Number(it.qty) || 0
                const n = parseInt(recibidos[i], 10) || 0
                return (
                  <div key={i} className={"pm-recibir-fila" + (n !== env ? " distinto" : "")}>
                    <div className="pm-recibir-info">
                      <strong>{it.name ?? it.nombre}</strong>
                      <span>{it.presLabel ?? it.unidad ?? "Pieza"} · enviado {env}</span>
                    </div>
                    <div className="qty-stepper">
                      <button type="button" onClick={() => ponerRecibido(i, Math.max(0, n - 1))}>−</button>
                      <input inputMode="numeric" value={recibidos[i]} onChange={e => ponerRecibido(i, e.target.value)} aria-label={`Llegó de ${it.name ?? it.nombre}`} />
                      <button type="button" onClick={() => ponerRecibido(i, n + 1)}>+</button>
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="pm-recibir-pie">
              {diferencias
                ? <span className="pm-recibir-dif"><Icon name="alert" size={12} /> {diferencias} renglón{diferencias > 1 ? "es" : ""} llegó distinto: quedará anotado</span>
                : <span className="muted"><Icon name="check" size={12} /> Todo llegó completo</span>}
              {diferencias > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRecibidos(items.map(it => String(Number(it.qty) || 0)))}>Todo llegó completo</button>}
            </div>
          </div>
        )}

        {pedirRecibio && (
          <div className="pm-modal-field">
            <label>¿A quién se le dejó en la sucursal?</label>
            <input className="pm-modal-input" value={recibio} onChange={e => setRecibio(e.target.value)} placeholder="Nombre de quien recibió (opcional)" />
          </div>
        )}

        <div className="pm-modal-field">
          <label>¿Quién confirma?</label>
          <div className="pm-user-grid">
            {(usuarios ?? []).map(u => (
              <button
                key={u.nombre}
                className={`pm-user-btn ${nombre === u.nombre ? "sel" : ""}`}
                onClick={() => setNombre(u.nombre)}
              >
                <div className="pm-user-av">{(u.nombre || "?")[0].toUpperCase()}</div>
                <div>
                  <div className="pm-user-nombre">{u.nombre}</div>
                  <div className="pm-user-suc">{u.sucursal}</div>
                </div>
              </button>
            ))}
            {(!usuarios || usuarios.length === 0) && (
              <input
                placeholder="Tu nombre"
                value={nombre}
                onChange={e => setNombre(e.target.value)}
                className="pm-modal-input"
              />
            )}
          </div>
        </div>

        <div className="pm-modal-field">
          <label>Contraseña</label>
          <CampoFirma
            quien={nombre}
            value={pass}
            onChange={e => setPass(e.target.value)}
            placeholder="••••••••"
            className="pm-modal-input"
            onKeyDown={e => e.key === "Enter" && (e.preventDefault(), submit())}
          />
        </div>

        {err && (
          <div className="pm-modal-err">
            <Icon name="alert" size={13} /> {err}
          </div>
        )}

        {faltan && (
          <div className="pm-faltan">
            <strong>Bodega tenía menos de lo que viene en el pedido:</strong>
            <ul>
              {faltan.map((f, i) => (
                <li key={i}>
                  {f.nombre}: se piden <strong>{f.pide} {f.unidad}</strong>, en bodega quedan <strong>{f.hay}</strong>
                </li>
              ))}
            </ul>
            <span>Si la mercancía sí llegó, confírmala y bodega quedará en negativo para que se revise.</span>
          </div>
        )}

        <div className="pm-modal-actions">
          <button className="btn btn-ghost" onClick={onCancel}>Cancelar</button>
          {faltan ? (
            <button className="btn btn-wine" onClick={() => submit(true)} disabled={loading}>
              {loading ? "Verificando…" : "Llegó de todos modos"}
            </button>
          ) : (
            <button className="btn btn-wine" onClick={() => submit()} disabled={loading}>
              {loading ? "Verificando…" : "Confirmar"}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ── PEDIDO CARD ───────────────────────────────────────
// abiertoInicial: el tablero de Venta rápida la abre ya desplegada en su ventana
export function PedidoCard({ pedido, esBodega, usuarios, user, onRefresh, addToast, abiertoInicial }) {
  const meta   = parseMeta(pedido.Meta_JSON)
  const items  = parseItems(pedido.Items_JSON)
  const estado = pedido.Estado ?? "solicitado"
  const norm   = normEst(estado)
  const cfg    = ESTADOS[norm] ?? ESTADOS.solicitado
  const timers = meta.timers ?? {}

  const [chk,     setChk]     = useState(meta.checklist ?? [])
  const [saving,  setSaving]  = useState(false)
  const [confirm, setConfirm] = useState(null) // { accion }
  const listo = checklistCompleto(chk)

  // Si es bodega: ocultar al usuario logueado (él envió, no puede autoconfirmar)
  // Si es sucursal: mostrar todos incluyendo al propio (él recibe)
  const usuariosConfirmar = esBodega && user?.nombre
    ? usuarios.filter(u => u.nombre !== user.nombre)
    : usuarios
  const [open,    setOpen]    = useState(abiertoInicial ?? !["finalizado", "recibido"].includes(estado))
  const saveRef = useRef(null)
  const choferes = Array.isArray(meta.choferes) && meta.choferes.length ? meta.choferes : (meta.chofer ? [meta.chofer] : [])
  // Pedido de sucursal: quién(es) lo llevan se dice al iniciar el envío
  const [reparten, setReparten] = useState(choferes)
  const [vehiculo, setVehiculo] = useState(meta.vehiculo ?? "")
  // Hoja carta: se dibuja, se imprime y se quita
  const [hoja, setHoja] = useState(null)
  useEffect(() => {
    if (!hoja) return
    const t = setTimeout(() => { imprimirEnCarta("print-hoja-merc"); setHoja(null) }, 80)
    return () => clearTimeout(t)
  }, [hoja])

  // Sync checklist when meta changes (after refresh)
  useEffect(() => {
    if (meta.checklist) setChk(meta.checklist)
  }, [pedido.Meta_JSON])

  const doAvanzar = async (accion, extra = {}) => {
    setSaving(true)
    try {
      const res = await avanzarPedido(pedido.Id, { accion, ...extra })
      if (res?.error) { addToast({ kind: "err", msg: res.error }); return res }
      addToast({ kind: "ok", msg: "Actualizado" })
      onRefresh()
      return res
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
    } finally {
      setSaving(false)
    }
  }

  const handleChk = (list) => {
    setChk(list)
    clearTimeout(saveRef.current)
    saveRef.current = setTimeout(() => {
      avanzarPedido(pedido.Id, { accion: "checklist", checklist: list })
    }, 900)
  }

  const handleConfirm = async (datos) => {
    const res = await doAvanzar(confirm.accion, datos)
    if (!res?.error) setConfirm(null)
    return res
  }

  const destLabel = pedido.Destino ?? "Sucursal"

  return (
    <div className={`pm-card pm-card-${norm}`}>
      {/* ── header ── */}
      <div className="pm-card-head" onClick={() => setOpen(o => !o)}>
        <div className="pm-card-left">
          <span className="pm-folio">{pedido.Folio}</span>
          <span className="pm-fecha">{fmtDateTime(meta.ts_creado) ?? pedido.Fecha}</span>
        </div>
        <div className="pm-card-dest">
          <Icon name="building" size={11} />
          {destLabel}
        </div>
        <span className="badge pm-estado-badge" style={{ background: cfg.color + "22", color: cfg.color }}>
          ● {cfg.label}
        </span>
        {meta.ruta && <span className="pm-ruta" title="Va en el mismo viaje que otra sucursal">Ruta {meta.ruta.parada}/{meta.ruta.total}</span>}
        <span className="pm-items-count">{items.length} art.</span>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
      </div>

      {/* ── body ── */}
      {open && (
        <div className="pm-card-body">
          {pedido.Observaciones && (
            <div className="pm-obs">
              <Icon name="alert" size={12} />
              <span>{pedido.Observaciones}</span>
            </div>
          )}
          {meta.envio && (
            <div className="pm-envio-datos">
              <span><Icon name="truck" size={12} /> {choferes.length > 1 ? "Lo llevan" : "Lo lleva"} <strong>{meta.chofer}</strong>{meta.vehiculo ? ` · ${meta.vehiculo}` : ""}</span>
              <span><Icon name="user" size={12} /> Lo mandó <strong>{meta.envia || "—"}</strong>{meta.cargado?.hora ? ` · cargado ${meta.cargado.hora}` : ""}</span>
              <span><Icon name="barcode" size={12} /> Escaneado en bodega</span>
              {meta.ruta && (
                <span><Icon name="truck" size={12} /> Ruta: {(meta.ruta.paradas || []).map((p, i) => (
                  <span key={p.folio || i}>{i > 0 ? " → " : ""}{p.folio === pedido.Folio ? <strong>{p.destino} ({p.folio})</strong> : `${p.destino} (${p.folio})`}</span>
                ))} · parada {meta.ruta.parada} de {meta.ruta.total}</span>
              )}
            </div>
          )}
          {!meta.envio && meta.chofer && (
            <div className="pm-envio-datos">
              <span><Icon name="truck" size={12} /> {choferes.length > 1 ? "Lo llevan" : "Lo lleva"} <strong>{meta.chofer}</strong>{meta.vehiculo ? ` · ${meta.vehiculo}` : ""}</span>
            </div>
          )}
          <TruckRoute estado={norm} destinoLabel={destLabel} timers={timers} />
          <StepBar estado={norm} />

          {/* Timers */}
          {(timers.inicio_curso || timers.inicio_regreso) && (
            <div className="pm-timers">
              {timers.inicio_curso && (
                <div className="pm-timer-row">
                  <Icon name="truck" size={11} />
                  <span className="pm-timer-lbl">En camino:</span>
                  <Timer startTs={timers.inicio_curso} endTs={timers.fin_curso} />
                </div>
              )}
              {timers.inicio_regreso && (
                <div className="pm-timer-row">
                  <Icon name="refresh" size={11} />
                  <span className="pm-timer-lbl">Regreso:</span>
                  <Timer startTs={timers.inicio_regreso} endTs={timers.fin_regreso} />
                </div>
              )}
            </div>
          )}

          {/* Confirmations */}
          {meta.confirmacion_entrega && (
            <div className="pm-confirm-info">
              <Icon name="check" size={12} />
              {meta.confirmacion_entrega.recibio
                ? <>Se le dejó a <strong>{meta.confirmacion_entrega.recibio}</strong> · confirmó {meta.confirmacion_entrega.nombre}</>
                : <>Recibido por <strong>{meta.confirmacion_entrega.nombre}</strong></>} · {meta.confirmacion_entrega.hora}
            </div>
          )}
          {meta.diferencias > 0 && Array.isArray(meta.recepcion) && (
            <div className="pm-cl-warning">
              <Icon name="alert" size={12} /> Llegó distinto a lo enviado:{" "}
              {meta.recepcion.filter(r => r.recibido !== r.enviado).map(r => `${r.nombre} (enviado ${r.enviado}, llegó ${r.recibido})`).join(" · ")}
            </div>
          )}
          {meta.confirmacion_regreso && (
            <div className="pm-confirm-info">
              <Icon name="check" size={12} />
              Regreso confirmado por <strong>{meta.confirmacion_regreso.nombre}</strong>
            </div>
          )}

          {/* Checklist when preparando */}
          {norm === "preparando" && chk.length > 0 && (
            <ChecklistPanel checklist={chk} onChange={handleChk} readOnly={!esBodega} />
          )}

          {/* Items list (other states) */}
          {norm !== "preparando" && items.length > 0 && (
            <div className="pm-items-list">
              {items.map((it, i) => {
                const r = meta.recepcion?.[i]
                return (
                  <div key={i} className={"pm-item-row" + (r && r.recibido !== r.enviado ? " pm-item-distinto" : "")}>
                    <span className="pm-item-name">{it.name ?? it.nombre}</span>
                    <span className="pm-item-qty">
                      {it.qty} {it.presLabel ?? it.unidad ?? ""}
                      {r && r.recibido !== r.enviado && <small> · llegó {r.recibido}</small>}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {/* Actions */}
          <div className="pm-card-actions">
            {esBodega && norm === "solicitado" && (
              <button className="btn btn-wine btn-sm" disabled={saving} onClick={() => doAvanzar("aceptar")}>
                <Icon name="box" size={13} /> Aceptar y preparar
              </button>
            )}
            {esBodega && norm === "preparando" && !meta.envio && (
              <div className="pm-reparten">
                <label className="ne-etiqueta">¿Quién lo lleva? <span className="muted">(uno o varios)</span></label>
                <ElegirRepartidores value={reparten} onChange={setReparten} personas={usuarios} primeroDe="bodega" />
                <input className="input" value={vehiculo} onChange={e => setVehiculo(e.target.value)} placeholder="Vehículo (opcional)" />
              </div>
            )}
            {esBodega && norm === "preparando" && (
              <button
                className="btn btn-wine btn-sm"
                disabled={saving || !listo}
                title={!listo ? "Completa el checklist antes de iniciar" : ""}
                onClick={() => doAvanzar("iniciar", meta.envio ? {} : { choferes: reparten, vehiculo })}
              >
                <Icon name="truck" size={13} /> Iniciar envío
              </button>
            )}
            {norm === "en_curso" && (
              <button className="btn btn-wine btn-sm" disabled={saving} onClick={() => setConfirm({ accion: "confirmar_entrega" })}>
                <Icon name="check" size={13} /> Confirmar recepción
              </button>
            )}
            {(esBodega || norm === "entregado") && norm === "entregado" && (
              <button className="btn btn-wine btn-sm" disabled={saving} onClick={() => doAvanzar("iniciar_regreso")}>
                <Icon name="refresh" size={13} /> Iniciar regreso
              </button>
            )}
            {norm === "regresando" && (
              <button className="btn btn-wine btn-sm" disabled={saving} onClick={() => setConfirm({ accion: "confirmar_llegada" })}>
                <Icon name="warehouse" size={13} /> Confirmar llegada
              </button>
            )}
            <button className="btn btn-default btn-sm pm-imprimir" onClick={() => setHoja(esBodega ? "salida" : "entrada")}
              title={esBodega ? "Hoja carta de lo que sale de bodega" : "Hoja carta de lo que llega a la sucursal"}>
              <Icon name="print" size={13} /> Imprimir hoja de {esBodega ? "salida" : "entrada"}
            </button>
          </div>
        </div>
      )}

      {hoja && <HojaMercancia pedido={pedido} tipo={hoja} />}

      {confirm && (
        <ConfirmModal
          titulo={confirm.accion === "confirmar_entrega" ? "Confirmar recepción de mercancía" : "Confirmar llegada a bodega"}
          descripcion={confirm.accion === "confirmar_entrega"
            ? `Confirma que la mercancía llegó a ${destLabel}. El stock se actualizará automáticamente.`
            : "Confirma que el repartidor regresó a bodega."}
          usuarios={usuariosConfirmar}
          pedirRecibio={confirm.accion === "confirmar_entrega" && esBodega}
          items={confirm.accion === "confirmar_entrega" ? items : null}
          onConfirm={handleConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}

// ── BODEGA VIEW ───────────────────────────────────────
function BodegaView({ user, usuarios, pedidos, onRefresh, addToast }) {
  const [nuevo, setNuevo] = useState(false)
  const active  = pedidos.filter(p => !["finalizado", "recibido"].includes(p.Estado ?? ""))
  const history = pedidos.filter(p => ["finalizado", "recibido"].includes(p.Estado ?? ""))
  const nuevos  = active.filter(p => ["solicitado", "en tránsito"].includes(p.Estado ?? "solicitado")).length

  if (nuevo) return <NuevoEnvio user={user} usuarios={usuarios} addToast={addToast} onCerrar={() => setNuevo(false)} onListo={() => { setNuevo(false); onRefresh() }} />

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Pedidos de Mercancía</h1>
          <p className="page-subtitle">Gestión de envíos · Bodega</p>
        </div>
        <div className="page-actions">
          {nuevos > 0 && (
            <div className="pm-nuevos-badge">
              <Icon name="bell" size={13} />
              {nuevos} solicitud{nuevos > 1 ? "es" : ""} nueva{nuevos > 1 ? "s" : ""}
            </div>
          )}
          <button className="btn btn-wine" onClick={() => setNuevo(true)}>
            <Icon name="truck" size={14} /> Nuevo envío
          </button>
        </div>
      </div>

      {active.length === 0 ? (
        <div className="card">
          <div style={{ textAlign: "center", padding: 56, color: "var(--text-muted)" }}>
            <Icon name="truck" size={36} />
            <div style={{ marginTop: 12, fontSize: 14 }}>Sin pedidos activos</div>
            <button className="btn btn-wine btn-sm" style={{ marginTop: 16 }} onClick={() => setNuevo(true)}>
              <Icon name="barcode" size={13} /> Armar un envío escaneando
            </button>
          </div>
        </div>
      ) : (
        <div className="pm-list">
          {active.map(p => (
            <PedidoCard key={p.Id} pedido={p} esBodega usuarios={usuarios} user={user} onRefresh={onRefresh} addToast={addToast} />
          ))}
        </div>
      )}

      {history.length > 0 && (
        <details className="pm-history">
          <summary>Historial — {history.length} finalizados</summary>
          <div className="pm-list" style={{ marginTop: 10 }}>
            {history.slice(0, 30).map(p => (
              <PedidoCard key={p.Id} pedido={p} esBodega usuarios={usuarios} user={user} onRefresh={onRefresh} addToast={addToast} />
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

// Lo que de verdad hay en bodega, contado en cada presentación del producto.
// El stock se guarda en unidades base, así que una caja de 500 existe solo si
// hay 500 piezas; pedir "3 cajas" sin mirar esto es como pedir al aire.
function presentacionesDeBodega(p) {
  const enBodega = p?.stock?.bodega ?? 0
  const lista = (p?.presentaciones ?? [])
    .filter(x => x.activo !== false)
    .map(x => {
      const factor = Number(x.factor) || 1
      return {
        id: x.id, label: x.label ?? x.presLabel ?? "Pieza", factor,
        nivel: x.nivel ?? (factor > 1 ? "paq" : "pieza"),
        disponibles: Math.floor(enBodega / factor),
      }
    })
  // Un producto sin presentaciones se pide por pieza suelta
  if (!lista.length) lista.push({ id: "pieza", label: "Pieza", factor: 1, nivel: "pieza", disponibles: enBodega })
  return lista.sort((a, b) => b.factor - a.factor)
}

// Los pedidos que van a una sucursal. Se compara por id o por cualquier parte
// del nombre ("centro" coincide con "Tianguis Centro").
export function pedidosDeSucursal(pedidos, sucursal) {
  const sucObj = SUCURSALES.find(s => s.id === sucursal)
  return pedidos.filter(p => {
    const d = (p.Destino ?? "").toLowerCase()
    return d.includes((sucursal ?? "").toLowerCase()) ||
           (sucObj?.name && d.includes(sucObj.name.toLowerCase())) ||
           (sucObj?.short && d.includes(sucObj.short.toLowerCase()))
  })
}

// ── SUCURSAL VIEW ─────────────────────────────────────
function SucursalView({ user, sucursal, usuarios, pedidos, onRefresh, addToast }) {
  const [mode,     setMode]     = useState("active")
  const [cart,     setCart]     = useState([])
  const [prods,    setProds]    = useState([])
  const [search,   setSearch]   = useState("")
  const [obs,      setObs]      = useState("")
  const [saving,   setSaving]   = useState(false)
  const [loadProds, setLoadProds] = useState(false)
  const [eligiendo, setEligiendo] = useState(null)   // producto cuyo tamaño se está eligiendo
  // Teclado en la solicitud nueva: buscador listo, ↓ a los productos, flechas
  // entre ellos y Enter abre el tamaño.
  const buscarRef = useRef(null)
  const rejillaRef = useRef(null)
  useRejillaTeclado({ ref: rejillaRef, selector: ".product-tile", searchRef: buscarRef, activo: mode === "new" && !eligiendo })
  useEffect(() => { if (mode === "new") setTimeout(() => buscarRef.current?.focus(), 60) }, [mode])

  const sucObj = SUCURSALES.find(s => s.id === sucursal)
  const myPedidos = pedidosDeSucursal(pedidos, sucursal)
  const active  = myPedidos.filter(p => !["finalizado", "recibido"].includes(p.Estado ?? ""))
  const history = myPedidos.filter(p => ["finalizado", "recibido"].includes(p.Estado ?? ""))

  useEffect(() => {
    if (mode === "new" && prods.length === 0) {
      setLoadProds(true)
      getCatalogo().then(setProds).finally(() => setLoadProds(false))
    }
  }, [mode])

  const filtered = prods.filter(p =>
    coincide(search, p.name, p.sku)
  )

  // Cada línea del pedido lleva su presentación: sin eso, bodega no sabe si
  // "3" son tres piezas o tres cajas, y el traspaso movía piezas sueltas.
  const agregar = (p, pres) => {
    const key = p.sku + "__" + pres.id
    setCart(c => {
      const ex = c.find(i => i.key === key)
      if (ex) return c.map(i => i.key === key ? { ...i, qty: i.qty + 1 } : i)
      return [...c, {
        key, sku: p.sku, name: p.name,
        presId: pres.id, presLabel: pres.label, factor: pres.factor, nivel: pres.nivel,
        disponibles: pres.disponibles, qty: 1,
      }]
    })
    setEligiendo(null)
  }

  const setQty = (key, qty) => {
    if (qty <= 0) return setCart(c => c.filter(i => i.key !== key))
    setCart(c => c.map(i => i.key === key ? { ...i, qty } : i))
  }

  const numItems = cart.reduce((s, i) => s + i.qty, 0)
  const dePlano = cart.filter(i => i.qty > i.disponibles)

  const enviar = async () => {
    if (!cart.length) return
    setSaving(true)
    try {
      const folio = await fetchNextFolio()
      await postPedidoMercancia({
        folio,
        fecha: todayISO(),
        proveedor: "",
        destino: sucObj?.name ?? sucursal,
        estado: "solicitado",
        fechaEntrega: null,
        total: 0,
        items: cart.map(({ key, disponibles, ...it }) => it),
        observaciones: obs,
      })
      addToast({ kind: "ok", msg: "Solicitud enviada a bodega" })
      setMode("active"); setCart([]); setObs("")
      onRefresh()
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
    } finally {
      setSaving(false)
    }
  }

  /* ── new order form ── */
  if (mode === "new") {
    return (
      <div className="page" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: 0, paddingLeft: 12, paddingRight: 12 }}>
        <div className="page-header">
          <div>
            <h1 className="page-title">Nueva solicitud de mercancía</h1>
            <p className="page-subtitle">{numItems} artículo{numItems !== 1 ? "s" : ""} · irá a bodega para preparación</p>
          </div>
          <div className="page-actions">
            <button className="btn btn-default btn-sm" onClick={() => setMode("active")}>
              <Icon name="chevronLeft" size={13} /> Volver
            </button>
          </div>
        </div>

        <div className="sales-shell">
          <div className="sales-products">
            <div className="filter-bar" style={{ marginBottom: 4 }}>
              <div className="search-input" style={{ flex: 1, maxWidth: 360 }}>
                <Icon name="search" size={14} className="icon" />
                <input ref={buscarRef} placeholder="Buscar producto… (↓ para elegir)" value={search} onChange={e => setSearch(e.target.value)} autoComplete="off" />
              </div>
            </div>
            <div className="products-grid" ref={rejillaRef}>
              {loadProds && <div style={{ gridColumn: "1/-1", padding: 48, textAlign: "center", color: "var(--text-muted)" }}>Cargando…</div>}
              {filtered.map(p => {
                const pres    = presentacionesDeBodega(p)
                // Se enseña el tamaño más grande del que SÍ queda algo: decir
                // "0 cajas" en algo que todavía se puede pedir por paquete
                // hace creer que no hay nada.
                const mayor   = pres.find(x => x.disponibles > 0) ?? pres[0]
                const sinNada = !pres.some(x => x.disponibles > 0)
                return (
                  <button
                    key={p.sku}
                    className={"product-tile" + (sinNada ? " sin-bodega" : "")}
                    disabled={sinNada}
                    onClick={() => !sinNada && setEligiendo(p)}
                    title={sinNada ? "Bodega no tiene nada de este producto" : "Elegir tamaño"}
                  >
                    <div className="sku">{p.sku}</div>
                    <div className="name">{p.name}</div>
                    <div className="meta">
                      {sinNada
                        ? <span className="pm-agotado">Sin existencia en bodega</span>
                        : <span className="pm-hay">Bodega: {mayor.disponibles} × {mayor.label}</span>}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="sales-cart">
            <div className="cart-card">
              <div className="cart-header">
                <h3>Solicitud</h3>
                <span className="count">{numItems} arts.</span>
              </div>
              <div className="cart-items">
                {cart.length === 0 ? (
                  <div className="cart-empty">
                    <div className="big"><Icon name="box" size={28} /></div>
                    <div>Agrega los productos<br />que necesitas</div>
                  </div>
                ) : cart.map(it => {
                  const pasado = it.qty > it.disponibles
                  return (
                    <div key={it.key} className="cart-item">
                      <div style={{ flex: 1 }}>
                        <div className="name">{it.name}</div>
                        <div className="sku">{it.sku} · {it.presLabel}</div>
                        <div className="line2">
                          <div className="qty-stepper">
                            <button onClick={() => setQty(it.key, it.qty - 1)}>−</button>
                            <input type="number" min="1" value={it.qty} onChange={e => setQty(it.key, parseInt(e.target.value) || 0)} />
                            <button onClick={() => setQty(it.key, it.qty + 1)}>+</button>
                          </div>
                          <span className={pasado ? "pm-agotado" : "pm-hay"}>
                            {pasado ? `bodega solo tiene ${it.disponibles}` : `de ${it.disponibles} en bodega`}
                          </span>
                        </div>
                      </div>
                      <button className="remove" onClick={() => setQty(it.key, 0)}><Icon name="x" size={12} /></button>
                    </div>
                  )
                })}
              </div>
              {obs !== undefined && (
                <div style={{ padding: "0 12px 10px" }}>
                  <textarea
                    rows={2}
                    value={obs}
                    onChange={e => setObs(e.target.value)}
                    placeholder="Notas / observaciones (opcional)"
                    style={{ width: "100%", fontSize: 12, borderRadius: 6, border: "1px solid var(--border)", padding: "6px 8px", background: "var(--bg-sunken)", color: "var(--text-primary)", resize: "none" }}
                  />
                </div>
              )}
              {dePlano.length > 0 && (
                <div className="pm-cl-warning" style={{ margin: "0 12px 8px" }}>
                  <Icon name="alert" size={12} />
                  Estás pidiendo más de lo que hay en bodega: {dePlano.map(i => i.name).join(", ")}
                </div>
              )}
              <div className="cart-actions">
                <button className="btn btn-default" onClick={() => setCart([])} disabled={!cart.length}>
                  <Icon name="trash" size={13} /> Vaciar
                </button>
                <button className="btn btn-wine" onClick={enviar} disabled={!cart.length || saving || dePlano.length > 0}>
                  {saving ? "Enviando…" : <><Icon name="upload" size={13} /> Enviar a bodega</>}
                </button>
              </div>
            </div>
          </div>
        </div>

        {eligiendo && (
          <div className="pm-overlay" onClick={e => e.target === e.currentTarget && setEligiendo(null)}>
            <div className="pm-modal">
              <h3 className="pm-modal-title">¿De qué tamaño?</h3>
              <p className="pm-modal-desc">{eligiendo.name} · lo que queda en bodega</p>
              <div className="pm-tamanos">
                {presentacionesDeBodega(eligiendo).map(pr => (
                  <button
                    key={pr.id}
                    className={"pm-tamano" + (pr.disponibles === 0 ? " agotado" : "")}
                    disabled={pr.disponibles === 0}
                    onClick={() => agregar(eligiendo, pr)}
                  >
                    <span className="pm-tamano-label">
                      {pr.label}
                      {pr.factor > 1 && <small> · {pr.factor} pzs</small>}
                    </span>
                    <span className={pr.disponibles === 0 ? "pm-agotado" : "pm-hay"}>
                      {pr.disponibles === 0 ? "No hay" : `Quedan ${pr.disponibles}`}
                    </span>
                  </button>
                ))}
              </div>
              <div className="pm-modal-actions">
                <button className="btn btn-default" onClick={() => setEligiendo(null)}>Cancelar</button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  /* ── active orders view ── */
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Mis pedidos de mercancía</h1>
          <p className="page-subtitle">{sucObj?.name ?? sucursal}</p>
        </div>
        <div className="page-actions">
          <button data-atajo="nuevo" title="Nueva solicitud (N)" className="btn btn-wine btn-sm" onClick={() => setMode("new")}>
            <Icon name="plus" size={13} /> Nueva solicitud <kbd className="kbd kbd-atajo">N</kbd>
          </button>
        </div>
      </div>

      {active.length === 0 ? (
        <div className="card">
          <div style={{ textAlign: "center", padding: 56, color: "var(--text-muted)" }}>
            <Icon name="truck" size={36} />
            <div style={{ marginTop: 12, fontSize: 14 }}>Sin pedidos activos</div>
            <button className="btn btn-wine btn-sm" style={{ marginTop: 16 }} onClick={() => setMode("new")}>
              <Icon name="plus" size={13} /> Crear solicitud
            </button>
          </div>
        </div>
      ) : (
        <div className="pm-list">
          {active.map(p => (
            <PedidoCard key={p.Id} pedido={p} esBodega={false} usuarios={usuarios} user={user} onRefresh={onRefresh} addToast={addToast} />
          ))}
        </div>
      )}

      {history.length > 0 && (
        <details className="pm-history">
          <summary>Historial — {history.length} finalizados</summary>
          <div className="pm-list" style={{ marginTop: 10 }}>
            {history.slice(0, 20).map(p => (
              <PedidoCard key={p.Id} pedido={p} esBodega={false} usuarios={usuarios} user={user} onRefresh={onRefresh} addToast={addToast} />
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

// ── PAGE ──────────────────────────────────────────────
export default function PedidosMercanciaPage({ addToast, user }) {
  const [pedidos,  setPedidos]  = useState([])
  const [usuarios, setUsuarios] = useState([])
  const [loading,  setLoading]  = useState(true)

  const sucursal = user?.sucursal
  const esBodega = sucursal === "bodega"

  const cargar = useCallback(() =>
    Promise.all([
      getPedidosMercancia(),
      fetchEquipo(), // already .catch(() => []) — never rejects
    ])
      .then(([peds, eqs]) => {
        setPedidos(Array.isArray(peds) ? peds : [])
        setUsuarios(Array.isArray(eqs) ? eqs : [])
      })
      .catch(() => {}) // ignore network failures silently
      .finally(() => setLoading(false)),
  [])

  useEffect(() => {
    cargar()
    const t = setInterval(cargar, 15000)
    return () => clearInterval(t)
  }, [cargar])

  if (loading)
    return (
      <div className="page">
        <div style={{ padding: 56, textAlign: "center", color: "var(--text-muted)" }}>
          <Icon name="truck" size={28} />
          <div style={{ marginTop: 12 }}>Cargando pedidos…</div>
        </div>
      </div>
    )

  if (esBodega)
    return <BodegaView user={user} usuarios={usuarios} pedidos={pedidos} onRefresh={cargar} addToast={addToast} />

  return <SucursalView user={user} sucursal={sucursal} usuarios={usuarios} pedidos={pedidos} onRefresh={cargar} addToast={addToast} />
}
