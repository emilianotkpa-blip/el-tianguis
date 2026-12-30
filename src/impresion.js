// Tipo de hoja con el que imprime este dispositivo. Se guarda aquí y no en el
// servidor porque es del equipo: la caja tiene el rollo térmico y la
// computadora de dirección, una impresora de hojas.
export const HOJAS = {
  rollo: {
    valor: "rollo",
    nombre: "Rollo de 5.5 cm",
    detalle: "Ticket térmico, una nota debajo de la otra",
    // auto de alto: el rollo corta donde termina el contenido
    // Un rollo de 58 mm imprime 48 mm. Con más ancho, Windows encoge la
    // página para que quepa y la letra sale chica y borrosa.
    // El tamaño de página debe ser el ancho que la impresora DE VERDAD
    // imprime: con 58 mm, Windows encogía la nota a 48/58 y salía de 40 mm.
    pagina: (ancho) => `@page { size: ${ancho}mm auto; margin: 0 0 6mm; }`,
  },
  carta: {
    valor: "carta",
    nombre: "Hoja normal (carta)",
    detalle: "Las dos copias lado a lado en la misma hoja",
    pagina: () => "@page { size: letter; margin: 8mm; }",
  },
}

const LLAVE = "elt_hoja"
const LLAVE_ANCHO = "elt_rollo_ancho"

// Ancho que imprime el rollo, en mm. 48 es lo normal en rollo de 58 mm;
// hay impresoras que llegan a 52 o 54.
export const ANCHOS_ROLLO = [48, 50, 52, 54]
export const anchoRollo = () => {
  const v = Number(localStorage.getItem(LLAVE_ANCHO))
  return ANCHOS_ROLLO.includes(v) ? v : 48
}
export function aplicarAnchoRollo(mm) {
  localStorage.setItem(LLAVE_ANCHO, String(ANCHOS_ROLLO.includes(mm) ? mm : 48))
  aplicarHoja(hojaGuardada())
  return anchoRollo()
}

export const hojaGuardada = () => {
  const v = localStorage.getItem(LLAVE)
  return HOJAS[v] ? v : "rollo"     // lo que se usa hoy
}

// El tamaño de página no se puede cambiar con una clase: @page no entiende de
// selectores. Se reescribe una etiqueta <style> propia.
export function aplicarHoja(hoja) {
  const elegida = HOJAS[hoja] ? hoja : "rollo"
  localStorage.setItem(LLAVE, elegida)
  document.documentElement.setAttribute("data-hoja", elegida)
  let etiqueta = document.getElementById("elt-pagina")
  if (!etiqueta) {
    etiqueta = document.createElement("style")
    etiqueta.id = "elt-pagina"
    document.head.appendChild(etiqueta)
  }
  // pagina es una función (el rollo depende del ancho elegido). Sin llamarla,
  // se escribía el texto de la función y el navegador ignoraba el @page.
  const ancho = anchoRollo()
  etiqueta.textContent = HOJAS[elegida].pagina(ancho)
  document.documentElement.style.setProperty("--rollo-ancho", `${ancho}mm`)
  return elegida
}

// Imprimir la nota de venta. En rollo se mide el ticket y se pide una página
// de ese alto exacto: "@page { size: 48mm auto }" no es válido y el navegador
// lo ignoraba, así que usaba el papel que tuviera Windows y la impresora
// encogía la página entera para que cupiera en el rollo (letra cada vez más
// chica según el papel o lo largo de la nota).
//
// Tope de alto por página: si la página pedida es más larga que el papel que
// tiene configurado la impresora (en térmicas de 58 mm suele ser 210 o 297 mm),
// Windows la encoge entera para que quepa y una nota larga sale diminuta. Con
// el tope, la nota larga sigue en otra página a tamaño normal; cada producto
// se queda completo en una de las dos (break-inside en styles.css).
export const ALTO_MAX_ROLLO = 190
export function imprimirNota() {
  const body = document.body
  const etiqueta = document.getElementById("elt-pagina")
  const antes = etiqueta?.textContent
  if (hojaGuardada() === "rollo" && etiqueta) {
    body.classList.add("midiendo-nota")
    const alto = [...document.querySelectorAll(".print-nota-wrapper")]
      .reduce((s, w) => s + w.getBoundingClientRect().height, 0)
    body.classList.remove("midiendo-nota")
    // Sin medida (no se alcanzó a dibujar) también se pide un tamaño válido:
    // la regla de siempre ("48mm auto") el navegador la ignora.
    const mm = alto > 0 ? Math.ceil(alto * 25.4 / 96) + 10 : ALTO_MAX_ROLLO   // + margen de abajo para el corte
    etiqueta.textContent = `@page { size: ${anchoRollo()}mm ${Math.min(mm, ALTO_MAX_ROLLO)}mm; margin: 0 0 6mm; }`
  }
  body.classList.add("print-nota")
  try { window.print() } finally {
    body.classList.remove("print-nota")
    if (etiqueta && antes != null) etiqueta.textContent = antes
  }
}

// Imprimir sin el cuadro de Windows. Una página web no puede saltarse ese
// cuadro por sí sola; Edge sí, si se abre con --kiosk-printing: manda todo
// directo a la impresora PREDETERMINADA de Windows. Este archivo abre el panel
// así, en una ventana aparte (perfil propio, para que la opción aplique aunque
// Edge ya esté abierto con otras pestañas).
export function descargarAccesoCaja() {
  const url = `${window.location.origin}/`
  const bat = [
    "@echo off",
    "rem El Tianguis - modo caja: imprime directo en la impresora predeterminada, sin cuadro.",
    'set "PERFIL=%LOCALAPPDATA%\\ElTianguisCaja"',
    'set "EDGE=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%EDGE%" set "EDGE=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    // La primera vez deja un acceso con el logo (un .bat no puede llevar
    // ícono) en el escritorio y en Inicio de Windows, para que la caja se abra
    // sola al prender la computadora, ya sin cuadro de impresión.
    'if not exist "%PERFIL%" mkdir "%PERFIL%"',
    // Sin curl: en Windows 7/8 no existe; PowerShell sí (con TLS 1.2 para https)
    `if not exist "%PERFIL%\\eltianguis.ico" powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = 3072 } catch {}; (New-Object Net.WebClient).DownloadFile('${url}favicon.ico', $env:PERFIL + '\\eltianguis.ico')"`,
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach ($d in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Startup'))) { $l=Join-Path $d 'El Tianguis - Caja.lnk'; if (-not (Test-Path $l)) { $s=(New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath=$env:EDGE; $s.Arguments='--user-data-dir=\\\"'+$env:PERFIL+'\\\" --kiosk-printing --app=${url}'; $s.IconLocation=$env:PERFIL+'\\eltianguis.ico'; $s.Description='El Tianguis - caja, imprime directo'; $s.Save() } }"`,
    `start "" "%EDGE%" --user-data-dir="%PERFIL%" --kiosk-printing --app=${url}`,
    "",
  ].join("\r\n")
  const a = document.createElement("a")
  a.href = URL.createObjectURL(new Blob([bat], { type: "application/octet-stream" }))
  a.download = "El Tianguis - Caja.bat"
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

// Documentos de hoja carta (p. ej. la hoja de entrada/salida de mercancía),
// sin importar si el equipo imprime notas en rollo: se cambia el @page solo
// mientras se imprime y se regresa al papel de siempre.
export function imprimirEnCarta(clase) {
  let etiqueta = document.getElementById("elt-pagina")
  if (!etiqueta) {
    etiqueta = document.createElement("style")
    etiqueta.id = "elt-pagina"
    document.head.appendChild(etiqueta)
  }
  const antes = etiqueta.textContent
  const hojaAntes = document.documentElement.getAttribute("data-hoja")
  etiqueta.textContent = "@page { size: letter; margin: 12mm 12mm 14mm; }"
  document.documentElement.setAttribute("data-hoja", "carta")
  document.body.classList.add(clase)
  try { window.print() } finally {
    document.body.classList.remove(clase)
    etiqueta.textContent = antes
    if (hojaAntes) document.documentElement.setAttribute("data-hoja", hojaAntes)
  }
}
