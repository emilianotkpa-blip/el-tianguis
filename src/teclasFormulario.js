// Teclado en todas las ventanas y formularios, sin tener que programarlo en
// cada una:
//   · Al abrir, el cursor ya está en el primer campo (Modal lo pone).
//   · ↓ / ↑ pasan al campo siguiente / anterior.
//   · Enter guarda: presiona el botón principal (el vino del pie de la
//     ventana, o el que tenga data-primario). En un área de texto, Enter es
//     salto de línea y Ctrl+Enter guarda.
//   · Esc cierra (lo hace cada ventana).
// Solo actúa dentro de una ventana o panel (FORMULARIOS). Las pantallas con su
// propio teclado (Ventas, Caja, Venta rápida) no se tocan. Y si un campo ya
// atendió la tecla (preventDefault: buscadores, listas, desplegables), aquí
// no se hace nada.

const FORMULARIOS = ".modal, [role=\"dialog\"], .ct-panel, .pm-modal, [data-teclas]"
const CAMPOS = [
  "input:not([type=hidden]):not([disabled]):not([tabindex=\"-1\"])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  ".select-trigger:not([disabled])",
  "button.ep-campo:not([disabled])",
  "[data-campo]",
].join(", ")

const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  && getComputedStyle(el).visibility !== "hidden"

export const camposDe = (cont) => [...cont.querySelectorAll(CAMPOS)]
  .filter(el => visible(el) && !el.classList.contains("campo-firma-usuario") && !el.readOnly)

export function enfocarPrimero(cont) {
  if (!cont || cont.contains(document.activeElement)) return
  const primero = cont.querySelector("[autofocus], [data-autofocus]") ?? camposDe(cont)[0]
  primero?.focus()
  if (primero?.select && /^(text|search|email|tel|number|)$/.test(primero.type ?? "")) primero.select?.()
}

function botonPrincipal(cont) {
  const marcado = cont.querySelector("[data-primario]:not(:disabled)")
  if (marcado && visible(marcado)) return marcado
  const pie = cont.querySelector(".modal-footer, .pm-modal-actions, .ct-pie, [data-pie]")
  const enPie = pie && [...pie.querySelectorAll(".btn-wine:not(:disabled), .btn-primary:not(:disabled)")].filter(visible)
  if (enPie?.length) return enPie[enPie.length - 1]
  const todos = [...cont.querySelectorAll(".btn-wine:not(:disabled), .btn-primary:not(:disabled)")].filter(visible)
  return todos[todos.length - 1] ?? null
}

function mover(campos, actual, paso) {
  const i = campos.indexOf(actual)
  const sig = campos[i + paso]
  if (!sig) return false
  sig.focus()
  if (sig.select && sig.tagName === "INPUT" && /^(text|search|email|tel|number|password|)$/.test(sig.type)) sig.select()
  return true
}

// N abre el "Nuevo …" de la pantalla (cliente, producto, proveedor…), si no
// se está escribiendo en algún campo ni hay una ventana abierta.
function atajoNuevo(e, el) {
  if (e.key !== "n" && e.key !== "N") return false
  if (e.ctrlKey || e.shiftKey && e.key === "n") return false
  if (el.closest("input, textarea, select, [contenteditable=true]")) return false
  if (document.querySelector(FORMULARIOS.replace(", [data-teclas]", ""))) return false
  const boton = [...document.querySelectorAll("[data-atajo=\"nuevo\"]:not(:disabled)")].find(visible)
  if (!boton) return false
  e.preventDefault()
  boton.click()
  return true
}

// Grupos de botones grandes (elegir sucursal): las flechas pasan de uno a
// otro y Enter elige el que está marcado.
const FLECHAS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }
function grupoFlechas(e, el) {
  const paso = FLECHAS[e.key]
  if (!paso || e.ctrlKey || e.shiftKey) return false
  const grupo = el.closest("[data-flechas]")
  if (!grupo || el.tagName !== "BUTTON") return false
  const botones = [...grupo.querySelectorAll("button:not(:disabled)")].filter(visible)
  const sig = botones[botones.indexOf(el) + paso]
  if (sig) sig.focus()
  e.preventDefault()
  return true
}

// En pantallas con buscador principal (Ventas, Venta rápida), si el cursor no
// está en ningún campo, lo que se escribe va directo al buscador. Los lectores
// que mandan cada carácter como Alt + números arman la letra al soltar Alt:
// con Alt sola basta con que el buscador ya tenga el cursor.
function escribirEnBuscador(e, el) {
  const conAlt = e.key === "Alt"
  if (!conAlt && (e.key.length !== 1 || e.ctrlKey)) return false
  if (el.closest("input, textarea, select, [contenteditable=true]")) return false
  if (document.querySelector(FORMULARIOS.replace(", [data-teclas]", ""))) return false
  if (/^[nN]$/.test(e.key) && document.querySelector("[data-atajo=\"nuevo\"]")) return false
  const bus = [...document.querySelectorAll("[data-buscador-principal]")].find(visible)
  if (!bus || bus.disabled) return false
  bus.focus()     // la tecla cae en el buscador, no se pierde
  return true
}

function alTeclear(e) {
  if (e.defaultPrevented || e.metaKey || e.isComposing) return
  const el = e.target
  if (!(el instanceof HTMLElement)) return
  if (e.altKey) { if (e.key === "Alt") escribirEnBuscador(e, el); return }
  if (atajoNuevo(e, el)) return
  if (grupoFlechas(e, el)) return
  if (escribirEnBuscador(e, el)) return
  const cont = el.closest(FORMULARIOS)
  if (!cont || cont.closest("[data-sin-teclas]")) return

  const esTexto = el.tagName === "TEXTAREA"
  const esCampo = el.matches(CAMPOS)
  const esFechaHora = el.tagName === "INPUT" && /^(date|time|datetime-local|month|week)$/.test(el.type)

  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && esCampo && !esFechaHora && !e.ctrlKey && !e.shiftKey) {
    // En un área de texto las flechas recorren sus renglones; solo saltan de
    // campo desde la orilla (principio o final del texto).
    if (esTexto) {
      const enOrilla = e.key === "ArrowDown" ? el.selectionStart >= el.value.length : el.selectionEnd <= 0
      if (!enOrilla) return
    }
    if (mover(camposDe(cont), el, e.key === "ArrowDown" ? 1 : -1)) e.preventDefault()
    return
  }

  if (e.key === "Enter") {
    if (el.tagName === "BUTTON" || el.tagName === "A") return     // el botón hace lo suyo
    if (esTexto && !e.ctrlKey) return                            // salto de línea
    if (!esCampo && !esTexto) return
    if (el.type === "checkbox" || el.type === "radio") { e.preventDefault(); el.click(); return }
    const boton = botonPrincipal(cont)
    if (boton) { e.preventDefault(); boton.click() }
    else if (mover(camposDe(cont), el, 1)) e.preventDefault()
  }
}

let instalado = false
export function instalarTeclasFormulario() {
  if (instalado || typeof document === "undefined") return
  instalado = true
  // En la fase de burbuja del documento: los campos con su propio manejo
  // (React) ya corrieron y, si atendieron la tecla, marcaron preventDefault.
  document.addEventListener("keydown", alTeclear)
}
