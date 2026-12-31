import { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import Icon from "../components/Icon"
import Modal from "../components/Modal"
import Select from "../components/Select"
import NotaImpresa from "../components/NotaImpresa"
import EtiquetaPrecio from "../components/EtiquetaPrecio"
import BuscarProducto, { opcionesDe } from "../components/BuscarProducto"
import { TableSkeleton } from "../components/Skeleton"
import { getCotizaciones, postCotizacion, patchCotizacion, getCatalogo, getClientes, postCliente } from "../api"
import { fmtMoney, fmtFecha, todayISO, precioMenudeo, exportCSV } from "../utils"
import { SUCURSALES } from "../data"
import { coincide } from "../buscar"
import { aplicarPreciosCliente, reglasDeCliente, conPrecioRealCaja } from "../preciosCliente"
import { ponerEnEspera } from "../notasEspera"
import { imprimirNota } from "../impresion"

// ── Cotizaciones ───────────────────────────────────────
// Lo que se le cotiza a un cliente, o a alguien nuevo que se puede registrar
// como cliente en el mismo paso (como los productos sin código). Se guarda
// con los precios del momento (los del cliente, si tiene) y cuando acepta se
// pasa a una nota en espera de Ventas o Venta rápida para cobrarla.

const ESTADOS = { abierta: "Abierta", convertida: "Pasada a nota", cancelada: "Cancelada" }
const BADGE = { abierta: "badge-ok", convertida: "badge-neutral", cancelada: "badge-err" }
const masDias = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const totalDe = (items) => items.reduce((s, it) => s + (Number(it.precio) || 0) * (Number(it.qty) || 0), 0)

// Una línea igual a las de la nota de Ventas, para que al pasarla a espera
// se cobre tal cual
function lineaDe(prod, opcion) {
  const pres = conPrecioRealCaja(opcion)
  const esMay = !!pres?.esMayoreo
  const presId = (pres?.id ?? "pieza") + (esMay ? "_may" : "")
  return {
    key: `${prod.sku}__${presId}`, sku: prod.sku, name: prod.name,
    presId, presLabel: pres?.presLabel ?? pres?.label ?? "Pieza",
    precio: Number(pres?.precio) || 0, factor: pres?.factor ?? 1,
    precioRef: pres?.precioCaja ?? precioMenudeo(prod, pres?.factor ?? 1),
    nivel: pres?.nivel ?? "pieza", facturable: prod.facturable !== false, esMayoreo: esMay, qty: 1,
  }
}

export default function CotizacionesPage({ addToast, user, sucursalActiva }) {
  const [lista, setLista] = useState([])
  const [cargando, setCargando] = useState(true)
  const [productos, setProductos] = useState([])
  const [clientes, setClientes] = useState([])
  const [estadoF, setEstadoF] = useState("abierta")
  const [busca, setBusca] = useState("")
  const [editor, setEditor] = useState(null)      // cotización que se edita (o nueva)
  const [imprimiendo, setImprimiendo] = useState(null)
  const [pasar, setPasar] = useState(null)        // { cot, sucursal }

  const cargar = async () => {
    try { setLista(await getCotizaciones()) }
    catch (e) { addToast({ kind: "err", msg: e.message }) }
    finally { setCargando(false) }
  }
  useEffect(() => {
    cargar()
    getCatalogo().then(setProductos).catch(() => {})
    getClientes().then(setClientes).catch(() => {})
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // N = nueva, como en las demás pantallas
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "n" && e.key !== "N") return
      if (editor || pasar || document.querySelector(".modal-backdrop")) return
      const t = e.target?.tagName
      if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") return
      e.preventDefault(); nueva()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })

  const nueva = () => setEditor({ id: null, cliente: "", clienteId: null, telefono: "", nuevaPersona: false, registrar: true, vigencia: masDias(7), notas: "", items: [] })
  const abrir = (c) => setEditor({ ...c, nuevaPersona: !c.clienteId, registrar: false, items: c.items.map(it => ({ ...it, key: it.key || `${it.sku}__${it.presId}` })) })

  const filtradas = useMemo(() => lista.filter(c =>
    (estadoF === "todas" || c.estado === estadoF) && coincide(busca, c.folio, c.cliente, c.telefono, ...c.items.map(i => i.name))
  ), [lista, estadoF, busca])

  const cuenta = (e) => lista.filter(c => c.estado === e).length

  const imprimir = (c) => {
    setImprimiendo(c)
    setTimeout(() => { imprimirNota(); setImprimiendo(null) }, 80)
  }

  const cambiarEstado = async (c, estado) => {
    try {
      const r = await patchCotizacion(c.id, { estado })
      setLista(l => l.map(x => x.id === c.id ? r.cotizacion : x))
      return r.cotizacion
    } catch (e) { addToast({ kind: "err", msg: e.message }); return null }
  }

  const confirmarPasar = async () => {
    const { cot, sucursal } = pasar
    const n = ponerEnEspera({
      cart: cot.items.map(it => ({ ...it, key: it.key || `${it.sku}__${it.presId}` })),
      cliente: cot.cliente, sucursal, vendedor: user?.name ?? "", origen: "cotizacion", etiqueta: `Cotización ${cot.folio}`,
    })
    if (!n) return addToast({ kind: "err", msg: "La cotización no tiene productos" })
    await cambiarEstado(cot, "convertida")
    setPasar(null)
    addToast({ kind: "ok", msg: `${cot.folio} está en Notas en espera de ${SUCURSALES.find(s => s.id === sucursal)?.short ?? sucursal}: retómala en Ventas o Venta rápida para cobrarla` })
  }

  return (
    <div className="page">
      {imprimiendo && createPortal(
        <div className="print-nota-wrapper">
          <NotaImpresa folio={imprimiendo.folio} fecha={imprimiendo.fecha} hora={imprimiendo.hora} cliente={imprimiendo.cliente}
            vendedor={imprimiendo.por} sucursal={imprimiendo.sucursal || sucursalActiva}
            items={imprimiendo.items} pagos={[]} totals={{ subtotal: imprimiendo.total, iva: 0, total: imprimiendo.total }}
            titulo={`COTIZACIÓN${imprimiendo.vigencia ? ` · VÁLIDA HASTA ${fmtFecha(imprimiendo.vigencia).toUpperCase()}` : ""}`}
            pie={imprimiendo.notas ? imprimiendo.notas : "Precios sujetos a cambio después de la vigencia"} />
        </div>, document.body)}

      <div className="page-header">
        <div>
          <h1 className="page-title">Cotizaciones</h1>
          <p className="page-subtitle">{cuenta("abierta")} abiertas · {cuenta("convertida")} pasadas a nota</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-default btn-sm" onClick={cargar}><Icon name="refresh" size={13} /> Actualizar</button>
          <button className="btn btn-default btn-sm" onClick={() => exportCSV(filtradas.map(c => ({ Folio: c.folio, Fecha: c.fecha, Cliente: c.cliente, Telefono: c.telefono, Productos: c.items.length, Total: c.total, Vigencia: c.vigencia, Estado: ESTADOS[c.estado] })), "cotizaciones.csv")}>
            <Icon name="download" size={13} /> CSV
          </button>
          <button data-atajo="nuevo" className="btn btn-wine btn-sm" onClick={nueva} title="Nueva cotización (N)"><Icon name="plus" size={13} /> Nueva cotización <kbd className="kbd kbd-atajo">N</kbd></button>
        </div>
      </div>

      <div className="card">
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <div className="filter-bar">
            <div className="search-input">
              <Icon name="search" size={14} className="icon" />
              <input placeholder="Buscar por cliente, folio o producto…" value={busca} onChange={e => setBusca(e.target.value)} />
            </div>
            <div className="unidad-seg" role="radiogroup" aria-label="Estado">
              {[["abierta", "Abiertas"], ["convertida", "Pasadas a nota"], ["cancelada", "Canceladas"], ["todas", "Todas"]].map(([v, l]) => (
                <button key={v} type="button" role="radio" aria-checked={estadoF === v} className={"unidad-op" + (estadoF === v ? " activa" : "")} onClick={() => setEstadoF(v)}>{l}</button>
              ))}
            </div>
            <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>{filtradas.length} resultados</span>
          </div>
        </div>
        <div className="card-body flush">
          {cargando ? <TableSkeleton rows={5} cols={6} /> : (
            <table className="table tarjetas-movil">
              <thead><tr><th>Folio</th><th>Fecha</th><th>Cliente</th><th>Productos</th><th className="num">Total</th><th>Vigencia</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {filtradas.map(c => {
                  const vencida = c.estado === "abierta" && c.vigencia && c.vigencia < todayISO()
                  return (
                    <tr key={c.id} className="hover-row" style={{ cursor: "pointer" }} onClick={() => abrir(c)}>
                      <td className="tnum" data-label="Folio"><strong>{c.folio}</strong></td>
                      <td className="muted" data-label="Fecha">{fmtFecha(c.fecha)}</td>
                      <td className="td-titulo" data-label="Cliente">{c.cliente}{c.telefono ? <div className="muted">{c.telefono}</div> : null}</td>
                      <td className="muted" data-label="Productos">{c.items.length} · {c.items.slice(0, 2).map(i => i.name).join(", ")}{c.items.length > 2 ? "…" : ""}</td>
                      <td className="num td-importe" data-label="Total"><strong>{fmtMoney(c.total)}</strong></td>
                      <td data-label="Vigencia" className={vencida ? "cot-vencida" : "muted"}>{c.vigencia ? fmtFecha(c.vigencia) : "—"}{vencida ? " · vencida" : ""}</td>
                      <td data-label="Estado"><span className={"badge " + BADGE[c.estado]}>{ESTADOS[c.estado]}</span>{c.convertidaEn ? <div className="muted cot-sub">{c.convertidaEn}</div> : null}</td>
                      <td className="actions-cell" onClick={e => e.stopPropagation()}>
                        <button className="btn btn-ghost btn-sm" title="Imprimir" onClick={() => imprimir(c)}><Icon name="print" size={12} /></button>
                        {c.estado === "abierta" && (
                          <button className="btn btn-wine btn-sm" title="Pasarla a una nota en espera para cobrarla"
                            onClick={() => setPasar({ cot: c, sucursal: c.sucursal || sucursalActiva || "centro" })}>
                            <Icon name="cart" size={12} /> Pasar a nota
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {!filtradas.length && <tr><td colSpan={8} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                  {lista.length ? "Nada con ese filtro" : "Todavía no hay cotizaciones. Crea la primera con «Nueva cotización»."}
                </td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {editor && (
        <EditorCotizacion inicial={editor} productos={productos} clientes={clientes} sucursalActiva={sucursalActiva} user={user} addToast={addToast}
          onCerrar={() => setEditor(null)}
          onClienteNuevo={(c) => setClientes(cs => [...cs, c])}
          onGuardada={(c) => { setLista(l => l.some(x => x.id === c.id) ? l.map(x => x.id === c.id ? c : x) : [c, ...l]); setEditor(null) }}
          onImprimir={imprimir}
          onPasar={(c) => { setEditor(null); setPasar({ cot: c, sucursal: c.sucursal || sucursalActiva || "centro" }) }}
          onCancelar={async (c) => { const r = await cambiarEstado(c, "cancelada"); if (r) { setEditor(null); addToast({ kind: "ok", msg: `${c.folio} cancelada` }) } }}
          onReabrir={async (c) => { const r = await cambiarEstado(c, "abierta"); if (r) abrir(r) }} />
      )}

      <Modal open={!!pasar} onClose={() => setPasar(null)} title={`Pasar ${pasar?.cot.folio ?? ""} a una nota`}
        footer={<>
          <button className="btn btn-default" onClick={() => setPasar(null)}>Regresar</button>
          <button className="btn btn-wine" onClick={confirmarPasar}><Icon name="cart" size={13} /> Ponerla en espera</button>
        </>}>
        {pasar && (
          <div className="cot-pasar">
            <p>La nota de <strong>{pasar.cot.cliente}</strong> por <strong>{fmtMoney(pasar.cot.total)}</strong> queda en <strong>Notas en espera</strong>, con los precios cotizados.
              Ahí la retomas en Ventas o Venta rápida para cobrarla (o “Se lo lleva · paga después”).</p>
            <div className="form-row">
              <label>¿En qué sucursal se cobra?</label>
              <Select value={pasar.sucursal} onChange={e => setPasar(p => ({ ...p, sucursal: e.target.value }))} ariaLabel="Sucursal"
                options={SUCURSALES.map(s => ({ value: s.id, label: s.name }))} />
            </div>
            <p className="muted">Las notas en espera viven en cada computadora: pásala desde la computadora donde se va a cobrar.</p>
          </div>
        )}
      </Modal>
    </div>
  )
}

function EditorCotizacion({ inicial, productos, clientes, sucursalActiva, user, addToast, onCerrar, onGuardada, onClienteNuevo, onImprimir, onPasar, onCancelar, onReabrir }) {
  const [c, setC] = useState(inicial)
  const [guardando, setGuardando] = useState(false)
  const soloVer = c.id && c.estado !== "abierta"
  const set = (k, v) => setC(x => ({ ...x, [k]: v }))
  const cli = clientes.find(x => x.Id === c.clienteId) ?? (c.nuevaPersona ? null : clientes.find(x => x.Nombre === c.cliente))
  const reglas = useMemo(() => reglasDeCliente(cli), [cli])

  // Los precios especiales del cliente se ponen solos (y se quitan si se cambia de cliente)
  useEffect(() => {
    if (soloVer) return
    setC(x => { const items = aplicarPreciosCliente(x.items, reglas); return items === x.items ? x : { ...x, items } })
  }, [reglas, c.items, soloVer])

  const agregar = (prod) => {
    const ops = opcionesDe(prod)
    const op = ops.find(o => o.precio > 0 && o.factor != null) ?? ops.find(o => o.precio > 0) ?? ops[0]
    const linea = lineaDe(prod, op)
    setC(x => {
      const ya = x.items.find(it => it.key === linea.key)
      return { ...x, items: ya ? x.items.map(it => it.key === linea.key ? { ...it, qty: it.qty + 1 } : it) : [...x.items, linea] }
    })
  }
  const agregarLibre = (nombre) => {
    const id = `L${Date.now().toString(36)}`
    setC(x => ({ ...x, items: [...x.items, { key: `libre__${id}`, sku: id, tipo: "libre", name: nombre, presId: "libre", presLabel: "Sin código", precio: 0, factor: 1, precioRef: null, nivel: "pieza", facturable: true, esMayoreo: false, qty: 1 }] }))
  }
  const setLinea = (key, cambio) => setC(x => ({ ...x, items: x.items.map(it => it.key === key ? { ...it, ...cambio } : it) }))
  const quitar = (key) => setC(x => ({ ...x, items: x.items.filter(it => it.key !== key) }))
  const cambiarPres = (it, presId) => {
    const prod = productos.find(p => p.sku === it.sku)
    const op = opcionesDe(prod).find(o => String(o.id) === String(presId))
    if (!prod || !op) return
    const nueva = { ...lineaDe(prod, op), qty: it.qty }
    setC(x => ({ ...x, items: x.items.map(l => l.key === it.key ? nueva : l) }))
  }

  const total = totalDe(c.items)
  const ahorro = c.items.reduce((s, it) => {
    const ref = Number(it.precioRef) || 0
    return ref > it.precio && ref <= it.precio * 2 ? s + (ref - it.precio) * it.qty : s
  }, 0)

  const guardar = async () => {
    const nombre = String(c.cliente ?? "").trim()
    if (nombre.length < 2) return addToast({ kind: "err", msg: "¿Para quién es la cotización?" })
    if (!c.items.length) return addToast({ kind: "err", msg: "Agrega al menos un producto" })
    if (c.items.some(it => !(it.precio > 0))) return addToast({ kind: "err", msg: "Hay un producto sin precio" })
    setGuardando(true)
    try {
      let clienteId = cli?.Id ?? c.clienteId ?? null
      // Persona nueva: se registra como cliente en el mismo paso, si se pidió
      if (c.nuevaPersona && c.registrar && !clienteId) {
        const r = await postCliente({ nombre, telefono: c.telefono, tipo: "General", notas: "Registrado desde Cotizaciones" })
        clienteId = r.id
        onClienteNuevo?.({ Id: r.id, Nombre: nombre, Telefono: c.telefono, Tipo: "General" })
        addToast({ kind: "ok", msg: `${nombre} quedó registrado en Clientes` })
      }
      const datos = { cliente: nombre, clienteId, telefono: c.telefono, vigencia: c.vigencia, notas: c.notas, items: c.items, sucursal: c.sucursal || sucursalActiva || "" }
      const r = c.id ? await patchCotizacion(c.id, datos) : await postCotizacion({ ...datos, por: user?.name ?? "" })
      addToast({ kind: "ok", msg: `${r.cotizacion.folio} guardada · ${fmtMoney(r.cotizacion.total)}` })
      onGuardada(r.cotizacion)
      return r.cotizacion
    } catch (e) { addToast({ kind: "err", msg: e.message }); return null }
    finally { setGuardando(false) }
  }

  const elegirCliente = (valor) => {
    if (valor === "__nuevo") return setC(x => ({ ...x, nuevaPersona: true, cliente: "", clienteId: null, telefono: "", registrar: true }))
    const k = clientes.find(x => String(x.Id) === String(valor))
    setC(x => ({ ...x, nuevaPersona: false, cliente: k?.Nombre ?? "", clienteId: k?.Id ?? null, telefono: k?.Telefono ?? x.telefono }))
  }

  return (
    <Modal open onClose={onCerrar} large title={c.id ? `${c.folio} · ${c.cliente}` : "Nueva cotización"}
      footer={<>
        {c.id && c.estado === "abierta" && <button className="btn btn-ghost" style={{ color: "var(--err)", marginRight: "auto" }} onClick={() => onCancelar(c)}>Cancelar cotización</button>}
        {c.id && c.estado !== "abierta" && <button className="btn btn-ghost" style={{ marginRight: "auto" }} onClick={() => onReabrir(c)}>Reabrir</button>}
        <button className="btn btn-default" onClick={onCerrar}>Cerrar</button>
        {c.id && <button className="btn btn-default" onClick={() => onImprimir(c)}><Icon name="print" size={13} /> Imprimir</button>}
        {!soloVer && <button className="btn btn-default" disabled={guardando} onClick={guardar}><Icon name="check" size={13} /> {guardando ? "Guardando…" : "Guardar"}</button>}
        {!soloVer && <button className="btn btn-wine" disabled={guardando} onClick={async () => { const g = await guardar(); if (g) onPasar(g) }}><Icon name="cart" size={13} /> Guardar y pasar a nota</button>}
      </>}>
      <div className="cot-editor">
        {soloVer && <div className="cot-aviso">Esta cotización está {ESTADOS[c.estado].toLowerCase()}: solo se puede ver o imprimir. Para cambiarla, reábrela.</div>}
        <div className="cot-cliente">
          <div className="form-row">
            <label>Cliente</label>
            <Select value={c.nuevaPersona ? "__nuevo" : String(cli?.Id ?? "")} onChange={e => elegirCliente(e.target.value)} ariaLabel="Cliente" disabled={soloVer}
              placeholder="— Elige un cliente —"
              options={[{ value: "__nuevo", label: "+ Persona nueva (no está en Clientes)" },
                ...clientes.filter(k => k.Nombre).map(k => ({ value: String(k.Id), label: k.Nombre, hint: reglasDeCliente(k).length ? "precios especiales" : (k.Tipo || undefined) }))]} />
          </div>
          {c.nuevaPersona && (
            <div className="form-row"><label>Nombre *</label>
              <input value={c.cliente} onChange={e => set("cliente", e.target.value)} placeholder="Ej. Omnilimpia" maxLength={120} disabled={soloVer} autoFocus />
            </div>
          )}
          <div className="form-row"><label>Teléfono</label><input value={c.telefono} onChange={e => set("telefono", e.target.value)} maxLength={30} disabled={soloVer} /></div>
          <div className="form-row"><label>Válida hasta</label><input type="date" value={c.vigencia || ""} onChange={e => set("vigencia", e.target.value)} disabled={soloVer} /></div>
          {c.nuevaPersona && !c.id && (
            <label className="cot-registrar"><input type="checkbox" checked={c.registrar} onChange={e => set("registrar", e.target.checked)} /> Registrarlo como cliente al guardar</label>
          )}
          {reglas.length > 0 && <div className="cot-reglas"><Icon name="tag" size={13} /> {cli?.Nombre} tiene precios especiales en {reglas.length} producto{reglas.length !== 1 ? "s" : ""}: se aplican solos.</div>}
        </div>

        {!soloVer && <BuscarProducto productos={productos} onElegir={agregar} onSinResultado={agregarLibre} autoFocus={!c.nuevaPersona && !!c.cliente} />}

        <table className="table cot-items">
          <thead><tr><th>Producto</th><th>Presentación</th><th className="num">Cant.</th><th className="num">Precio</th><th className="num">Importe</th><th></th></tr></thead>
          <tbody>
            {c.items.map(it => {
              const prod = productos.find(p => p.sku === it.sku)
              const ops = prod ? opcionesDe(prod).filter(o => o.factor != null) : []
              const base = String(it.presId).replace(/_may$/, "")
              return (
                <tr key={it.key}>
                  <td><strong>{it.name}</strong>{it.tipo !== "libre" && <span className="muted"> {it.sku}</span>}<div><EtiquetaPrecio it={it} /></div></td>
                  <td>
                    {ops.length > 1 && !soloVer
                      ? <select value={base} onChange={e => cambiarPres(it, e.target.value)}>{ops.map(o => <option key={o.id} value={o.id}>{o.label} · {fmtMoney(o.mayoreo && (o.nivel === "caja" || o.nivel === "bulto") && o.precioMayoreo > 0 ? o.precioMayoreo : o.precio)}</option>)}</select>
                      : it.presLabel}
                  </td>
                  <td className="num">
                    {soloVer ? it.qty : <input type="number" min="1" value={it.qty} className="cot-num" onChange={e => setLinea(it.key, { qty: Math.max(1, parseInt(e.target.value) || 1) })} />}
                  </td>
                  <td className="num">
                    {soloVer || it.precioCliente
                      ? fmtMoney(it.precio)
                      : <input type="number" min="0" step="0.5" value={it.precio} className="cot-num" onChange={e => setLinea(it.key, { precio: Math.max(0, parseFloat(e.target.value) || 0) })} />}
                  </td>
                  <td className="num"><strong>{fmtMoney(it.precio * it.qty)}</strong></td>
                  <td>{!soloVer && <button className="btn btn-ghost btn-sm" onClick={() => quitar(it.key)} title="Quitar"><Icon name="x" size={12} /></button>}</td>
                </tr>
              )
            })}
            {!c.items.length && <tr><td colSpan={6} className="muted" style={{ textAlign: "center", padding: 20 }}>Busca arriba los productos a cotizar. Si no existe, Enter lo agrega sin código.</td></tr>}
          </tbody>
          {c.items.length > 0 && (
            <tfoot>
              {ahorro > 0 && <tr><td colSpan={4} className="num muted">Ahorro del cliente (precios de cliente y cajas)</td><td className="num pce-ahorro">−{fmtMoney(ahorro)}</td><td /></tr>}
              <tr><td colSpan={4} className="num"><strong>Total</strong></td><td className="num cot-total">{fmtMoney(total)}</td><td /></tr>
            </tfoot>
          )}
        </table>

        <div className="form-row">
          <label>Notas para el cliente <span className="muted">(salen al pie de la cotización)</span></label>
          <textarea rows="2" value={c.notas} onChange={e => set("notas", e.target.value)} disabled={soloVer} placeholder="Ej. Precio por pedido de 10 cajas · entrega en 2 días" />
        </div>
      </div>
    </Modal>
  )
}
