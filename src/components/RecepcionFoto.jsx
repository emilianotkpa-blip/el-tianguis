import { useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import Icon from "./Icon"
import BuscarProducto from "./BuscarProducto"
import { getCatalogo, leerRecepcion, postRecepcion } from "../api"
import { TIPOS_CONFIG, SUCURSALES } from "../data"
import { fmtMoney } from "../utils"

// Recibir mercancía con una foto de la nota del proveedor.
//   1. Foto (cámara del teléfono o archivo). Si no se lee bien, se pide otra.
//   2. La IA lee los renglones y el sistema propone el producto de cada uno.
//   3. Se revisa (con la foto de cada producto), se corrige lo dudoso y se
//      confirma: suma al inventario, guarda el costo y deja el historial.

const esGramo = (p) => (p?.unidadBase || TIPOS_CONFIG[p?.tipo]?.unidadBase || "pieza") === "gramo"
const fmtN = (n) => Number(n || 0).toLocaleString("es-MX", { maximumFractionDigits: 3 })

// Cuánto entra (en piezas o en kilos) y cuánto cuesta cada pieza o gramo
function calcular(r, prod) {
  const gramo = prod === "nuevo" ? r.enKilos : esGramo(prod)
  if (gramo) {
    const kgUnidad = r.kgPorEmpaque || 1
    const kg = r.cantidad * (r.enKilos ? (r.kgPorEmpaque || 1) : kgUnidad)
    const costo = r.precioUnitario ? r.precioUnitario / (kgUnidad * 1000) : 0
    return { gramo, entraVista: kg, costo, detalle: r.kgPorEmpaque > 1 ? `${fmtN(r.cantidad)} paq de ${r.kgPorEmpaque} kg` : `${fmtN(r.cantidad)} kg` }
  }
  const porEmp = r.piezasPorEmpaque || (r.paquetesPorEmpaque && r.piezasPorPaquete ? r.paquetesPorEmpaque * r.piezasPorPaquete : 1)
  const costo = r.precioUnitario ? r.precioUnitario / porEmp : 0
  const emp = r.empaque && r.empaque !== "pieza" ? r.empaque : ""
  return {
    gramo, entraVista: r.cantidad * porEmp, costo,
    detalle: porEmp > 1 ? `${fmtN(r.cantidad)} ${emp || "empaque"}${r.cantidad === 1 ? "" : "s"} de ${fmtN(porEmp)} pzs${r.paquetesPorEmpaque && r.piezasPorPaquete ? ` (${r.paquetesPorEmpaque}/${r.piezasPorPaquete})` : ""}` : `${fmtN(r.cantidad)} pzs`,
  }
}

async function prepararFoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => createImageBitmap(file))
  const lado = Math.max(bmp.width, bmp.height)
  if (Math.min(bmp.width, bmp.height) < 500) throw new Error("La foto es muy chica: tómala más cerca para que se lean los renglones.")
  const k = Math.min(1, 2000 / lado)
  const c = document.createElement("canvas")
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL("image/jpeg", 0.85)
}

export default function RecepcionFoto({ open, onClose, addToast = () => {}, sucursal = "bodega", onListo }) {
  const [paso, setPaso] = useState("foto")       // foto · leyendo · revisar · guardando · listo
  const [foto, setFoto] = useState(null)
  const [error, setError] = useState("")
  const [leido, setLeido] = useState(null)       // { proveedor, folio, total }
  const [filas, setFilas] = useState([])
  const [catalogo, setCatalogo] = useState([])
  const [suc, setSuc] = useState(sucursal || "bodega")
  const [resultado, setResultado] = useState(null)
  const [buscando, setBuscando] = useState(-1)   // fila con el buscador abierto
  const archivoRef = useRef(null)
  const camaraRef = useRef(null)

  useEffect(() => {
    if (!open) return
    setPaso("foto"); setFoto(null); setError(""); setLeido(null); setFilas([]); setResultado(null); setBuscando(-1); setSuc(sucursal || "bodega")
    getCatalogo().then(setCatalogo).catch(() => {})
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      if (buscando >= 0) { setBuscando(-1); return }
      if (paso === "revisar" && !window.confirm("¿Salir sin cargar la mercancía?")) return
      if (paso !== "leyendo" && paso !== "guardando") onClose()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open, paso, buscando, onClose])

  const porSku = useMemo(() => Object.fromEntries(catalogo.map(p => [p.sku, p])), [catalogo])
  const prodDe = (f) => f.elegido === "nuevo" ? "nuevo" : f.elegido ? (porSku[f.elegido.sku] ?? f.elegido) : null

  const leer = async (file) => {
    if (!file) return
    setError("")
    try {
      const dataUrl = await prepararFoto(file)
      setFoto(dataUrl); setPaso("leyendo")
      const r = await leerRecepcion(dataUrl)
      setLeido({ proveedor: r.proveedor, folio: r.folio, total: r.total })
      setFilas(r.renglones.map(x => {
        const top = x.candidatos?.[0]
        const elegido = top && top.score >= 0.7 ? top : null
        const f = { ...x, elegido, omitir: false }
        const c = calcular(f, elegido ?? (x.enKilos ? { unidadBase: "gramo" } : {}))
        return { ...f, entra: c.entraVista, costo: c.costo, nombreNuevo: x.nombreLimpio || x.descripcion }
      }))
      setPaso("revisar")
    } catch (err) {
      setError(err.message || "No se pudo leer la foto")
      setPaso("foto")
    }
  }

  const cambiar = (i, cambios) => setFilas(fs => fs.map((f, j) => {
    if (j !== i) return f
    const n = { ...f, ...cambios }
    if ("elegido" in cambios) {
      const c = calcular(n, prodDe(n) ?? {})
      n.entra = c.entraVista; n.costo = c.costo
    }
    return n
  }))

  const activas = filas.filter(f => !f.omitir)
  const faltan = activas.filter(f => !f.elegido || !(Number(f.entra) > 0) || (f.elegido === "nuevo" && f.nombreNuevo.trim().length < 3)).length
  const totalNota = activas.reduce((t, f) => t + (Number(f.importe) || 0), 0)

  const confirmar = async () => {
    if (faltan) return addToast({ kind: "warn", msg: `Faltan ${faltan} renglón(es) por revisar` })
    setPaso("guardando")
    try {
      const renglones = activas.map(f => {
        const prod = prodDe(f)
        const gramo = prod === "nuevo" ? f.enKilos : esGramo(prod)
        const entra = gramo ? Math.round(Number(f.entra) * 1000) : Math.round(Number(f.entra))
        const base = { entra, costo: f.costo || 0, importe: f.importe || 0, descripcion: f.descripcion, detalle: calcular(f, prod).detalle }
        if (prod === "nuevo") return { ...base, nuevo: { nombre: f.nombreNuevo.trim(), enKilos: f.enKilos, kgPorEmpaque: f.kgPorEmpaque, piezasPorPaquete: f.piezasPorPaquete, paquetesPorEmpaque: f.paquetesPorEmpaque, piezasPorEmpaque: f.piezasPorEmpaque, marca: /reyma/i.test(f.nombreNuevo) ? "Reyma" : "" } }
        return { ...base, sku: prod.sku }
      })
      const r = await postRecepcion({ sucursal: suc, proveedor: leido?.proveedor ?? "", folio: leido?.folio ?? "", renglones, origen: "foto" })
      setResultado(r); setPaso("listo")
      addToast({ kind: "ok", msg: `${r.folio}: ${r.hechos.filter(h => h.ok).length} productos cargados a ${SUCURSALES.find(s => s.id === suc)?.short ?? suc}` })
      onListo?.(r)
    } catch (err) {
      addToast({ kind: "err", msg: err.message })
      setPaso("revisar")
    }
  }

  if (!open) return null
  return createPortal(
    <div className="rc-capa" role="dialog" aria-modal="true" aria-label="Recibir mercancía con foto">
      <div className="rc-caja">
        <header className="rc-cab">
          <div>
            <div className="rc-tit"><Icon name="camera" size={16} /> Recibir mercancía con foto</div>
            <div className="muted rc-sub">Toma foto a la nota del proveedor: el sistema la lee y tú confirmas</div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={paso === "leyendo" || paso === "guardando"}><Icon name="x" size={14} /> Cerrar</button>
        </header>

        {(paso === "foto" || paso === "leyendo") && (
          <div className="rc-foto">
            {foto && <img src={foto} alt="Nota" className={"rc-preview" + (paso === "leyendo" ? " leyendo" : "")} />}
            {paso === "leyendo" ? (
              <div className="rc-leyendo"><span className="rc-spin" /> Leyendo la nota… (unos segundos)</div>
            ) : (
              <>
                {error && <div className="rc-error"><Icon name="alert" size={15} /> <span><strong>Toma otra foto.</strong> {error}</span></div>}
                <div className="rc-botones">
                  <button className="btn btn-wine btn-lg" onClick={() => camaraRef.current?.click()} data-autofocus><Icon name="camera" size={16} /> Tomar foto</button>
                  <button className="btn btn-default btn-lg" onClick={() => archivoRef.current?.click()}><Icon name="upload" size={16} /> Elegir imagen</button>
                </div>
                <input ref={camaraRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { leer(e.target.files?.[0]); e.target.value = "" }} />
                <input ref={archivoRef} type="file" accept="image/*" hidden onChange={e => { leer(e.target.files?.[0]); e.target.value = "" }} />
                <ul className="rc-tips">
                  <li>La hoja completa, de frente y sin sombras</li>
                  <li>Que se lean las cantidades y las descripciones</li>
                  <li>Si la nota es larga, toma una foto por hoja</li>
                </ul>
              </>
            )}
          </div>
        )}

        {(paso === "revisar" || paso === "guardando") && (
          <>
            <div className="rc-datos">
              <label>Entra a
                <select className="input" value={suc} onChange={e => setSuc(e.target.value)}>
                  {SUCURSALES.map(s => <option key={s.id} value={s.id}>{s.short}</option>)}
                </select>
              </label>
              <label>Proveedor<input className="input" value={leido?.proveedor ?? ""} onChange={e => setLeido(l => ({ ...l, proveedor: e.target.value }))} placeholder="Reyma, Convermex…" /></label>
              <label>Folio de la nota<input className="input" value={leido?.folio ?? ""} onChange={e => setLeido(l => ({ ...l, folio: e.target.value }))} /></label>
              {foto && <a className="rc-mini" href={foto} target="_blank" rel="noreferrer" title="Ver la foto"><img src={foto} alt="Nota" /></a>}
            </div>

            <div className="rc-lista">
              {filas.map((f, i) => {
                const prod = prodDe(f)
                const c = calcular(f, prod ?? {})
                const dudoso = !f.elegido
                const otros = (f.candidatos ?? []).filter(x => x.sku !== f.elegido?.sku)
                const stockAntes = prod && prod !== "nuevo" ? (prod.stock?.[suc] ?? 0) : 0
                const unidad = c.gramo ? "kg" : "pzs"
                return (
                  <div key={i} className={"rc-fila" + (f.omitir ? " omitida" : dudoso ? " dudosa" : "")}>
                    <div className="rc-nota">
                      <div className="rc-desc"><strong>{fmtN(f.cantidad)}</strong> × {f.descripcion}</div>
                      <div className="rc-interp">{c.detalle}{f.precioUnitario ? ` · ${fmtMoney(f.precioUnitario)} c/u` : ""}</div>
                    </div>

                    <div className="rc-prod">
                      {prod === "nuevo" ? (
                        <div className="rc-nuevo">
                          <span className="badge">Nuevo</span>
                          <input className="input" value={f.nombreNuevo} onChange={e => cambiar(i, { nombreNuevo: e.target.value })} aria-label="Nombre del producto nuevo" />
                          <span className="muted rc-ayuda">Se crea con este nombre; ponle precio en Productos</span>
                        </div>
                      ) : prod ? (
                        <div className="rc-elegido">
                          {prod.imagen ? <img src={prod.imagen} alt="" onError={e => { e.currentTarget.style.visibility = "hidden" }} /> : <span className="rc-sinimg"><Icon name="box" size={18} /></span>}
                          <div>
                            <div className="rc-nombre">{prod.name}</div>
                            <div className="muted rc-ayuda">{prod.sku} · {SUCURSALES.find(s => s.id === suc)?.short}: {c.gramo ? `${fmtN(stockAntes / 1000)} kg` : `${fmtN(stockAntes)} pzs`} → <strong>{c.gramo ? `${fmtN(stockAntes / 1000 + Number(f.entra || 0))} kg` : `${fmtN(stockAntes + Number(f.entra || 0))} pzs`}</strong></div>
                          </div>
                        </div>
                      ) : (
                        <div className="rc-falta"><Icon name="alert" size={14} /> ¿Qué producto es? Elige uno</div>
                      )}

                      {!f.omitir && (
                        <div className="rc-opciones">
                          {otros.slice(0, 3).map(o => (
                            <button key={o.sku} type="button" className="rc-chip" onClick={() => cambiar(i, { elegido: o })} title={o.name}>
                              {o.imagen && <img src={o.imagen} alt="" onError={e => { e.currentTarget.style.display = "none" }} />} {o.name}
                            </button>
                          ))}
                          <button type="button" className="rc-chip" onClick={() => setBuscando(buscando === i ? -1 : i)}><Icon name="search" size={11} /> Buscar otro</button>
                          {prod !== "nuevo" && <button type="button" className="rc-chip rc-chip-nuevo" onClick={() => cambiar(i, { elegido: "nuevo" })}><Icon name="plus" size={11} /> Crear «{f.nombreNuevo}»</button>}
                        </div>
                      )}
                      {buscando === i && (
                        <BuscarProducto productos={catalogo} autoFocus onElegir={(p) => { cambiar(i, { elegido: p }); setBuscando(-1) }} />
                      )}
                    </div>

                    <div className="rc-cant">
                      <label className="rc-entra">Entra
                        <span><input type="number" min="0" step={c.gramo ? "0.1" : "1"} className="input" value={f.entra} disabled={f.omitir}
                          onChange={e => cambiar(i, { entra: e.target.value })} /> {unidad}</span>
                      </label>
                      {f.costo > 0 && <div className="muted rc-ayuda">Costo {c.gramo ? `${fmtMoney(f.costo * 1000)}/kg` : `${fmtMoney(f.costo)} c/u`}</div>}
                      <label className="rc-omitir"><input type="checkbox" checked={f.omitir} onChange={e => cambiar(i, { omitir: e.target.checked })} /> No contar (devuelto)</label>
                    </div>
                  </div>
                )
              })}
            </div>

            <footer className="rc-pie">
              <div className="rc-resumen">
                <strong>{activas.length}</strong> productos · nota {fmtMoney(totalNota)}{leido?.total ? ` (la nota dice ${fmtMoney(leido.total)})` : ""}
                {faltan > 0 && <span className="rc-faltan"> · faltan {faltan} por revisar</span>}
              </div>
              <button className="btn btn-default" onClick={() => { setPaso("foto"); setFoto(null) }} disabled={paso === "guardando"}><Icon name="camera" size={14} /> Otra foto</button>
              <button className="btn btn-wine btn-lg" onClick={confirmar} disabled={!!faltan || !activas.length || paso === "guardando"}>
                <Icon name="check" size={15} /> {paso === "guardando" ? "Cargando…" : `Confirmar y cargar a ${SUCURSALES.find(s => s.id === suc)?.short ?? suc}`}
              </button>
            </footer>
          </>
        )}

        {paso === "listo" && resultado && (
          <div className="rc-listo">
            <div className="cobro-check"><span>✓</span></div>
            <div className="rc-tit">Mercancía cargada · {resultado.folio}</div>
            <ul className="rc-hechos">
              {resultado.hechos.map((h, i) => (
                <li key={i} className={h.ok ? "" : "err"}>{h.ok ? "✓" : "✗"} {h.sku} {h.nombre ?? ""} {h.nuevo ? <span className="badge">Nuevo</span> : null} <span className="muted">{h.detalle ?? h.error}</span></li>
              ))}
            </ul>
            {resultado.hechos.some(h => h.nuevo) && <div className="rc-aviso">Los productos nuevos quedaron sin precio de venta: pónselo en Productos antes de venderlos.</div>}
            <div className="rc-botones">
              <button className="btn btn-default" onClick={() => { setPaso("foto"); setFoto(null); setFilas([]); setResultado(null) }}><Icon name="camera" size={14} /> Recibir otra nota</button>
              <button className="btn btn-wine" onClick={onClose}>Listo</button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
