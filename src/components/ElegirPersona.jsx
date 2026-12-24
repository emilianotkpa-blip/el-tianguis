import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import Icon from "./Icon"
import { coincide } from "../buscar"
import { sucursalPorId } from "../data"

// Elegir a una persona del equipo: un campo que también es buscador. Cerrado
// muestra a la elegida con su inicial; al tocarlo se escribe para filtrar y
// la lista se abre debajo (en el mismo flujo, para que un panel con scroll
// no la recorte). Teclado: flechas, Enter, Escape.
//
// personas: [{ nombre, sucursal, rol }]
const iniciales = (n) => String(n || "?").split(" ").filter(Boolean).map(p => p[0]).slice(0, 2).join("").toUpperCase()
const ROLES = { vendedor: "Vendedor", cajero: "Cajero", gerente: "Gerencia", directivo: "Dirección", direccion: "Dirección", admin: "Admin" }
const detalle = (p) => [sucursalPorId(p.sucursal)?.short ?? p.sucursal, ROLES[String(p.rol ?? "").toLowerCase()] ?? p.rol].filter(Boolean).join(" · ")

export default function ElegirPersona({ value, onChange, personas = [], placeholder = "Busca o elige a alguien", primeroDe, ariaLabel, abrirAlMontar = false }) {
  const [abierto, setAbierto] = useState(abrirAlMontar && !value)
  const [q, setQ] = useState("")
  const [activo, setActivo] = useState(0)
  const inputRef = useRef(null)
  const listaRef = useRef(null)

  const elegida = personas.find(p => p.nombre === value) ?? (value ? { nombre: value } : null)
  // Primero los de la sucursal donde se está trabajando
  const lista = useMemo(() => {
    const base = [...personas].sort((a, b) =>
      (primeroDe && a.sucursal === primeroDe ? 0 : 1) - (primeroDe && b.sucursal === primeroDe ? 0 : 1) || a.nombre.localeCompare(b.nombre))
    return q.trim() ? base.filter(p => coincide(q, p.nombre, p.sucursal, p.rol)) : base
  }, [personas, q, primeroDe])

  useEffect(() => { setActivo(0) }, [q])
  useEffect(() => { if (abierto) setTimeout(() => inputRef.current?.focus(), 30) }, [abierto])
  useEffect(() => { listaRef.current?.querySelector(".ep-op.activa")?.scrollIntoView({ block: "nearest" }) }, [activo])

  const elegir = (p) => { onChange?.(p.nombre); setAbierto(false); setQ("") }
  const tecla = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActivo(i => Math.min(lista.length - 1, i + 1)) }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActivo(i => Math.max(0, i - 1)) }
    else if (e.key === "Enter") { e.preventDefault(); if (lista[activo]) elegir(lista[activo]) }
    else if (e.key === "Escape") { e.preventDefault(); setAbierto(false); setQ("") }
  }

  return (
    <div className={"ep" + (abierto ? " abierto" : "")}>
      {!abierto ? (
        <button type="button" className={"ep-campo" + (elegida ? "" : " vacio")} onClick={() => setAbierto(true)} aria-label={ariaLabel}>
          {elegida ? (
            <>
              <span className="ep-av">{iniciales(elegida.nombre)}</span>
              <span className="ep-nombre">
                <strong>{elegida.nombre}</strong>
                {detalle(elegida) && <small>{detalle(elegida)}</small>}
              </span>
              <span className="ep-cambiar">Cambiar</span>
            </>
          ) : (
            <>
              <span className="ep-av ep-av-vacio"><Icon name="search" size={15} /></span>
              <span className="ep-nombre"><span className="ep-placeholder">{placeholder}</span></span>
              <Icon name="chevronDown" size={15} />
            </>
          )}
        </button>
      ) : (
        <div className="ep-campo ep-buscando">
          <Icon name="search" size={16} />
          <input
            ref={inputRef} value={q} onChange={e => setQ(e.target.value)} onKeyDown={tecla}
            onBlur={() => setTimeout(() => { setAbierto(false); setQ("") }, 120)}
            placeholder="Escribe un nombre…" aria-label={ariaLabel ?? "Buscar persona"}
            role="combobox" aria-expanded="true" aria-autocomplete="list" autoComplete="off"
          />
          {elegida && <button type="button" className="ep-x" onMouseDown={e => e.preventDefault()} onClick={() => { setAbierto(false); setQ("") }} aria-label="Cerrar"><Icon name="x" size={14} /></button>}
        </div>
      )}
      <AnimatePresence initial={false}>
        {abierto && (
          <motion.ul
            ref={listaRef} className="ep-lista" role="listbox"
            initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            {lista.length === 0 && <li className="ep-nada">Nadie se llama así</li>}
            {lista.map((p, i) => (
              <li key={p.nombre}>
                <button type="button" role="option" aria-selected={p.nombre === value}
                  className={"ep-op" + (i === activo ? " activa" : "") + (p.nombre === value ? " elegida" : "")}
                  onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActivo(i)} onClick={() => elegir(p)}>
                  <span className="ep-av">{iniciales(p.nombre)}</span>
                  <span className="ep-nombre"><strong>{p.nombre}</strong>{detalle(p) && <small>{detalle(p)}</small>}</span>
                  {p.nombre === value && <Icon name="check" size={15} />}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  )
}
