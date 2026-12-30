import { useState, useEffect, useCallback, useMemo } from "react"
import Icon from "./Icon"
import Modal from "./Modal"
import { getPedidosMercancia, getPedidosClientes, patchPedidoCliente, getHistorialCaja, getEquipoLista } from "../api"
import { PedidoCard, ESTADOS, normEst, parseMeta, parseItems, pedidosDeSucursal } from "../pages/PedidosMercancia"
import { badge as badgePedidoCliente, fmtEntrega } from "../pages/PedidosClientes"
import { fmtMoney, todayISO, fmtDateTime } from "../utils"
import { FilaEspera, DescartarEspera } from "./NotasEspera"
import { useNotasEspera, totalDe } from "../notasEspera"

// Tablero de Venta rápida: en sucursales con poco movimiento, quien cobra
// también atiende, así que a un lado del cobro ve los envíos de mercancía,
// los pedidos de clientes y las últimas notas, y los avanza desde aquí.
// Todo usa lo mismo que sus páginas: Pedidos Mercancía, Pedidos Clientes e
// Historial de Caja.

const REFRESCO_MS = 20000
const TERMINADOS = ["finalizado", "recibido"]
const SIGUIENTE_PC = {
  preparando: { estado: "listo",     boton: "Listo",     titulo: "¿Marcar como listo?",           texto: "El pedido pasa a «Listo para entrega»." },
  listo:      { estado: "en_camino", boton: "Salió",     titulo: "¿Salió de la sucursal?",        texto: "Se registra la hora exacta de salida." },
  en_camino:  { estado: "entregado", boton: "Entregado", titulo: "¿Pedido entregado al cliente?", texto: "Se registra la hora de entrega." },
}

const json = (s, d) => { try { return JSON.parse(s || "") ?? d } catch { return d } }
const hora = (ts) => ts ? new Date(ts).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false }) : ""
const mismoDia = (ts, dia) => {
  if (!ts) return false
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts).slice(0, 10) === dia
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  return local === dia
}
const sucDe = (v) => String(v ?? "").toLowerCase().includes("repostero") ? "repostero"
  : String(v ?? "").toLowerCase().includes("bodega") ? "bodega" : "centro"

export default function TableroMostrador({ suc, user, addToast, refrescar = 0, onRetomar }) {
  const esBodega = suc === "bodega"
  const hoy = todayISO()
  const [pm, setPm]         = useState(null)   // null: cargando
  const [pc, setPc]         = useState(null)
  const [notas, setNotas]   = useState(null)
  const [usuarios, setUsuarios] = useState([])
  const [envioSel, setEnvioSel] = useState(null)   // Id del envío abierto
  const [pcAbierto, setPcAbierto] = useState(null)
  const [notaAbierta, setNotaAbierta] = useState(null)
  const [confirmar, setConfirmar] = useState(null)   // { pedido, paso }
  const [guardando, setGuardando] = useState(false)
  const enEspera = useNotasEspera(suc)
  const [descartar, setDescartar] = useState(null)

  const cargar = useCallback(async () => {
    const [a, b, c] = await Promise.allSettled([
      getPedidosMercancia(),
      getPedidosClientes(),
      getHistorialCaja({ desde: hoy, sucursal: suc }),
    ])
    if (a.status === "fulfilled") setPm(Array.isArray(a.value) ? a.value : [])
    else setPm(p => p ?? [])
    if (b.status === "fulfilled") setPc(Array.isArray(b.value) ? b.value : [])
    else setPc(p => p ?? [])
    if (c.status === "fulfilled") setNotas(Array.isArray(c.value) ? c.value : [])
    else setNotas(n => n ?? [])
  }, [hoy, suc])

  useEffect(() => {
    cargar()
    const t = setInterval(cargar, REFRESCO_MS)
    return () => clearInterval(t)
  }, [cargar, refrescar])
  useEffect(() => { getEquipoLista().then(u => setUsuarios(Array.isArray(u) ? u : [])).catch(() => {}) }, [])

  // ── Envíos de mercancía ──
  const envios = useMemo(() => {
    const mios = esBodega ? (pm ?? []) : pedidosDeSucursal(pm ?? [], suc)
    const activos = mios.filter(p => !TERMINADOS.includes(p.Estado ?? ""))
    const hechos = mios.filter(p => TERMINADOS.includes(p.Estado ?? "")
      && (mismoDia(parseMeta(p.Meta_JSON).ts_creado, hoy) || String(p.Fecha ?? "").slice(0, 10) === hoy))
    return { activos, hechos }
  }, [pm, esBodega, suc, hoy])
  const envioAbierto = envioSel != null ? (pm ?? []).find(p => p.Id === envioSel) : null

  // ── Pedidos de clientes que surte esta sucursal ──
  const pedidos = useMemo(() => {
    const mios = (pc ?? []).filter(p => sucDe(p.Sucursal) === suc)
    const est = (p) => (p.Estado ?? "").toLowerCase()
    const activos = mios.filter(p => !["entregado", "cancelado"].includes(est(p)))
    const hechos = mios.filter(p => est(p) === "entregado" && mismoDia(parseMeta(p.Meta_JSON).ts_entregado, hoy))
    return { activos, hechos }
  }, [pc, suc, hoy])

  const avanzarPC = async () => {
    if (!confirmar) return
    const { pedido, paso } = confirmar
    setGuardando(true)
    try {
      const meta = parseMeta(pedido.Meta_JSON)
      if (paso.estado === "en_camino") meta.ts_salida = Date.now()
      if (paso.estado === "entregado") meta.ts_entregado = Date.now()
      await patchPedidoCliente(pedido.Id, { Estado: paso.estado, Meta_JSON: JSON.stringify(meta) })
      addToast({ kind: "ok", msg: `${pedido.Folio}: ${paso.boton.toLowerCase()}` })
      setConfirmar(null)
      cargar()
    } catch (err) { addToast({ kind: "err", msg: err.message }) }
    finally { setGuardando(false) }
  }

  // ── Notas de hoy ──
  const cobradas = (notas ?? []).filter(n => n.EstadoNota !== "cancelada")
  const totalHoy = cobradas.reduce((s, n) => s + (Number(n.Total) || 0), 0)

  const filaEnvio = (p, hecho) => {
    const norm = normEst(p.Estado)
    const cfg = ESTADOS[norm] ?? ESTADOS.solicitado
    const items = parseItems(p.Items_JSON)
    const meta = parseMeta(p.Meta_JSON)
    return (
      <button key={p.Id} type="button" className={"tb-fila" + (hecho ? " hecho" : "")} onClick={() => setEnvioSel(p.Id)}>
        <span className="tb-fila-main">
          <span className="tb-folio">{p.Folio}</span>
          <span className="tb-sub">
            {esBodega ? (p.Destino ?? "Sucursal") : "De bodega"} · {items.length} art.
            {meta.chofer ? ` · ${meta.chofer}` : ""}
          </span>
        </span>
        <span className="tb-fila-lado">
          <span className="badge" style={{ background: cfg.color + "22", color: cfg.color }}>● {cfg.label}</span>
          <span className="tb-hora">{fmtDateTime(meta.ts_creado) ?? p.Fecha}</span>
        </span>
      </button>
    )
  }

  const filaPedido = (p, hecho) => {
    const meta = parseMeta(p.Meta_JSON)
    const est = (p.Estado ?? "").toLowerCase()
    const paso = SIGUIENTE_PC[est]
    const abierto = pcAbierto === p.Id
    const entrega = fmtEntrega(p.FechaEntrega, meta.hora_entrega)
    return (
      <div key={p.Id} className={"tb-fila-caja" + (hecho ? " hecho" : "")}>
        <div className="tb-fila tb-fila-pc">
          <button type="button" className="tb-fila-main tb-fila-toggle" onClick={() => setPcAbierto(abierto ? null : p.Id)} aria-expanded={abierto}>
            <span className="tb-folio">{p.Cliente || "Mostrador"}</span>
            <span className="tb-sub">
              {p.Folio}{entrega ? ` · ${entrega}` : ""} · {fmtMoney(p.Total ?? 0)}
              {meta.pagado && <span className="pc-pagado">Pagado</span>}
            </span>
          </button>
          <span className="tb-fila-lado">
            {badgePedidoCliente(est)}
            {paso && !hecho && (
              <button type="button" className="btn btn-wine btn-sm" onClick={() => setConfirmar({ pedido: p, paso })}>
                <Icon name={paso.estado === "en_camino" ? "truck" : "check"} size={12} /> {paso.boton}
              </button>
            )}
          </span>
        </div>
        {abierto && (
          <div className="tb-detalle">
            {parseItems(p.Items_JSON).map((it, i) => (
              <div key={i} className="tb-detalle-fila">
                <span>{it.qty} × {it.nombre ?? it.name}</span>
                <span className="muted">{it.presLabel ?? ""}</span>
              </div>
            ))}
            {p.Observaciones && <div className="muted tb-detalle-obs">{p.Observaciones}</div>}
          </div>
        )}
      </div>
    )
  }

  const filaNota = (n) => {
    const cancelada = n.EstadoNota === "cancelada"
    const abierto = notaAbierta === n.Id
    const metodos = [...new Set(json(n.Pagos_JSON, []).map(p => p.metodo))].join(" + ")
    const items = json(n.Items_JSON, []).filter(it => it.tipo !== "descuento")
    return (
      <div key={n.Id} className={"tb-fila-caja" + (cancelada ? " hecho" : "")}>
        <button type="button" className="tb-fila" onClick={() => setNotaAbierta(abierto ? null : n.Id)} aria-expanded={abierto}>
          <span className="tb-fila-main">
            <span className="tb-folio">{n.Folio}</span>
            <span className="tb-sub">{hora(n.FechaPago || n.UpdatedAt)} · {n.Cliente || "Mostrador"}{metodos ? ` · ${metodos}` : ""}</span>
          </span>
          <span className="tb-fila-lado">
            {cancelada ? <span className="badge badge-err">Cancelada</span> : <strong className="tb-importe">{fmtMoney(n.Total ?? 0)}</strong>}
          </span>
        </button>
        {abierto && (
          <div className="tb-detalle">
            {items.map((it, i) => (
              <div key={i} className="tb-detalle-fila">
                <span>{it.qty} × {it.name ?? it.nombre}</span>
                <span className="muted">{fmtMoney((Number(it.precio) || 0) * (Number(it.qty) || 0))}</span>
              </div>
            ))}
            {n.Vendedor && <div className="muted tb-detalle-obs">Vendió {n.Vendedor}</div>}
          </div>
        )}
      </div>
    )
  }

  const cargandoEn = (lista) => lista == null && <div className="tb-vacio">Cargando…</div>

  return (
    <div className="tb-grid">
      <section className="tb-panel">
        <header className="tb-panel-cab">
          <Icon name="pause" size={15} />
          <h3>Notas en espera</h3>
          {enEspera.length > 0 && <span className="tb-total-hoy">{enEspera.length} · <strong>{fmtMoney(enEspera.reduce((s, n) => s + totalDe(n.cart), 0))}</strong></span>}
        </header>
        <div className="tb-panel-cuerpo">
          {enEspera.length === 0 && <div className="tb-vacio">Sin notas en espera. Con productos en la nota, <kbd className="kbd">F8</kbd> la guarda aquí para atender al siguiente.</div>}
          {enEspera.map(n => <FilaEspera key={n.id} nota={n} onRetomar={onRetomar} onDescartar={setDescartar} />)}
        </div>
      </section>

      <section className="tb-panel">
        <header className="tb-panel-cab">
          <Icon name="truck" size={15} />
          <h3>{esBodega ? "Envíos a sucursales" : "Mercancía de bodega"}</h3>
          {envios.activos.length > 0 && <span className="tb-cuenta">{envios.activos.length}</span>}
        </header>
        <div className="tb-panel-cuerpo">
          {cargandoEn(pm)}
          {pm && envios.activos.length === 0 && <div className="tb-vacio">Sin envíos en curso</div>}
          {envios.activos.map(p => filaEnvio(p, false))}
          {envios.hechos.length > 0 && <div className="tb-separa">Terminados hoy</div>}
          {envios.hechos.map(p => filaEnvio(p, true))}
        </div>
      </section>

      <section className="tb-panel">
        <header className="tb-panel-cab">
          <Icon name="users" size={15} />
          <h3>Pedidos de clientes</h3>
          {pedidos.activos.length > 0 && <span className="tb-cuenta">{pedidos.activos.length}</span>}
        </header>
        <div className="tb-panel-cuerpo">
          {cargandoEn(pc)}
          {pc && pedidos.activos.length === 0 && <div className="tb-vacio">Sin pedidos por entregar</div>}
          {pedidos.activos.map(p => filaPedido(p, false))}
          {pedidos.hechos.length > 0 && <div className="tb-separa">Entregados hoy</div>}
          {pedidos.hechos.map(p => filaPedido(p, true))}
        </div>
      </section>

      <section className="tb-panel">
        <header className="tb-panel-cab">
          <Icon name="receipt" size={15} />
          <h3>Últimas notas</h3>
          {notas && <span className="tb-total-hoy">{cobradas.length} hoy · <strong>{fmtMoney(totalHoy)}</strong></span>}
        </header>
        <div className="tb-panel-cuerpo">
          {cargandoEn(notas)}
          {notas && notas.length === 0 && <div className="tb-vacio">Todavía no hay notas cobradas hoy</div>}
          {(notas ?? []).slice(0, 25).map(filaNota)}
        </div>
      </section>

      <DescartarEspera nota={descartar} onClose={() => setDescartar(null)} />

      {/* El envío completo, con sus mismos botones que en Pedidos Mercancía */}
      <Modal open={!!envioAbierto} onClose={() => setEnvioSel(null)} large
        title={envioAbierto ? `Envío ${envioAbierto.Folio}` : ""}>
        {envioAbierto && (
          <PedidoCard key={envioAbierto.Id} pedido={envioAbierto} esBodega={esBodega} usuarios={usuarios} user={user}
            onRefresh={cargar} addToast={addToast} abiertoInicial />
        )}
      </Modal>

      <Modal open={!!confirmar} onClose={() => setConfirmar(null)} title={confirmar?.paso.titulo ?? ""}
        footer={<>
          <button className="btn btn-default" onClick={() => setConfirmar(null)}>Cancelar</button>
          <button className="btn btn-wine" disabled={guardando} onClick={avanzarPC}>
            {guardando ? "Guardando…" : `Sí, ${confirmar?.paso.boton.toLowerCase() ?? ""}`}
          </button>
        </>}>
        {confirmar && (
          <p style={{ margin: 0, fontSize: 13 }}>
            <strong>{confirmar.pedido.Folio}</strong> · {confirmar.pedido.Cliente}. {confirmar.paso.texto}
          </p>
        )}
      </Modal>
    </div>
  )
}
