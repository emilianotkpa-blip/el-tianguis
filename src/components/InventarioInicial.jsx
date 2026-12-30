import Icon from "./Icon"
import Select from "./Select"
import { SUCURSALES } from "../data"
import { puedeOperarEn } from "../../shared/roles"
import { fmtBase } from "../utils"

// Unidades en las que se puede capturar el inventario de un producto que aún
// no existe: la suelta (pieza o gramo) y cada empaque con tamaño fijo. El
// nivel es el mismo que usa AjusteStock ("pieza" · "paq" · "caja"), para que
// el desglose por empaque del stock quede igual que en una entrada normal.
export function unidadesCaptura(presentaciones, unidadBase) {
  const esGramo = unidadBase === "gramo"
  const tam = (f) => esGramo ? (f >= 1000 ? `${f / 1000} kg` : `${f} g`) : `${f} pzs`
  const ops = [{ value: "suelta", label: esGramo ? "Gramos" : "Piezas sueltas", nivel: "pieza", factor: 1 }]
  presentaciones
    .filter(p => p.activo && Number(p.factor) > 1)
    .forEach(p => {
      const nivel = p.nivel === "caja" || p.nivel === "bulto" ? "caja" : "paq"
      ops.push({ value: p.id, label: `${p.label} (${tam(Number(p.factor))})`, nivel, factor: Number(p.factor) })
    })
  return ops
}

// Lo capturado convertido a unidad base, por sucursal
export function baseCapturada(captura, unidades) {
  const out = {}
  for (const [suc, c] of Object.entries(captura)) {
    const u = unidades.find(x => x.value === c.uni) ?? unidades[0]
    const n = parseFloat(c.cant) || 0
    if (n > 0 && u) out[suc] = { n, u, base: n * u.factor }
  }
  return out
}

// Cabecera y captura del inventario al dar de alta un producto. No mueve nada
// por sí sola: lo capturado se registra como entrada al guardar el producto.
export default function InventarioInicial({ abierto, onToggle, captura, onCaptura, presentaciones, unidadBase, user, listo }) {
  const sucursales = SUCURSALES.filter(s => puedeOperarEn(user, s.id))
  const unidades = unidadesCaptura(presentaciones, unidadBase)
  const capt = baseCapturada(captura, unidades)
  const set = (suc, k, v) => onCaptura({ ...captura, [suc]: { uni: "suelta", cant: "", ...captura[suc], [k]: v } })

  return (
    <div className="inv-edicion">
      <button
        type="button"
        className={"inv-edicion-cabeza" + (abierto ? " abierto" : "")}
        onClick={onToggle}
        aria-expanded={abierto}
      >
        <span className="inv-edicion-icono"><Icon name="warehouse" size={18} /></span>
        <span className="inv-edicion-textos">
          <span className="inv-edicion-titulo">Inventario inicial</span>
          <span className="inv-edicion-sub">
            {abierto ? "Se registra como entrada al guardar el producto" : "Captura cuánto hay y se guarda junto con el producto"}
          </span>
        </span>
        <span className="inv-edicion-stock">
          {SUCURSALES.map(su => {
            const v = capt[su.id]?.base ?? 0
            return (
              <span key={su.id} className={"inv-chip " + (v > 0 ? "ok" : "out")}>
                <span className="inv-chip-suc">{su.short}</span>
                <strong>{fmtBase(v, unidadBase)}</strong>
              </span>
            )
          })}
        </span>
        <span className="inv-edicion-cta">
          {abierto
            ? <><Icon name="chevronDown" size={13} /> Ocultar</>
            : <><Icon name="plus" size={13} /> Agregar inventario</>}
        </span>
      </button>

      {abierto && (
        <div className="inv-edicion-cuerpo">
          {!listo ? (
            <p className="inv-edicion-aviso">
              <Icon name="alert" size={12} />
              Elige primero el tipo de producto: de él salen las presentaciones para capturar.
            </p>
          ) : (
            <div className="ii-filas">
              {sucursales.map(s => {
                const c = captura[s.id] ?? { uni: "suelta", cant: "" }
                const k = capt[s.id]
                return (
                  <div key={s.id} className="ii-fila">
                    <span className="ii-suc">{s.short}</span>
                    <input
                      type="number" min="0" step="any"
                      value={c.cant}
                      onChange={e => set(s.id, "cant", e.target.value)}
                      placeholder="0"
                      aria-label={`Cantidad en ${s.short}`}
                    />
                    <Select
                      value={c.uni}
                      onChange={e => set(s.id, "uni", e.target.value)}
                      className="select-compacto"
                      ariaLabel={`Unidad en ${s.short}`}
                      options={unidades.map(u => ({ value: u.value, label: u.label }))}
                    />
                    <span className="ii-eq">{k && k.u.factor > 1 ? `= ${fmtBase(k.base, unidadBase)}` : ""}</span>
                  </div>
                )
              })}
              <p className="ii-nota">Deja en blanco las sucursales donde no hay.</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
