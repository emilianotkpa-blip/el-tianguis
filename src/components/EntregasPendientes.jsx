import { useCallback, useEffect, useState } from "react"
import Icon from "./Icon"
import { getEntregas, marcarEntregada } from "../api"
import { fmtMoney } from "../utils"
import { SUCURSALES } from "../data"

const nombreSuc = (s) => SUCURSALES.find(x => x.id === String(s ?? "").toLowerCase())?.short ?? (s || "—")
const TZ = "America/Merida"
const horaDe = (iso) => iso ? new Date(iso).toLocaleString("es-MX", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""

// Lo que se cobró en otra sucursal y sale de esta: aparece aquí hasta que
// alguien marca que ya se entregó (o que ya salió con quien lo lleva).
export default function EntregasPendientes({ sucursal, user, addToast }) {
  const [lista, setLista] = useState([])
  const [abierta, setAbierta] = useState(null)
  const [marcando, setMarcando] = useState(null)

  const cargar = useCallback(() => {
    if (!sucursal || sucursal === "todas") return
    getEntregas(sucursal).then(setLista).catch(() => {})
  }, [sucursal])
  useEffect(() => {
    cargar()
    const t = setInterval(cargar, 60_000)
    return () => clearInterval(t)
  }, [cargar])

  const entregar = async (e) => {
    setMarcando(e.id)
    try {
      await marcarEntregada(e.id, { por: user?.name ?? "" })
      setLista(l => l.filter(x => x.id !== e.id))
      addToast?.({ kind: "ok", msg: `${e.folio} entregada` })
    } catch (err) { addToast?.({ kind: "err", msg: err.message }) }
    finally { setMarcando(null) }
  }

  if (!lista.length) return null
  return (
    <div className="entregas" role="region" aria-label="Por entregar">
      <div className="entregas-tit"><Icon name="truck" size={15} /> Por entregar · {lista.length} cobrada{lista.length === 1 ? "" : "s"} en otra sucursal</div>
      {lista.map(e => (
        <div key={e.id} className="entrega">
          <button className="entrega-cab" onClick={() => setAbierta(abierta === e.id ? null : e.id)} aria-expanded={abierta === e.id}>
            <strong className="tnum">{e.folio}</strong>
            <span>{e.cliente || "Mostrador"}</span>
            <span className="muted">Cobrada en {nombreSuc(e.cobradaEn)} · {horaDe(e.fechaPago)}</span>
            <span className="entrega-total">{fmtMoney(e.total)}</span>
            <Icon name={abierta === e.id ? "chevronDown" : "chevronRight"} size={13} />
          </button>
          {abierta === e.id && (
            <div className="entrega-cuerpo">
              {e.items.map((it, i) => (
                <div key={i} className="entrega-linea"><span className="tnum">{it.qty}×</span> {it.nombre} <span className="muted">{it.presLabel}</span></div>
              ))}
              {e.observaciones && <div className="muted" style={{ fontSize: 12 }}>{e.observaciones}</div>}
            </div>
          )}
          <button className="btn btn-wine btn-sm" disabled={marcando === e.id} onClick={() => entregar(e)}>
            <Icon name="check" size={12} /> {marcando === e.id ? "Guardando…" : "Ya se entregó"}
          </button>
        </div>
      ))}
    </div>
  )
}
