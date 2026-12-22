import { useEffect } from "react"

// Movimiento con flechas por una rejilla o una lista de botones.
// No hace falta saber cuántas columnas hay: se miden las posiciones en
// pantalla, así sirve igual con 4 columnas en la caja que con 2 en tablet.
//
//   ↓ desde el buscador   → primer producto
//   ← → ↑ ↓               → se mueve entre productos
//   ↑ en la fila de arriba → regresa al buscador
//   Enter                 → lo hace el propio botón (es un <button>)
//   Esc o una letra       → regresa al buscador (la letra se escribe ahí)
export function useRejillaTeclado({ ref, selector, searchRef, activo = true, alPrincipio = false, onPasarPagina }) {
  useEffect(() => {
    if (!activo) return
    const items = () => [...(ref.current?.querySelectorAll(selector) ?? [])]
      .filter(el => !el.disabled && el.getAttribute("aria-disabled") !== "true" && el.offsetParent !== null)
    const enfocar = (el) => { if (!el) return; el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest", behavior: "smooth" }) }

    // Con el selector de presentación, el foco entra solo a la primera opción.
    let t
    if (alPrincipio) t = setTimeout(() => enfocar(items()[0]), 40)

    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const act = document.activeElement
      const lista = items()
      if (!lista.length) return

      // Del buscador a la rejilla
      if (searchRef?.current && act === searchRef.current) {
        if (e.key === "ArrowDown") { e.preventDefault(); enfocar(lista[0]) }
        return
      }

      const i = lista.indexOf(act)
      if (i < 0) return

      if (e.key === "Escape" && searchRef?.current) { e.preventDefault(); searchRef.current.focus(); return }
      // Una letra o número: a buscar. El foco cambia antes de que llegue la
      // tecla, así que se escribe en el buscador sin perderla.
      if (searchRef?.current && e.key.length === 1 && e.key !== " ") { searchRef.current.focus(); return }

      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return
      e.preventDefault()

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const j = i + (e.key === "ArrowRight" ? 1 : -1)
        if (j >= lista.length && onPasarPagina?.(1)) return
        if (j < 0 && onPasarPagina?.(-1)) return
        enfocar(lista[Math.max(0, Math.min(lista.length - 1, j))])
        return
      }

      // Arriba / abajo: la de la fila siguiente más cercana en horizontal.
      const r = act.getBoundingClientRect()
      const cx = r.left + r.width / 2
      const abajo = e.key === "ArrowDown"
      const candidatos = lista
        .map(el => ({ el, b: el.getBoundingClientRect() }))
        .filter(({ b }) => abajo ? b.top > r.top + r.height / 2 : b.bottom < r.bottom - r.height / 2)
      if (!candidatos.length) {
        if (!abajo && searchRef?.current) { searchRef.current.focus(); return }
        if (abajo && onPasarPagina?.(1)) return
        return
      }
      const filaY = abajo ? Math.min(...candidatos.map(c => c.b.top)) : Math.max(...candidatos.map(c => c.b.top))
      const fila = candidatos.filter(c => Math.abs(c.b.top - filaY) < 4)
      fila.sort((a, b) => Math.abs(a.b.left + a.b.width / 2 - cx) - Math.abs(b.b.left + b.b.width / 2 - cx))
      enfocar(fila[0].el)
    }
    document.addEventListener("keydown", onKey)
    return () => { clearTimeout(t); document.removeEventListener("keydown", onKey) }
  }, [ref, selector, searchRef, activo, alPrincipio, onPasarPagina])
}

// Para quien llega a un elemento con el teclado: enfoca el primero que
// coincida dentro del contenedor (después de pintar).
export function enfocarPrimero(ref, selector, demora = 40) {
  setTimeout(() => {
    const el = ref.current?.querySelector(selector)
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }) }
  }, demora)
}
