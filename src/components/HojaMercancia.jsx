import { createPortal } from "react-dom"
import { fmtDateTime } from "../utils"

// Hoja carta de un envío de mercancía: lo que salió de bodega (salida) o lo
// que llegó a la sucursal (entrada), con espacio para palomear y firmas.
// Se dibuja oculta y solo aparece al imprimir (body.print-hoja-merc).
const parseMeta  = (s) => { try { return JSON.parse(s || "{}") } catch { return {} } }
const parseItems = (s) => { try { return JSON.parse(s || "[]") } catch { return [] } }

export default function HojaMercancia({ pedido, tipo }) {
  if (!pedido) return null
  const meta  = parseMeta(pedido.Meta_JSON)
  const items = parseItems(pedido.Items_JSON)
  const rec   = Array.isArray(meta.recepcion) ? meta.recepcion : null
  const entrada = tipo === "entrada"
  const choferes = Array.isArray(meta.choferes) && meta.choferes.length ? meta.choferes : (meta.chofer ? [meta.chofer] : [])
  const totalEnviado = items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
  const totalRecibido = rec ? rec.reduce((s, r) => s + (Number(r.recibido) || 0), 0) : null
  const ce = meta.confirmacion_entrega
  const impreso = new Date().toLocaleString("es-MX", { timeZone: "America/Merida", dateStyle: "medium", timeStyle: "short" })

  return createPortal(
    <div className="hoja-merc">
      <header className="hm-cab">
        <div>
          <div className="hm-empresa">"EL TIANGUIS"</div>
          <div className="hm-sub">Bolsas, Desechables, Insumos de Repostería · Tizimín, Yuc.</div>
        </div>
        <div className="hm-titulo">
          <div>{entrada ? "ENTRADA DE MERCANCÍA" : "SALIDA DE MERCANCÍA"}</div>
          <div className="hm-folio">{pedido.Folio}</div>
        </div>
      </header>

      <section className="hm-datos">
        <div><span>Fecha</span><strong>{fmtDateTime(meta.ts_creado) ?? pedido.Fecha ?? "—"}</strong></div>
        <div><span>Sale de</span><strong>Bodega</strong></div>
        <div><span>Va a</span><strong>{pedido.Destino ?? "—"}</strong></div>
        <div><span>Lo manda</span><strong>{meta.envia || "—"}</strong></div>
        <div><span>{choferes.length > 1 ? "Repartidores" : "Repartidor"}</span><strong>{choferes.join(", ") || "—"}</strong></div>
        <div><span>Vehículo</span><strong>{meta.vehiculo || "—"}</strong></div>
        {ce && <div><span>Recibió</span><strong>{ce.recibio || ce.nombre}{ce.hora ? ` · ${ce.fecha ?? ""} ${ce.hora}` : ""}</strong></div>}
      </section>

      <table className="hm-tabla">
        <thead>
          <tr>
            <th className="hm-n">#</th>
            <th className="hm-cod">Código</th>
            <th>Producto</th>
            <th className="hm-pres">Presentación</th>
            <th className="hm-num">Enviado</th>
            <th className="hm-num">{entrada ? "Llegó" : "Revisado"}</th>
            <th className="hm-chk">✓</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, i) => {
            const r = rec?.[i]
            const distinto = r && r.recibido !== r.enviado
            return (
              <tr key={i} className={distinto ? "hm-distinto" : ""}>
                <td className="hm-n">{i + 1}</td>
                <td className="hm-cod">{it.sku}</td>
                <td>{it.name ?? it.nombre}</td>
                <td className="hm-pres">{it.presLabel ?? it.unidad ?? "Pieza"}</td>
                <td className="hm-num">{it.qty}</td>
                <td className="hm-num">{r ? r.recibido : ""}</td>
                <td className="hm-chk"><span className="hm-caja" /></td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>{items.length} producto{items.length !== 1 ? "s" : ""}</td>
            <td className="hm-num">{totalEnviado}</td>
            <td className="hm-num">{totalRecibido ?? ""}</td>
            <td />
          </tr>
        </tfoot>
      </table>

      {rec && meta.diferencias > 0 && (
        <div className="hm-aviso">
          <strong>Llegó distinto a lo enviado:</strong>{" "}
          {rec.filter(r => r.recibido !== r.enviado).map(r => `${r.nombre} (enviado ${r.enviado}, llegó ${r.recibido})`).join(" · ")}
        </div>
      )}

      <div className="hm-notas">
        <span>Notas</span>
        <div>{pedido.Observaciones || ""}</div>
      </div>

      <footer className="hm-firmas">
        <div><div className="hm-linea" /><span>Entrega (bodega){meta.envia ? ` · ${meta.envia}` : ""}</span></div>
        <div><div className="hm-linea" /><span>{choferes.length > 1 ? "Repartidores" : "Repartidor"}{choferes.length ? ` · ${choferes.join(", ")}` : ""}</span></div>
        <div><div className="hm-linea" /><span>Recibe ({pedido.Destino ?? "sucursal"}){ce ? ` · ${ce.recibio || ce.nombre}` : ""}</span></div>
      </footer>
      <div className="hm-pie">Impreso {impreso}</div>
    </div>,
    document.body,
  )
}
