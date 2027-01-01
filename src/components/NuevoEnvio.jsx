import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"
import ElegirPersona from "./ElegirPersona"
import ElegirRepartidores from "./ElegirRepartidores"
import Select from "./Select"
import { getCatalogo, asignarCodigo } from "../api"
import { coincide } from "../buscar"
import { useRejillaTeclado } from "../teclado"

const EASE_OUT = [0.22, 1, 0.36, 1]
const DESTINOS = [
  { id: "centro", label: "Tianguis Centro", corto: "Centro" },
  { id: "repostero", label: "Tianguis Repostero", corto: "Repostero" },
]
const cortoDe = (id) => DESTINOS.find(d => d.id === id)?.corto ?? id

const authHeaders = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${sessionStorage.getItem("elt_token")}` })

// Presentaciones activas con lo que hay en bodega de cada una (el stock va en
// unidades base: una caja de 500 existe solo si hay 500 piezas).
function presentaciones(p) {
  const enBodega = p?.stock?.bodega ?? 0
  const lista = (p?.presentaciones ?? []).filter(x => x.activo !== false).map(x => {
    const factor = Number(x.factor) || 1
    return { id: x.id, label: x.label ?? "Pieza", factor, nivel: x.nivel ?? (factor > 1 ? "paq" : "pieza"), codigo: x.codigoBarras, disponibles: Math.floor(enBodega / factor) }
  })
  if (!lista.length) lista.push({ id: "pieza", label: "Pieza", factor: 1, nivel: "pieza", disponibles: enBodega })
  return lista.sort((a, b) => b.factor - a.factor)
}

// Envío que arma bodega: se escanea cada cosa al subirla al camión (cada
// lectura suma uno), se dice quién lo manda y quién lo lleva, y queda listo
// para "Iniciar envío" con su recorrido.
export default function NuevoEnvio({ user, usuarios, onCerrar, onListo, addToast }) {
  const [prods, setProds] = useState([])
  const [cargando, setCargando] = useState(true)
  // Paradas en orden (una sola = envío normal). Lo que se escanea va a la activa.
  const [paradas, setParadas] = useState(["centro"])
  const [activa, setActiva] = useState("centro")
  const enRuta = paradas.length > 1
  const [envia, setEnvia] = useState(user?.name ?? "")
  const [choferes, setChoferes] = useState([])
  const [vehiculo, setVehiculo] = useState("")
  const [obs, setObs] = useState("")
  const [lineas, setLineas] = useState([])
  const [codigo, setCodigo] = useState("")
  const [eligiendo, setEligiendo] = useState(null)   // asignar código: producto ya elegido, falta la presentación
  const [sinCodigo, setSinCodigo] = useState(null)   // código escaneado que el sistema no conoce
  const [buscaDueño, setBuscaDueño] = useState("")
  const [asignando, setAsignando] = useState(false)
  const dueñoRef = useRef(null)
  const dueñosRef = useRef(null)
  const [ultimo, setUltimo] = useState(null)
  const [aviso, setAviso] = useState("")
  const [guardando, setGuardando] = useState(false)
  const scanRef = useRef(null)
  const resultadosRef = useRef(null)
  const tamanosRef = useRef(null)

  useEffect(() => {
    getCatalogo().then(setProds).catch(e => addToast?.({ kind: "err", msg: e.message })).finally(() => setCargando(false))
  }, [addToast])
  const enfocarScan = () => setTimeout(() => scanRef.current?.focus(), 30)
  useEffect(() => { if (!cargando) enfocarScan() }, [cargando])

  // Resultados al escribir un nombre (el escáner manda números y Enter)
  const resultados = useMemo(() => {
    const q = codigo.trim()
    if (q.length < 2 || /^\d+$/.test(q)) return []
    return prods.filter(p => coincide(q, p.name, p.sku)).slice(0, 8)
  }, [codigo, prods])

  useRejillaTeclado({ ref: resultadosRef, selector: ".ne-resultado", searchRef: scanRef, activo: !eligiendo && resultados.length > 0 })
  useRejillaTeclado({ ref: tamanosRef, selector: ".ne-tamano", activo: !!eligiendo, alPrincipio: true })
  const dueños = useMemo(() => buscaDueño.trim().length < 2 ? [] : prods.filter(p => coincide(buscaDueño, p.name, p.sku)).slice(0, 8), [buscaDueño, prods])
  useRejillaTeclado({ ref: dueñosRef, selector: ".ne-resultado", searchRef: dueñoRef, activo: !!sinCodigo && !eligiendo && dueños.length > 0 })
  useEffect(() => { if (sinCodigo && !eligiendo) setTimeout(() => dueñoRef.current?.focus(), 40) }, [sinCodigo, eligiendo])
  const cancelarAsignar = () => { setSinCodigo(null); setEligiendo(null); setBuscaDueño(""); enfocarScan() }
  useEffect(() => {
    if (!eligiendo && !sinCodigo) return
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); cancelarAsignar() } }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [eligiendo, sinCodigo])

  const llave = (parada, sku, presId) => `${parada}|${sku}__${presId}`
  const agregar = (p, pr) => {
    const key = llave(activa, p.sku, pr.id)
    setLineas(ls => {
      const ex = ls.find(l => l.key === key)
      if (ex) return [{ ...ex, qty: ex.qty + 1 }, ...ls.filter(l => l.key !== key)]
      return [{ key, parada: activa, sku: p.sku, name: p.name, presId: pr.id, presLabel: pr.label, factor: pr.factor, nivel: pr.nivel, disponibles: pr.disponibles, qty: 1 }, ...ls]
    })
    setUltimo({ key, t: Date.now() })
    setEligiendo(null); setCodigo(""); setAviso("")
    enfocarScan()
  }

  // Todo lo que sale de bodega va en caja: se agrega la presentación más
  // grande y, si de verdad son piezas, se cambia en el renglón.
  const elegirProducto = (p) => agregar(p, presentaciones(p)[0])

  const cambiarPres = (l, presId) => {
    const p = prods.find(x => x.sku === l.sku)
    const pr = p && presentaciones(p).find(x => String(x.id) === String(presId))
    if (!pr) return
    const key = llave(l.parada, l.sku, pr.id)
    setLineas(ls => {
      const otra = ls.find(x => x.key === key && x.key !== l.key)
      const nueva = { ...l, key, presId: pr.id, presLabel: pr.label, factor: pr.factor, nivel: pr.nivel, disponibles: pr.disponibles, qty: l.qty + (otra?.qty ?? 0) }
      return ls.filter(x => x.key !== key || x.key === l.key).map(x => x.key === l.key ? nueva : x)
    })
  }

  // Código desconocido: se dice de qué producto (y de qué tamaño) es, se guarda
  // y se agrega. La próxima vez el escáner ya lo encuentra.
  const guardarCodigo = async (p, pr) => {
    if (asignando) return
    setAsignando(true)
    try {
      const sinPres = !(p.presentaciones ?? []).some(x => x.activo !== false)
      await asignarCodigo(p._id, { codigo: sinCodigo, presId: sinPres ? null : pr.id })
      setProds(ps => ps.map(x => x.sku !== p.sku ? x : sinPres
        ? { ...x, codigoBarras: sinCodigo }
        : { ...x, presentaciones: x.presentaciones.map(y => String(y.id) === String(pr.id) ? { ...y, codigoBarras: sinCodigo } : y) }))
      addToast?.({ kind: "ok", msg: `Código ${sinCodigo} guardado en ${p.name} (${pr.label})` })
      setSinCodigo(null); setBuscaDueño("")
      agregar(p, pr)
    } catch (e) { addToast?.({ kind: "err", msg: e.message }) }
    finally { setAsignando(false) }
  }

  const leer = () => {
    const q = codigo.trim()
    if (!q) return
    for (const p of prods) {
      const pr = presentaciones(p).find(x => x.codigo && x.codigo === q)
      if (pr) return agregar(p, pr)
    }
    const p = prods.find(x => x.codigoBarras === q || x.sku === q.padStart(4, "0"))
    if (p) return elegirProducto(p)
    if (resultados.length === 1) return elegirProducto(resultados[0])
    if (!resultados.length) {
      setCodigo("")
      // Parece código de escáner: se ofrece asignarlo. Si era texto, solo se avisa.
      if (/^[0-9A-Za-z-]{4,40}$/.test(q) && /\d/.test(q)) { setSinCodigo(q); setBuscaDueño("") }
      else setAviso(`No se encontró «${q}»`)
    }
  }

  const setQty = (key, q) => setLineas(ls => q <= 0 ? ls.filter(l => l.key !== key) : ls.map(l => l.key === key ? { ...l, qty: q } : l))

  // Pasa renglones a otra parada; si ya estaba ahí el mismo producto, se suman
  const pasarA = (ls, filtro, destino) => {
    let out = ls.filter(l => !filtro(l))
    for (const l of ls.filter(filtro)) {
      const key = llave(destino, l.sku, l.presId)
      const ex = out.find(x => x.key === key)
      out = ex ? out.map(x => x.key === key ? { ...x, qty: x.qty + l.qty } : x) : [...out, { ...l, key, parada: destino }]
    }
    return out
  }
  const moverLinea = (l, destino) => { setLineas(ls => pasarA(ls, x => x.key === l.key, destino)); setUltimo({ key: llave(destino, l.sku, l.presId), t: Date.now() }); enfocarScan() }

  // Tocar una sucursal la agrega como siguiente parada; tocarla otra vez la
  // quita (lo que llevaba pasa a la primera parada que quede)
  const tocarParada = (id) => {
    if (!paradas.includes(id)) { setParadas(ps => [...ps, id]); setActiva(id); enfocarScan(); return }
    if (paradas.length === 1) return
    const quedan = paradas.filter(x => x !== id)
    const tenia = lineas.some(l => l.parada === id)
    setParadas(quedan)
    if (tenia) { setLineas(ls => pasarA(ls, l => l.parada === id, quedan[0])); addToast?.({ kind: "info", msg: `Lo de ${cortoDe(id)} pasó a ${cortoDe(quedan[0])}` }) }
    if (activa === id) setActiva(quedan[0])
    enfocarScan()
  }
  const invertirRuta = () => { setParadas(ps => [...ps].reverse()); enfocarScan() }

  // Alt+1, Alt+2: cambiar la parada a la que va lo que se escanea
  useEffect(() => {
    if (!enRuta) return
    const onKey = (e) => {
      if (!e.altKey) return
      const n = parseInt(e.key, 10)
      if (n >= 1 && n <= paradas.length) { e.preventDefault(); setActiva(paradas[n - 1]); enfocarScan() }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [enRuta, paradas])

  const piezas = lineas.reduce((s, l) => s + l.qty, 0)
  // En bodega no alcanza si, sumando todas las paradas, se sube más de lo que hay
  const sumaPorPres = lineas.reduce((m, l) => { const k = l.sku + "__" + l.presId; m[k] = (m[k] ?? 0) + l.qty; return m }, {})
  const pasados = lineas.filter(l => sumaPorPres[l.sku + "__" + l.presId] > l.disponibles)
  const vacia = enRuta ? paradas.find(p => !lineas.some(l => l.parada === p)) : null
  const falta = !lineas.length ? "Escanea lo que se sube al camión"
    : vacia ? `La parada ${cortoDe(vacia)} no lleva nada: escanea lo suyo o quítala`
    : !choferes.length ? "Elige quién lo lleva" : !envia ? "Elige quién lo manda" : ""

  const registrar = async () => {
    if (falta || guardando) return
    setGuardando(true)
    try {
      const items = (parada) => lineas.filter(l => l.parada === parada).map(({ key, disponibles, parada: _p, ...it }) => it)
      const r = enRuta
        ? await fetch("/api/pedidos-mercancia/ruta", {
            method: "POST", headers: authHeaders(),
            body: JSON.stringify({ paradas: paradas.map(p => ({ destino: p, items: items(p) })), envia, choferes, vehiculo, observaciones: obs }),
          })
        : await fetch("/api/pedidos-mercancia/envio", {
            method: "POST", headers: authHeaders(),
            body: JSON.stringify({ destino: paradas[0], envia, choferes, vehiculo, observaciones: obs, items: items(paradas[0]) }),
          })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || "No se pudo registrar el envío")
      addToast?.({ kind: "ok", msg: enRuta
        ? `Ruta registrada: ${paradas.map(cortoDe).join(" → ")} (${d.folios.join(", ")}) · lista para salir`
        : `Envío ${d.folio} registrado · listo para salir` })
      onListo?.(d.folio ?? d.folios?.[0])
    } catch (e) { addToast?.({ kind: "err", msg: e.message }) }
    finally { setGuardando(false) }
  }

  return (
    <div className="page ne">
      <div className="page-header">
        <div>
          <h1 className="page-title">Nuevo envío</h1>
          <p className="page-subtitle">Escanea cada producto al subirlo al camión · cada lectura suma una caja (si son piezas, cámbialo en el renglón)</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={onCerrar}><Icon name="chevronLeft" size={13} /> Volver</button>
        </div>
      </div>

      <div className="ne-cuerpo">
        {/* ── Escáner y lista ── */}
        <div className="ne-carga">
          <div className="ne-scan">
            <Icon name="barcode" size={22} />
            <input ref={scanRef} value={codigo} onChange={e => { setCodigo(e.target.value); setAviso("") }}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); leer() } }}
              placeholder={cargando ? "Cargando catálogo…" : "Escanea el código o escribe el nombre"} disabled={cargando} aria-label="Escanear producto" />
            <span className="ne-scan-pulso" aria-hidden="true" />
          </div>
          {aviso && <div className="ne-aviso"><Icon name="alert" size={13} /> {aviso}</div>}
          {resultados.length > 0 && (
            <div className="ne-resultados" ref={resultadosRef}>
              {resultados.map(p => (
                <button key={p.sku} className="ne-resultado" onClick={() => elegirProducto(p)}>
                  <span className="ne-sku">{p.sku}</span><span>{p.name}</span>
                  <span className="muted">Bodega: {p.stock?.bodega ?? 0}</span>
                </button>
              ))}
            </div>
          )}

          <div className="card ne-camion">
            <div className="card-header">
              <div style={{ fontWeight: 700 }}>Lo que va en el camión</div>
              <span className="badge badge-neutral">{lineas.length} producto{lineas.length !== 1 ? "s" : ""} · {piezas} bulto{piezas !== 1 ? "s" : ""}</span>
            </div>
            {enRuta && (
              <div className="ne-paradas-tabs" role="tablist" aria-label="A qué parada va lo que escaneas">
                <span className="muted">Lo que escaneas va a:</span>
                {paradas.map((p, i) => {
                  const n = lineas.filter(l => l.parada === p).reduce((s, l) => s + l.qty, 0)
                  return (
                    <button key={p} role="tab" aria-selected={activa === p} className={"ne-parada-tab" + (activa === p ? " sel" : "")}
                      onClick={() => { setActiva(p); enfocarScan() }} title={`Alt+${i + 1}`}>
                      <span className="ne-parada-n">{i + 1}</span> {cortoDe(p)} <span className="muted">· {n}</span>
                    </button>
                  )
                })}
              </div>
            )}
            <div className="card-body ne-lineas">
              {lineas.length === 0 ? (
                <div className="ne-vacio"><Icon name="truck" size={34} /><span>Todavía no se ha escaneado nada</span></div>
              ) : (
                <AnimatePresence initial={false}>
                  {paradas.flatMap((parada, pi) => [
                    ...(enRuta ? [
                      <motion.div key={"cab-" + parada} layout className={"ne-parada-cab" + (activa === parada ? " sel" : "")}>
                        <span className="ne-parada-n">{pi + 1}</span> Parada {pi + 1} · {cortoDe(parada)}
                        {!lineas.some(l => l.parada === parada) && <span className="muted"> — todavía nada</span>}
                      </motion.div>,
                    ] : []),
                    ...lineas.filter(l => l.parada === parada).map(l => (
                    <motion.div key={l.key} layout className={"ne-linea" + (ultimo?.key === l.key ? " ne-reciente" : "") + (pasados.includes(l) ? " ne-pasado" : "")}
                      initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 30 }} transition={{ duration: 0.25, ease: EASE_OUT }}>
                      <div className="ne-linea-info">
                        <div className="ne-linea-nombre">{l.name}</div>
                        <div className="muted" style={{ fontSize: 12 }}>{l.sku} · en bodega {l.disponibles} {l.presLabel.toLowerCase()}</div>
                      </div>
                      {(() => {
                        const p = prods.find(x => x.sku === l.sku)
                        const ops = p ? presentaciones(p) : []
                        return ops.length > 1
                          ? <Select className="ne-pres" value={l.presId} ariaLabel="Presentación" onChange={e => { cambiarPres(l, e.target.value); enfocarScan() }}
                              options={ops.map(o => ({ value: o.id, label: o.label + (o.factor > 1 ? ` · ${o.factor}` : "") }))} />
                          : <span className="badge badge-neutral">{l.presLabel}</span>
                      })()}
                      <div className="qty-stepper">
                        <button onClick={() => setQty(l.key, l.qty - 1)}>−</button>
                        <motion.input key={ultimo?.key === l.key ? ultimo.t : "q"} initial={{ scale: 1.25 }} animate={{ scale: 1 }} transition={{ duration: 0.3, ease: EASE_OUT }}
                          type="number" min="1" value={l.qty} onChange={e => setQty(l.key, parseInt(e.target.value) || 0)} />
                        <button onClick={() => setQty(l.key, l.qty + 1)}>+</button>
                      </div>
                      {enRuta && paradas.filter(p => p !== l.parada).map(p => (
                        <button key={p} className="btn btn-default btn-sm ne-mover" onClick={() => moverLinea(l, p)} title={`Pasar a la parada de ${cortoDe(p)}`}>
                          → {cortoDe(p)}
                        </button>
                      ))}
                      <button className="btn btn-ghost btn-sm" style={{ color: "var(--err)" }} onClick={() => { setQty(l.key, 0); enfocarScan() }} aria-label="Quitar"><Icon name="x" size={12} /></button>
                    </motion.div>
                  )),
                  ])}
                </AnimatePresence>
              )}
            </div>
          </div>
        </div>

        {/* ── Datos del envío ── */}
        <div className="card ne-datos">
          <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <label className="ne-etiqueta">¿A dónde va? <span className="muted">(toca otra para hacer ruta)</span></label>
              <div className="ne-destinos">
                {DESTINOS.map(d => {
                  const i = paradas.indexOf(d.id)
                  return (
                    <button key={d.id} className={"ne-destino" + (i >= 0 ? " sel" : "")} onClick={() => tocarParada(d.id)}
                      aria-pressed={i >= 0} title={i >= 0 && enRuta ? "Tocar para quitarla de la ruta" : ""}>
                      {enRuta && i >= 0 && <span className="ne-destino-orden">{i + 1}</span>}
                      <Icon name="building" size={18} /> {d.label}
                    </button>
                  )
                })}
              </div>
              {enRuta && (
                <div className="ne-ruta">
                  <Icon name="truck" size={13} /> Ruta: <strong>{paradas.map(cortoDe).join(" → ")}</strong>
                  <button className="btn btn-ghost btn-sm" onClick={invertirRuta}>⇅ Cambiar orden</button>
                </div>
              )}
            </div>
            <div>
              <label className="ne-etiqueta">¿Quién lo manda?</label>
              <ElegirPersona value={envia} onChange={setEnvia} personas={usuarios} primeroDe="bodega" ariaLabel="Quién manda el envío" />
            </div>
            <div>
              <label className="ne-etiqueta">¿Quién lo lleva? <span className="muted">(uno o varios)</span></label>
              <ElegirRepartidores value={choferes} onChange={l => { setChoferes(l); enfocarScan() }} personas={usuarios} primeroDe="bodega" />
            </div>
            <div>
              <label className="ne-etiqueta">Vehículo <span className="muted">(opcional)</span></label>
              <input className="input" value={vehiculo} onChange={e => setVehiculo(e.target.value)} placeholder="Ej. camioneta blanca" />
            </div>
            <div>
              <label className="ne-etiqueta">Notas <span className="muted">(opcional)</span></label>
              <textarea className="input" rows={2} value={obs} onChange={e => setObs(e.target.value)} placeholder="Algo que deba saber quien recibe" />
            </div>

            {pasados.length > 0 && (
              <div className="pm-cl-warning"><Icon name="alert" size={12} /> El sistema dice que bodega tiene menos de: {pasados.map(l => l.name).join(", ")}. Se puede enviar; al recibir se pedirá confirmarlo.</div>
            )}

            <button className="btn btn-wine btn-lg" style={{ justifyContent: "center" }} disabled={!!falta || guardando} onClick={registrar}>
              <Icon name="truck" size={16} /> {guardando ? "Registrando…" : enRuta ? `Registrar ruta (${paradas.length} paradas)` : "Registrar carga"}
            </button>
            {falta && <div className="muted" style={{ fontSize: 12, textAlign: "center" }}>{falta}</div>}
            <div className="muted" style={{ fontSize: 11, textAlign: "center" }}>Después, en la tarjeta del envío, «Iniciar envío» cuando el camión salga.</div>
          </div>
        </div>
      </div>

      {/* ── Código que el sistema no conoce: ¿de qué producto es? ── */}
      <AnimatePresence>
        {sinCodigo && (
          <motion.div className="pm-overlay" onMouseDown={e => e.target === e.currentTarget && cancelarAsignar()}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div className="pm-modal ne-asignar" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.22, ease: EASE_OUT }}>
              <div className="ne-asignar-codigo"><Icon name="barcode" size={18} /> {sinCodigo}</div>
              {!eligiendo ? (
                <>
                  <h3 className="pm-modal-title">Este código no está dado de alta</h3>
                  <p className="pm-modal-desc">Busca el producto: el código se le queda guardado y la próxima vez el escáner lo encuentra solo.</p>
                  <div className="search-input hv-buscar" style={{ maxWidth: "none" }}>
                    <Icon name="search" size={14} className="icon" />
                    <input ref={dueñoRef} value={buscaDueño} onChange={e => setBuscaDueño(e.target.value)} placeholder="Ej. caja 7x7 liso negro"
                      onKeyDown={e => { if (e.key === "Enter" && dueños.length) { e.preventDefault(); setEligiendo(dueños[0]) } }} />
                  </div>
                  <div className="ne-resultados" ref={dueñosRef} style={{ marginTop: 8 }}>
                    {dueños.map(p => (
                      <button key={p.sku} className="ne-resultado" onClick={() => setEligiendo(p)}>
                        <span className="ne-sku">{p.sku}</span><span>{p.name}</span><span className="muted">B: {p.stock?.bodega ?? 0}</span>
                      </button>
                    ))}
                  </div>
                  {buscaDueño.trim().length >= 2 && !dueños.length && <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>No hay productos con ese nombre. Si es nuevo, dalo de alta en Productos o pídeselo a Tianguis IA.</div>}
                </>
              ) : (
                <div ref={tamanosRef}>
                  <h3 className="pm-modal-title">¿El código es de qué tamaño?</h3>
                  <p className="pm-modal-desc">{eligiendo.name}</p>
                  <div className="pm-tamanos">
                    {presentaciones(eligiendo).map(pr => (
                      <button key={pr.id} className="pm-tamano ne-tamano" disabled={asignando} onClick={() => guardarCodigo(eligiendo, pr)}>
                        <span className="pm-tamano-label">{pr.label}{pr.factor > 1 && <small> · {pr.factor}</small>}</span>
                        <span className="muted">{pr.codigo ? `ya tiene ${pr.codigo}` : "sin código"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="pres-teclas"><kbd>↑</kbd><kbd>↓</kbd> elegir · <kbd>Enter</kbd> aceptar · <kbd>Esc</kbd> cancelar</div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
