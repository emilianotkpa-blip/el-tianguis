import { useState, useEffect, useRef } from "react"
import Icon from "../components/Icon"
import Select from "../components/Select"
import { getCatalogo } from "../api"
import { fmtMoney } from "../utils"
import { SUCURSALES } from "../data"
import { coincide } from "../buscar"

export default function BalanzaPage({ addToast, user, sucursalActiva, sharedCartCount, onAddToVentas }) {
  const [bolsas, setBolsas]       = useState([])
  const [bolsaSel, setBolsaSel]   = useState(null)
  const [gramos, setGramos]       = useState(0)
  const [gramosManual, setGramosManual] = useState("")
  const [conectada, setConectada] = useState(false)
  const [suc, setSuc]             = useState(sucursalActiva || "centro")
  const [busqueda, setBusqueda]   = useState("")
  const esRef  = useRef(null)
  const busRef = useRef(null)
  const listaRef  = useRef(null)
  const gramosRef = useRef(null)
  const agregarRef = useRef(null)

  // Al entrar, el cursor en el buscador (listo para escribir o escanear)
  useEffect(() => {
    busRef.current?.focus()
    const t = setTimeout(() => { if (!document.querySelector("[role=dialog], .modal")) busRef.current?.focus() }, 120)
    return () => clearTimeout(t)
  }, [])

  // Elegido el producto, el cursor pasa al peso (o a "Agregar" si la
  // báscula está conectada y el peso llega solo)
  const elegir = (b) => {
    setBolsaSel(b)
    setBusqueda("")
    setTimeout(() => (gramosRef.current ?? agregarRef.current)?.focus(), 0)
  }

  const itemsLista = () => [...(listaRef.current?.querySelectorAll(".bal-item") ?? [])]
  const teclaLista = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const items = itemsLista()
    const i = items.indexOf(e.target)
    e.preventDefault()
    if (e.key === "ArrowUp" && i <= 0) return busRef.current?.focus()
    items[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus()
  }

  useEffect(() => {
    getCatalogo()
      // Todo lo que se lleva por peso, no solo las bolsas: los rollos de alta
      // y baja densidad también se venden pesados
      .then(cat => setBolsas(cat.filter(p => p.unidadBase === "gramo")))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const es = new EventSource("/api/balanza/stream")
    esRef.current = es
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.conectada !== undefined) setConectada(data.conectada)
        if (data.gramos !== undefined && data.conectada) {
          setGramos(data.gramos)
          setGramosManual("")
        }
      } catch {}
    }
    es.onerror = () => setConectada(false)
    return () => es.close()
  }, [])

  // Precio por gramo: usa presentación "detalle" (precio al detalle por kg), fallback a "kilo"
  const precioGramo = (bolsa) => {
    if (!bolsa) return 0
    const pDetalle = bolsa.presentaciones?.find(p => p.id === "detalle")
    if (pDetalle?.precio > 0) return pDetalle.precio / 1000
    const pKilo = bolsa.presentaciones?.find(p => p.id === "kilo")
    if (pKilo?.precio > 0) return pKilo.precio / 1000
    const conFactor = bolsa.presentaciones?.find(p => p.factor > 0 && p.precio > 0)
    return conFactor ? conFactor.precio / conFactor.factor : 0
  }

  // Precio de referencia para mostrar en la lista (al detalle o kilo)
  const precioRefBolsa = (bolsa) => {
    const pDet = bolsa.presentaciones?.find(p => p.id === "detalle")
    if (pDet?.precio > 0) return pDet.precio
    const pKilo = bolsa.presentaciones?.find(p => p.id === "kilo")
    return pKilo?.precio > 0 ? pKilo.precio : 0
  }

  const pesoActivo  = conectada ? gramos : (parseFloat(gramosManual) || 0)
  const pgCentavo   = precioGramo(bolsaSel)
  const precioTotal = pgCentavo * pesoActivo
  const stockDisp   = bolsaSel ? (bolsaSel.stock[suc] ?? 0) : 0

  // Escáner / buscador: Enter con código exacto selecciona la bolsa automáticamente
  const handleBusquedaKey = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); itemsLista()[0]?.focus(); return }
    if (e.key !== "Enter") return
    e.preventDefault()
    const codigo = busqueda.trim()
    if (!codigo) { if (bolsaSel) (gramosRef.current ?? agregarRef.current)?.focus(); return }
    const porCodigo = bolsas.find(b => b.codigoBarras === codigo)
    if (porCodigo) {
      elegir(porCodigo)
      addToast({ kind: "ok", msg: porCodigo.name })
      return
    }
    // Por nombre: Enter toma el primero de la lista
    if (bolsasFiltradas[0]) elegir(bolsasFiltradas[0])
  }

  const bolsasFiltradas = bolsas.filter(b =>
    coincide(busqueda, b.name, b.sku)
  )

  const agregar = () => {
    if (!bolsaSel) return addToast({ kind: "err", msg: "Selecciona un producto" })
    if (pesoActivo <= 0) return addToast({ kind: "err", msg: "El peso debe ser mayor a 0" })
    if (precioTotal <= 0) return addToast({ kind: "err", msg: "Este producto no tiene precio por peso configurado" })

    const ts   = Date.now()
    const item = {
      key:       `${bolsaSel.sku}__detalle_${ts}`,
      sku:       bolsaSel.sku,
      name:      bolsaSel.name,
      presId:    `detalle_${ts}`,
      presLabel: `Al detalle (${pesoActivo} g)`,
      precio:    precioTotal,
      factor:    pesoActivo,
      nivel:     "gramo",
      facturable: bolsaSel.facturable !== false,
      esMayoreo: false,
      qty:       1,
    }
    onAddToVentas(item)
    setGramosManual("")
    setTimeout(() => busRef.current?.focus(), 0)
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            Báscula — Venta por peso
            {sharedCartCount > 0 && (
              <span style={{
                marginLeft: 12, fontSize: 12, fontWeight: 600,
                background: "var(--wine-600)", color: "#fff",
                borderRadius: 12, padding: "2px 10px", verticalAlign: "middle",
              }}>
                Nota activa: {sharedCartCount} {sharedCartCount === 1 ? "item" : "items"}
              </span>
            )}
          </h1>
          <p className="page-subtitle">
            Sucursal:&nbsp;
            <Select
              value={suc}
              onChange={e => setSuc(e.target.value)}
              className="select-plano"
              ariaLabel="Sucursal"
              options={SUCURSALES.map(x => ({ value: x.id, label: x.name }))}
            />
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <span style={{
            width: 10, height: 10, borderRadius: "50%",
            background: conectada ? "var(--ok)" : "var(--warn)",
            display: "inline-block",
          }} />
          <span style={{ color: "var(--text-muted)" }}>
            {conectada ? "Báscula conectada" : "Modo manual"}
          </span>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, maxWidth: 900, margin: "0 auto" }}>

        {/* Panel izquierdo: selector de bolsa */}
        <div className="card" style={{ display: "flex", flexDirection: "column" }}>
          <div className="card-header"><div style={{ fontWeight: 700 }}>Producto</div></div>
          <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
            {/* Buscador / escáner */}
            <input
              ref={busRef}
              data-buscador-principal
              type="text"
              placeholder="Buscar o escanear código…"
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
              onKeyDown={handleBusquedaKey}
              style={{
                width: "100%", padding: "7px 10px", borderRadius: 7,
                border: "1px solid var(--border)", fontSize: 13,
                background: "var(--bg-sunken)", color: "var(--text)",
                boxSizing: "border-box",
              }}
            />

            {/* Lista scrollable: altura fija, no se extiende con el contenido */}
            {bolsas.length === 0
              ? <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No hay productos que se vendan por peso. Da de alta bolsas o rollos primero.</div>
              : (
                <div ref={listaRef} onKeyDown={teclaLista} style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 420, overflowY: "auto", paddingRight: 2 }}>
                  {bolsasFiltradas.length === 0
                    ? <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>Sin resultados para "{busqueda}"</div>
                    : bolsasFiltradas.map(b => {
                        const precioRef = precioRefBolsa(b)
                        const pg        = precioGramo(b)
                        const sel       = bolsaSel?.sku === b.sku
                        return (
                          <button
                            key={b.sku}
                            className="bal-item"
                            onClick={() => elegir(b)}
                            style={{
                              display: "flex", justifyContent: "space-between", alignItems: "center",
                              padding: "10px 14px", borderRadius: 8, border: `1px solid ${sel ? "var(--wine-600)" : "var(--border)"}`,
                              background: sel ? "rgba(114,24,42,.08)" : "var(--bg-sunken)",
                              cursor: "pointer", textAlign: "left", flexShrink: 0,
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 14 }}>{b.name}</div>
                              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                                Cód. {b.sku} · Stock: {b.stock[suc] ?? 0} g
                              </div>
                            </div>
                            <div style={{ textAlign: "right" }}>
                              {precioRef > 0
                                ? <>
                                    <div style={{ fontWeight: 700, color: "var(--wine-700)" }}>{fmtMoney(precioRef)}/kg</div>
                                    <div style={{ fontSize: 10, color: "var(--text-muted)" }}>al detalle · ${pg.toFixed(4)}/g</div>
                                  </>
                                : <span style={{ fontSize: 11, color: "var(--err)" }}>Sin precio</span>
                              }
                            </div>
                          </button>
                        )
                      })
                  }
                </div>
              )
            }
          </div>
        </div>

        {/* Panel derecho: peso y precio */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Peso */}
          <div className="card">
            <div className="card-header"><div style={{ fontWeight: 700 }}>Peso</div></div>
            <div className="card-body" style={{ textAlign: "center" }}>
              {conectada
                ? (
                  <div className="peso-display">
                    <div className="peso-num">{gramos}</div>
                    <div style={{ fontSize: 18, color: "var(--text-muted)", marginBottom: 8 }}>gramos</div>
                    <div className="peso-live"><span className="peso-live-dot" />Leyendo báscula en tiempo real</div>
                  </div>
                )
                : (
                  <div>
                    <div style={{ fontSize: 12, color: "var(--warn)", marginBottom: 12 }}>
                      Báscula no detectada — ingresa el peso manualmente
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "center" }}>
                      <input
                        type="number" min="0" step="1"
                        value={gramosManual}
                        onChange={e => setGramosManual(e.target.value)}
                        placeholder="0"
                        ref={gramosRef}
                        onKeyDown={e => {
                          if (e.key === "Enter") { e.preventDefault(); agregar() }
                          if (e.key === "Escape") { e.preventDefault(); busRef.current?.focus() }
                        }}
                        title="Enter agrega a la nota · Esc regresa al buscador"
                        style={{ width: 120, fontSize: 32, textAlign: "center", fontFamily: "var(--font-mono)", fontWeight: 700 }}
                      />
                      <span style={{ fontSize: 18, color: "var(--text-muted)" }}>g</span>
                    </div>
                  </div>
                )
              }
            </div>
          </div>

          {/* Precio calculado */}
          <div className="card" style={{ background: bolsaSel && pesoActivo > 0 ? "var(--bg-card)" : "var(--bg-sunken)" }}>
            <div className="card-body" style={{ textAlign: "center", padding: 24 }}>
              {bolsaSel && pesoActivo > 0 && pgCentavo > 0
                ? (
                  <>
                    <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 4 }}>
                      {pesoActivo} g × ${pgCentavo.toFixed(4)}/g
                    </div>
                    <div style={{ fontSize: 52, fontWeight: 900, fontFamily: "var(--font-mono)", color: "var(--ok)", lineHeight: 1 }}>
                      {fmtMoney(precioTotal)}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                      {bolsaSel.name} · {pesoActivo} g
                    </div>
                    {stockDisp < pesoActivo && (
                      <div style={{ fontSize: 12, color: "var(--warn)", marginTop: 8 }}>
                        ⚠ Stock disponible: {stockDisp} g
                      </div>
                    )}
                  </>
                )
                : (
                  <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "12px 0" }}>
                    {!bolsaSel ? "Selecciona un producto" : pesoActivo <= 0 ? "Esperando peso…" : "Este producto no tiene precio por peso configurado"}
                  </div>
                )
              }
            </div>
          </div>

          {/* Botón agregar a nota */}
          <button
            ref={agregarRef}
            className="btn btn-wine"
            style={{ fontSize: 16, padding: "14px 0", borderRadius: 10 }}
            disabled={!bolsaSel || pesoActivo <= 0 || precioTotal <= 0}
            onClick={agregar}
          >
            <Icon name="cart" size={16} />
            {sharedCartCount > 0 ? "Agregar a nota y volver" : "Agregar a Ventas"}
          </button>
        </div>
      </div>
    </div>
  )
}
